# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An MCP (Model Context Protocol) server exposing Trafikverket (Swedish Transport Administration) open traffic data as tools, built on the Trafikinfo API (`https://api.trafikinfo.trafikverket.se/v2/data.json`). It covers train departures/arrivals, live train positions, railway messages, replacement traffic, road incidents and measured road weather. A free API key is required and is read from the `TRAFIKVERKET_API_KEY` environment variable on every request.

## Commands

```
npm install
npm run typecheck      # tsc --noEmit
npm test                # vitest run (all tests, single run)
npm run test:watch      # vitest (watch mode)
npm run test:coverage   # vitest run --coverage
npm run build            # tsc -> dist/
npm start                 # node dist/index.js
```

Run a single test file: `npx vitest run src/__tests__/tools.test.ts` Run tests matching a name: `npx vitest run -t "getRoadWeatherTool"`

CI (`.github/workflows/ci.yml`) runs on Node 20.x/22.x/24.x: `npm ci`, `npm run typecheck`, `npm test`, `npm run build`. Match this locally before pushing.

## Architecture

**Request flow:** `src/index.ts` (MCP server, stdio transport) -> tool module in `src/tools/*.ts` (zod schema + handler) -> `src/trafikverket-client.ts` (builds the XML query, POSTs it, unwraps the JSON result) -> helpers (`stations.ts`, `counties.ts`, `geo.ts`).

**The Trafikinfo API** is not REST-like: every call is a `POST` of an XML `<REQUEST>` containing `<LOGIN authenticationkey=.../>` and one `<QUERY namespace=... objecttype=... schemaversion=...>` with an optional `<FILTER>` (EQ, GT, GTE, LT, LTE, WITHIN, INTERSECTS, AND, OR), `<INCLUDE>` field list, `orderby` and `limit`. The `.json` URL suffix makes the response JSON: `{ RESPONSE: { RESULT: [ { <ObjectType>: [...] } ] } }`, or `{ ERROR: { SOURCE, MESSAGE } }` inside `RESULT[0]` on failure. Fields without a value are omitted, so every raw field is optional (see `src/types.ts`). Each object type lives in a namespace and has its own schema versions, kept as constants next to the query that uses it. Newer object types (`Situation`, `OperativeEvent`) return "ObjectType ... does not exists" without the `namespace` attribute, so always send it. The live catalogue of object types, namespaces and versions is at `https://data.trafikverket.se/apb/prod/schema?endpoint=` (what the portal's data-model page renders), and each XSD can be downloaded (zipped) from `https://data.trafikverket.se/apb/prod/schema/<namespace>.<ObjectType>/<version>/`. Object types and versions are retired without notice (`TrainMessage` and `Situation` 1.5 are gone), so check there first when a query starts failing:

| Tool | Namespace | Object type | Schema version |
|------|-----------|-------------|----------------|
| `search_stations`, station resolution | rail.infrastructure | TrainStation | 1.5 |
| `get_train_announcements` | Rail.TrafficInfo | TrainAnnouncement | 2.0 |
| `get_train_messages` | ols.open | OperativeEvent | 1.0 |
| `get_railway_events` | ols.open | RailwayEvent | 1.0 |
| `get_train_positions` | järnväg.trafikinfo | TrainPosition | 1.1 |
| `get_replacement_traffic` | JBS | ReplacementTraffic | 1.0 |
| `get_road_situations` | Road.TrafficInfo | Situation | 1.6 |
| `get_road_weather` | Road.WeatherInfo | WeatherObservation | 2.1 |

`WeatherObservation` keeps 7 days of history, so its query must filter on `Sample`; without a time window a large radius hits the API's maximum response size (it returns an `ERROR`, which the client throws).

**Adding a new tool** touches these places:

1. `src/types.ts` - raw API types (all fields optional) and processed output types.
2. `src/tools/<name>.ts` - zod input schema (`z.object` with `.describe()` on each field) + async handler that builds the filter with the helpers from `trafikverket-client.ts`, calls `queryTrafikinfo<Raw>()` and shapes the result. Exports the schema, the handler, and the inferred input type.
3. `src/tools/index.ts` - re-export the new schema/handler/type.
4. `src/index.ts` - call `server.registerTool(name, { description, inputSchema, annotations: { title, ...READONLY_ANNOTATIONS } }, withErrorHandling(handler))`, passing the zod schema straight through as `inputSchema`.

Each tool module is a thin adapter: the SDK validates `inputSchema` automatically before the handler runs, and all HTTP and query-building logic lives in `trafikverket-client.ts`.

**Station resolution (`src/stations.ts`):** the full list of public train stations (TrainStation, `Advertised=true`) is fetched once per process and cached in memory (failures are not cached). Train announcements are filtered by `LocationSignature`, so tools accept either a signature or a name and resolve it with `resolveStation`: exact signature, exact name, then prefix/substring matches; a bare city name prefers "<city> C"; anything else ambiguous throws an error listing candidates. `stationNameMap` turns signatures in responses back into names and silently falls back to raw signatures if the station list cannot be loaded.

**Filtering strategy:** queries filter server-side where the API supports it (county, signature, time window, `WITHIN`/`INTERSECTS` radius), then the tools re-apply county/message-type/expiry filters client-side because a `Situation` can contain several deviations and only some may match. `get_road_situations` also re-checks `radiusKm` per deviation (nearest part of point or line; a deviation without geometry is kept when a sibling is in range) and sends no `limit`, because the server counts whole situations in arbitrary order; a nationwide query is about 11 MB (2026-11-30, 3100 situations). `get_train_messages` also drops `OperativeEvent`s the API keeps in `EventState` 1 long after they ended (`hasEnded`): `TrafficImpact.ModifiedDateTime` and `ModifiedTime` are touched by the API after an impact ends, so they do not count as updates. `get_train_announcements` filters on the advertised time, but also takes trains advertised up to 24 hours before the window whose `EstimatedTimeAtLocation` or `TimeAtLocation` is in it (an `OR` of two `AND`s, verified against the live API on 2026-12-09), because at 01:20 that night five trains nationwide were more than 15 minutes late, not yet departed and advertised more than 15 minutes earlier (550 at Cst, 4 hours late). `PlannedEstimatedTimeAtLocation` is not used: in all `TrainAnnouncement` data the API kept that day (from 2026-12-04 on) it was never present and `PlannedEstimatedTimeAtLocationIsValid` was never true, also on delayed trains. Tools that return many fields do not use `<INCLUDE>` (a wrong field name there is a hard API error); only the large station list does.

**Error handling:** all client functions throw `TrafikverketClientError` (with optional `statusCode`) for a missing API key, network failure, non-OK responses and API-level errors. Error messages never contain the API key. Each tool handler in `src/index.ts` is wrapped by `withErrorHandling`, which returns `{ content: [...], isError: true }` instead of throwing across the MCP boundary - never let an exception escape a `registerTool` handler.

**Freshness:** every traffic tool returns `fetchedAt`, taken in the handler as soon as the main query returns (before any station name lookup); a new traffic tool must do the same. `search_stations` has none because it reads the cached station list. `lastUpdated` comes from a different field per object type: `ModifiedTime` (`TrainAnnouncement`, `ReplacementTraffic`), `ModifiedDateTime` (`OperativeEvent`, `RailwayEvent`; `messageLastUpdated` is the shown `PublicMessage.ModifiedDateTime`) and `Deviation.VersionTime` (`Situation`, with no fallback). The XSDs have no field descriptions. In the `operative-events.json` capture, `ModifiedTime` trails `ModifiedDateTime` by about 1 s, which suggests it is when the API stored the change. Live `OperativeEvent`s also have their `ModifiedTime` and `TrafficImpact.ModifiedDateTime` touched after an impact ends, so neither is a sign of an update. The stored-time reading, the meaning of `VersionTime`, and whether announcements and deviations fill these fields in are not verified against the live API. `ageMinutes` (road weather and train positions) is measured at `fetchedAt`. `delayBasis: 'none'` comes with `delayMinutes: null`, so an unknown delay stays in the JSON instead of looking on time.

**Units** (consistent across tools): temperature degrees Celsius, wind speed m/s, precipitation mm, humidity %, visibility metres, distances km, delays in minutes (positive = late). Times are ISO 8601 as returned by the API. Coordinates are WGS 84 (the API also offers SWEREF 99 TM, which this server does not use).

## Release process

Versioning and `CHANGELOG.md` are managed by [release-please](https://github.com/googleapis/release-please) (`.github/workflows/release-please.yml`), triggered on every push to `main`. It bumps `package.json`, updates `CHANGELOG.md`, and tags + creates a GitHub Release when its release PR is merged - no npm publish step. The server reports the version from `package.json` at runtime.

This depends on commit messages (or squash-merge PR titles) following [Conventional Commits](https://www.conventionalcommits.org/): `feat: ...` (minor bump), `fix: ...` (patch bump), `feat!: ...`/`BREAKING CHANGE:` footer (major bump), `chore:`/`docs:`/`refactor:`/`test:` (no bump, still changelogged). A plain, unprefixed commit message is treated as a chore.

## Testing conventions

Tests mock global `fetch` through `mockTrafikinfo()` in `src/__tests__/helpers.ts`, which answers each query from a fixture chosen by the `objecttype` in the request body and records the request bodies so tests can assert on the generated XML. Fixtures live in `src/__tests__/fixtures/`. Always call `resetStationCache()` in `beforeEach`/`afterEach` for tests that touch stations, and stub `TRAFIKVERKET_API_KEY` with `vi.stubEnv`.

`operative-events.json`, `replacement-traffic-live.json` and `train-announcements-live.json` (three Stockholm C arrivals, 2026-12-09 01:22 CET) are real captures from the live API. The other fixtures were written by hand from the XSD schemas. All query shapes have been verified against the live API: namespaces, the `WITHIN` syntax and geometry paths (`Deviation.Geometry.Point.WGS84`, `Deviation.Geometry.Line.WGS84`, `Measurepoint.Geometry.WGS84`), `orderby` with `desc`, ISO timestamps with `Z` in time-window filters, `WITHIN` on a `Line` matching only lines entirely inside the circle, `INTERSECTS` with `shape="center"` matching every line with a part inside it (plus, in a 200 km circle, some up to 2 km outside), `NEAR` being refused when combined with another geospatial operator (e.g. inside `OR`), and the `WeatherObservation` measured-value shape (`{ Origin, SensorNames, Value }`). Note that `OperativeEvent.Geometry.WGS84` is published as `POINT (lat lon)`, the reverse of every other object type, so do not feed it to `parseWgs84Point`. The `TrainPosition` query and `train-positions.json` fixture were written from the 1.1 XSD and have not yet been verified against the live API. Its `Position.WGS84` is a 3D WKT type (`POINT (x y z)`, optionally `POINT Z (...)`), which `parseWgs84Point` accepts; `parseTrainPoint` also checks the coordinate order against Sweden's bounds in case it follows the `OperativeEvent` order. The `RailwayEvent` query and `railway-events.json` fixture were written from the 1.0 XSD and are unverified: in particular the station filter on the nested `SelectedSection.*Location.Signature` paths and the `<EXISTS name="EndDateTime" value="false" />` part of the active-only filter.

The `replacement-traffic.json` fixture was written from the v1 XSD. `replacement-traffic-live.json` is a real capture from the live API: a finished trip and one captured just after its planned departure. The query is verified against the live API (2026-11-30): the namespace and version, every filter path (`Stops.Stop.PlannedDepartureTime`, `Stops.Stop.PlannedArrivalTime`, `Stops.Stop.PlaceSignature`, `ReplacesTrains.ReplacesTrain.AdvertisedTrainIdent`, `ReplacesTrains.ReplacesTrain.ScheduledDepartureDate`) and the lists as wrappers with an array (`{ Stop: [...] }`), also for one item. Of the 2479 trips the API stored that day (`ModifiedTime` from 2026-09-01 on, all from Nobina TRIP), none has `WheelChair`, `ConnectingStops`, `ExpectedDepartureTime`, `AdvertisedDestination` or `Description`, though all are valid query attributes, and `Toilet` is always `false` (again for all 2746 trips on 2026-12-09, and an `EQ Toilet true` query returns none), so it may be a default: the tool reports `toilet` only when it is `true` (#45). Estimates come as `ExpectedArrivalTime`. In a sample of 79 trips (693 stop rows) `PlannedArrivalTime` always equals `PlannedDepartureTime`, and a place can be listed as two consecutive rows (arrival, then departure), which `mergeConsecutiveStops` merges. `VehicleStopArrival`/`VehicleStopDeparture` are there on finished trips, but not on every stop. Two trips were watched during their run (2026-11-30, see #24): both turned `running` with `ExpectedArrivalTime` equal to the planned time on every stop, and then had no update and no `VehicleStop*` time while running. The one followed to the end (1983942) got its `VehicleStop*` times and real `ExpectedArrivalTime` values only when it turned `finished`, and had been up to about 9 minutes late; the other (1978537) was watched until 74 minutes after its planned departure, not to its end. That is two trips from one source, one seen finishing, and it does not hold for all: in a single snapshot the same day (08:17 CET), of 5 `running` trips two had estimates later than planned on every stop (1983980 by 16 minutes, 1983981 by 3), one of those (1983980) also had a `VehicleStopArrival` at its first stop, and two had no estimates at all. So some running trips get updates and some do not, and an estimate equal to the planned time is not evidence that the trip is on time: `delay()` gives it `delayBasis: 'none'`. Before the last stop only an arrival later than the planned departure affects the departure time and delay (`bestDeparture()`), since buses that arrive early wait. `running` is not reliable either: three trips were still `running` days or weeks after their planned times. The namespace (`JBS`) and schema version (`1.0`) come from the schema catalogue and are kept as constants in `src/tools/replacement-traffic.ts`. `listOf()` accepts the lists as a wrapper object (`{ Stop: [...] }` or a single `{ Stop: {...} }`) or a bare array, since other sources may differ.
