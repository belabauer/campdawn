/**
 * Solar position from NOAA's published spreadsheet formulas (after Meeus,
 * "Astronomical Algorithms"), accurate to about 0.01° for 1800–2100.
 * Written from the published equations; no reference code copied.
 */
import { DEG } from './geo.ts';

export interface SunPosition {
  /** Degrees clockwise from true north. */
  azimuth: number;
  /** True (geometric) elevation of the sun's centre, degrees, without refraction. */
  elevation: number;
  declination: number;
  /** Equation of time, minutes. */
  equationOfTime: number;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

export function sunPosition(ms: number, lat: number, lon: number): SunPosition {
  const jd = ms / 86400000 + 2440587.5;
  const T = (jd - 2451545) / 36525;

  const L0 = mod(280.46646 + T * (36000.76983 + T * 0.0003032), 360); // mean longitude
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T); // mean anomaly
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T); // orbit eccentricity
  const Mr = M * DEG;
  const C =
    Math.sin(Mr) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
    Math.sin(2 * Mr) * (0.019993 - 0.000101 * T) +
    Math.sin(3 * Mr) * 0.000289; // equation of centre
  const trueLong = L0 + C;
  const omega = (125.04 - 1934.136 * T) * DEG;
  const appLong = (trueLong - 0.00569 - 0.00478 * Math.sin(omega)) * DEG;
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = (eps0 + 0.00256 * Math.cos(omega)) * DEG; // corrected obliquity

  const decl = Math.asin(Math.sin(eps) * Math.sin(appLong));

  const y = Math.tan(eps / 2) ** 2;
  const L0r = L0 * DEG;
  const eqTime =
    (4 / DEG) *
    (y * Math.sin(2 * L0r) -
      2 * e * Math.sin(Mr) +
      4 * e * y * Math.sin(Mr) * Math.cos(2 * L0r) -
      0.5 * y * y * Math.sin(4 * L0r) -
      1.25 * e * e * Math.sin(2 * Mr));

  const minutesUtc = mod(ms, 86400000) / 60000;
  const trueSolarTime = mod(minutesUtc + eqTime + 4 * lon, 1440);
  const ha = (trueSolarTime / 4 - 180) * DEG; // hour angle

  const phi = lat * DEG;
  const cosZen = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(ha);
  const zenith = Math.acos(Math.max(-1, Math.min(1, cosZen)));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi));

  return {
    azimuth: mod(az / DEG + 180, 360),
    elevation: 90 - zenith / DEG,
    declination: decl / DEG,
    equationOfTime: eqTime,
  };
}

/** Standard-atmosphere pressure (kPa) at an altitude in metres. */
export function pressureAtAltitude(altM: number): number {
  return 101.325 * Math.pow(1 - 2.25577e-5 * altM, 5.25588);
}

/**
 * Atmospheric refraction (degrees) for a true elevation, Saemundsson's formula,
 * scaled for pressure (kPa) and temperature (°C). Clamped below −1.9°, where
 * the formula stops being meaningful.
 */
export function refraction(trueElevDeg: number, pressureKPa = 101.0, tempC = 10): number {
  const h = Math.max(trueElevDeg, -1.9);
  const r = 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * DEG); // arc-minutes
  return (Math.max(r, 0) * (pressureKPa / 101) * (283 / (273 + tempC))) / 60;
}

/** Sun's angular semi-diameter, degrees. */
export const SUN_SEMI_DIAMETER = 0.266;
