import { z } from 'zod';
import { resolveStation, stationNameMap } from '../stations.js';
import { and, eq, exists, gte, lt, lte, or, queryTrafikinfo } from '../trafikverket-client.js';
import type { DelayBasis, RawLocationRef, RawTrainAnnouncement, TrainAnnouncement } from '../types.js';

export const getTrainAnnouncementsSchema = z.object({
  station: z
    .string()
    .min(1)
    .describe('Station name (e.g. "Göteborg C", "Stockholm") or location signature (e.g. "G", "Cst")'),
  direction: z
    .enum(['departures', 'arrivals'])
    .default('departures')
    .describe('"departures" (default) or "arrivals" at the station'),
  minutesBack: z
    .number()
    .int()
    .min(0)
    .max(120)
    .default(15)
    .describe(
      'How many minutes back from now to include by advertised time (0-120). Trains advertised up to 24 hours earlier are ' +
        'still included while they have not left and their estimated time is not more than this many minutes ago ' +
        '(delayed trains), and when they left or arrived within this many minutes'
    ),
  hoursAhead: z
    .number()
    .min(0.25)
    .max(12)
    .default(2)
    .describe('How many hours ahead of now to include (0.25-12)'),
  limit: z.number().int().min(1).max(100).default(25).describe('Maximum number of trains to return (1-100)'),
});

export type GetTrainAnnouncementsInput = z.infer<typeof getTrainAnnouncementsSchema>;

const ACTIVITY = { departures: 'Avgang', arrivals: 'Ankomst' } as const;

/**
 * How far before the window a train's advertised time may lie and still be included because its estimated or
 * actual time is in the window. Bounds the query; trains were seen running 4 hours late (2026-12-09).
 */
const DELAYED_LOOKBACK_HOURS = 24;

function descriptions(items: Array<{ Description?: string; Code?: string }> | undefined): string[] {
  return (items ?? []).map((i) => i.Description ?? i.Code).filter((d): d is string => Boolean(d));
}

function locationNames(items: RawLocationRef[] | undefined, names: Map<string, string>): string[] {
  return [...(items ?? [])]
    .sort((a, b) => (a.Priority ?? 0) - (b.Priority ?? 0) || (a.Order ?? 0) - (b.Order ?? 0))
    .map((l) => l.LocationName)
    .filter((n): n is string => Boolean(n))
    .map((signature) => names.get(signature) ?? signature);
}

/**
 * Minutes between the advertised time and the best known actual/estimated time (positive = late), with the
 * kind of time it was computed from.
 */
function delay(raw: RawTrainAnnouncement): Pick<TrainAnnouncement, 'delayMinutes' | 'delayBasis'> {
  const advertised = raw.AdvertisedTimeAtLocation ? Date.parse(raw.AdvertisedTimeAtLocation) : NaN;
  const actualOrEstimated = raw.TimeAtLocation ?? raw.EstimatedTimeAtLocation;
  const actual = actualOrEstimated ? Date.parse(actualOrEstimated) : NaN;
  if (Number.isNaN(advertised) || Number.isNaN(actual)) return { delayMinutes: null, delayBasis: 'none' };
  const delayBasis: DelayBasis = raw.TimeAtLocation
    ? 'actual'
    : raw.EstimatedTimeIsPreliminary
      ? 'preliminary'
      : 'estimated';
  return { delayMinutes: Math.round((actual - advertised) / 60_000), delayBasis };
}

/** Best known time at the station: actual, then estimated, then advertised. */
function expectedTime(raw: RawTrainAnnouncement): number {
  const time = Date.parse(raw.TimeAtLocation ?? raw.EstimatedTimeAtLocation ?? raw.AdvertisedTimeAtLocation ?? '');
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/**
 * Drops duplicates (the two queries do not overlap, but a train is only listed once anyway), orders by the best
 * known time so a delayed train sits where it will actually come, and keeps the first `limit`. Rows expected after
 * `cutoff` are dropped, because trains not fetched could come before them.
 */
function mergeByExpectedTime(
  items: RawTrainAnnouncement[],
  limit: number,
  cutoff = Number.POSITIVE_INFINITY
): RawTrainAnnouncement[] {
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const key =
      item.ActivityId ??
      (item.AdvertisedTrainIdent && item.AdvertisedTimeAtLocation
        ? `${item.AdvertisedTrainIdent}|${item.AdvertisedTimeAtLocation}`
        : undefined);
    if (key === undefined) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return unique
    .map((item, index) => ({ item, index, time: expectedTime(item) }))
    .filter(({ time }) => !(time > cutoff))
    .sort((a, b) => a.time - b.time || a.index - b.index)
    .map(({ item }) => item)
    .slice(0, limit);
}

export function toTrainAnnouncement(raw: RawTrainAnnouncement, names: Map<string, string>): TrainAnnouncement {
  return {
    train: raw.AdvertisedTrainIdent,
    direction: raw.ActivityType === 'Avgang' ? 'departure' : raw.ActivityType === 'Ankomst' ? 'arrival' : undefined,
    operator: raw.Operator,
    product: descriptions(raw.ProductInformation)[0],
    trafficType: descriptions(raw.TypeOfTraffic)[0],
    from: locationNames(raw.FromLocation, names),
    to: locationNames(raw.ToLocation, names),
    track: raw.TrackAtLocation,
    advertisedTime: raw.AdvertisedTimeAtLocation,
    estimatedTime: raw.EstimatedTimeAtLocation,
    estimatedTimeIsPreliminary: raw.EstimatedTimeIsPreliminary,
    actualTime: raw.TimeAtLocation,
    ...delay(raw),
    canceled: raw.Canceled === true,
    deviations: descriptions(raw.Deviation),
    otherInformation: descriptions(raw.OtherInformation),
    lastUpdated: raw.ModifiedTime,
  };
}

export async function getTrainAnnouncementsTool(input: GetTrainAnnouncementsInput) {
  const station = await resolveStation(input.station);

  const now = Date.now();
  const from = new Date(now - input.minutesBack * 60_000);
  const to = new Date(now + input.hoursAhead * 3_600_000);
  const lookback = new Date(from.getTime() - DELAYED_LOOKBACK_HOURS * 3_600_000);

  const stationFilter = [
    eq('LocationSignature', station.signature),
    eq('ActivityType', ACTIVITY[input.direction]),
    eq('Advertised', true),
  ];
  const query = (filter: string, orderBy = 'AdvertisedTimeAtLocation') =>
    queryTrafikinfo<RawTrainAnnouncement>({
      namespace: 'Rail.TrafficInfo',
      objectType: 'TrainAnnouncement',
      schemaVersion: '2.0',
      filter,
      orderBy,
      limit: input.limit,
    });
  // Two queries, each with its own limit, so that many delayed trains cannot crowd out the window.
  const [inWindow, delayed] = await Promise.all([
    query(and(...stationFilter, gte('AdvertisedTimeAtLocation', from.toISOString()), lte('AdvertisedTimeAtLocation', to.toISOString()))),
    // Advertised before the window but delayed into it: not left yet, or left within the window.
    query(
      and(
        ...stationFilter,
        gte('AdvertisedTimeAtLocation', lookback.toISOString()),
        lt('AdvertisedTimeAtLocation', from.toISOString()),
        or(
          and(gte('EstimatedTimeAtLocation', from.toISOString()), exists('TimeAtLocation', false)),
          gte('TimeAtLocation', from.toISOString())
        )
      ),
      // Latest first, so that a full answer keeps the trains advertised just before the window.
      'AdvertisedTimeAtLocation desc'
    ),
  ]);
  const fetchedAt = new Date().toISOString();
  // A full window answer may have left out later trains; nothing expected after the last one fetched can be shown
  // without them.
  const lastFetched = inWindow.length >= input.limit ? inWindow.at(-1)?.AdvertisedTimeAtLocation : undefined;
  const raw = mergeByExpectedTime([...delayed, ...inWindow], input.limit, lastFetched ? Date.parse(lastFetched) : undefined);

  const names = await stationNameMap();

  return {
    fetchedAt,
    station: { name: station.name, signature: station.signature },
    direction: input.direction,
    window: { from: from.toISOString(), to: to.toISOString() },
    count: raw.length,
    announcements: raw.map((r) => toTrainAnnouncement(r, names)),
  };
}
