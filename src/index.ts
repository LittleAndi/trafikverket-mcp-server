#!/usr/bin/env node

/**
 * Trafikverket MCP Server
 * Exposes Trafikverket (Swedish Transport Administration) open traffic data as MCP tools:
 * train departures/arrivals, disruptions and replacement traffic, road incidents and road weather.
 */

import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import {
  searchStationsSchema,
  searchStationsTool,
  getTrainAnnouncementsSchema,
  getTrainAnnouncementsTool,
  getTrainMessagesSchema,
  getTrainMessagesTool,
  getRoadSituationsSchema,
  getRoadSituationsTool,
  getRoadWeatherSchema,
  getRoadWeatherTool,
  getTrainPositionsSchema,
  getTrainPositionsTool,
  getReplacementTrafficSchema,
  getReplacementTrafficTool,
  getRailwayEventsSchema,
  getRailwayEventsTool,
} from './tools/index.js';

const COVERAGE_NOTE = 'Coverage: Sweden only (Trafikverket data).';

const ERROR_NOTE =
  'Returns an error result (isError: true) if TRAFIKVERKET_API_KEY is missing/invalid or the Trafikverket API is unreachable.';

const FRESHNESS_NOTE =
  'fetchedAt is when this server got the response from Trafikverket; the result does not refresh afterwards, ' +
  'so call the tool again if fetchedAt is old.';

const LAST_UPDATED_NOTE =
  'lastUpdated is when Trafikverket last changed the record: an old value does not necessarily mean stale ' +
  'data, and it does not confirm that the data is still current.';

const READONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version?: string;
    };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const server = new McpServer({
  name: 'trafikverket-mcp-server',
  version: readVersion(),
});

/** Wraps a tool handler so any thrown error (e.g. TrafikverketClientError) surfaces as `Error: <message>` in an isError result. */
function withErrorHandling<Input, Output>(handler: (input: Input) => Promise<Output>) {
  return async (input: Input) => {
    try {
      const result = await handler(input);
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        content: [{ type: 'text' as const, text: `Error: ${message}` }],
        isError: true,
      };
    }
  };
}

server.registerTool(
  'search_stations',
  {
    description:
      `Find Swedish train stations by name or location signature. Returns each station's display name, ` +
      `location signature (the short code used by the other train tools, e.g. "Cst" for Stockholm Central), ` +
      `county codes and coordinates; pass latitude/longitude to also get the distance to each match. ` +
      `Use this to look up the exact station before calling get_train_announcements when a name is ambiguous. ` +
      `${ERROR_NOTE} ${COVERAGE_NOTE}`,
    inputSchema: searchStationsSchema,
    annotations: {
      title: 'Search Train Stations',
      ...READONLY_ANNOTATIONS,
    },
  },
  withErrorHandling(searchStationsTool)
);

server.registerTool(
  'get_train_announcements',
  {
    description:
      `Get live train departures or arrivals at a Swedish station: train number, operator, product (e.g. ` +
      `"Pendeltåg"), origin/destination, platform (track), advertised vs. estimated/actual time, delay in ` +
      `minutes, cancellation and deviation notes. Accepts a station name (e.g. "Göteborg C", "Stockholm") or ` +
      `a location signature; an ambiguous name returns an error listing the candidates. Covers trains advertised ` +
      `from minutesBack before now to hoursAhead after now (returned as window), plus trains advertised up to ` +
      `24 hours earlier that have not left yet and are expected at or after the window start (even after its ` +
      `end), or that left within the window. Results are ordered by the best known time (actual, then ` +
      `estimated, then advertised), and limit applies to the merged list, which can then end early. Use get_train_messages for broader disruption ` +
      `notices (track work, faults) instead of per-train data. Times are ISO 8601, delays in minutes ` +
      `(positive = late). delayBasis says what delayMinutes is based on: "actual", "estimated" or ` +
      `"preliminary" (a preliminary estimate); "none" comes with delayMinutes null and means the delay is ` +
      `unknown, not that the train is on time. ${FRESHNESS_NOTE} ${LAST_UPDATED_NOTE} ` +
      `${ERROR_NOTE} ${COVERAGE_NOTE}`,
    inputSchema: getTrainAnnouncementsSchema,
    annotations: {
      title: 'Get Train Departures/Arrivals',
      ...READONLY_ANNOTATIONS,
    },
  },
  withErrorHandling(getTrainAnnouncementsTool)
);

server.registerTool(
  'get_train_messages',
  {
    description:
      `Get current railway traffic messages from Trafikverket: track work, technical faults and other ` +
      `disruptions, with event type, header, description, start/expected end time, and the affected ` +
      `stations/sections. Optionally filter by county. Use this for "is there a disruption on the railway" ` +
      `questions; use get_train_announcements for per-train timetable and delay data. ` +
      `messageLastUpdated is when the public message shown (header and description) last changed; it can be ` +
      `older than the event's lastUpdated. active is this server's reading of eventState (Trafikverket's raw state, ` +
      `1 = ongoing) together with the end times. For an active event, affectedLocations leaves out stations that ` +
      `only belong to impacts that have ended; if all have ended it lists the stations of those that ended last. ` +
      `Some events have no public text: hasPublicText is then false and header and description are missing, ` +
      `but the event is still returned with its type, times and locations, and counts towards limit. ` +
      `${FRESHNESS_NOTE} ${LAST_UPDATED_NOTE} ${ERROR_NOTE} ${COVERAGE_NOTE}`,
    inputSchema: getTrainMessagesSchema,
    annotations: {
      title: 'Get Railway Traffic Messages',
      ...READONLY_ANNOTATIONS,
    },
  },
  withErrorHandling(getTrainMessagesTool)
);

server.registerTool(
  'get_railway_events',
  {
    description:
      `Get railway events from Trafikverket: faults, failures and disruptions in the railway as registered ` +
      `in Trafikverket's event system (Basun), including ones that never became a public traffic message. ` +
      `Each event has an id, status (Swedish: "Ingen" = only cause-coded, "MöjligOperativHändelse", ` +
      `"BedömdEjOperativHändelse", "OperativHändelse"), reason code, start/end time, the affected sections ` +
      `(from/via/to and intermediate stations) and, when it has one, the id of the related operative event ` +
      `(the eventId returned by get_train_messages). Filter by station (name or signature), status or ` +
      `operative event id. Use get_train_messages for the public disruption text instead. ` +
      `${FRESHNESS_NOTE} ${LAST_UPDATED_NOTE} ` +
      `${ERROR_NOTE} ${COVERAGE_NOTE}`,
    inputSchema: getRailwayEventsSchema,
    annotations: {
      title: 'Get Railway Events',
      ...READONLY_ANNOTATIONS,
    },
  },
  withErrorHandling(getRailwayEventsTool)
);

server.registerTool(
  'get_train_positions',
  {
    description:
      `Get live GPS positions of Swedish trains: coordinates, speed (km/h), direction of travel (degrees) and ` +
      `when the position was reported. Locate one train by its train number, list trains within a radius of ` +
      `a point (latitude, longitude, radiusKm), or both. Only positions reported within the last ` +
      `maxAgeMinutes are returned. Use get_train_announcements for timetable and delay data at a station. ` +
      `${FRESHNESS_NOTE} ageMinutes is each position's age at fetchedAt. ` +
      `${ERROR_NOTE} ${COVERAGE_NOTE}`,
    inputSchema: getTrainPositionsSchema,
    annotations: {
      title: 'Get Train Positions',
      ...READONLY_ANNOTATIONS,
    },
  },
  withErrorHandling(getTrainPositionsTool)
);

server.registerTool(
  'get_replacement_traffic',
  {
    description:
      `Get replacement traffic (ersättningstrafik) for Swedish trains: the buses, coaches or taxis that run ` +
      `instead of cancelled trains, with the replaced train numbers, vehicle type, status (planned, ordered, ` +
      `confirmed, running, finished, canceled), toilet (only when reported as available), and every stop with stop description ` +
      `(where to board), planned/expected/actual times, delay in minutes and traveller notes. delayBasis says ` +
      `what delayMinutes is based on: "actual" or "estimated"; "none" comes with delayMinutes null and means the ` +
      `delay is unknown, not that the trip is on time (an estimate that only repeats the planned time counts as ` +
      `unknown). The delay is for the departure, or for the arrival at the last stop and at stops without a planned ` +
      `departure. Until the vehicle has left, a known or expected late arrival counts as its departure time, so ` +
      `"actual" without actualDeparture does not mean that it has left. Consecutive source rows for the same place are merged into one stop. wheelchairAccessible is left out and connectsTo is empty when the operator does not report ` +
      `them, which is usual: that means unknown, not inaccessible or without connections. toilet is left out unless ` +
      `the operator reports one (the live source has so far sent false on every trip, so false is not reported): a missing toilet means unknown, not that there is none, and status running can be out of date. Filter by station ` +
      `(name or signature; the stop there is returned as atStation). Stops off the railway have no signature; they get ` +
      `nearestStation (the closest advertised station within 5 km, in a straight line, not necessarily the one the bus ` +
      `replaces), and the station filter also matches it. Filter also by replaced train number, and/or by the ` +
      `replaced train's departure date; otherwise trips from minutesBack before now to hoursAhead after now. ` +
      `Operators report this voluntarily, so not every replacement is listed: use get_train_announcements to ` +
      `see which trains are cancelled and get_train_messages for the disruption behind them. ` +
      `${FRESHNESS_NOTE} ${LAST_UPDATED_NOTE} ` +
      `${ERROR_NOTE} ${COVERAGE_NOTE}`,
    inputSchema: getReplacementTrafficSchema,
    annotations: {
      title: 'Get Replacement Traffic',
      ...READONLY_ANNOTATIONS,
    },
  },
  withErrorHandling(getReplacementTrafficTool)
);

server.registerTool(
  'get_road_situations',
  {
    description:
      `Get current road incidents and disruptions on the Swedish state road network: accidents, road works, ` +
      `obstacles, restrictions and traffic messages, each with severity (code 1-5, higher is more severe), road ` +
      `number, location, start/end time and coordinates. Filter by county and/or by a point plus radius ` +
      `(latitude, longitude, radiusKm); results are ordered by severity, then distance, before limit is applied. ` +
      `distanceKm is to the nearest part of the point or road stretch; entries without a known location (such as ` +
      `detour notes) have none and belong to a situation that has another entry in range. Message types are ` +
      `Swedish, e.g. "Olycka" (accident) and "Vägarbete" (road work). Use get_road_weather for measured road ` +
      `conditions instead. ${FRESHNESS_NOTE} ${LAST_UPDATED_NOTE} ${ERROR_NOTE} ${COVERAGE_NOTE}`,
    inputSchema: getRoadSituationsSchema,
    annotations: {
      title: 'Get Road Incidents',
      ...READONLY_ANNOTATIONS,
    },
  },
  withErrorHandling(getRoadSituationsTool)
);

server.registerTool(
  'get_road_weather',
  {
    description:
      `Get measured road weather from Trafikverket's roadside stations nearest to a point: air temperature ` +
      `(°C), humidity (%), dew point (°C), visibility (m), wind speed (m/s) and direction (degrees), road ` +
      `surface temperature (°C), grip, ice/snow/water on the road, and precipitation and wind over the last 10 ` +
      `minutes. These are actual observations, not a forecast; use a forecast source such as SMHI for future ` +
      `weather. Samples can be up to 2 hours old, so check each station's ageMinutes (its age at fetchedAt). ` +
      `${FRESHNESS_NOTE} ${ERROR_NOTE} ${COVERAGE_NOTE}`,
    inputSchema: getRoadWeatherSchema,
    annotations: {
      title: 'Get Road Weather Observations',
      ...READONLY_ANNOTATIONS,
    },
  },
  withErrorHandling(getRoadWeatherTool)
);

// Start the server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('Trafikverket MCP server running on stdio');
}

main().catch(console.error);
