/**
 * Raw shapes returned by the Trafikinfo API (JSON, v2 endpoint).
 * Every field is optional: the API omits fields that have no value.
 *
 * Field names follow Trafikverket's published XSD schemas (TrainAnnouncement 2.0, OperativeEvent 1.0, RailwayEvent 1.0,
 * TrainStation 1.5, Situation 1.6, WeatherObservation 2.1, TrainPosition 1.1,
 * ReplacementTraffic 1.0).
 */

export interface RawGeometry {
  SWEREF99TM?: string;
  WGS84?: string;
}

export interface RawMeasured {
  Value?: number;
  Origin?: string;
}

export interface RawCodeDescription {
  Code?: string;
  Description?: string;
}

export interface RawLocationRef {
  LocationName?: string;
  Priority?: number;
  Order?: number;
}

export interface RawStation {
  LocationSignature?: string;
  AdvertisedLocationName?: string;
  AdvertisedShortLocationName?: string;
  OfficialLocationName?: string;
  CountyNo?: number[];
  Geometry?: RawGeometry;
}

export interface RawTrainAnnouncement {
  ActivityId?: string;
  ActivityType?: string;
  Advertised?: boolean;
  AdvertisedTimeAtLocation?: string;
  AdvertisedTrainIdent?: string;
  Canceled?: boolean;
  Deviation?: RawCodeDescription[];
  EstimatedTimeAtLocation?: string;
  EstimatedTimeIsPreliminary?: boolean;
  FromLocation?: RawLocationRef[];
  InformationOwner?: string;
  LocationSignature?: string;
  ModifiedTime?: string;
  Operator?: string;
  OtherInformation?: RawCodeDescription[];
  /**
   * Not used. In all data the API kept on 2026-12-09 (from 2026-12-04 on), PlannedEstimatedTimeAtLocation was never
   * present and PlannedEstimatedTimeAtLocationIsValid was always false, also on delayed trains.
   */
  PlannedEstimatedTimeAtLocation?: string;
  PlannedEstimatedTimeAtLocationIsValid?: boolean;
  ProductInformation?: RawCodeDescription[];
  TimeAtLocation?: string;
  ToLocation?: RawLocationRef[];
  TrackAtLocation?: string;
  TypeOfTraffic?: RawCodeDescription[];
}

export interface RawEventLocation {
  Signature?: string;
  LocationIncluded?: boolean;
}

export interface RawTrainPosition {
  Train?: {
    AdvertisedTrainNumber?: string;
    OperationalTrainNumber?: string;
    OperationalTrainDepartureDate?: string;
    JourneyPlanNumber?: string;
    JourneyPlanDepartureDate?: string;
  };
  /** Last known position (3D WKT: "POINT (x y z)", X = longitude). */
  Position?: RawGeometry;
  /** When the position was measured. */
  TimeStamp?: string;
  Status?: { Active?: boolean };
  /** The train's absolute direction in degrees (the schema notes "bearing" is a misnomer). */
  Bearing?: number;
  /** Speed in km/h. */
  Speed?: number;
  /** Version number of this train's position. */
  VersionNumber?: number;
  ModifiedTime?: string;
  Deleted?: boolean;
}

export interface RawOperativeEvent {
  OperativeEventId?: string;
  CountyNo?: number[];
  EventType?: { Description?: string; EventTypeCode?: string };
  /** 1 = ongoing, 0 = ended. */
  EventState?: number;
  StartDateTime?: string;
  EndDateTime?: string;
  ModifiedDateTime?: string;
  EventSection?: Array<{ FromLocation?: RawEventLocation; ToLocation?: RawEventLocation; ViaLocation?: RawEventLocation }>;
  TrafficImpact?: Array<{
    Id?: string;
    StartDateTime?: string;
    EndDateTime?: string;
    ModifiedDateTime?: string;
    PublicMessage?: { Header?: string; Description?: string; StartDateTime?: string; EndDateTime?: string; ModifiedDateTime?: string };
    SelectedSection?: Array<{
      SectionLocation?: Array<{ Signature?: string; Affected?: boolean; LocationOrder?: number }>;
    }>;
  }>;
}

export interface RawRailwayEventLocation {
  Signature?: string;
  CountryCode?: string;
  LocationPrimaryCode?: string;
  LocationIncluded?: boolean;
}

export interface RawRailwayEvent {
  EventId?: string;
  StartDateTime?: string;
  EndDateTime?: string;
  /** Reason (cause) code for the event. */
  ReasonCode?: string;
  /** Id of the related OperativeEvent, if the event has become one. */
  OperativeEventId?: string;
  /** Ingen, MöjligOperativHändelse, BedömdEjOperativHändelse or OperativHändelse. */
  EventStatus?: string;
  Deleted?: boolean;
  Version?: number;
  CreatedDateTime?: string;
  ModifiedDateTime?: string;
  SelectedSection?: Array<{
    FromLocation?: RawRailwayEventLocation;
    ToLocation?: RawRailwayEventLocation;
    ViaLocation?: RawRailwayEventLocation;
    IntermediateLocation?: Array<{
      Signature?: string;
      CountryCode?: string;
      LocationPrimaryCode?: string;
      LocationOrder?: number;
    }>;
  }>;
  ModifiedTime?: string;
}

export interface RawDeviation {
  Id?: string;
  Header?: string;
  Message?: string;
  MessageType?: string;
  MessageCode?: string;
  SeverityCode?: number;
  SeverityText?: string;
  StartTime?: string;
  EndTime?: string;
  ValidUntilFurtherNotice?: boolean;
  RoadNumber?: string;
  RoadName?: string;
  LocationDescriptor?: string;
  PositionalDescription?: string;
  TrafficRestrictionType?: string;
  TemporaryLimit?: string;
  NumberOfLanesRestricted?: number;
  AffectedDirection?: string;
  CountyNo?: number[];
  CreationTime?: string;
  VersionTime?: string;
  WebLink?: string;
  Geometry?: { Point?: RawGeometry; Line?: RawGeometry };
}

export interface RawSituation {
  Id?: string;
  PublicationTime?: string;
  ModifiedTime?: string;
  Deviation?: RawDeviation[];
}

export interface RawWeatherObservation {
  Id?: string;
  Sample?: string;
  Measurepoint?: { Id?: number; Name?: string; Geometry?: RawGeometry };
  Air?: {
    Temperature?: RawMeasured;
    RelativeHumidity?: RawMeasured;
    Dewpoint?: RawMeasured;
    VisibleDistance?: RawMeasured;
  };
  Wind?: Array<{ Direction?: RawMeasured; Speed?: RawMeasured }>;
  Surface?: {
    Temperature?: RawMeasured;
    Grip?: RawMeasured;
    Ice?: boolean;
    Snow?: boolean;
    Water?: boolean;
    IceDepth?: RawMeasured;
    WaterDepth?: RawMeasured;
  };
  Aggregated10minutes?: {
    Precipitation?: { Rain?: boolean; Snow?: boolean; TotalWaterEquivalent?: RawMeasured };
    Wind?: { SpeedAverage?: RawMeasured; SpeedMax?: RawMeasured };
  };
  Weather?: { Precipitation?: unknown };
}

/** A list element in the XSD (e.g. `<Stops><Stop/>...</Stops>`); accepted as the wrapper object or a bare array. */
export type RawList<Key extends string, T> = { [K in Key]?: T[] | T } | T[];

export interface RawReplacedTrain {
  AdvertisedTrainIdent?: string;
  /** Departure date of the replaced train, "YYYY-MM-DD". */
  ScheduledDepartureDate?: string;
  /** Product / operator of the replaced train. */
  ProductInformation?: string;
  TransportOperationalIdentifiers?: unknown;
}

export interface RawReplacementStop {
  StopId?: string;
  /** Trafikverket location signature of the stop. */
  PlaceSignature?: string;
  PrimaryLocationCode?: number;
  CountryCode?: string;
  /** Destination shown to travellers; never sent by the only live source (see ConnectingStops). */
  AdvertisedDestination?: string;
  /** Description of the stop itself, e.g. "Busshållplats utanför stationshuset". */
  StopDescription?: string;
  StopPosition?: { Location?: { Longitude?: number; Latitude?: number } };
  PlannedArrivalTime?: string;
  ExpectedArrivalTime?: string;
  PlannedDepartureTime?: string;
  /** Never sent by the only live source (see ConnectingStops). */
  ExpectedDepartureTime?: string;
  Sequence?: number;
  DisembarkingOnly?: boolean;
  TravellerNote?: string;
  /** Actual arrival time. */
  VehicleStopArrival?: string;
  /** Actual departure time. */
  VehicleStopDeparture?: string;
  /** Never sent by the only live source (Nobina TRIP, checked 2026-11-30). */
  ConnectingStops?: RawList<'ConnectingStop', { PlaceSignature?: string; StopId?: string }>;
}

export interface RawReplacementTraffic {
  Source?: string;
  Id?: string;
  ReplacesTrains?: RawList<'ReplacesTrain', RawReplacedTrain>;
  /** Never sent by the only live source (see WheelChair). */
  Description?: string;
  VehicleIdentifier?: string;
  /** NeTEx vehicle mode: air, bus, coach, ferry, metro, rail, tram or taxi. */
  VehicleMode?: string;
  /** NeTEx status: planned, ordered, confirmed, running, finished or canceled. */
  Status?: string;
  /** Never sent by the only live source (Nobina TRIP, checked 2026-11-30). */
  WheelChair?: boolean;
  Toilet?: boolean;
  Stops?: RawList<'Stop', RawReplacementStop>;
  Deleted?: boolean;
  ModifiedTime?: string;
}

/* ---------- Processed output types ---------- */

export interface Station {
  signature: string;
  name: string;
  shortName?: string;
  officialName?: string;
  counties: number[];
  latitude?: number;
  longitude?: number;
}

/** Which time `delayMinutes` was computed from; "preliminary" is a preliminary estimate. */
export type DelayBasis = 'actual' | 'estimated' | 'preliminary' | 'none';

export interface TrainAnnouncement {
  train?: string;
  direction?: 'departure' | 'arrival';
  operator?: string;
  product?: string;
  trafficType?: string;
  from: string[];
  to: string[];
  track?: string;
  advertisedTime?: string;
  estimatedTime?: string;
  estimatedTimeIsPreliminary?: boolean;
  actualTime?: string;
  /** null when there is no basis for a delay, which means unknown rather than on time. */
  delayMinutes: number | null;
  delayBasis: DelayBasis;
  canceled: boolean;
  deviations: string[];
  otherInformation: string[];
  lastUpdated?: string;
}

export interface TrainMessage {
  eventId?: string;
  eventType?: string;
  header?: string;
  description?: string;
  /** Whether a header or description was published; some events have neither, only type, times and locations. */
  hasPublicText: boolean;
  /** This server's reading: EventState is 1 and the event does not look ended (see hasEnded). */
  active: boolean;
  /** EventState as published by the API: 1 = ongoing, 0 = ended. */
  eventState?: number;
  startTime?: string;
  endTime?: string;
  expectedEndTime?: string;
  lastUpdated?: string;
  /** When the public message behind header and description was last modified. */
  messageLastUpdated?: string;
  counties: number[];
  /** Of an active event: from impacts that have not ended, or from those that end last if all have ended. */
  affectedLocations: string[];
  fromLocations: string[];
  toLocations: string[];
}

export interface RailwayEventSection {
  from?: string;
  to?: string;
  via?: string;
  /** Locations between from and to, in timetable order. */
  intermediate: string[];
}

export interface RailwayEvent {
  eventId?: string;
  status?: string;
  reasonCode?: string;
  operativeEventId?: string;
  active: boolean;
  startTime?: string;
  endTime?: string;
  createdTime?: string;
  lastUpdated?: string;
  version?: number;
  sections: RailwayEventSection[];
  locations: string[];
}

export interface RoadSituation {
  id?: string;
  situationId?: string;
  header?: string;
  message?: string;
  messageType?: string;
  messageCode?: string;
  severity?: string;
  severityCode?: number;
  roadNumber?: string;
  roadName?: string;
  locationDescriptor?: string;
  positionalDescription?: string;
  trafficRestriction?: string;
  temporaryLimit?: string;
  lanesRestricted?: number;
  affectedDirection?: string;
  startTime?: string;
  endTime?: string;
  validUntilFurtherNotice?: boolean;
  counties: number[];
  point?: { latitude: number; longitude: number };
  lineWgs84?: string;
  distanceKm?: number;
  webLink?: string;
  lastUpdated?: string;
}

export interface RoadWeatherStation {
  id?: number;
  name?: string;
  latitude?: number;
  longitude?: number;
  distanceKm?: number;
  sampleTime?: string;
  /** Minutes between the sample and `fetchedAt`. */
  ageMinutes?: number;
  airTemperatureC?: number;
  humidityPercent?: number;
  dewpointC?: number;
  visibilityMeters?: number;
  wind: Array<{ directionDegrees?: number; speedMs?: number }>;
  surface?: {
    temperatureC?: number;
    grip?: number;
    ice?: boolean;
    snow?: boolean;
    water?: boolean;
    iceDepthMm?: number;
    waterDepthMm?: number;
  };
  last10min?: {
    rain?: boolean;
    snow?: boolean;
    precipitationMm?: number;
    windAverageMs?: number;
    windMaxMs?: number;
  };
  precipitationType?: unknown;
}

export interface TrainPosition {
  train?: string;
  operationalTrainNumber?: string;
  departureDate?: string;
  latitude?: number;
  longitude?: number;
  distanceKm?: number;
  speedKmh?: number;
  bearingDegrees?: number;
  active?: boolean;
  timestamp?: string;
  ageMinutes?: number;
}

export interface ReplacementStop {
  name?: string;
  signature?: string;
  stopDescription?: string;
  /**
   * For a stop without a signature (off the railway network): the advertised station closest to it in a straight
   * line, within 5 km. It is not a claim that the stop replaces that station.
   */
  nearestStation?: { name: string; signature: string; distanceKm: number };
  destination?: string;
  latitude?: number;
  longitude?: number;
  plannedArrival?: string;
  expectedArrival?: string;
  actualArrival?: string;
  plannedDeparture?: string;
  expectedDeparture?: string;
  actualDeparture?: string;
  /** null when there is no basis for a delay, which means unknown rather than on time. */
  delayMinutes: number | null;
  /** Never "preliminary": the source has no such times. */
  delayBasis: DelayBasis;
  disembarkingOnly?: boolean;
  note?: string;
  connectsTo: string[];
}

export interface ReplacementTrip {
  id?: string;
  source?: string;
  description?: string;
  vehicleMode?: string;
  vehicleIdentifier?: string;
  status?: string;
  wheelchairAccessible?: boolean;
  /** Only ever true: the live source has so far sent false on every trip, so false is left out as it may just be a default. */
  toilet?: true;
  replacesTrains: Array<{ train?: string; departureDate?: string; product?: string }>;
  from?: string;
  to?: string;
  departureTime?: string;
  arrivalTime?: string;
  /** The stop at the requested station, when a station was given. */
  atStation?: ReplacementStop;
  stops: ReplacementStop[];
  lastUpdated?: string;
}
