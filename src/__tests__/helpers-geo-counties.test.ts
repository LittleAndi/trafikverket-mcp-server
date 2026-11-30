import { describe, expect, it } from 'vitest';
import { resolveCounty } from '../counties.js';
import { distanceKm, distanceToLineKm, parseWgs84Line, parseWgs84Point, validateCoordinates } from '../geo.js';

describe('geo helpers', () => {
  it('parses WKT points with longitude first', () => {
    expect(parseWgs84Point('POINT (11.9746 57.7089)')).toEqual({ latitude: 57.7089, longitude: 11.9746 });
    expect(parseWgs84Point('point(-1.5 -2.25)')).toEqual({ latitude: -2.25, longitude: -1.5 });
  });

  it('parses 3D WKT points, ignoring the Z value', () => {
    expect(parseWgs84Point('POINT Z (11.9746 57.7089 12.5)')).toEqual({ latitude: 57.7089, longitude: 11.9746 });
    expect(parseWgs84Point('POINT (11.9746 57.7089 0)')).toEqual({ latitude: 57.7089, longitude: 11.9746 });
    expect(parseWgs84Point('POINTZ(11.9746 57.7089 3)')).toEqual({ latitude: 57.7089, longitude: 11.9746 });
  });

  it('returns undefined for missing or non-point geometry', () => {
    expect(parseWgs84Point(undefined)).toBeUndefined();
    expect(parseWgs84Point('LINESTRING (1 2, 3 4)')).toBeUndefined();
  });

  it('computes great-circle distance', () => {
    const stockholm = { latitude: 59.3293, longitude: 18.0686 };
    const gothenburg = { latitude: 57.7089, longitude: 11.9746 };
    const km = distanceKm(stockholm, gothenburg);
    expect(km).toBeGreaterThan(385);
    expect(km).toBeLessThan(400);
    expect(distanceKm(stockholm, stockholm)).toBe(0);
  });

  it('parses WKT lines with longitude first', () => {
    const line = [
      { latitude: 57.5, longitude: 12 },
      { latitude: 57.6, longitude: 12.1 },
    ];
    expect(parseWgs84Line('LINESTRING (12 57.5, 12.1 57.6)')).toEqual(line);
    expect(parseWgs84Line('LINESTRING Z (12 57.5 3, 12.1 57.6 4)')).toEqual(line);
    expect(parseWgs84Line('POINT (12 57.5)')).toBeUndefined();
    expect(parseWgs84Line('LINESTRING (12 x, 12.1 57.6)')).toBeUndefined();
    expect(parseWgs84Line(undefined)).toBeUndefined();
  });

  it('measures the distance to the nearest part of a line', () => {
    const origin = { latitude: 57.5, longitude: 12 };
    const at = (latitude: number, longitude: number) => ({ latitude, longitude });
    // Passes 0.1 degrees north of the origin, with both ends far away.
    const passing = [at(57.6, 11), at(57.6, 13)];
    expect(distanceToLineKm(origin, passing)).toBeCloseTo(distanceKm(origin, at(57.6, 12)), 3);
    // Beyond the end of the line the end point is nearest.
    expect(distanceToLineKm(origin, [at(57.7, 12), at(57.9, 12)])).toBeCloseTo(distanceKm(origin, at(57.7, 12)), 6);
    // Several segments, a zero-length segment and a single point.
    expect(distanceToLineKm(origin, [at(58, 12), at(57.8, 12), at(57.8, 12), at(57.6, 12)])).toBeCloseTo(11.12, 1);
    expect(distanceToLineKm(origin, [at(57.6, 12)])).toBeCloseTo(11.12, 1);
    expect(distanceToLineKm(origin, [at(57, 12), at(58, 12)])).toBeCloseTo(0, 6);
  });

  it('validates coordinate ranges', () => {
    expect(() => validateCoordinates(91, 0)).toThrow(/Invalid latitude/);
    expect(() => validateCoordinates(0, 181)).toThrow(/Invalid longitude/);
    expect(() => validateCoordinates(59, 18)).not.toThrow();
  });
});

describe('resolveCounty', () => {
  it('resolves Swedish names regardless of case, diacritics and "län"', () => {
    expect(resolveCounty('Västra Götaland')).toBe(14);
    expect(resolveCounty('vastra gotaland')).toBe(14);
    expect(resolveCounty('Skåne län')).toBe(12);
    expect(resolveCounty('stockholm')).toBe(1);
  });

  it('resolves English aliases', () => {
    expect(resolveCounty('Scania')).toBe(12);
  });

  it('accepts numeric codes as numbers or strings', () => {
    expect(resolveCounty(14)).toBe(14);
    expect(resolveCounty('25')).toBe(25);
  });

  it('rejects unknown counties and codes', () => {
    expect(() => resolveCounty('Atlantis')).toThrow(/Unknown county "Atlantis"/);
    expect(() => resolveCounty(99)).toThrow(/Unknown county code 99/);
  });
});
