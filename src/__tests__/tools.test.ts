import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { resetStationCache, stationNameMap } from '../stations.js';
import {
  getReplacementTrafficSchema,
  getReplacementTrafficTool,
  getRailwayEventsSchema,
  getRailwayEventsTool,
  getRoadSituationsSchema,
  getRoadSituationsTool,
  getRoadWeatherSchema,
  getRoadWeatherTool,
  getTrainAnnouncementsSchema,
  getTrainAnnouncementsTool,
  getTrainMessagesSchema,
  getTrainMessagesTool,
  getTrainPositionsSchema,
  getTrainPositionsTool,
  searchStationsSchema,
  searchStationsTool,
} from '../tools/index.js';
import { nearestStation, toReplacementTrip } from '../tools/replacement-traffic.js';
import type { RawReplacementStop, RawReplacementTraffic, RawStation, Station } from '../types.js';
import { mockTrafikinfo } from './helpers.js';
import stationsFixture from './fixtures/stations.json';
import announcementsFixture from './fixtures/train-announcements.json';
import announcementsLive from './fixtures/train-announcements-live.json';
import operativeEventsFixture from './fixtures/operative-events.json';
import situationsFixture from './fixtures/situations.json';
import weatherFixture from './fixtures/weather-observations.json';
import trainPositionsFixture from './fixtures/train-positions.json';
import replacementTrafficFixture from './fixtures/replacement-traffic.json';
import replacementTrafficLive from './fixtures/replacement-traffic-live.json';
import railwayEventsFixture from './fixtures/railway-events.json';

// Passes through to the real functions; the spy lets a test see when station names are looked up.
vi.mock('../stations.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stations.js')>();
  return { ...actual, stationNameMap: vi.fn(actual.stationNameMap) };
});

beforeEach(() => {
  vi.stubEnv('TRAFIKVERKET_API_KEY', 'test-key');
  resetStationCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  resetStationCache();
});

describe('searchStationsTool', () => {
  it('returns matches with optional distance', async () => {
    mockTrafikinfo({ TrainStation: stationsFixture });

    const result = await searchStationsTool(
      searchStationsSchema.parse({ query: 'Göteborg', latitude: 57.7089, longitude: 11.9735 })
    );

    expect(result.count).toBe(2);
    expect(result.stations[0]).toMatchObject({ name: 'Göteborg C', signature: 'G', distanceKm: 0 });
    expect(result.stations[1].distanceKm).toBeGreaterThan(3);
  });

  it('omits distance without coordinates and respects the limit', async () => {
    mockTrafikinfo({ TrainStation: stationsFixture });

    const result = await searchStationsTool(searchStationsSchema.parse({ query: 'Stockholm', limit: 2 }));

    expect(result.stations).toHaveLength(2);
    expect(result.stations[0].distanceKm).toBeUndefined();
  });
});

describe('getTrainAnnouncementsTool', () => {
  it('queries departures for the resolved station and shapes the output', async () => {
    const requests = mockTrafikinfo({ TrainStation: stationsFixture, TrainAnnouncement: announcementsFixture });

    const result = await getTrainAnnouncementsTool(
      getTrainAnnouncementsSchema.parse({ station: 'Stockholm', limit: 10 })
    );

    const request = requests.find((r) => r.includes('objecttype="TrainAnnouncement"')) as string;
    expect(request).toContain('namespace="Rail.TrafficInfo"');
    expect(request).toContain('schemaversion="2.0"');
    expect(request).toContain('<EQ name="LocationSignature" value="Cst" />');
    expect(request).toContain('<EQ name="ActivityType" value="Avgang" />');
    expect(request).toContain('<GTE name="AdvertisedTimeAtLocation"');
    expect(request).toContain('<LTE name="AdvertisedTimeAtLocation"');
    expect(request).toContain('orderby="AdvertisedTimeAtLocation"');
    expect(request).toContain('limit="10"');

    expect(result.station).toEqual({ name: 'Stockholm C', signature: 'Cst' });
    expect(result.count).toBe(3);

    // Ordered by the best known time: actual 17:10, estimated 17:37, advertised 17:45.
    const [onTime, late, canceled] = result.announcements;
    expect(late).toMatchObject({
      train: '541',
      direction: 'departure',
      operator: 'SJ',
      product: 'SJ Snabbtåg',
      from: ['Stockholm C'],
      to: ['Göteborg C'],
      track: '14',
      delayMinutes: 7,
      delayBasis: 'estimated',
      lastUpdated: '2026-10-25T16:21:30.000Z',
      canceled: false,
      deviations: ['Försenad'],
    });
    // Destinations are ordered by priority and resolved to station names.
    expect(canceled).toMatchObject({
      canceled: true,
      to: ['Lund C', 'Göteborg Södra'],
      delayMinutes: null,
      delayBasis: 'none',
    });
    expect(canceled.lastUpdated).toBeUndefined();
    // An unknown delay stays visible in the JSON the model reads.
    expect(JSON.stringify(canceled)).toContain('"delayMinutes":null');
    // Unknown signatures fall back to the raw signature; actual time wins for delay.
    expect(onTime).toMatchObject({ to: ['UNKNOWN'], delayMinutes: 0, delayBasis: 'actual', canceled: false });
  });

  it.each([
    ['a preliminary estimate', { EstimatedTimeIsPreliminary: true }, 'preliminary', 4],
    ['a firm estimate', { EstimatedTimeIsPreliminary: false }, 'estimated', 4],
    [
      'an actual time, even when the estimate was preliminary',
      { EstimatedTimeIsPreliminary: true, TimeAtLocation: '2026-10-25T17:32:00.000+01:00' },
      'actual',
      2,
    ],
    ['no estimated or actual time', { EstimatedTimeAtLocation: undefined }, 'none', null],
    ['no advertised time', { AdvertisedTimeAtLocation: undefined }, 'none', null],
  ])('labels the delay basis for %s', async (_label, overrides, delayBasis, delayMinutes) => {
    const announcement = {
      AdvertisedTimeAtLocation: '2026-10-25T17:30:00.000+01:00',
      EstimatedTimeAtLocation: '2026-10-25T17:34:00.000+01:00',
      ...overrides,
    };
    mockTrafikinfo({ TrainStation: stationsFixture, TrainAnnouncement: [announcement] });

    const result = await getTrainAnnouncementsTool(getTrainAnnouncementsSchema.parse({ station: 'Cst' }));

    expect(result.announcements[0]).toMatchObject({ delayBasis, delayMinutes });
  });

  it('uses the arrivals activity type when asked', async () => {
    const requests = mockTrafikinfo({ TrainStation: stationsFixture, TrainAnnouncement: [] });

    const result = await getTrainAnnouncementsTool(
      getTrainAnnouncementsSchema.parse({ station: 'Cst', direction: 'arrivals' })
    );

    expect(requests.at(-1)).toContain('<EQ name="ActivityType" value="Ankomst" />');
    expect(result.count).toBe(0);
  });

  it('fails clearly for ambiguous stations', async () => {
    mockTrafikinfo({ TrainStation: stationsFixture });
    await expect(getTrainAnnouncementsTool(getTrainAnnouncementsSchema.parse({ station: 'sto' }))).rejects.toThrow(
      /ambiguous/
    );
  });

  describe('delayed trains advertised before the window', () => {
    // When train-announcements-live.json was captured (01:22 CET).
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-09T00:22:00.000Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('also asks for trains advertised up to 24 hours earlier with an estimated or actual time in the window', async () => {
      const requests = mockTrafikinfo({ TrainStation: stationsFixture, TrainAnnouncement: [] });

      const result = await getTrainAnnouncementsTool(
        getTrainAnnouncementsSchema.parse({ station: 'Cst', direction: 'arrivals', minutesBack: 15 })
      );

      expect(result.window).toEqual({ from: '2026-12-09T00:07:00.000Z', to: '2026-12-09T02:22:00.000Z' });
      const station =
        '<FILTER><AND><EQ name="LocationSignature" value="Cst" /><EQ name="ActivityType" value="Ankomst" />' +
        '<EQ name="Advertised" value="true" />';
      const queries = requests.filter((r) => r.includes('objecttype="TrainAnnouncement"'));
      expect(queries).toHaveLength(2);
      // Each query has its own limit, so delayed trains cannot use up the window's.
      for (const q of queries) expect(q).toContain('limit="25"');
      expect(queries).toContainEqual(
        expect.stringContaining(
          station +
            '<GTE name="AdvertisedTimeAtLocation" value="2026-12-09T00:07:00.000Z" />' +
            '<LTE name="AdvertisedTimeAtLocation" value="2026-12-09T02:22:00.000Z" /></AND></FILTER>'
        )
      );
      expect(queries).toContainEqual(
        expect.stringContaining(
          station +
            '<GTE name="AdvertisedTimeAtLocation" value="2026-12-08T00:07:00.000Z" />' +
            '<LT name="AdvertisedTimeAtLocation" value="2026-12-09T00:07:00.000Z" />' +
            '<OR><AND><GTE name="EstimatedTimeAtLocation" value="2026-12-09T00:07:00.000Z" />' +
            '<EXISTS name="TimeAtLocation" value="false" /></AND>' +
            '<GTE name="TimeAtLocation" value="2026-12-09T00:07:00.000Z" /></OR></AND></FILTER>'
        )
      );
    });

    it('keeps upcoming trains when many delayed ones match, ordered by best known time', async () => {
      const train = (ident: string, advertised: string, estimated?: string) => ({
        ActivityId: ident,
        AdvertisedTrainIdent: ident,
        AdvertisedTimeAtLocation: advertised,
        EstimatedTimeAtLocation: estimated,
      });
      const delayed = Array.from({ length: 3 }, (_, i) =>
        train(`d${i}`, '2026-12-08T22:00:00.000Z', `2026-12-09T0${i + 1}:00:00.000Z`)
      );
      const upcoming = [train('u1', '2026-12-09T00:30:00.000Z'), train('u2', '2026-12-09T01:30:00.000Z')];
      mockTrafikinfo({ TrainStation: stationsFixture });
      const fetchMock = vi.mocked(fetch);
      const answer = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url, init) => {
        const body = String(init?.body ?? '');
        if (!body.includes('objecttype="TrainAnnouncement"')) return answer(url, init);
        const items = body.includes('<LT name="AdvertisedTimeAtLocation"') ? delayed : upcoming;
        return new Response(JSON.stringify({ RESPONSE: { RESULT: [{ TrainAnnouncement: items }] } }));
      });

      const result = await getTrainAnnouncementsTool(getTrainAnnouncementsSchema.parse({ station: 'Cst', limit: 4 }));

      expect(result.announcements.map((a) => a.train)).toEqual(['u1', 'd0', 'u2', 'd1']);
      expect(result.count).toBe(4);
      const delayedQuery = vi.mocked(fetch).mock.calls.map(([, init]) => String(init?.body)).find((b) => b.includes('<LT name='));
      // Latest advertised first, so that a full answer keeps the trains just before the window.
      expect(delayedQuery).toContain('orderby="AdvertisedTimeAtLocation desc"');
    });

    it('stops at the last fetched advertised time when the window query is full', async () => {
      mockTrafikinfo({ TrainStation: stationsFixture });
      const fetchMock = vi.mocked(fetch);
      const answer = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url, init) => {
        const body = String(init?.body ?? '');
        if (!body.includes('objecttype="TrainAnnouncement"')) return answer(url, init);
        const items = body.includes('<LT name="AdvertisedTimeAtLocation"')
          ? [{ AdvertisedTrainIdent: 'd0', AdvertisedTimeAtLocation: '2026-12-08T22:00:00.000Z', EstimatedTimeAtLocation: '2026-12-09T01:00:00.000Z' }]
          : [
              { AdvertisedTrainIdent: 'u1', AdvertisedTimeAtLocation: '2026-12-09T00:30:00.000Z', EstimatedTimeAtLocation: '2026-12-09T02:00:00.000Z' },
              { AdvertisedTrainIdent: 'u2', AdvertisedTimeAtLocation: '2026-12-09T00:40:00.000Z' },
            ];
        return new Response(JSON.stringify({ RESPONSE: { RESULT: [{ TrainAnnouncement: items }] } }));
      });

      const result = await getTrainAnnouncementsTool(getTrainAnnouncementsSchema.parse({ station: 'Cst', limit: 2 }));

      // A train advertised after 00:40 was not fetched and could come before d0 (01:00) or u1 (02:00).
      expect(result.announcements.map((a) => a.train)).toEqual(['u2']);
    });

    // Only 550 matches the delayed-train query at the capture time; 548 and 2052 arrived before the window and are
    // here to check the shaping of real rows.
    it('shapes a live capture with a train four hours late that has not arrived', async () => {
      mockTrafikinfo({ TrainStation: stationsFixture, TrainAnnouncement: announcementsLive });

      const result = await getTrainAnnouncementsTool(
        getTrainAnnouncementsSchema.parse({ station: 'Cst', direction: 'arrivals' })
      );

      const byTrain = Object.fromEntries(result.announcements.map((a) => [a.train, a]));
      // Advertised 23:36, more than 15 minutes before the window, and still expected at 03:36.
      expect(byTrain['550']).toMatchObject({
        direction: 'arrival',
        advertisedTime: '2026-12-08T23:36:00.000+01:00',
        estimatedTime: '2026-12-09T03:36:00.000+01:00',
        delayMinutes: 240,
        delayBasis: 'estimated',
        canceled: false,
      });
      expect(byTrain['550'].actualTime).toBeUndefined();
      // Arrived late; the actual time wins.
      expect(byTrain['548']).toMatchObject({ delayMinutes: 48, delayBasis: 'actual' });
    });
  });
});

describe('getTrainMessagesTool', () => {
  // Minutes after the capture in operative-events.json.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-25T16:50:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // Real capture of two Västra Götaland events; only Borås C and Varberg are known stations here.
  const stations = [
    ...stationsFixture,
    { LocationSignature: 'Bsc', AdvertisedLocationName: 'Borås C', CountyNo: [14], Advertised: true },
    { LocationSignature: 'Vbc', AdvertisedLocationName: 'Varberg', CountyNo: [13], Advertised: true },
  ];

  it('queries ongoing operative events for the county and shapes the output', async () => {
    const requests = mockTrafikinfo({ TrainStation: stations, OperativeEvent: operativeEventsFixture });

    const result = await getTrainMessagesTool(getTrainMessagesSchema.parse({ county: 'Västra Götaland' }));

    const request = requests.find((r) => r.includes('objecttype="OperativeEvent"')) as string;
    expect(request).toContain('namespace="ols.open"');
    expect(request).toContain('schemaversion="1.0"');
    expect(request).toContain('<AND><EQ name="CountyNo" value="14" /><EQ name="EventState" value="1" /></AND>');
    expect(request).toContain('orderby="ModifiedDateTime desc"');

    expect(result.county).toBe(14);
    expect(result.count).toBe(2);
    const message = result.messages.find((m) => m.eventId === 'O261025-004');
    expect(message).toMatchObject({
      eventType: 'Kontaktledning',
      header: 'Elfel: Borås-Varberg',
      hasPublicText: true,
      active: true,
      expectedEndTime: '2026-10-25T20:00:00.000+01:00',
      lastUpdated: expect.any(String),
      counties: [13, 14],
      fromLocations: ['Borås C'],
      toLocations: ['Varberg'],
    });
    // The shown message has its own timestamp, here older than the event's.
    expect(message?.messageLastUpdated).toBe('2026-10-25T16:22:22.192+01:00');
    expect(message?.lastUpdated).toBe('2026-10-25T17:07:54.873+01:00');
    // The most recently modified public message wins, with trailing whitespace trimmed.
    expect(message?.description).toMatch(/Se respektive tågavgång för mer information om din resa.$/);
    expect(message?.affectedLocations).toContain('Borås C');
    expect(new Set(message?.affectedLocations).size).toBe(message?.affectedLocations.length);
  });

  it('keeps events that have no public message yet', async () => {
    mockTrafikinfo({ TrainStation: stations, OperativeEvent: operativeEventsFixture });

    const result = await getTrainMessagesTool(getTrainMessagesSchema.parse({}));

    expect(result.messages.find((m) => m.eventId === 'O261025-040')).toMatchObject({
      eventType: 'Dragfordon/motorvagn',
      header: undefined,
      description: undefined,
      hasPublicText: false,
      fromLocations: ['Hrc'],
      toLocations: ['Lju'],
    });
  });

  it('does not filter on event state when activeOnly is false', async () => {
    const requests = mockTrafikinfo({ TrainStation: stations, OperativeEvent: operativeEventsFixture });

    await getTrainMessagesTool(getTrainMessagesSchema.parse({ activeOnly: false }));

    const request = requests.find((r) => r.includes('objecttype="OperativeEvent"')) as string;
    expect(request).not.toContain('<FILTER>');
  });

  describe('ended events', () => {
    const event = (
      impacts: Array<{ end?: string; message?: string }>,
      modified: string | undefined,
      extra: Record<string, unknown> = {}
    ) => ({
      OperativeEventId: 'O1',
      EventState: 1,
      ModifiedDateTime: modified,
      TrafficImpact: impacts.map(({ end, message }) => ({
        EndDateTime: end,
        // The API touches the impact after it ends, so this is not an update.
        ModifiedDateTime: '2026-11-29T03:00:00.000+01:00',
        PublicMessage: message ? { Header: 'H', ModifiedDateTime: message } : undefined,
      })),
      ModifiedTime: '2026-11-29T02:00:00.000Z',
      ...extra,
    });
    const run = async (raw: object, now = '2026-11-30T00:22:00.000+01:00', activeOnly = true) => {
      vi.setSystemTime(new Date(now));
      mockTrafikinfo({ OperativeEvent: [raw] });
      return getTrainMessagesTool(getTrainMessagesSchema.parse({ activeOnly }));
    };

    const stale = event([{ end: '2026-09-10T23:59:00.000+02:00' }], '2026-09-04T16:56:57.201+02:00');
    const updatedAfterEnd = event([{ end: '2026-11-29T23:30:00.000+01:00' }], '2026-11-30T00:15:00.000+01:00');

    it('drops an event in state 1 whose expected end is long past, and counts what is left', async () => {
      expect(await run(stale)).toMatchObject({ count: 0, messages: [] });
    });

    it('returns it as not active, with the raw state, when activeOnly is false', async () => {
      const result = await run(stale, undefined, false);
      expect(result.count).toBe(1);
      expect(result.messages[0]).toMatchObject({ active: false, eventState: 1 });
    });

    it.each(['2026-11-30T00:22:00.000+01:00', '2026-11-30T04:00:00.000+01:00'])(
      'keeps an event updated after its expected end (at %s)',
      async (now) => {
        expect((await run(updatedAfterEnd, now)).messages[0]).toMatchObject({ active: true });
      }
    );

    it.each([
      ['inside the grace period', '2026-11-30T02:29:00.000+01:00', 1],
      ['after the grace period', '2026-11-30T02:31:00.000+01:00', 0],
    ])('applies the grace period to an event not updated since (%s)', async (_label, now, count) => {
      const raw = event([{ end: '2026-11-29T23:30:00.000+01:00' }], '2026-11-29T23:00:00.000+01:00');
      expect((await run(raw, now)).count).toBe(count);
    });

    it.each([
      ['the latest impact has not ended', event([{ end: '2026-09-10T23:59:00.000+02:00' }, { end: '2026-12-01T00:00:00.000+01:00' }], '2026-09-04T16:56:57.201+02:00')],
      ['an impact has no end', event([{ end: '2026-09-10T23:59:00.000+02:00' }, {}], '2026-09-04T16:56:57.201+02:00')],
      ['there are no impacts', event([], '2026-09-04T16:56:57.201+02:00')],
      ['the last update is unknown', event([{ end: '2026-09-10T23:59:00.000+02:00' }], undefined)],
      ['the public message was updated after the expected end', event([{ end: '2026-09-10T23:59:00.000+02:00', message: '2026-09-11T08:00:00.000+02:00' }], '2026-09-04T16:56:57.201+02:00')],
      ['it starts in the future', event([{ end: '2027-01-17T06:00:00.000+01:00' }], '2026-11-17T14:37:35.725+01:00', { StartDateTime: '2027-01-16T22:00:00.000+01:00' })],
      ['its end time is in the future', event([{ end: '2026-09-10T23:59:00.000+02:00' }], '2026-09-04T16:56:57.201+02:00', { EndDateTime: '2026-11-30T01:00:00.000+01:00' })],
    ])('keeps an event when %s', async (_label, raw) => {
      expect((await run(raw)).messages).toHaveLength(1);
    });

    it('asks for a few more events so that dropped ones do not use up the limit', async () => {
      vi.setSystemTime(new Date('2026-11-30T00:22:00.000+01:00'));
      const requests = mockTrafikinfo({ OperativeEvent: [stale, updatedAfterEnd, updatedAfterEnd] });

      const result = await getTrainMessagesTool(getTrainMessagesSchema.parse({ limit: 1 }));

      expect(requests[0]).toContain('limit="21"');
      expect(result).toMatchObject({ count: 1, messages: [{ active: true }] });
    });

    it('drops an event whose end time is in the past', async () => {
      // 01:00 +02:00 is 00:00 +01:00, before now (00:22 +01:00), although it sorts after it as a string.
      const raw = event([], '2026-11-29T23:59:00.000+01:00', { EndDateTime: '2026-11-30T01:00:00.000+02:00' });
      expect((await run(raw)).count).toBe(0);
    });
  });

  describe('affected locations', () => {
    const now = '2026-11-30T00:22:00.000+01:00';
    const ended = '2026-11-29T23:00:00.000+01:00';
    const later = '2026-11-30T16:00:00.000+01:00';
    const impact = (EndDateTime: string | undefined, ...signatures: string[]) => ({
      EndDateTime,
      SelectedSection: [{ SectionLocation: signatures.map((Signature) => ({ Signature, Affected: true })) }],
    });
    const run = async (impacts: object[], extra: object = {}) => {
      vi.setSystemTime(new Date(now));
      mockTrafikinfo({ OperativeEvent: [{ EventState: 1, ModifiedDateTime: now, TrafficImpact: impacts, ...extra }] });
      return (await getTrainMessagesTool(getTrainMessagesSchema.parse({ activeOnly: false }))).messages[0];
    };

    it.each([
      ['an impact that has ended', [impact(ended, 'A', 'B'), impact(later, 'B', 'C')], ['B', 'C']],
      ['an impact that ends right now', [impact(now, 'A'), impact(later, 'B')], ['B']],
      // 01:00 +02:00 is before now, although it sorts after it as a string.
      ['an ended impact with another UTC offset', [impact('2026-11-30T01:00:00.000+02:00', 'A'), impact(later, 'B')], ['B']],
      ['an ended impact next to one with an unreadable end', [impact(ended, 'A'), impact('?', 'B')], ['B']],
      ['an ended impact next to one without an end', [impact(ended, 'A'), impact(undefined, 'B')], ['B']],
    ])('leaves out %s', async (_label, impacts, expected) => {
      expect(await run(impacts)).toMatchObject({ active: true, affectedLocations: expected });
    });

    it('keeps the impacts that end last when all impacts of an active event have ended', async () => {
      // The last two end at the same time, written with different UTC offsets.
      const message = await run([impact('2026-11-29T20:00:00.000+01:00', 'A'), impact(ended, 'B'), impact('2026-11-29T22:00:00.000Z', 'C')]);
      expect(message).toMatchObject({ active: true, affectedLocations: ['B', 'C'] });
    });

    it('keeps all impacts of an event that is not active', async () => {
      const message = await run([impact(ended, 'A'), impact(later, 'B')], { EventState: 0 });
      expect(message).toMatchObject({ active: false, affectedLocations: ['A', 'B'] });
    });
  });

  describe('public message', () => {
    const run = async (...messages: object[]) => {
      mockTrafikinfo({ OperativeEvent: [{ EventState: 1, TrafficImpact: messages.map((PublicMessage) => ({ PublicMessage })) }] });
      return (await getTrainMessagesTool(getTrainMessagesSchema.parse({}))).messages[0];
    };
    const older = '2026-10-25T10:00:00.000+01:00';
    const newer = '2026-10-25T12:00:00.000+01:00';

    it('shows the newest message with text when a newer one is empty', async () => {
      const message = await run({ Header: 'Old', Description: 'Text', ModifiedDateTime: older }, { Description: ' ', ModifiedDateTime: newer });
      expect(message).toMatchObject({ header: 'Old', description: 'Text', messageLastUpdated: older });
    });

    it('counts a message with only a header as having text', async () => {
      const message = await run({ Header: 'Header', Description: ' ', ModifiedDateTime: newer });
      expect(message).toMatchObject({ header: 'Header', description: undefined, hasPublicText: true });
    });

    it('has no public text when the event has no public message', async () => {
      mockTrafikinfo({ OperativeEvent: [{ EventState: 1, TrafficImpact: [{}] }] });
      const message = (await getTrainMessagesTool(getTrainMessagesSchema.parse({}))).messages[0];
      expect(message).toMatchObject({ header: undefined, description: undefined, hasPublicText: false, messageLastUpdated: undefined });
    });

    it('leaves out a blank header', async () => {
      const message = await run({ Header: ' ', Description: 'Text', ModifiedDateTime: newer });
      expect(message).toMatchObject({ header: undefined, description: 'Text', hasPublicText: true });
    });

    it('counts a message with only a description as having text', async () => {
      const message = await run({ Header: 'Old', ModifiedDateTime: older }, { Description: 'New', ModifiedDateTime: newer });
      expect(message).toMatchObject({ header: undefined, description: 'New', messageLastUpdated: newer });
    });

    it('falls back to the newest message when none has text', async () => {
      const message = await run({ ModifiedDateTime: older }, { ModifiedDateTime: newer });
      expect(message).toMatchObject({ header: undefined, description: undefined, hasPublicText: false, messageLastUpdated: newer });
    });
  });

  it('still works when station names cannot be loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        const body = String(init?.body);
        if (body.includes('objecttype="TrainStation"')) throw new Error('offline');
        return new Response(JSON.stringify({ RESPONSE: { RESULT: [{ OperativeEvent: operativeEventsFixture }] } }), {
          status: 200,
        });
      })
    );

    const result = await getTrainMessagesTool(getTrainMessagesSchema.parse({}));

    expect(result.messages.find((m) => m.eventId === 'O261025-004')?.fromLocations).toEqual(['Bsc']);
  });

  it('rejects unknown counties before calling the API', async () => {
    const requests = mockTrafikinfo({});
    await expect(getTrainMessagesTool(getTrainMessagesSchema.parse({ county: 'Atlantis' }))).rejects.toThrow(
      /Unknown county/
    );
    expect(requests).toHaveLength(0);
  });
});

describe('getRoadSituationsTool', () => {
  it('searches around a point, ranking by severity and computing distance', async () => {
    const requests = mockTrafikinfo({ Situation: situationsFixture });

    const result = await getRoadSituationsTool(
      getRoadSituationsSchema.parse({ latitude: 57.6, longitude: 12.0, radiusKm: 30 })
    );

    const request = requests[0];
    expect(request).toContain('namespace="Road.TrafficInfo"');
    expect(request).toContain('schemaversion="1.6"');
    expect(request).toContain(
      '<WITHIN name="Deviation.Geometry.Point.WGS84" shape="center" value="12 57.6" radius="30000m" />'
    );
    expect(request).toContain(
      '<INTERSECTS name="Deviation.Geometry.Line.WGS84" shape="center" value="12 57.6" radius="30000m" />'
    );

    // The already-ended deviation is dropped; the rest is ordered by severity.
    expect(result.count).toBe(2);
    expect(result.situations.map((s) => s.id)).toEqual(['SE_STA_TRISSID_1_1', 'SE_STA_TRISSID_2_1']);
    expect(result.situations[0]).toMatchObject({
      messageType: 'Olycka',
      severity: 'Stor påverkan',
      severityCode: 4,
      roadNumber: 'E6',
      lanesRestricted: 1,
      situationId: 'SE_STA_TRISSID_1',
    });
    expect(result.situations[0].distanceKm).toBeGreaterThan(10);
    expect(result.situations[0].distanceKm).toBeLessThan(13);
    expect(result.situations[0].lastUpdated).toBe('2026-10-25T15:58:00.000+01:00');
    // No fallback to the situation's timestamps when the deviation has no VersionTime.
    expect(result.situations[1].lastUpdated).toBeUndefined();
  });

  describe('radius filter per deviation', () => {
    const near = { latitude: 57.5, longitude: 12.0, radiusKm: 10 };
    const point = (wkt: string) => ({ Point: { WGS84: wkt } });
    const run = async (deviations: unknown[]) => {
      mockTrafikinfo({ Situation: [{ Id: 'S', Deviation: deviations }] });
      return (await getRoadSituationsTool(getRoadSituationsSchema.parse(near))).situations;
    };

    it('drops deviations outside the radius', async () => {
      const found = await run([
        { Id: 'far', SeverityCode: 5, Geometry: point('POINT (12.0 57.7)') },
        { Id: 'near', SeverityCode: 2, Geometry: point('POINT (12.0 57.55)') },
        // 10.04 km away: rounds to 10 but is outside.
        { Id: 'just-outside', SeverityCode: 2, Geometry: point('POINT (12.0 57.5903)') },
      ]);
      expect(found.map((s) => s.id)).toEqual(['near']);
    });

    it('uses the nearest of point and line', async () => {
      const found = await run([
        {
          Id: 'line-passes',
          Geometry: { ...point('POINT (12.0 57.7)'), Line: { WGS84: 'LINESTRING (12.0 57.52, 12.0 57.9)' } },
        },
        { Id: 'line-only', Geometry: { Line: { WGS84: 'LINESTRING (12.0 57.55, 12.0 57.6)' } } },
        { Id: 'line-far', Geometry: { Line: { WGS84: 'LINESTRING (12.0 57.7, 12.0 57.8)' } } },
      ]);
      expect(found.map((s) => [s.id, s.distanceKm])).toEqual([
        ['line-passes', 2.2],
        ['line-only', 5.6],
      ]);
    });

    it('keeps deviations without geometry only when a sibling is in range, after those with a distance', async () => {
      const detour = { Id: 'detour', SeverityCode: 2 };
      const found = await run([detour, { Id: 'near', SeverityCode: 2, Geometry: point('POINT (12.0 57.55)') }]);
      expect(found.map((s) => s.id)).toEqual(['near', 'detour']);
      expect(found[1].distanceKm).toBeUndefined();

      expect(await run([detour, { Id: 'far', Geometry: point('POINT (12.0 57.7)') }])).toEqual([]);
      // A sibling that has ended does not count.
      const ended = { Id: 'ended', EndTime: '2020-01-01T00:00:00.000+01:00', Geometry: point('POINT (12.0 57.55)') };
      expect(await run([detour, ended])).toEqual([]);
    });

    it('keeps deviations whose geometry cannot be parsed, without a distance', async () => {
      const found = await run([
        { Id: 'multi', Geometry: { Line: { WGS84: 'MULTILINESTRING ((12 57.5, 12.1 57.5), (12.2 57.5, 12.3 57.5))' } } },
      ]);
      expect(found.map((s) => [s.id, s.distanceKm])).toEqual([['multi', undefined]]);
    });
  });

  it('applies the limit after filtering and sorting, not in the query', async () => {
    const situation = (id: string, severity: number, endTime?: string) => ({
      Id: id,
      Deviation: [{ Id: id, SeverityCode: severity, EndTime: endTime }],
    });
    const requests = mockTrafikinfo({
      Situation: [
        situation('ended', 5, '2020-01-01T00:00:00.000+01:00'),
        situation('minor-1', 2),
        situation('minor-2', 2),
        situation('major', 5),
      ],
    });

    const result = await getRoadSituationsTool(getRoadSituationsSchema.parse({ limit: 2 }));

    expect(requests[0]).not.toContain('limit=');
    expect(result.count).toBe(2);
    expect(result.situations.map((s) => s.id)).toEqual(['major', 'minor-1']);
  });

  it('filters by county both in the query and on the deviations', async () => {
    const requests = mockTrafikinfo({ Situation: situationsFixture });

    const result = await getRoadSituationsTool(getRoadSituationsSchema.parse({ county: 'Västra Götaland' }));

    expect(requests[0]).toContain('<EQ name="Deviation.CountyNo" value="14" />');
    expect(result.situations.map((s) => s.id)).toEqual(['SE_STA_TRISSID_2_1']);
  });

  it('filters by message type', async () => {
    const requests = mockTrafikinfo({ Situation: situationsFixture });

    const result = await getRoadSituationsTool(getRoadSituationsSchema.parse({ messageType: 'Olycka' }));

    expect(requests[0]).toContain('<EQ name="Deviation.MessageType" value="Olycka" />');
    expect(result.situations.map((s) => s.messageType)).toEqual(['Olycka']);
  });

  it('requires latitude and longitude together', async () => {
    const requests = mockTrafikinfo({});
    await expect(getRoadSituationsTool(getRoadSituationsSchema.parse({ latitude: 57.7 }))).rejects.toThrow(
      /both latitude and longitude/
    );
    expect(requests).toHaveLength(0);
  });
});

describe('getRoadWeatherTool', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns the newest observation per station, nearest first', async () => {
    const requests = mockTrafikinfo({ WeatherObservation: weatherFixture });

    const result = await getRoadWeatherTool(
      getRoadWeatherSchema.parse({ latitude: 57.5, longitude: 12.1, radiusKm: 50, limit: 5 })
    );

    expect(requests[0]).toContain('objecttype="WeatherObservation"');
    expect(requests[0]).toContain('namespace="Road.WeatherInfo"');
    expect(requests[0]).toContain('schemaversion="2.1"');
    expect(requests[0]).toContain('<GTE name="Sample" value="');
    expect(requests[0]).toContain('orderby="Sample desc"');
    expect(requests[0]).toContain(
      '<WITHIN name="Measurepoint.Geometry.WGS84" shape="center" value="12.1 57.5" radius="50000m" />'
    );

    expect(result.count).toBe(2);
    expect(result.stations.map((s) => s.name)).toEqual(['Kungsbacka', 'Hede']);

    expect(result.stations[0]).toMatchObject({
      id: 101,
      sampleTime: '2026-10-25T17:00:00.000+01:00',
      airTemperatureC: 7.1,
      humidityPercent: 88,
      dewpointC: 5.2,
      visibilityMeters: 4500,
      wind: [{ directionDegrees: 225, speedMs: 6.4 }],
      surface: { temperatureC: 6, grip: 0.7, water: true, ice: false, snow: false },
      last10min: { rain: true, snow: false, precipitationMm: 0.4, windAverageMs: 6.1, windMaxMs: 9.3 },
    });
    expect(result.stations[0].distanceKm).toBeLessThan(result.stations[1].distanceKm as number);
  });

  it('reports the age of each sample when it was fetched', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-25T18:50:00.000+01:00'));
    mockTrafikinfo({ WeatherObservation: [...weatherFixture, { Measurepoint: { Id: 303, Name: 'Utan tid' } }] });

    const result = await getRoadWeatherTool(
      getRoadWeatherSchema.parse({ latitude: 57.5, longitude: 12.1, limit: 5 })
    );

    expect(result.stations.map((s) => s.ageMinutes)).toEqual([110, 110, undefined]);
  });

  it('respects the station limit', async () => {
    mockTrafikinfo({ WeatherObservation: weatherFixture });

    const result = await getRoadWeatherTool(getRoadWeatherSchema.parse({ latitude: 57.5, longitude: 12.1, limit: 1 }));

    expect(result.stations.map((s) => s.name)).toEqual(['Kungsbacka']);
  });

  it('validates coordinates', async () => {
    mockTrafikinfo({});
    await expect(getRoadWeatherTool({ latitude: 95, longitude: 12, radiusKm: 25, limit: 3 })).rejects.toThrow(
      /Invalid latitude/
    );
  });
});

describe('getTrainPositionsTool', () => {
  it('locates a train by number and keeps only its newest report', async () => {
    const requests = mockTrafikinfo({ TrainPosition: trainPositionsFixture });

    const result = await getTrainPositionsTool(getTrainPositionsSchema.parse({ trainNumber: '421' }));

    expect(requests[0]).toContain('objecttype="TrainPosition"');
    expect(requests[0]).toContain('namespace="järnväg.trafikinfo"');
    expect(requests[0]).toContain('schemaversion="1.1"');
    expect(requests[0]).toContain('orderby="TimeStamp desc"');
    expect(requests[0]).toContain(
      '<OR><EQ name="Train.AdvertisedTrainNumber" value="421" /><EQ name="Train.OperationalTrainNumber" value="421" /></OR>'
    );
    expect(requests[0]).toContain('<GTE name="TimeStamp" value="');
    expect(requests[0]).not.toContain('<WITHIN');

    const train421 = result.trains.filter((t) => t.train === '421');
    expect(train421).toHaveLength(1);
    expect(train421[0]).toMatchObject({
      latitude: 57.72,
      longitude: 11.99,
      speedKmh: 112,
      bearingDegrees: 45,
      active: true,
      timestamp: '2026-11-02T22:10:00.000+01:00',
    });
    expect(train421[0].distanceKm).toBeUndefined();
  });

  it('searches around a point, nearest first, skipping deleted reports', async () => {
    const requests = mockTrafikinfo({ TrainPosition: trainPositionsFixture });

    const result = await getTrainPositionsTool(
      getTrainPositionsSchema.parse({ latitude: 57.709, longitude: 11.975, radiusKm: 5, maxAgeMinutes: 15 })
    );

    expect(requests[0]).toContain(
      '<WITHIN name="Position.WGS84" shape="center" value="11.975 57.709" radius="5000m" />'
    );
    expect(requests[0]).not.toContain('<EQ');
    expect(result.radiusKm).toBe(5);
    // 4711 has no advertised number and reports "POINT (lat lon)"; 3999 is deleted.
    expect(result.trains.map((t) => t.train)).toEqual(['4711', '421']);
    expect(result.trains[0]).toMatchObject({ latitude: 57.71, longitude: 11.976, distanceKm: 0.1 });
  });

  it('requires a train number or a location', async () => {
    mockTrafikinfo({});
    await expect(getTrainPositionsTool(getTrainPositionsSchema.parse({}))).rejects.toThrow(/trainNumber/);
    await expect(getTrainPositionsTool(getTrainPositionsSchema.parse({ latitude: 57.7 }))).rejects.toThrow(
      /together/
    );
  });
});

describe('getReplacementTrafficTool', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-02T21:10:00.000+01:00'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const fixtures = { TrainStation: stationsFixture, ReplacementTraffic: replacementTrafficFixture };

  it('lists trips in the time window, dropping deleted and finished ones', async () => {
    const requests = mockTrafikinfo(fixtures);

    const result = await getReplacementTrafficTool(getReplacementTrafficSchema.parse({}));

    const request = requests.find((r) => r.includes('objecttype="ReplacementTraffic"')) as string;
    expect(request).toContain('namespace="JBS"');
    expect(request).toContain('schemaversion="1.0"');
    // Server-side window on any stop's planned time, with an hour of slack on each side.
    expect(request).toContain(
      '<OR><GTE name="Stops.Stop.PlannedDepartureTime" value="2026-11-02T18:40:00.000Z" />' +
        '<GTE name="Stops.Stop.PlannedArrivalTime" value="2026-11-02T18:40:00.000Z" /></OR>'
    );
    expect(request).toContain('<LTE name="Stops.Stop.PlannedDepartureTime" value="2026-11-03T09:10:00.000Z" />');

    expect(result.trips.map((t) => t.id)).toEqual(['VT-2026-11-02-1043', 'ST-1045']);
    const [bus, taxi] = result.trips;
    // The fixture's Toilet false is not reported (#45).
    expect(bus.toilet).toBeUndefined();
    expect(bus).toMatchObject({
      source: 'Vasttrafik',
      description: 'Ersättningsbuss för tåg 1043',
      vehicleMode: 'bus',
      vehicleIdentifier: 'ABC123',
      status: 'running',
      wheelchairAccessible: true,
      replacesTrains: [{ train: '1043', departureDate: '2026-11-02', product: 'Västtågen' }],
      from: 'Göteborg C',
      to: 'Lund C',
      departureTime: '2026-11-02T21:06:00.000+01:00',
      arrivalTime: '2026-11-02T23:30:00.000+01:00',
      lastUpdated: '2026-11-02T21:06:30.000+01:00',
    });
    // Stops are ordered by Sequence, names resolved, notes trimmed, delays from actual/expected times.
    expect(bus.stops.map((s) => s.signature)).toEqual(['G', 'Gs', 'Lu']);
    expect(bus.stops[0]).toMatchObject({
      name: 'Göteborg C',
      stopDescription: 'Busshållplats Nils Ericson-terminalen, läge K',
      destination: 'Lund C',
      latitude: 57.7089,
      longitude: 11.9746,
      delayMinutes: 6,
      note: 'Bussen avgår från läge K.',
      connectsTo: ['Stockholm C'],
    });
    expect(bus.stops[1].delayMinutes).toBe(5);
    expect(bus.stops[2]).toMatchObject({ disembarkingOnly: true, delayMinutes: null, delayBasis: 'none' });
    expect(bus.atStation).toBeUndefined();

    // Single-object lists are unwrapped and unknown signatures fall back to the raw signature.
    expect(taxi).toMatchObject({ from: 'Hässleholm C', to: 'XYZ', replacesTrains: [{ train: '1045' }] });
  });

  it('filters by station and returns the stop there', async () => {
    const requests = mockTrafikinfo(fixtures);

    const result = await getReplacementTrafficTool(getReplacementTrafficSchema.parse({ station: 'Göteborg Södra' }));

    const request = requests.find((r) => r.includes('objecttype="ReplacementTraffic"')) as string;
    // Filtered here instead, so stops without a signature can match through nearestStation (#26).
    expect(request).not.toContain('PlaceSignature');
    expect(result.station).toEqual({ name: 'Göteborg Södra', signature: 'Gs' });
    expect(result.trips.map((t) => t.id)).toEqual(['VT-2026-11-02-1043']);
    expect(result.trips[0].atStation).toMatchObject({
      signature: 'Gs',
      stopDescription: 'Hållplats Ullevi Södra',
      expectedDeparture: '2026-11-02T21:21:00.000+01:00',
    });
  });

  it('filters by train number and date without a time window', async () => {
    const requests = mockTrafikinfo(fixtures);

    const result = await getReplacementTrafficTool(
      getReplacementTrafficSchema.parse({ trainNumber: '1043', date: '2026-11-01' })
    );

    const request = requests.find((r) => r.includes('objecttype="ReplacementTraffic"')) as string;
    expect(request).toContain('<EQ name="ReplacesTrains.ReplacesTrain.AdvertisedTrainIdent" value="1043" />');
    expect(request).toContain('<EQ name="ReplacesTrains.ReplacesTrain.ScheduledDepartureDate" value="2026-11-01" />');
    expect(request).not.toContain('PlannedDepartureTime');
    expect(result.window).toBeUndefined();
    expect(result.trips.map((t) => t.id)).toEqual(['VT-OLD']);
    expect(result.trips[0].status).toBe('finished');
  });

  it('respects the limit and reports the total', async () => {
    mockTrafikinfo(fixtures);

    const result = await getReplacementTrafficTool(getReplacementTrafficSchema.parse({ limit: 1 }));

    expect(result).toMatchObject({ count: 1, totalMatches: 2 });
  });

  describe('consecutive rows for the same place', () => {
    const at = (clock: string) => `2026-11-02T${clock}:00.000+01:00`;
    /** A row as the live API sends it: the same planned time for arrival and departure. */
    const row = (Sequence: number, clock: string, overrides: RawReplacementStop = {}): RawReplacementStop => ({
      PlannedArrivalTime: at(clock),
      PlannedDepartureTime: at(clock),
      DisembarkingOnly: false,
      Sequence,
      ...overrides,
    });
    const tripOf = (...stops: RawReplacementStop[]) =>
      toReplacementTrip({ Id: 'T', Stops: { Stop: stops } }, new Map(), 'Lu');

    it('merges rows at the start of a trip', () => {
      const trip = tripOf(
        row(2, '18:51', {
          PlaceSignature: 'Str',
          ExpectedArrivalTime: at('18:57'),
          VehicleStopDeparture: at('18:58'),
        }),
        row(1, '18:36', { PlaceSignature: 'Str', VehicleStopArrival: at('18:39') }),
        row(3, '19:30', { PlaceSignature: 'Lu' })
      );

      expect(trip.stops.map((s) => s.signature)).toEqual(['Str', 'Lu']);
      expect(trip.stops[0]).toMatchObject({
        plannedArrival: at('18:36'),
        actualArrival: at('18:39'),
        plannedDeparture: at('18:51'),
        expectedDeparture: at('18:57'),
        actualDeparture: at('18:58'),
        delayMinutes: 7,
        delayBasis: 'actual',
      });
      expect(trip.departureTime).toBe(at('18:58'));
    });

    it('uses the departure row for the delay before departure', () => {
      const trip = tripOf(
        row(1, '18:36', { PlaceSignature: 'Str', VehicleStopArrival: at('18:39') }),
        row(2, '18:51', { PlaceSignature: 'Str', ExpectedArrivalTime: at('18:57') }),
        row(3, '19:30', { PlaceSignature: 'Lu' })
      );

      expect(trip.stops[0]).toMatchObject({ delayMinutes: 6, delayBasis: 'estimated' });
      expect(trip.departureTime).toBe(at('18:57'));
    });

    it('does not take actual times from the wrong row', () => {
      const trip = tripOf(
        row(1, '18:36', { PlaceSignature: 'Str', VehicleStopDeparture: at('18:40') }),
        row(2, '18:51', { PlaceSignature: 'Str', VehicleStopArrival: at('18:45') })
      );

      expect(trip.stops[0].actualArrival).toBeUndefined();
      expect(trip.stops[0].actualDeparture).toBeUndefined();
      expect(trip.stops[0].delayBasis).toBe('none');
    });

    it('reports the arrival delay at the end of a trip', () => {
      const trip = tripOf(
        row(1, '08:00', { PlaceSignature: 'G' }),
        row(2, '09:19', { PlaceSignature: 'Lu', VehicleStopArrival: at('09:25') }),
        row(3, '09:34', { PlaceSignature: 'Lu', ExpectedArrivalTime: at('09:34') })
      );

      expect(trip.stops[1]).toMatchObject({ delayMinutes: 6, delayBasis: 'actual' });
    });

    it('keeps rows with different StopIds apart when a row without one is between them', () => {
      const trip = tripOf(
        row(1, '10:00', { PlaceSignature: 'G', StopId: 'A', StopDescription: 'Läge A' }),
        row(2, '10:05', { PlaceSignature: 'G', StopDescription: ' ' }),
        row(3, '10:10', { PlaceSignature: 'G', StopId: 'B', StopDescription: 'Läge B' })
      );

      expect(trip.stops.map((s) => s.stopDescription)).toEqual(['Läge A', 'Läge B']);
    });

    it('drops a vehicle that has left even if its expected arrival is later', async () => {
      mockTrafikinfo({
        TrainStation: stationsFixture,
        ReplacementTraffic: [
          {
            Id: 'T',
            Stops: {
              Stop: [row(1, '20:20', { PlaceSignature: 'Lu', ExpectedArrivalTime: at('20:50'), VehicleStopDeparture: at('20:30') })],
            },
          },
        ],
      });

      const result = await getReplacementTrafficTool(getReplacementTrafficSchema.parse({ station: 'Lund C' }));

      expect(result.count).toBe(0);
    });

    it('merges rows at the end of a trip', () => {
      const trip = tripOf(
        row(1, '08:00', { PlaceSignature: 'G' }),
        row(2, '09:19', { PlaceSignature: 'Lu' }),
        row(3, '09:34', { PlaceSignature: 'Lu' })
      );

      expect(trip.stops).toHaveLength(2);
      expect(trip.arrivalTime).toBe(at('09:19'));
      expect(trip.atStation).toMatchObject({ plannedArrival: at('09:19'), plannedDeparture: at('09:34') });
    });

    it('merges rows without a signature by description, and keeps other fields', () => {
      const trip = tripOf(
        row(1, '10:00', {
          StopDescription: 'Dombås stasjon',
          StopPosition: { Location: { Latitude: 62, Longitude: 9 } },
          DisembarkingOnly: true,
          TravellerNote: 'Paus',
          ConnectingStops: { ConnectingStop: [{ PlaceSignature: 'A' }, { PlaceSignature: 'B' }] },
        }),
        row(2, '10:45', {
          StopDescription: 'Dombås stasjon ',
          AdvertisedDestination: 'Oslo',
          TravellerNote: 'Paus ',
          ConnectingStops: { ConnectingStop: { PlaceSignature: 'B' } },
        })
      );

      expect(trip.stops).toHaveLength(1);
      expect(trip.stops[0]).toMatchObject({
        latitude: 62,
        destination: 'Oslo',
        disembarkingOnly: false,
        note: 'Paus',
        connectsTo: ['A', 'B'],
        delayMinutes: null,
        delayBasis: 'none',
      });
    });

    it.each<[string, RawReplacementStop, RawReplacementStop]>([
      ['no signature or description', {}, {}],
      ['different signatures', { PlaceSignature: 'G', StopDescription: 'X' }, { PlaceSignature: 'Gs', StopDescription: 'X' }],
      ['a signature on one row only', { PlaceSignature: 'G', StopDescription: 'X' }, { StopDescription: 'X' }],
      ['the same signature but different StopIds', { PlaceSignature: 'G', StopId: 'A' }, { PlaceSignature: 'G', StopId: 'B' }],
      ['the same description but different StopIds', { StopDescription: 'Stationen', StopId: 'A' }, { StopDescription: 'Stationen', StopId: 'B' }],
    ])('does not merge rows with %s', (_label, a, b) => {
      expect(tripOf(row(1, '10:00', a), row(2, '10:10', b)).stops).toHaveLength(2);
    });

    it('does not merge repeated visits that are not consecutive', () => {
      const trip = tripOf(
        row(1, '10:00', { PlaceSignature: 'G' }),
        row(2, '10:10', { PlaceSignature: 'Gs' }),
        row(3, '10:20', { PlaceSignature: 'G' })
      );

      expect(trip.stops).toHaveLength(3);
    });

    const lund = row(9, '22:00', { PlaceSignature: 'Lu' });

    it('derives the departure time from a later expected arrival', () => {
      const trip = tripOf(row(1, '20:20', { PlaceSignature: 'G', ExpectedArrivalTime: at('20:50') }), lund);

      expect(trip.departureTime).toBe(at('20:50'));
      expect(trip.stops[0]).toMatchObject({ delayMinutes: 30, delayBasis: 'estimated' });
    });

    it('departs no earlier than a known arrival', () => {
      const trip = tripOf(
        row(1, '20:20', { PlaceSignature: 'G', ExpectedArrivalTime: at('20:36'), VehicleStopArrival: at('20:37') }),
        lund
      );

      expect(trip.departureTime).toBe(at('20:37'));
      expect(trip.stops[0]).toMatchObject({ delayMinutes: 17, delayBasis: 'actual' });
    });

    it('uses a late arrival on the arrival row as the departure when it passes the planned departure', () => {
      const trip = tripOf(
        row(1, '20:20', { PlaceSignature: 'G', ExpectedArrivalTime: at('20:40') }),
        row(2, '20:35', { PlaceSignature: 'G', ExpectedArrivalTime: at('20:35') }),
        lund
      );

      expect(trip.departureTime).toBe(at('20:40'));
      expect(trip.stops[0]).toMatchObject({ delayMinutes: 5, delayBasis: 'estimated' });
    });

    it('does not count an arrival before the planned departure as a departure delay', () => {
      const trip = tripOf(
        row(1, '20:20', { PlaceSignature: 'G', VehicleStopArrival: at('20:25') }),
        row(2, '20:35', { PlaceSignature: 'G', ExpectedArrivalTime: at('20:33') }),
        lund
      );

      expect(trip.departureTime).toBe(at('20:35'));
      expect(trip.stops[0]).toMatchObject({ delayMinutes: null, delayBasis: 'none' });
    });

    it.each<[string, RawReplacementStop, number | null, string]>([
      ['actual arrival', { VehicleStopArrival: at('20:15') }, null, 'none'],
      ['actual arrival and a late departure', { VehicleStopArrival: at('20:15'), VehicleStopDeparture: at('20:26') }, 6, 'actual'],
      ['expected arrival', { ExpectedArrivalTime: at('20:15') }, null, 'none'],
      ['actual arrival after a late estimate', { ExpectedArrivalTime: at('20:30'), VehicleStopArrival: at('20:15') }, null, 'none'],
      ['actual arrival at a stop without departure times', { PlannedDepartureTime: undefined, VehicleStopArrival: at('20:15') }, null, 'none'],
    ])('does not report an early departure for an early %s', (_label, overrides, delayMinutes, delayBasis) => {
      const trip = tripOf(row(1, '20:20', { PlaceSignature: 'G', ...overrides }), lund);

      expect(trip.stops[0]).toMatchObject({ delayMinutes, delayBasis });
    });

    it.each<[string, RawReplacementStop, string, number | null, string]>([
      ['a late actual arrival', { VehicleStopArrival: at('20:50') }, '20:50', 15, 'estimated'],
      ['an early actual arrival after a late estimate', { ExpectedArrivalTime: at('20:50'), VehicleStopArrival: at('20:30') }, '20:35', null, 'none'],
    ])('uses %s on the departure row', (_label, overrides, departure, delayMinutes, delayBasis) => {
      const trip = tripOf(row(1, '20:20', { PlaceSignature: 'G' }), row(2, '20:35', { PlaceSignature: 'G', ...overrides }), lund);

      expect(trip.departureTime).toBe(at(departure));
      expect(trip.stops[0]).toMatchObject({ delayMinutes, delayBasis });
    });

    it.each<[string, RawReplacementStop, number | null, string]>([
      ['at the planned time', { VehicleStopArrival: at('20:20') }, 0, 'actual'],
      ['between an early estimate and the planned time', { ExpectedDepartureTime: at('20:15'), VehicleStopArrival: at('20:18') }, null, 'none'],
    ])('handles an actual arrival %s', (_label, overrides, delayMinutes, delayBasis) => {
      const trip = tripOf(row(1, '20:20', { PlaceSignature: 'G', ...overrides }), lund);

      expect(trip.departureTime).toBe(at('20:20'));
      expect(trip.stops[0]).toMatchObject({ delayMinutes, delayBasis });
    });

    it('drops an arrival estimate when the departure row shows that the vehicle has arrived', () => {
      const trip = tripOf(
        row(1, '20:20', { PlaceSignature: 'G', ExpectedArrivalTime: at('20:50') }),
        row(2, '20:35', { PlaceSignature: 'G', VehicleStopArrival: at('20:30') }),
        lund
      );

      expect(trip.departureTime).toBe(at('20:35'));
      expect(trip.stops[0]).toMatchObject({ delayMinutes: null, delayBasis: 'none' });
    });

    it('prefers a known departure over an estimated arrival at the last stop', () => {
      const trip = tripOf(
        row(1, '20:20', { PlaceSignature: 'G' }),
        row(2, '21:00', { PlaceSignature: 'Lu', ExpectedArrivalTime: at('21:10'), VehicleStopDeparture: at('21:02') })
      );

      expect(trip.stops[1]).toMatchObject({ delayMinutes: 2, delayBasis: 'actual' });
    });

    it('prefers the arrival delay over the departure at the last stop', () => {
      const trip = tripOf(
        row(1, '20:20', { PlaceSignature: 'G' }),
        row(2, '21:00', { PlaceSignature: 'Lu', VehicleStopArrival: at('20:55'), VehicleStopDeparture: at('21:06') })
      );

      expect(trip.stops[1]).toMatchObject({ delayMinutes: -5, delayBasis: 'actual' });
    });

    it('keeps a trip whose departure has passed the planned arrival, without that arrival', async () => {
      mockTrafikinfo({
        TrainStation: stationsFixture,
        ReplacementTraffic: [
          {
            Id: 'T',
            Stops: {
              Stop: [
                row(1, '20:10', { PlaceSignature: 'G', VehicleStopArrival: at('21:09') }),
                row(2, '20:30', { PlaceSignature: 'Lu' }),
              ],
            },
          },
        ],
      });

      const result = await getReplacementTrafficTool(getReplacementTrafficSchema.parse({}));

      expect(result.trips).toMatchObject([{ departureTime: at('21:09'), arrivalTime: undefined }]);
    });

    it('reports an early arrival at the last stop', () => {
      const trip = tripOf(
        row(1, '20:20', { PlaceSignature: 'G' }),
        row(2, '21:00', { PlaceSignature: 'Lu', VehicleStopArrival: at('20:55') })
      );

      expect(trip.stops[1]).toMatchObject({ delayMinutes: -5, delayBasis: 'actual' });
      expect(trip.arrivalTime).toBe(at('20:55'));
    });

    it.each<[string, RawReplacementStop]>([
      ['arrival', { ExpectedArrivalTime: at('20:20') }],
      ['departure', { ExpectedDepartureTime: at('20:20') }],
    ])('does not take an unchanged expected %s as an estimate', (_label, estimate) => {
      const stop = row(1, '20:20', { PlaceSignature: 'G', ...estimate });
      const trip = tripOf(stop, { ...stop, Sequence: 2, PlaceSignature: 'Lu' });

      expect(trip.stops).toHaveLength(2);
      for (const s of trip.stops) expect(s).toMatchObject({ delayMinutes: null, delayBasis: 'none' });
    });

    it('filters and sorts on the departure time derived from the expected arrival', async () => {
      const late = (Id: string, clock: string, expected: string) => ({
        Id,
        Stops: { Stop: [row(1, clock, { PlaceSignature: 'Lu', ExpectedArrivalTime: at(expected) }), row(2, '22:30', { PlaceSignature: 'G' })] },
      });
      mockTrafikinfo({
        TrainStation: stationsFixture,
        ReplacementTraffic: [late('B', '20:20', '21:25'), late('A', '21:15', '21:20')],
      });

      const result = await getReplacementTrafficTool(
        getReplacementTrafficSchema.parse({ station: 'Lund C', hoursAhead: 0.5 })
      );

      expect(result.trips.map((t) => t.id)).toEqual(['A', 'B']);
    });

    // now is 21:10, so the window is 20:40 to 21:40 (hoursAhead 0.5).
    it.each([
      ['departs inside the window', '20:30', '20:50', 1],
      ['arrives inside the window', '21:30', '21:50', 1],
      ['leaves before the window', '20:10', '20:30', 0],
      ['arrives after the window', '21:50', '22:10', 0],
    ])('with a station, a vehicle that %s', async (_label, arrival, departure, count) => {
      mockTrafikinfo({
        TrainStation: stationsFixture,
        ReplacementTraffic: [
          {
            Id: 'T',
            Stops: {
              Stop: [row(1, arrival, { PlaceSignature: 'Lu' }), row(2, departure, { PlaceSignature: 'Lu' })],
            },
          },
        ],
      });

      const result = await getReplacementTrafficTool(
        getReplacementTrafficSchema.parse({ station: 'Lund C', hoursAhead: 0.5 })
      );

      expect(result.count).toBe(count);
    });
  });

  describe('live capture', () => {
    const trip = (id: string) =>
      toReplacementTrip(
        replacementTrafficLive.find((t) => t.Id === id) as RawReplacementTraffic,
        new Map([['Str', 'Storlien']])
      );

    it('reports toilet only when the source says true', () => {
      const raw = replacementTrafficLive.find((t) => t.Id === '1983487') as RawReplacementTraffic;
      const names = new Map<string, string>();

      expect(raw.Toilet).toBe(false);
      expect(toReplacementTrip(raw, names).toilet).toBeUndefined();
      expect(toReplacementTrip({ ...raw, Toilet: true }, names).toilet).toBe(true);
      expect(toReplacementTrip({ ...raw, Toilet: undefined }, names).toilet).toBeUndefined();
    });

    it('shapes a finished trip with expected and actual times', () => {
      const finished = trip('1983487');

      expect(finished).toMatchObject({
        status: 'finished',
        replacesTrains: [{ train: '7517', departureDate: '2026-11-27' }],
        from: 'Storlien',
        to: 'Åre',
        departureTime: '2026-11-27T18:44:13.000+01:00',
        arrivalTime: '2026-11-27T19:38:07.000+01:00',
      });
      expect(finished.stops.map((s) => s.signature)).toEqual(['Str', 'Ens', 'Ånn', 'Du', 'Åre']);
      expect(finished.stops[0]).toMatchObject({
        plannedDeparture: '2026-11-27T18:38:00.000+01:00',
        expectedArrival: '2026-11-27T18:38:00.000+01:00',
        actualArrival: '2026-11-27T18:33:18.000+01:00',
        actualDeparture: '2026-11-27T18:44:13.000+01:00',
        delayMinutes: 6,
        delayBasis: 'actual',
      });
      expect(finished.stops[4]).toMatchObject({ disembarkingOnly: true, delayMinutes: -5, delayBasis: 'actual' });
    });

    it('shapes a trip captured while it was running', () => {
      const running = trip('1983942');

      expect(running).toMatchObject({ status: 'running', replacesTrains: [{ train: '8952' }] });
      expect(running.stops).toHaveLength(15);
      // The estimates were all equal to the planned times and no vehicle times had been published.
      for (const stop of running.stops) {
        expect(stop.expectedArrival).toBe(stop.plannedArrival);
        expect(stop.actualArrival).toBeUndefined();
        expect(stop.actualDeparture).toBeUndefined();
        // It was really up to 9 minutes late, so these are not estimates of 0.
        expect(stop).toMatchObject({ delayMinutes: null, delayBasis: 'none' });
      }
      // Stops outside the railway network have no signature.
      expect(running.stops[10].signature).toBeUndefined();
      expect(running.stops[10].name).toBe(running.stops[10].stopDescription);
    });

    it('leaves wheelchair access and connections unknown, as the source does not send them', () => {
      for (const { Id } of replacementTrafficLive) {
        expect(trip(Id).wheelchairAccessible).toBeUndefined();
        expect(trip(Id).stops.every((s) => s.connectsTo.length === 0)).toBe(true);
      }
    });
  });

  describe('nearest station for stops without a signature (#26)', () => {
    // Real station positions from the live API (2026-12-09), along trip 1983942 (Torsby - Karlstad C).
    const rawStations: RawStation[] = [
      ['Bäb', 'Bäckebron', 'POINT (13.166164356198387 59.66103812891246)'],
      ['Frå', 'Frykåsen', 'POINT (13.184790824569145 59.626456226794794)'],
      ['Tlt', 'Tolita', 'POINT (13.240058012939187 59.577782695902165)'],
      ['Len', 'Lene', 'POINT (13.12072841208978 59.54409389578651)'],
      ['Ksc', 'Karlstad C', 'POINT (13.499025358175766 59.37789092716515)'],
    ].map(([LocationSignature, AdvertisedLocationName, WGS84]) => ({
      LocationSignature,
      AdvertisedLocationName,
      CountyNo: [17],
      Geometry: { WGS84 },
    }));
    const stations: Station[] = rawStations.map((s) => {
      const [longitude, latitude] = (/\(([^)]+)\)/.exec(s.Geometry?.WGS84 ?? '')?.[1] ?? '').split(' ').map(Number);
      return { signature: s.LocationSignature!, name: s.AdvertisedLocationName!, counties: [17], latitude, longitude };
    });
    const raw = replacementTrafficLive.find((t) => t.Id === '1983942') as RawReplacementTraffic;
    const stopNamed = (trip: { stops: Array<{ stopDescription?: string }> }, prefix: string) =>
      trip.stops.find((s) => s.stopDescription?.startsWith(prefix));

    it('gives road stops the closest advertised station within 5 km', () => {
      const trip = toReplacementTrip(raw, new Map(), undefined, stations);

      expect(stopNamed(trip, 'Linnedal')?.nearestStation).toEqual({ name: 'Frykåsen', signature: 'Frå', distanceKm: 2.2 });
      // Lene is 4.8 km away, so one nearest station cannot cover every station the bus skips.
      expect(stopNamed(trip, 'Lövåsen')?.nearestStation).toEqual({ name: 'Tolita', signature: 'Tlt', distanceKm: 3.8 });
      expect(stopNamed(trip, 'Karlstad,Hpl.')?.nearestStation).toMatchObject({ signature: 'Ksc', distanceKm: 0.3 });
      // The name stays the stop description, and stops with a signature get none.
      expect(stopNamed(trip, 'Linnedal')?.name).toBe('Linnedal hpl. väg 45');
      expect(trip.stops.filter((s) => s.signature).every((s) => s.nearestStation === undefined)).toBe(true);
    });

    it('gives none beyond 5 km, or without coordinates', () => {
      // Hommelvik stasjon (Norway) is 6.5 km from Hell, the closest station in the list.
      const hell: Station = { signature: 'Hel', name: 'Hell', counties: [], latitude: 63.4447, longitude: 10.9036 };
      expect(nearestStation(63.4166, 10.7967, [hell])).toBeUndefined();
      expect(nearestStation(63.4447, 10.95, [hell])).toMatchObject({ signature: 'Hel', distanceKm: 2.3 });
      expect(nearestStation(undefined, 10.9, [hell])).toBeUndefined();
      expect(nearestStation(63.4, 10.9, [{ ...hell, latitude: undefined }])).toBeUndefined();
    });

    it('prefers the stop with the signature for atStation', () => {
      // The trip calls at Karlstad C (Ksc) and, before that, at a city stop 0.3 km from it.
      const trip = toReplacementTrip(raw, new Map(), 'Ksc', stations);

      expect(trip.atStation).toMatchObject({ signature: 'Ksc', stopDescription: 'Karlstad Central. Läge R (Trädgårdsgatan)' });
    });

    it('finds the trip by station through a road stop', async () => {
      const requests = mockTrafikinfo({ TrainStation: [...stationsFixture, ...rawStations], ReplacementTraffic: [raw] });

      const result = await getReplacementTrafficTool(getReplacementTrafficSchema.parse({ station: 'Tolita', date: '2026-11-30' }));

      const request = requests.find((r) => r.includes('objecttype="ReplacementTraffic"')) as string;
      expect(request).not.toContain('PlaceSignature');
      expect(result.trips.map((t) => t.id)).toEqual(['1983942']);
      expect(result.trips[0].atStation).toMatchObject({
        stopDescription: 'Lövåsen hpl. väg 45',
        nearestStation: { signature: 'Tlt' },
      });
    });

    it('leaves trips out when no stop is at or near the station', async () => {
      mockTrafikinfo({ TrainStation: [...stationsFixture, ...rawStations], ReplacementTraffic: [raw] });

      const result = await getReplacementTrafficTool(getReplacementTrafficSchema.parse({ station: 'Lene', date: '2026-11-30' }));

      expect(result.trips).toEqual([]);
    });

    it('still answers without nearestStation when the station list fails to load', async () => {
      // By hand, like the fetchedAt tests: mockTrafikinfo always answers.
      const fetchMock = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        if (String(init?.body).includes('objecttype="TrainStation"')) return new Response('down', { status: 503 });
        return new Response(JSON.stringify({ RESPONSE: { RESULT: [{ ReplacementTraffic: [raw] }] } }), { status: 200 });
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await getReplacementTrafficTool(getReplacementTrafficSchema.parse({ date: '2026-11-30' }));

      expect(result.trips).toHaveLength(1);
      expect(result.trips[0].stops.every((s) => s.nearestStation === undefined)).toBe(true);
      // The failed station list is requested once, not again for nearestStation.
      const stationRequests = fetchMock.mock.calls.filter(([, init]) => String(init?.body).includes('objecttype="TrainStation"'));
      expect(stationRequests).toHaveLength(1);
    });
  });

  it('rejects malformed dates', () => {
    expect(() => getReplacementTrafficSchema.parse({ date: '2/11' })).toThrow(/YYYY-MM-DD/);
  });
});

describe('getRailwayEventsTool', () => {
  it('queries non-deleted, not-ended railway events and shapes the output', async () => {
    const requests = mockTrafikinfo({ TrainStation: stationsFixture, RailwayEvent: railwayEventsFixture });

    const result = await getRailwayEventsTool(getRailwayEventsSchema.parse({}));

    const request = requests.find((r) => r.includes('objecttype="RailwayEvent"')) as string;
    expect(request).toContain('namespace="ols.open"');
    expect(request).toContain('schemaversion="1.0"');
    expect(request).toContain('<EQ name="Deleted" value="false" />');
    expect(request).toMatch(/<OR><EXISTS name="EndDateTime" value="false" \/><GT name="EndDateTime" value="[^"]+Z" \/><\/OR>/);
    expect(request).toContain('orderby="ModifiedDateTime desc"');
    expect(request).toContain('limit="20"');

    expect(result.station).toBeUndefined();
    // The ended event is dropped client-side even if the server returns it.
    expect(result.count).toBe(2);
    expect(result.events.map((e) => e.eventId)).toEqual(['B261102-0153', 'B261102-0161']);

    expect(result.events[0]).toMatchObject({
      status: 'OperativHändelse',
      reasonCode: 'IBT01',
      operativeEventId: 'O261102-012',
      active: true,
      startTime: '2026-11-02T06:41:00.000+01:00',
      endTime: undefined,
      version: 4,
      // Intermediate locations follow LocationOrder; unknown signatures stay as signatures.
      sections: [{ from: 'Hässleholm C', to: 'Lund C', via: undefined, intermediate: ['Hässleholm Norra', 'Hör'] }],
      locations: ['Hässleholm C', 'Hässleholm Norra', 'Hör', 'Lund C'],
    });
    expect(result.events[1]).toMatchObject({
      status: 'MöjligOperativHändelse',
      operativeEventId: undefined,
      sections: [{ from: 'Stockholm C', via: 'Stockholm Odenplan', to: 'Stockholm C', intermediate: [] }],
      locations: ['Stockholm C', 'Stockholm Odenplan'],
    });
  });

  it('filters on station, status and operative event id', async () => {
    const requests = mockTrafikinfo({ TrainStation: stationsFixture, RailwayEvent: [] });

    const result = await getRailwayEventsTool(
      getRailwayEventsSchema.parse({
        station: 'Hässleholm C',
        status: 'OperativHändelse',
        operativeEventId: 'O261102-012',
        activeOnly: false,
        limit: 5,
      })
    );

    const request = requests.find((r) => r.includes('objecttype="RailwayEvent"')) as string;
    expect(request).toContain(
      '<OR>' +
        '<EQ name="SelectedSection.FromLocation.Signature" value="Hb" />' +
        '<EQ name="SelectedSection.ToLocation.Signature" value="Hb" />' +
        '<EQ name="SelectedSection.ViaLocation.Signature" value="Hb" />' +
        '<EQ name="SelectedSection.IntermediateLocation.Signature" value="Hb" />' +
        '</OR>'
    );
    expect(request).toContain('<EQ name="EventStatus" value="OperativHändelse" />');
    expect(request).toContain('<EQ name="OperativeEventId" value="O261102-012" />');
    expect(request).not.toContain('EndDateTime');
    expect(request).toContain('limit="5"');
    expect(result.station).toEqual({ name: 'Hässleholm C', signature: 'Hb' });
    expect(result.count).toBe(0);
  });

  it('keeps ended events when activeOnly is false', async () => {
    mockTrafikinfo({ TrainStation: stationsFixture, RailwayEvent: railwayEventsFixture });

    const result = await getRailwayEventsTool(getRailwayEventsSchema.parse({ activeOnly: false }));

    expect(result.count).toBe(3);
    expect(result.events.at(-1)).toMatchObject({ eventId: 'B261101-0870', active: false, locations: ['Göteborg C'] });
  });

  it('rejects unknown status values', () => {
    expect(() => getRailwayEventsSchema.parse({ status: 'Okänd' })).toThrow();
  });
});

describe('fetchedAt', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is what train position ages are measured from', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-02T22:10:00.000+01:00'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        // The response takes two minutes to arrive.
        vi.setSystemTime(new Date('2026-11-02T22:12:00.000+01:00'));
        const result = { TrainPosition: [{ TimeStamp: '2026-11-02T22:10:00.000+01:00' }] };
        return new Response(JSON.stringify({ RESPONSE: { RESULT: [result] } }), { status: 200 });
      })
    );

    const result = await getTrainPositionsTool(getTrainPositionsSchema.parse({ trainNumber: '421' }));

    expect(result.trains[0].ageMinutes).toBe(2);
  });

  const point = { latitude: 57.5, longitude: 12.1 };

  it.each([
    ['TrainAnnouncement', () => getTrainAnnouncementsTool(getTrainAnnouncementsSchema.parse({ station: 'Cst' }))],
    ['OperativeEvent', () => getTrainMessagesTool(getTrainMessagesSchema.parse({}))],
    ['TrainPosition', () => getTrainPositionsTool(getTrainPositionsSchema.parse({ trainNumber: '421' }))],
    ['RailwayEvent', () => getRailwayEventsTool(getRailwayEventsSchema.parse({}))],
    ['ReplacementTraffic', () => getReplacementTrafficTool(getReplacementTrafficSchema.parse({}))],
    ['Situation', () => getRoadSituationsTool(getRoadSituationsSchema.parse({}))],
    ['WeatherObservation', () => getRoadWeatherTool(getRoadWeatherSchema.parse(point))],
  ])('is when the %s response arrived', async (objectType, run) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-02T20:00:00.000Z'));
    // The station name lookup takes until 20:00:09, even when the station list is already cached.
    const lookup = vi.mocked(stationNameMap);
    const realLookup = lookup.getMockImplementation()!;
    lookup.mockImplementation(async () => {
      vi.setSystemTime(new Date('2026-11-02T20:00:09.000Z'));
      return new Map();
    });
    onTestFinished(() => {
      lookup.mockImplementation(realLookup);
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        const isMainQuery = String(init?.body).includes(`objecttype="${objectType}"`);
        // The main response arrives at 20:00:05; the lookup made afterwards must not move fetchedAt.
        if (isMainQuery) vi.setSystemTime(new Date('2026-11-02T20:00:05.000Z'));
        const result = isMainQuery ? { [objectType]: [] } : { TrainStation: stationsFixture };
        return new Response(JSON.stringify({ RESPONSE: { RESULT: [result] } }), { status: 200 });
      })
    );

    await expect(run()).resolves.toMatchObject({ fetchedAt: '2026-11-02T20:00:05.000Z' });
  });
});

describe('API key handling', () => {
  it('fails every tool clearly when the key is missing', async () => {
    vi.stubEnv('TRAFIKVERKET_API_KEY', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(getTrainMessagesTool(getTrainMessagesSchema.parse({}))).rejects.toThrow(
      /TRAFIKVERKET_API_KEY is not set/
    );
    await expect(
      getRoadWeatherTool(getRoadWeatherSchema.parse({ latitude: 59.3, longitude: 18.1 }))
    ).rejects.toThrow(/TRAFIKVERKET_API_KEY is not set/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
