import { z } from 'zod';
import { resolveCounty } from '../counties.js';
import { stationNameMap } from '../stations.js';
import { and, eq, queryTrafikinfo } from '../trafikverket-client.js';
import type { RawOperativeEvent, TrainMessage } from '../types.js';

export const getTrainMessagesSchema = z.object({
  county: z
    .union([z.string(), z.number()])
    .optional()
    .describe('Optional county filter: Swedish county name (e.g. "Skåne", "Västra Götaland") or county code (e.g. 14)'),
  activeOnly: z
    .boolean()
    .default(true)
    .describe(
      'Only include messages that have not ended yet (default true). Events Trafikverket still lists as ongoing ' +
        'although their expected end passed hours ago without any later update are left out'
    ),
  limit: z.number().int().min(1).max(100).default(20).describe('Maximum number of messages to return (1-100)'),
});

export type GetTrainMessagesInput = z.infer<typeof getTrainMessagesSchema>;

/** How long after its expected end an event that has not been updated since still counts as active. */
const EXPECTED_END_GRACE_MS = 3 * 60 * 60 * 1000;

/** Extra rows to ask for with activeOnly, so that ended events dropped client-side do not use up the limit. */
const ACTIVE_ONLY_MARGIN = 20;

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

/** Latest of a list of ISO timestamps, or undefined if there are none. */
function latest(times: Array<string | undefined>): string | undefined {
  return times
    .filter((t): t is string => Boolean(t))
    .reduce<string | undefined>((max, t) => (!max || Date.parse(t) > Date.parse(max) ? t : max), undefined);
}

/**
 * Whether the event has ended. The API leaves some events in state 1 long after they ended, so the times count too.
 * TrafficImpact.ModifiedDateTime and the event's ModifiedTime are not updates: the live API touches both after an
 * impact ends.
 */
function hasEnded(raw: RawOperativeEvent, now: number): boolean {
  // A published end time decides; the expected end is only a forecast.
  if (raw.EndDateTime) return Date.parse(raw.EndDateTime) <= now;

  const impact = raw.TrafficImpact ?? [];
  // No impacts, or one without an end time: no expected end to have passed.
  if (impact.length === 0 || impact.some((i) => !i.EndDateTime)) return false;
  const expectedEnd = Date.parse(latest(impact.map((i) => i.EndDateTime)) ?? '');
  const updated = Date.parse(
    latest([raw.ModifiedDateTime, ...impact.map((i) => i.PublicMessage?.ModifiedDateTime)]) ?? ''
  );
  // The grace period is not part of the second comparison: an update after the expected end keeps the event active.
  return expectedEnd + EXPECTED_END_GRACE_MS < now && updated < expectedEnd;
}

/**
 * The impacts that give the affected locations of an active event: those that have not ended. If all have ended the
 * event has outlasted its forecast, so those that end last count: earlier ones were already over before the forecast end.
 */
function currentImpacts(impact: NonNullable<RawOperativeEvent['TrafficImpact']>, now: number) {
  // Written so that a missing or unreadable end time counts as not ended.
  const current = impact.filter((i) => !(Date.parse(i.EndDateTime ?? '') <= now));
  if (current.length > 0) return current;
  const lastEnd = Date.parse(latest(impact.map((i) => i.EndDateTime)) ?? '');
  return impact.filter((i) => Date.parse(i.EndDateTime ?? '') === lastEnd);
}

export function toTrainMessage(
  raw: RawOperativeEvent,
  names: Map<string, string>,
  now = Date.now()
): TrainMessage {
  const impact = raw.TrafficImpact ?? [];
  const sections = raw.EventSection ?? [];
  const resolve = (signature: string) => names.get(signature) ?? signature;
  const signatures = (values: Array<string | undefined>) =>
    unique(values.filter((s): s is string => Boolean(s)).map(resolve));

  // An event can carry several public messages over its lifetime; the most recently modified one with text is current.
  const all = impact.map((i) => i.PublicMessage).filter((m) => m !== undefined);
  const withText = all.filter((m) => m.Header?.trim() || m.Description?.trim());
  const messages = withText.length > 0 ? withText : all;
  const current = messages.find((m) => m.ModifiedDateTime === latest(messages.map((x) => x.ModifiedDateTime))) ?? messages[0];

  const active = raw.EventState === 1 && !hasEnded(raw, now);
  const header = current?.Header?.trim() || undefined;
  const description = current?.Description?.trim() || undefined;

  return {
    eventId: raw.OperativeEventId,
    eventType: raw.EventType?.Description,
    header,
    description,
    hasPublicText: Boolean(header || description),
    active,
    eventState: raw.EventState,
    startTime: raw.StartDateTime,
    endTime: raw.EndDateTime,
    expectedEndTime: latest(impact.map((i) => i.EndDateTime)),
    lastUpdated: raw.ModifiedDateTime,
    messageLastUpdated: current?.ModifiedDateTime,
    counties: raw.CountyNo ?? [],
    affectedLocations: signatures(
      (active ? currentImpacts(impact, now) : impact).flatMap((i) =>
        (i.SelectedSection ?? []).flatMap((section) =>
          (section.SectionLocation ?? []).filter((l) => l.Affected).map((l) => l.Signature)
        )
      )
    ),
    fromLocations: signatures(sections.map((section) => section.FromLocation?.Signature)),
    toLocations: signatures(sections.map((section) => section.ToLocation?.Signature)),
  };
}

export async function getTrainMessagesTool(input: GetTrainMessagesInput) {
  const county = input.county !== undefined ? resolveCounty(input.county) : undefined;

  // TrainMessage was retired; railway disruptions and track work are published as OperativeEvent.
  const raw = await queryTrafikinfo<RawOperativeEvent>({
    namespace: 'ols.open',
    objectType: 'OperativeEvent',
    schemaVersion: '1.0',
    filter: and(
      county !== undefined ? eq('CountyNo', county) : undefined,
      input.activeOnly ? eq('EventState', 1) : undefined
    ),
    orderBy: 'ModifiedDateTime desc',
    limit: input.activeOnly ? input.limit + ACTIVE_ONLY_MARGIN : input.limit,
  });
  const now = new Date();
  const fetchedAt = now.toISOString();

  const names = await stationNameMap();
  // Re-check client-side: the API keeps some events in state 1 long after they ended.
  const messages = raw
    .map((m) => toTrainMessage(m, names, now.getTime()))
    .filter((m) => !input.activeOnly || m.active)
    .slice(0, input.limit);

  return {
    fetchedAt,
    county,
    count: messages.length,
    messages,
  };
}
