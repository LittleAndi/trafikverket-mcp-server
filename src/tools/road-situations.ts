import { z } from 'zod';
import { resolveCounty } from '../counties.js';
import {
  distanceKm,
  distanceToLineKm,
  parseWgs84Line,
  parseWgs84Point,
  round1,
  validateCoordinates,
  type LatLon,
} from '../geo.js';
import { TrafikverketClientError } from '../errors.js';
import { and, eq, intersects, or, queryTrafikinfo, within } from '../trafikverket-client.js';
import type { RawDeviation, RawSituation, RoadSituation } from '../types.js';

export const getRoadSituationsSchema = z.object({
  county: z
    .union([z.string(), z.number()])
    .optional()
    .describe('Optional county filter: Swedish county name (e.g. "Stockholm", "Västra Götaland") or code (e.g. 14)'),
  latitude: z
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe('Optional latitude of a point to search around (use together with longitude)'),
  longitude: z
    .number()
    .min(-180)
    .max(180)
    .optional()
    .describe('Optional longitude of a point to search around (use together with latitude)'),
  radiusKm: z
    .number()
    .min(0.5)
    .max(200)
    .default(25)
    .describe('Search radius in kilometres around latitude/longitude (0.5-200, default 25), checked for each returned entry'),
  messageType: z
    .string()
    .optional()
    .describe('Optional message type filter, in Swedish as used by Trafikverket, e.g. "Olycka" (accident) or "Vägarbete" (road work)'),
  limit: z.number().int().min(1).max(100).default(25).describe('Maximum number of situations to return (1-100)'),
});

export type GetRoadSituationsInput = z.infer<typeof getRoadSituationsSchema>;

function isInForce(deviation: { endTime?: string; validUntilFurtherNotice?: boolean }, now: number): boolean {
  return (
    deviation.validUntilFurtherNotice === true || !deviation.endTime || Date.parse(deviation.endTime) > now
  );
}

/** Distance from origin to the nearest part of the deviation's point or line; undefined when it has no usable geometry. */
function deviationDistanceKm(deviation: RawDeviation, origin: LatLon): number | undefined {
  const point = parseWgs84Point(deviation.Geometry?.Point?.WGS84);
  const line = parseWgs84Line(deviation.Geometry?.Line?.WGS84);
  if (!point && !line) return undefined;
  return Math.min(
    point ? distanceKm(origin, point) : Infinity,
    line ? distanceToLineKm(origin, line) : Infinity
  );
}

/**
 * The query selects a whole situation when any of its deviations is near, and INTERSECTS can match lines slightly
 * outside a large circle, so each deviation's own distance is checked.
 * Deviations without geometry (detour notes in live data) follow the situation: kept when a sibling still in force
 * is in range. Geometry in an unknown format is kept too, since the API may have matched on it.
 */
function deviationsInRange(deviations: RawDeviation[], origin: LatLon, radiusKm: number, now: number) {
  const measured = deviations.map((deviation) => ({ deviation, distance: deviationDistanceKm(deviation, origin) }));
  const anyInRange = measured.some(
    ({ deviation: d, distance }) =>
      distance !== undefined &&
      distance <= radiusKm &&
      isInForce({ endTime: d.EndTime, validUntilFurtherNotice: d.ValidUntilFurtherNotice }, now)
  );
  return measured.filter(({ deviation: { Geometry }, distance }) => {
    if (distance !== undefined) return distance <= radiusKm;
    return anyInRange || Boolean(Geometry?.Point?.WGS84 || Geometry?.Line?.WGS84);
  });
}

export function toRoadSituation(
  deviation: RawDeviation,
  situationId: string | undefined,
  distance?: number
): RoadSituation {
  return {
    id: deviation.Id,
    situationId,
    header: deviation.Header,
    message: deviation.Message,
    messageType: deviation.MessageType,
    messageCode: deviation.MessageCode,
    severity: deviation.SeverityText,
    severityCode: deviation.SeverityCode,
    roadNumber: deviation.RoadNumber,
    roadName: deviation.RoadName,
    locationDescriptor: deviation.LocationDescriptor,
    positionalDescription: deviation.PositionalDescription,
    trafficRestriction: deviation.TrafficRestrictionType,
    temporaryLimit: deviation.TemporaryLimit,
    lanesRestricted: deviation.NumberOfLanesRestricted,
    affectedDirection: deviation.AffectedDirection,
    startTime: deviation.StartTime,
    endTime: deviation.EndTime,
    validUntilFurtherNotice: deviation.ValidUntilFurtherNotice,
    counties: deviation.CountyNo ?? [],
    point: parseWgs84Point(deviation.Geometry?.Point?.WGS84),
    lineWgs84: deviation.Geometry?.Line?.WGS84,
    distanceKm: distance === undefined ? undefined : round1(distance),
    webLink: deviation.WebLink,
    lastUpdated: deviation.VersionTime,
  };
}

export async function getRoadSituationsTool(input: GetRoadSituationsInput) {
  const hasLat = input.latitude !== undefined;
  const hasLon = input.longitude !== undefined;
  if (hasLat !== hasLon) {
    throw new TrafikverketClientError('Provide both latitude and longitude, or neither');
  }

  const county = input.county !== undefined ? resolveCounty(input.county) : undefined;
  const origin = hasLat && hasLon ? { latitude: input.latitude as number, longitude: input.longitude as number } : undefined;
  if (origin) validateCoordinates(origin.latitude, origin.longitude);

  const radiusMeters = input.radiusKm * 1000;

  const raw = await queryTrafikinfo<RawSituation>({
    namespace: 'Road.TrafficInfo',
    objectType: 'Situation',
    schemaVersion: '1.6',
    filter: and(
      county !== undefined ? eq('Deviation.CountyNo', county) : undefined,
      input.messageType ? eq('Deviation.MessageType', input.messageType) : undefined,
      origin
        ? or(
            within('Deviation.Geometry.Point.WGS84', origin.longitude, origin.latitude, radiusMeters),
            // WITHIN would miss stretches that only cross the circle, and NEAR cannot be combined with other operators.
            intersects('Deviation.Geometry.Line.WGS84', origin.longitude, origin.latitude, radiusMeters)
          )
        : undefined
    ),
    // No server-side limit: it counts whole situations in arbitrary order, so severe deviations could be cut
    // before the filtering and sorting below.
  });
  const fetchedAt = new Date().toISOString();

  const now = Date.now();
  const situations = raw
    .flatMap((situation) => {
      const deviations = situation.Deviation ?? [];
      const inRange: Array<{ deviation: RawDeviation; distance?: number }> = origin
        ? deviationsInRange(deviations, origin, input.radiusKm, now)
        : deviations.map((deviation) => ({ deviation }));
      return inRange.map(({ deviation, distance }) => toRoadSituation(deviation, situation.Id, distance));
    })
    // A situation can carry several deviations; keep only those matching the requested filters and still in force.
    .filter((s) => county === undefined || s.counties.includes(county))
    .filter((s) => !input.messageType || s.messageType === input.messageType)
    .filter((s) => isInForce(s, now))
    .sort(
      (a, b) =>
        (b.severityCode ?? 0) - (a.severityCode ?? 0) ||
        (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) ||
        Date.parse(b.startTime ?? '') - Date.parse(a.startTime ?? '') ||
        0
    )
    .slice(0, input.limit);

  return {
    fetchedAt,
    county,
    center: origin,
    radiusKm: origin ? input.radiusKm : undefined,
    count: situations.length,
    situations,
  };
}
