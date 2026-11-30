import { TrafikverketClientError } from './errors.js';

export interface LatLon {
  latitude: number;
  longitude: number;
}

const NUM = String.raw`-?\d+(?:\.\d+)?`;
/** Matches 2D and 3D points ("POINT (x y)", "POINT (x y z)", "POINT Z (x y z)"); any Z/M value is ignored. */
const WKT_POINT = new RegExp(String.raw`POINT\s*(?:[ZM]{1,2}\s*)?\(\s*(${NUM})\s+(${NUM})(?:\s+${NUM}){0,2}\s*\)`, 'i');

/**
 * Parses a WGS 84 WKT point as returned by the API, e.g. "POINT (11.9746 57.7089)" or the 3D
 * "POINT Z (11.9746 57.7089 12.5)" used by TrainPosition.
 * WKT order is longitude first, then latitude.
 */
export function parseWgs84Point(wkt: string | undefined): LatLon | undefined {
  if (!wkt) return undefined;
  const match = WKT_POINT.exec(wkt);
  if (!match) return undefined;
  return { longitude: Number(match[1]), latitude: Number(match[2]) };
}

const WKT_LINE = /^\s*LINESTRING\s*(?:[ZM]{1,2}\s*)?\(([^()]+)\)\s*$/i;

/**
 * Parses a WGS 84 WKT line as returned by the API, e.g. "LINESTRING (11.97 57.70, 11.98 57.71)".
 * Coordinates are longitude first; any Z/M value is ignored.
 */
export function parseWgs84Line(wkt: string | undefined): LatLon[] | undefined {
  const match = wkt ? WKT_LINE.exec(wkt) : null;
  if (!match) return undefined;
  const points = match[1].split(',').map((pair) => {
    const [longitude, latitude] = pair.trim().split(/\s+/).map(Number);
    return { latitude, longitude };
  });
  return points.every((p) => Number.isFinite(p.latitude) && Number.isFinite(p.longitude)) ? points : undefined;
}

/** Great-circle distance between two points in kilometres (haversine). */
export function distanceKm(a: LatLon, b: LatLon): number {
  const earthRadiusKm = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadiusKm * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Distance in kilometres from a point to the nearest part of a line (Infinity for an empty line).
 * The nearest spot on each segment is found on a plane around the origin, then measured with distanceKm.
 */
export function distanceToLineKm(origin: LatLon, line: LatLon[]): number {
  if (line.length === 1) return distanceKm(origin, line[0]);
  const lonScale = Math.cos((origin.latitude * Math.PI) / 180);
  let nearest = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const ax = (a.longitude - origin.longitude) * lonScale;
    const ay = a.latitude - origin.latitude;
    const dx = (b.longitude - a.longitude) * lonScale;
    const dy = b.latitude - a.latitude;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / lengthSquared));
    const spot = {
      latitude: a.latitude + t * dy,
      longitude: a.longitude + t * (b.longitude - a.longitude),
    };
    nearest = Math.min(nearest, distanceKm(origin, spot));
  }
  return nearest;
}

export function validateCoordinates(latitude: number, longitude: number): void {
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new TrafikverketClientError(`Invalid latitude ${latitude}: must be between -90 and 90`);
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new TrafikverketClientError(`Invalid longitude ${longitude}: must be between -180 and 180`);
  }
}

/** Rounds to one decimal place; used for distances in tool output. */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
