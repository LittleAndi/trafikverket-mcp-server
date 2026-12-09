import { z } from 'zod';
import { distanceKm, round1 } from '../geo.js';
import { getStations, resolveStation, stationNameMap } from '../stations.js';
import { and, eq, gte, lte, or, queryTrafikinfo } from '../trafikverket-client.js';
import type {
  DelayBasis,
  RawList,
  RawReplacementStop,
  RawReplacementTraffic,
  ReplacementStop,
  ReplacementTrip,
  Station,
} from '../types.js';

export const getReplacementTrafficSchema = z.object({
  station: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      'Only trips stopping at this station: name (e.g. "Lund C", "Malmö") or location signature (e.g. "Lu"). ' +
        'Also matches stops without a signature whose nearestStation is this station'
    ),
  trainNumber: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Only trips replacing this advertised train number, e.g. "1043"'),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD')
    .optional()
    .describe(
      'Departure date (YYYY-MM-DD) of the replaced train. When set, the whole day is searched and minutesBack/hoursAhead are ignored'
    ),
  minutesBack: z
    .number()
    .int()
    .min(0)
    .max(240)
    .default(30)
    .describe('Include trips still running or departing up to this many minutes before now (0-240, default 30)'),
  hoursAhead: z
    .number()
    .min(0.5)
    .max(48)
    .default(12)
    .describe('Include trips departing up to this many hours after now (0.5-48, default 12)'),
  limit: z.number().int().min(1).max(50).default(20).describe('Maximum number of trips to return (1-50)'),
});

export type GetReplacementTrafficInput = z.infer<typeof getReplacementTrafficSchema>;

/**
 * Namespace and schema version for ReplacementTraffic, from the live schema catalogue. The query is written from
 * the v1 XSD and all its filter paths are verified against the live API (check
 * https://data.trafikverket.se/apb/prod/schema?endpoint= if it starts failing).
 */
export const REPLACEMENT_TRAFFIC_NAMESPACE = 'JBS';
export const REPLACEMENT_TRAFFIC_SCHEMA_VERSION = '1.0';

/**
 * How far a stop without a signature may be from an advertised station for that station to be given as its
 * nearestStation. Live road stops (2026-11-30) were 0.3-3.8 km from the nearest station; stops in Norway were 6.5 km
 * or more from any station in the list.
 */
export const NEAREST_STATION_MAX_KM = 5;

const STOP = 'Stops.Stop';
const REPLACES = 'ReplacesTrains.ReplacesTrain';

/** Unwraps an XSD list element, which the JSON response may give as `{ Item: [...] }`, `{ Item: {...} }` or `[...]`. */
export function listOf<T>(value: RawList<string, T> | undefined, key: string): T[] {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  const inner = (value as Record<string, T[] | T | undefined>)[key];
  if (inner === undefined) return [];
  return Array.isArray(inner) ? inner : [inner];
}

const time = (value: string | undefined) => (value ? Date.parse(value) : NaN);

/** False when either time is unknown. */
const isLater = (a: string | undefined, b: string | undefined) => time(a) > time(b);

/** Last row first, so the value shown is the one for boarding. */
function lastWith(rows: RawReplacementStop[], test: (row: RawReplacementStop) => unknown): RawReplacementStop | undefined {
  return [...rows].reverse().find(test);
}

/** Same place: equal signatures or, when neither row has one, equal stop descriptions; never with different StopIds. */
function isSamePlace(a: RawReplacementStop, b: RawReplacementStop): boolean {
  if (a.StopId && b.StopId && a.StopId !== b.StopId) return false;
  if (a.PlaceSignature || b.PlaceSignature) {
    return a.PlaceSignature?.toLowerCase() === b.PlaceSignature?.toLowerCase();
  }
  const description = a.StopDescription?.trim();
  return Boolean(description) && description === b.StopDescription?.trim();
}

/** Merges the rows of one visit: arrival times come from the first row, departure times from the last. */
function mergeRows(rows: RawReplacementStop[], isLastVisit: boolean): RawReplacementStop {
  if (rows.length === 1) return rows[0];
  const arrival = rows.find((r) => r.PlannedArrivalTime || r.ExpectedArrivalTime || r.VehicleStopArrival);
  const departure = lastWith(rows, (r) => r.PlannedDepartureTime || r.ExpectedDepartureTime || r.VehicleStopDeparture);
  // Each row has one planned time in practice (arrival = departure), and the API then gives the departure row's
  // estimate as ExpectedArrivalTime. Nothing departs from the last stop, so there it must not hide the arrival delay.
  // An actual arrival on that row replaces its estimate. Neither means an early departure when before the planned one.
  const departureRowArrival = departure?.VehicleStopArrival ?? departure?.ExpectedArrivalTime;
  const departureEstimate =
    !isLastVisit &&
    departure && departure !== arrival && departure.PlannedArrivalTime === departure.PlannedDepartureTime &&
    isLater(departureRowArrival, departure.PlannedDepartureTime)
      ? departureRowArrival
      : undefined;
  const notes = [...new Set(rows.map((r) => r.TravellerNote?.trim()).filter(Boolean))];
  const disembarkingOnly = rows.map((r) => r.DisembarkingOnly);
  return {
    ...rows[0],
    AdvertisedDestination: lastWith(rows, (r) => r.AdvertisedDestination?.trim())?.AdvertisedDestination,
    StopDescription: lastWith(rows, (r) => r.StopDescription?.trim())?.StopDescription,
    StopPosition: lastWith(rows, (r) => r.StopPosition?.Location)?.StopPosition,
    PlannedArrivalTime: arrival?.PlannedArrivalTime,
    // Out of date once the vehicle is known to be at the stop, which the departure row can show.
    ExpectedArrivalTime:
      !isLastVisit && departure !== arrival && departure?.VehicleStopArrival ? undefined : arrival?.ExpectedArrivalTime,
    VehicleStopArrival: arrival?.VehicleStopArrival,
    PlannedDepartureTime: departure?.PlannedDepartureTime,
    ExpectedDepartureTime: departure?.ExpectedDepartureTime ?? departureEstimate,
    // Only the last row's: a departure on an earlier row does not mean the vehicle has left for the next stop.
    VehicleStopDeparture: rows.at(-1)?.VehicleStopDeparture,
    // Boarding is possible if any of the rows allows it.
    DisembarkingOnly: disembarkingOnly.includes(false) ? false : disembarkingOnly.every(Boolean) || undefined,
    TravellerNote: notes.join('\n') || undefined,
    ConnectingStops: rows.flatMap((r) => listOf(r.ConnectingStops, 'ConnectingStop')),
  };
}

/** The last stop, where the trip ends; a lone stop is where it departs from. */
const isLast = (index: number, length: number) => index > 0 && index === length - 1;

/** Merges consecutive rows for the same place: the source may list arrival and departure as separate rows. */
function mergeConsecutiveStops(stops: RawReplacementStop[]): RawReplacementStop[] {
  const visits: RawReplacementStop[][] = [];
  for (const stop of stops) {
    const visit = visits.at(-1);
    if (visit?.every((row) => isSamePlace(row, stop))) visit.push(stop);
    else visits.push([stop]);
  }
  return visits.map((rows, index) => mergeRows(rows, isLast(index, visits.length)));
}

function minutesBetween(planned: string | undefined, actual: string | undefined): number | undefined {
  const p = time(planned);
  const a = time(actual);
  return Number.isNaN(p) || Number.isNaN(a) ? undefined : Math.round((a - p) / 60_000);
}

type StopTimes = Pick<
  ReplacementStop,
  'plannedArrival' | 'expectedArrival' | 'actualArrival' | 'plannedDeparture' | 'expectedDeparture' | 'actualDeparture'
>;

/**
 * Best known departure time at a stop, falling back to the arrival when the stop has no departure times. The vehicle
 * cannot leave before it arrives, so a known or expected arrival after the planned or expected departure replaces it
 * (the live source sends no departure estimates). An earlier arrival says nothing about when the vehicle leaves.
 */
function bestDeparture(stop: StopTimes): { at?: string; basis: DelayBasis } {
  if (stop.actualDeparture) return { at: stop.actualDeparture, basis: 'actual' };
  const departure = stop.expectedDeparture ?? stop.plannedDeparture;
  const arrival = stop.actualArrival ?? stop.expectedArrival;
  const arrived: ReturnType<typeof bestDeparture> = {
    at: arrival ?? stop.plannedArrival,
    basis: stop.actualArrival ? 'actual' : 'estimated',
  };
  // After an early departure estimate, the arrival must still pass the planned departure to count as a delay.
  if (!departure) return arrived;
  if (time(arrival) >= time(departure)) {
    return isLater(stop.plannedDeparture, arrival) ? { at: stop.plannedDeparture, basis: 'estimated' } : arrived;
  }
  return { at: departure, basis: 'estimated' };
}

const stopTime = (stop: StopTimes) => bestDeparture(stop).at;

/** When the vehicle is at the stop, from the best known arrival to the best known departure (epoch ms, may be NaN). */
function visitPeriod(stop: ReplacementStop): { start: number; end: number } {
  const arrival = time(stop.actualArrival ?? stop.expectedArrival ?? stop.plannedArrival);
  const departure = time(stopTime(stop));
  if (Number.isNaN(arrival)) return { start: departure, end: departure };
  if (Number.isNaN(departure)) return { start: arrival, end: arrival };
  return { start: Math.min(arrival, departure), end: departure };
}

/**
 * Delay at departure, or at arrival for the last stop and stops without a planned departure, with the kind of time
 * it was computed from. An estimate equal to the planned time is not used: the live source repeats the timetable on
 * trips it has no estimate for, so it does not mean that the trip is on time.
 */
function delay(stop: StopTimes, last: boolean): Pick<ReplacementStop, 'delayMinutes' | 'delayBasis'> {
  const best = bestDeparture(stop);
  const departure: Array<[string | undefined, string | undefined, DelayBasis]> = last
    ? [
        [stop.plannedDeparture, stop.actualDeparture, 'actual'],
        [stop.plannedDeparture, stop.expectedDeparture, 'estimated'],
      ]
    : [[stop.plannedDeparture, best.at, best.basis]];
  const arrival: typeof departure = [
    [stop.plannedArrival, stop.actualArrival ?? stop.expectedArrival, stop.actualArrival ? 'actual' : 'estimated'],
  ];
  // Before the last stop, an early arrival is not an early departure.
  const useArrival = last || (!stop.plannedDeparture && !isLater(stop.plannedArrival, arrival[0][1]));
  // At the last stop the arrival comes first, but a known departure beats an estimated arrival.
  const candidates = !useArrival ? departure : stop.actualArrival ? [...arrival, ...departure] : [departure[0], ...arrival, ...departure];
  for (const [planned, known, delayBasis] of candidates) {
    const delayMinutes = minutesBetween(planned, known);
    if (delayMinutes === undefined) continue;
    if (delayBasis === 'estimated' && time(planned) === time(known)) continue;
    return { delayMinutes, delayBasis };
  }
  return { delayMinutes: null, delayBasis: 'none' };
}

/** The advertised station closest to a point, in a straight line, if it is within NEAREST_STATION_MAX_KM. */
export function nearestStation(
  latitude: number | undefined,
  longitude: number | undefined,
  stations: Station[]
): ReplacementStop['nearestStation'] {
  if (latitude === undefined || longitude === undefined) return undefined;
  let best: { station: Station; km: number } | undefined;
  for (const station of stations) {
    if (station.latitude === undefined || station.longitude === undefined) continue;
    const km = distanceKm({ latitude, longitude }, { latitude: station.latitude, longitude: station.longitude });
    if (km <= NEAREST_STATION_MAX_KM && (!best || km < best.km)) best = { station, km };
  }
  return best && { name: best.station.name, signature: best.station.signature, distanceKm: round1(best.km) };
}

export function toReplacementStop(
  raw: RawReplacementStop,
  names: Map<string, string>,
  last = false,
  stations: Station[] = []
): ReplacementStop {
  const location = raw.StopPosition?.Location;
  const resolve = (signature: string) => names.get(signature) ?? signature;
  const times: StopTimes = {
    plannedArrival: raw.PlannedArrivalTime,
    expectedArrival: raw.ExpectedArrivalTime,
    actualArrival: raw.VehicleStopArrival,
    plannedDeparture: raw.PlannedDepartureTime,
    expectedDeparture: raw.ExpectedDepartureTime,
    actualDeparture: raw.VehicleStopDeparture,
  };
  return {
    name: raw.PlaceSignature ? resolve(raw.PlaceSignature) : raw.StopDescription,
    signature: raw.PlaceSignature,
    stopDescription: raw.StopDescription,
    // Only for stops off the railway network: a stop with a signature is at that station.
    nearestStation: raw.PlaceSignature ? undefined : nearestStation(location?.Latitude, location?.Longitude, stations),
    destination: raw.AdvertisedDestination,
    latitude: location?.Latitude,
    longitude: location?.Longitude,
    ...times,
    ...delay(times, last),
    disembarkingOnly: raw.DisembarkingOnly,
    note: raw.TravellerNote?.trim() || undefined,
    connectsTo: [
      ...new Set(
        listOf(raw.ConnectingStops, 'ConnectingStop')
          .map((c) => c.PlaceSignature)
          .filter((s): s is string => Boolean(s))
          .map(resolve)
      ),
    ],
  };
}

export function toReplacementTrip(
  raw: RawReplacementTraffic,
  names: Map<string, string>,
  stationSignature?: string,
  stations: Station[] = []
): ReplacementTrip {
  const rows = listOf(raw.Stops, 'Stop')
    .map((stop, index) => ({ stop, order: stop.Sequence ?? index }))
    .sort((a, b) => a.order - b.order)
    .map(({ stop }) => stop);
  const stops = mergeConsecutiveStops(rows).map((stop, index, all) => toReplacementStop(stop, names, isLast(index, all.length), stations));
  const first = stops[0];
  const last = stops.at(-1);
  const departureTime = first && stopTime(first);
  const arrivalTime =
    stops.length > 1 && last ? (last.actualArrival ?? last.expectedArrival ?? last.plannedArrival ?? stopTime(last)) : undefined;

  return {
    id: raw.Id,
    source: raw.Source,
    description: raw.Description?.trim() || undefined,
    vehicleMode: raw.VehicleMode,
    vehicleIdentifier: raw.VehicleIdentifier,
    status: raw.Status,
    wheelchairAccessible: raw.WheelChair,
    // The live source has so far sent false on every trip, which may be a default, so only true is reported (#45).
    toilet: raw.Toilet === true ? true : undefined,
    replacesTrains: listOf(raw.ReplacesTrains, 'ReplacesTrain').map((t) => ({
      train: t.AdvertisedTrainIdent,
      departureDate: t.ScheduledDepartureDate,
      product: t.ProductInformation,
    })),
    from: first?.name,
    to: stops.length > 1 ? last?.name : undefined,
    departureTime,
    // A planned or expected arrival that the departure has already passed is out of date.
    arrivalTime: !last?.actualArrival && isLater(departureTime, arrivalTime) ? undefined : arrivalTime,
    atStation: stationSignature ? stopAt(stops, stationSignature) : undefined,
    stops,
    lastUpdated: raw.ModifiedTime,
  };
}

/**
 * The stop at a station: the one with its signature or, failing that, the closest stop that has it as nearestStation.
 * A trip can have both, e.g. a city bus stop near the station it also calls at.
 */
function stopAt(stops: ReplacementStop[], signature: string): ReplacementStop | undefined {
  const sig = signature.toLowerCase();
  const exact = stops.find((s) => s.signature?.toLowerCase() === sig);
  if (exact) return exact;
  return stops
    .filter((s) => s.nearestStation?.signature.toLowerCase() === sig)
    .sort((a, b) => (a.nearestStation?.distanceKm ?? 0) - (b.nearestStation?.distanceKm ?? 0))[0];
}

/** Matches trips with at least one stop whose planned departure or arrival satisfies `compare`. */
function anyStopTime(compare: typeof gte, value: string): string {
  return or(compare(`${STOP}.PlannedDepartureTime`, value), compare(`${STOP}.PlannedArrivalTime`, value));
}

export async function getReplacementTrafficTool(input: GetReplacementTrafficInput) {
  const station = input.station ? await resolveStation(input.station) : undefined;

  const now = Date.now();
  // Planned times can be well before the expected ones when a trip is delayed, so the server-side window gets
  // an extra hour of slack; the exact window is applied below on the best known times.
  const slackMs = 3_600_000;
  const from = new Date(now - input.minutesBack * 60_000);
  const to = new Date(now + input.hoursAhead * 3_600_000);

  const raw = await queryTrafikinfo<RawReplacementTraffic>({
    namespace: REPLACEMENT_TRAFFIC_NAMESPACE,
    objectType: 'ReplacementTraffic',
    schemaVersion: REPLACEMENT_TRAFFIC_SCHEMA_VERSION,
    filter: and(
      // No station filter here: stops without a signature can match it through nearestStation (filtered below).
      input.trainNumber ? eq(`${REPLACES}.AdvertisedTrainIdent`, input.trainNumber) : undefined,
      input.date ? eq(`${REPLACES}.ScheduledDepartureDate`, input.date) : undefined,
      input.date ? undefined : anyStopTime(gte, new Date(from.getTime() - slackMs).toISOString()),
      input.date ? undefined : anyStopTime(lte, new Date(to.getTime() + slackMs).toISOString())
    ),
  });
  const fetchedAt = new Date().toISOString();

  const names = await stationNameMap();
  // Only needed for nearestStation, so a failure leaves it out instead of failing the call. stationNameMap returns an
  // empty map only when the station list failed to load (failures are not cached), so it is not requested again.
  const stations = names.size > 0 ? await getStations().catch((): Station[] => []) : [];

  const trips = raw
    .filter((trip) => !trip.Deleted)
    .map((trip) => toReplacementTrip(trip, names, station?.signature, stations))
    .filter((trip) => {
      if (station && !trip.atStation) return false;
      if (input.trainNumber && !trip.replacesTrains.some((t) => t.train === input.trainNumber)) return false;
      if (input.date) {
        const date = input.date;
        return trip.replacesTrains.some((t) => t.departureDate?.startsWith(date));
      }
      // At a station: when the vehicle is there. Otherwise: the trip overlaps the window.
      const { start, end } = trip.atStation
        ? visitPeriod(trip.atStation)
        : { start: time(trip.departureTime), end: time(trip.arrivalTime ?? trip.departureTime) };
      if (Number.isNaN(start) || Number.isNaN(end)) return true;
      return end >= from.getTime() && start <= to.getTime();
    })
    .sort((a, b) => {
      const at = (t: ReplacementTrip) => time(t.atStation ? stopTime(t.atStation) : t.departureTime);
      return (at(a) || Infinity) - (at(b) || Infinity);
    });

  return {
    fetchedAt,
    station: station ? { name: station.name, signature: station.signature } : undefined,
    trainNumber: input.trainNumber,
    date: input.date,
    window: input.date ? undefined : { from: from.toISOString(), to: to.toISOString() },
    count: Math.min(trips.length, input.limit),
    totalMatches: trips.length,
    trips: trips.slice(0, input.limit),
  };
}

