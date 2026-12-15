/**
 * Pure 24-hour day/night celestial & atmosphere palette calculations for TideIsle.
 * Drives sun/moon arcs, multi-stop sky dome shader, lighting, fog, ocean tint, and night landmarks.
 * Provides both immutable snapshot getCelestialState() and zero-allocation computeCelestialState().
 */

import { clamp, lerp, smoothstep } from './islandMath.js';

export const DEFAULT_START_HOUR = 17.35; // 17:21 Luminous Golden Hour dusk
export const DEFAULT_CYCLE_SPEED = 0.22; // Hours per real second (~109s full 24h day)

export function normalizeHours(hours) {
  if (!Number.isFinite(hours)) return DEFAULT_START_HOUR;
  const mod = hours % 24;
  return mod < 0 ? mod + 24 : mod;
}

export function formatTime(hours) {
  const hNorm = normalizeHours(hours);
  const totalMinutes = Math.floor(hNorm * 60 + 1e-6) % (24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

const PHASES = Object.freeze({
  dawn: Object.freeze({ id: 'dawn', zh: '黎明', en: 'Dawn' }),
  morning: Object.freeze({ id: 'morning', zh: '清晨', en: 'Morning' }),
  day: Object.freeze({ id: 'day', zh: '白昼', en: 'Daytime' }),
  dusk: Object.freeze({ id: 'dusk', zh: '黄昏', en: 'Golden Hour' }),
  twilight: Object.freeze({ id: 'twilight', zh: '暮色', en: 'Twilight' }),
  night: Object.freeze({ id: 'night', zh: '深夜', en: 'Starlit Night' }),
});

export function getTimePhase(hours) {
  const h = normalizeHours(hours);
  if (h >= 4.75 && h < 6.5) return PHASES.dawn;
  if (h >= 6.5 && h < 10.0) return PHASES.morning;
  if (h >= 10.0 && h < 16.25) return PHASES.day;
  if (h >= 16.25 && h < 18.85) return PHASES.dusk;
  if (h >= 18.85 && h < 20.5) return PHASES.twilight;
  return PHASES.night;
}

function lerpColorInto(out, c1, c2, t) {
  out[0] = lerp(c1[0], c2[0], t);
  out[1] = lerp(c1[1], c2[1], t);
  out[2] = lerp(c1[2], c2[2], t);
  return out;
}

// Calibrated for proper linear + ACESFilmic tone mapping + sRGB output across terrain, sky, clouds, and ocean.
const KEYFRAMES = [
  {
    hour: 0.0, // Midnight
    skyZenith: [0.024, 0.052, 0.135],
    skyMid: [0.052, 0.098, 0.215],
    skyHorizon: [0.095, 0.158, 0.295],
    sunGlow: [0.42, 0.58, 0.88],
    fog: [0.088, 0.148, 0.275],
    oceanDeep: [0.026, 0.082, 0.195],
    oceanShallow: [0.072, 0.245, 0.375],
    oceanFoam: [0.74, 0.83, 0.94],
    sunLight: [0.38, 0.46, 0.66],
    moonLight: [0.74, 0.86, 1.0],
    hemiSky: [0.3, 0.42, 0.7],
    hemiGround: [0.13, 0.16, 0.23],
    cloudTop: [0.32, 0.44, 0.68],
    cloudBottom: [0.1, 0.16, 0.3],
  },
  {
    hour: 5.2, // Pre-dawn pastel lilac & apricot
    skyZenith: [0.075, 0.125, 0.28],
    skyMid: [0.34, 0.25, 0.44],
    skyHorizon: [0.84, 0.52, 0.46],
    sunGlow: [1.0, 0.68, 0.44],
    fog: [0.46, 0.36, 0.44],
    oceanDeep: [0.036, 0.11, 0.24],
    oceanShallow: [0.13, 0.32, 0.4],
    oceanFoam: [0.9, 0.84, 0.86],
    sunLight: [1.0, 0.68, 0.46],
    moonLight: [0.55, 0.68, 0.92],
    hemiSky: [0.5, 0.44, 0.64],
    hemiGround: [0.2, 0.18, 0.23],
    cloudTop: [0.96, 0.72, 0.62],
    cloudBottom: [0.34, 0.29, 0.46],
  },
  {
    hour: 6.4, // Sunrise Golden Hour
    skyZenith: [0.14, 0.34, 0.66],
    skyMid: [0.54, 0.52, 0.72],
    skyHorizon: [0.98, 0.72, 0.46],
    sunGlow: [1.0, 0.86, 0.56],
    fog: [0.82, 0.71, 0.64],
    oceanDeep: [0.038, 0.19, 0.38],
    oceanShallow: [0.11, 0.54, 0.58],
    oceanFoam: [0.98, 0.95, 0.9],
    sunLight: [1.0, 0.82, 0.6],
    moonLight: [0.22, 0.32, 0.52],
    hemiSky: [0.72, 0.68, 0.8],
    hemiGround: [0.34, 0.3, 0.25],
    cloudTop: [1.0, 0.88, 0.74],
    cloudBottom: [0.54, 0.5, 0.64],
  },
  {
    hour: 9.5, // Bright Morning
    skyZenith: [0.15, 0.45, 0.84],
    skyMid: [0.42, 0.71, 0.95],
    skyHorizon: [0.76, 0.9, 0.98],
    sunGlow: [1.0, 0.96, 0.86],
    fog: [0.72, 0.87, 0.96],
    oceanDeep: [0.035, 0.23, 0.47],
    oceanShallow: [0.08, 0.66, 0.66],
    oceanFoam: [0.96, 0.98, 1.0],
    sunLight: [1.0, 0.97, 0.9],
    moonLight: [0.15, 0.2, 0.35],
    hemiSky: [0.64, 0.84, 0.98],
    hemiGround: [0.38, 0.4, 0.32],
    cloudTop: [0.99, 0.99, 1.0],
    cloudBottom: [0.68, 0.79, 0.9],
  },
  {
    hour: 13.0, // High Noon
    skyZenith: [0.13, 0.42, 0.83],
    skyMid: [0.38, 0.69, 0.94],
    skyHorizon: [0.74, 0.89, 0.98],
    sunGlow: [1.0, 0.98, 0.9],
    fog: [0.7, 0.86, 0.96],
    oceanDeep: [0.03, 0.21, 0.45],
    oceanShallow: [0.06, 0.69, 0.68],
    oceanFoam: [0.97, 0.99, 1.0],
    sunLight: [1.0, 0.98, 0.93],
    moonLight: [0.1, 0.15, 0.25],
    hemiSky: [0.68, 0.86, 1.0],
    hemiGround: [0.42, 0.43, 0.35],
    cloudTop: [1.0, 1.0, 1.0],
    cloudBottom: [0.7, 0.81, 0.92],
  },
  {
    hour: 16.4, // Luminous Warm Afternoon
    skyZenith: [0.14, 0.38, 0.74],
    skyMid: [0.46, 0.62, 0.82],
    skyHorizon: [0.94, 0.81, 0.68],
    sunGlow: [1.0, 0.9, 0.66],
    fog: [0.82, 0.78, 0.75],
    oceanDeep: [0.036, 0.2, 0.41],
    oceanShallow: [0.09, 0.6, 0.6],
    oceanFoam: [0.98, 0.96, 0.92],
    sunLight: [1.0, 0.9, 0.74],
    moonLight: [0.15, 0.22, 0.35],
    hemiSky: [0.68, 0.79, 0.9],
    hemiGround: [0.38, 0.35, 0.28],
    cloudTop: [1.0, 0.94, 0.84],
    cloudBottom: [0.58, 0.63, 0.76],
  },
  {
    hour: 17.65, // Painterly Golden Hour (Gold -> Peach -> Rose-Lilac -> Deep Blue)
    skyZenith: [0.11, 0.21, 0.47],
    skyMid: [0.58, 0.41, 0.56],
    skyHorizon: [0.96, 0.63, 0.36],
    sunGlow: [1.0, 0.82, 0.46],
    fog: [0.78, 0.59, 0.52],
    oceanDeep: [0.045, 0.15, 0.32],
    oceanShallow: [0.12, 0.47, 0.52],
    oceanFoam: [0.98, 0.92, 0.85],
    sunLight: [1.0, 0.76, 0.48],
    moonLight: [0.32, 0.44, 0.7],
    hemiSky: [0.74, 0.64, 0.74],
    hemiGround: [0.36, 0.29, 0.24],
    cloudTop: [1.0, 0.82, 0.62],
    cloudBottom: [0.46, 0.37, 0.54],
  },
  {
    hour: 19.05, // Soft Rose-Violet Twilight
    skyZenith: [0.045, 0.085, 0.23],
    skyMid: [0.29, 0.19, 0.39],
    skyHorizon: [0.68, 0.37, 0.41],
    sunGlow: [0.94, 0.52, 0.36],
    fog: [0.32, 0.24, 0.36],
    oceanDeep: [0.03, 0.088, 0.21],
    oceanShallow: [0.088, 0.24, 0.35],
    oceanFoam: [0.78, 0.72, 0.82],
    sunLight: [0.9, 0.52, 0.38],
    moonLight: [0.58, 0.72, 0.96],
    hemiSky: [0.38, 0.34, 0.58],
    hemiGround: [0.15, 0.14, 0.21],
    cloudTop: [0.78, 0.5, 0.54],
    cloudBottom: [0.2, 0.18, 0.35],
  },
  {
    hour: 20.6, // Starlit Moonlit Night
    skyZenith: [0.026, 0.056, 0.145],
    skyMid: [0.056, 0.104, 0.225],
    skyHorizon: [0.1, 0.165, 0.305],
    sunGlow: [0.42, 0.58, 0.88],
    fog: [0.092, 0.152, 0.282],
    oceanDeep: [0.028, 0.086, 0.2],
    oceanShallow: [0.076, 0.255, 0.385],
    oceanFoam: [0.75, 0.84, 0.95],
    sunLight: [0.38, 0.46, 0.66],
    moonLight: [0.74, 0.86, 1.0],
    hemiSky: [0.31, 0.43, 0.71],
    hemiGround: [0.13, 0.16, 0.23],
    cloudTop: [0.34, 0.46, 0.7],
    cloudBottom: [0.11, 0.17, 0.31],
  },
  {
    hour: 24.0, // Midnight wrap
    skyZenith: [0.024, 0.052, 0.135],
    skyMid: [0.052, 0.098, 0.215],
    skyHorizon: [0.095, 0.158, 0.295],
    sunGlow: [0.42, 0.58, 0.88],
    fog: [0.088, 0.148, 0.275],
    oceanDeep: [0.026, 0.082, 0.195],
    oceanShallow: [0.072, 0.245, 0.375],
    oceanFoam: [0.74, 0.83, 0.94],
    sunLight: [0.38, 0.46, 0.66],
    moonLight: [0.74, 0.86, 1.0],
    hemiSky: [0.3, 0.42, 0.7],
    hemiGround: [0.13, 0.16, 0.23],
    cloudTop: [0.32, 0.44, 0.68],
    cloudBottom: [0.1, 0.16, 0.3],
  },
];

/**
 * Allocates a reusable celestial state structure to avoid per-frame GC allocations.
 */
export function createCelestialStateBuffer() {
  const cloudTop = [0, 0, 0];
  return {
    hours: DEFAULT_START_HOUR,
    minuteBucket: -1,
    formattedTime: formatTime(DEFAULT_START_HOUR),
    phase: PHASES.dusk,
    sunDir: [0, 1, 0],
    moonDir: [0, -1, 0],
    sunElevation: 0,
    moonElevation: 0,
    dayFactor: 0,
    nightFactor: 0,
    sunsetFactor: 0,
    nightLightsIntensity: 0,
    starOpacity: 0,
    useMoonShadow: false,
    sunLightIntensity: 0,
    moonLightIntensity: 0,
    hemiIntensity: 0,
    fogDensity: 0,
    palette: {
      skyZenith: [0, 0, 0],
      skyMid: [0, 0, 0],
      skyHorizon: [0, 0, 0],
      sunGlow: [0, 0, 0],
      fog: [0, 0, 0],
      oceanDeep: [0, 0, 0],
      oceanShallow: [0, 0, 0],
      oceanFoam: [0, 0, 0],
      sunLight: [0, 0, 0],
      moonLight: [0, 0, 0],
      hemiSky: [0, 0, 0],
      hemiGround: [0, 0, 0],
      cloudTop,
      cloudBottom: [0, 0, 0],
      cloudTint: cloudTop,
    },
  };
}

function samplePaletteInto(outPalette, hours) {
  const h = normalizeHours(hours);
  let k0 = KEYFRAMES[0];
  let k1 = KEYFRAMES[KEYFRAMES.length - 1];

  for (let i = 0; i < KEYFRAMES.length - 1; i += 1) {
    if (h >= KEYFRAMES[i].hour && h <= KEYFRAMES[i + 1].hour) {
      k0 = KEYFRAMES[i];
      k1 = KEYFRAMES[i + 1];
      break;
    }
  }

  const span = Math.max(1e-5, k1.hour - k0.hour);
  const rawT = clamp((h - k0.hour) / span, 0, 1);
  const t = 0.5 - 0.5 * Math.cos(rawT * Math.PI);

  lerpColorInto(outPalette.skyZenith, k0.skyZenith, k1.skyZenith, t);
  lerpColorInto(outPalette.skyMid, k0.skyMid, k1.skyMid, t);
  lerpColorInto(outPalette.skyHorizon, k0.skyHorizon, k1.skyHorizon, t);
  lerpColorInto(outPalette.sunGlow, k0.sunGlow, k1.sunGlow, t);
  lerpColorInto(outPalette.fog, k0.fog, k1.fog, t);
  lerpColorInto(outPalette.oceanDeep, k0.oceanDeep, k1.oceanDeep, t);
  lerpColorInto(outPalette.oceanShallow, k0.oceanShallow, k1.oceanShallow, t);
  lerpColorInto(outPalette.oceanFoam, k0.oceanFoam, k1.oceanFoam, t);
  lerpColorInto(outPalette.sunLight, k0.sunLight, k1.sunLight, t);
  lerpColorInto(outPalette.moonLight, k0.moonLight, k1.moonLight, t);
  lerpColorInto(outPalette.hemiSky, k0.hemiSky, k1.hemiSky, t);
  lerpColorInto(outPalette.hemiGround, k0.hemiGround, k1.hemiGround, t);
  lerpColorInto(outPalette.cloudTop, k0.cloudTop, k1.cloudTop, t);
  lerpColorInto(outPalette.cloudBottom, k0.cloudBottom, k1.cloudBottom, t);
}

/**
 * Computes celestial vectors, lighting intensities, and colors into a reusable buffer (zero allocation).
 */
export function computeCelestialState(hours, out = createCelestialStateBuffer()) {
  const h = normalizeHours(hours);
  const sunAngle = ((h - 6) / 24) * Math.PI * 2;

  const orbitTilt = 0.52;
  const sunX = Math.cos(sunAngle);
  const sunY = Math.sin(sunAngle);
  const sunZ = Math.sin(sunAngle) * Math.sin(orbitTilt) + 0.52 * Math.sin(sunAngle * 0.5);
  const sunLen = Math.hypot(sunX, sunY, sunZ) || 1;
  out.sunDir[0] = sunX / sunLen;
  out.sunDir[1] = sunY / sunLen;
  out.sunDir[2] = sunZ / sunLen;

  const moonAngle = sunAngle + Math.PI;
  const moonX = -Math.cos(moonAngle) * 0.62 - 0.34;
  const moonY = Math.sin(moonAngle) * 0.92;
  const moonZ = Math.sin(moonAngle) * 0.32 + 0.34;
  const moonLen = Math.hypot(moonX, moonY, moonZ) || 1;
  out.moonDir[0] = moonX / moonLen;
  out.moonDir[1] = moonY / moonLen;
  out.moonDir[2] = moonZ / moonLen;

  const sunElevation = out.sunDir[1];
  const moonElevation = out.moonDir[1];

  const dayFactor = smoothstep(-0.08, 0.22, sunElevation);
  const nightFactor = 1 - smoothstep(-0.18, 0.08, sunElevation);
  const sunsetFactor =
    smoothstep(-0.14, 0.04, sunElevation) * (1 - smoothstep(0.08, 0.36, sunElevation));

  out.hours = h;
  const minuteBucket = Math.floor(h * 60 + 1e-6) % (24 * 60);
  if (minuteBucket !== out.minuteBucket) {
    out.minuteBucket = minuteBucket;
    out.formattedTime = formatTime(h);
  }
  out.phase = getTimePhase(h);
  out.sunElevation = sunElevation;
  out.moonElevation = moonElevation;
  out.dayFactor = dayFactor;
  out.nightFactor = nightFactor;
  out.sunsetFactor = sunsetFactor;
  out.nightLightsIntensity = 1 - smoothstep(0.08, 0.28, sunElevation);
  out.starOpacity = smoothstep(0.04, -0.14, sunElevation);
  out.useMoonShadow = sunElevation < -0.02;
  out.sunLightIntensity =
    smoothstep(-0.06, 0.14, sunElevation) * (1.9 + 0.65 * smoothstep(0.15, 0.7, sunElevation));
  out.moonLightIntensity = smoothstep(-0.04, 0.22, moonElevation) * 1.18 * nightFactor;
  out.hemiIntensity = lerp(0.72, 0.98, dayFactor) + sunsetFactor * 0.22;
  out.fogDensity = lerp(0.00175, 0.00142, dayFactor) + sunsetFactor * 0.00034;

  samplePaletteInto(out.palette, h);
  return out;
}

/**
 * Convenience function returning a fresh celestial state snapshot for tests and one-off calls.
 */
export function getCelestialState(hours) {
  return computeCelestialState(hours, createCelestialStateBuffer());
}
