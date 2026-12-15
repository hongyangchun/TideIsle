/**
 * Pure 24-hour day/night celestial & atmosphere palette calculations for TideIsle.
 * Drives sun/moon arcs, multi-stop sky dome shader, lighting, fog, ocean tint, and night landmarks.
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

export function getTimePhase(hours) {
  const h = normalizeHours(hours);
  if (h >= 4.75 && h < 6.5) return { id: 'dawn', zh: '黎明', en: 'Dawn' };
  if (h >= 6.5 && h < 10.0) return { id: 'morning', zh: '清晨', en: 'Morning' };
  if (h >= 10.0 && h < 16.25) return { id: 'day', zh: '白昼', en: 'Daytime' };
  if (h >= 16.25 && h < 18.85) return { id: 'dusk', zh: '黄昏', en: 'Golden Hour' };
  if (h >= 18.85 && h < 20.5) return { id: 'twilight', zh: '暮色', en: 'Twilight' };
  return { id: 'night', zh: '深夜', en: 'Starlit Night' };
}

function lerpColor(c1, c2, t) {
  return [
    lerp(c1[0], c2[0], t),
    lerp(c1[1], c2[1], t),
    lerp(c1[2], c2[2], t),
  ];
}

// Multi-stop atmosphere keyframes across 24 hours (RGB in 0..1)
// Designed for natural golden-apricot -> peach-rose -> lavender -> deep cobalt gradients
// and luminous moonlit indigo nights.
const KEYFRAMES = [
  {
    hour: 0.0, // Midnight
    skyZenith: [0.032, 0.072, 0.195],
    skyMid: [0.068, 0.132, 0.295],
    skyHorizon: [0.125, 0.215, 0.385],
    sunGlow: [0.46, 0.62, 0.92],
    fog: [0.095, 0.165, 0.305],
    oceanDeep: [0.03, 0.105, 0.245],
    oceanShallow: [0.085, 0.315, 0.455],
    oceanFoam: [0.78, 0.86, 0.96],
    sunLight: [0.38, 0.46, 0.66],
    moonLight: [0.76, 0.88, 1.0],
    hemiSky: [0.34, 0.47, 0.76],
    hemiGround: [0.15, 0.18, 0.25],
    cloudTop: [0.42, 0.54, 0.78],
    cloudBottom: [0.14, 0.21, 0.37],
  },
  {
    hour: 5.2, // Pre-dawn pastel lilac & apricot
    skyZenith: [0.08, 0.14, 0.32],
    skyMid: [0.38, 0.29, 0.49],
    skyHorizon: [0.88, 0.58, 0.52],
    sunGlow: [1.0, 0.72, 0.48],
    fog: [0.44, 0.35, 0.46],
    oceanDeep: [0.04, 0.13, 0.27],
    oceanShallow: [0.14, 0.36, 0.44],
    oceanFoam: [0.92, 0.86, 0.88],
    sunLight: [1.0, 0.68, 0.46],
    moonLight: [0.55, 0.68, 0.92],
    hemiSky: [0.52, 0.46, 0.66],
    hemiGround: [0.22, 0.19, 0.24],
    cloudTop: [0.98, 0.75, 0.66],
    cloudBottom: [0.38, 0.33, 0.5],
  },
  {
    hour: 6.4, // Sunrise Golden Hour
    skyZenith: [0.16, 0.36, 0.68],
    skyMid: [0.58, 0.56, 0.74],
    skyHorizon: [1.0, 0.76, 0.52],
    sunGlow: [1.0, 0.88, 0.6],
    fog: [0.82, 0.73, 0.68],
    oceanDeep: [0.04, 0.22, 0.4],
    oceanShallow: [0.12, 0.6, 0.62],
    oceanFoam: [1.0, 0.96, 0.92],
    sunLight: [1.0, 0.82, 0.6],
    moonLight: [0.22, 0.32, 0.52],
    hemiSky: [0.74, 0.7, 0.82],
    hemiGround: [0.36, 0.31, 0.26],
    cloudTop: [1.0, 0.9, 0.76],
    cloudBottom: [0.58, 0.54, 0.68],
  },
  {
    hour: 9.5, // Bright Morning
    skyZenith: [0.12, 0.46, 0.85],
    skyMid: [0.38, 0.69, 0.94],
    skyHorizon: [0.72, 0.89, 0.98],
    sunGlow: [1.0, 0.97, 0.88],
    fog: [0.68, 0.85, 0.95],
    oceanDeep: [0.02, 0.25, 0.49],
    oceanShallow: [0.06, 0.7, 0.7],
    oceanFoam: [0.98, 0.99, 1.0],
    sunLight: [1.0, 0.97, 0.9],
    moonLight: [0.15, 0.2, 0.35],
    hemiSky: [0.64, 0.84, 0.98],
    hemiGround: [0.38, 0.4, 0.32],
    cloudTop: [1.0, 1.0, 1.0],
    cloudBottom: [0.72, 0.82, 0.92],
  },
  {
    hour: 13.0, // High Noon
    skyZenith: [0.09, 0.41, 0.83],
    skyMid: [0.34, 0.66, 0.93],
    skyHorizon: [0.68, 0.88, 0.98],
    sunGlow: [1.0, 0.98, 0.92],
    fog: [0.66, 0.84, 0.95],
    oceanDeep: [0.015, 0.23, 0.47],
    oceanShallow: [0.04, 0.74, 0.72],
    oceanFoam: [0.98, 1.0, 1.0],
    sunLight: [1.0, 0.98, 0.93],
    moonLight: [0.1, 0.15, 0.25],
    hemiSky: [0.68, 0.86, 1.0],
    hemiGround: [0.42, 0.43, 0.35],
    cloudTop: [1.0, 1.0, 1.0],
    cloudBottom: [0.74, 0.84, 0.94],
  },
  {
    hour: 16.4, // Luminous Warm Afternoon
    skyZenith: [0.13, 0.39, 0.76],
    skyMid: [0.48, 0.64, 0.84],
    skyHorizon: [0.95, 0.84, 0.72],
    sunGlow: [1.0, 0.91, 0.7],
    fog: [0.8, 0.79, 0.79],
    oceanDeep: [0.028, 0.22, 0.44],
    oceanShallow: [0.08, 0.65, 0.64],
    oceanFoam: [0.99, 0.97, 0.93],
    sunLight: [1.0, 0.9, 0.74],
    moonLight: [0.15, 0.22, 0.35],
    hemiSky: [0.68, 0.79, 0.9],
    hemiGround: [0.38, 0.35, 0.28],
    cloudTop: [1.0, 0.95, 0.86],
    cloudBottom: [0.64, 0.68, 0.8],
  },
  {
    hour: 17.65, // Painterly Golden Hour (Gold -> Peach -> Rose-Lilac -> Deep Blue)
    skyZenith: [0.12, 0.24, 0.54],
    skyMid: [0.68, 0.48, 0.64],
    skyHorizon: [1.0, 0.72, 0.44],
    sunGlow: [1.0, 0.85, 0.52],
    fog: [0.78, 0.63, 0.62],
    oceanDeep: [0.045, 0.18, 0.37],
    oceanShallow: [0.12, 0.54, 0.58],
    oceanFoam: [1.0, 0.94, 0.88],
    sunLight: [1.0, 0.76, 0.48],
    moonLight: [0.32, 0.44, 0.7],
    hemiSky: [0.74, 0.64, 0.74],
    hemiGround: [0.36, 0.29, 0.24],
    cloudTop: [1.0, 0.85, 0.68],
    cloudBottom: [0.54, 0.44, 0.62],
  },
  {
    hour: 19.05, // Soft Rose-Violet Twilight
    skyZenith: [0.055, 0.1, 0.27],
    skyMid: [0.34, 0.23, 0.45],
    skyHorizon: [0.74, 0.42, 0.46],
    sunGlow: [0.96, 0.56, 0.4],
    fog: [0.32, 0.25, 0.4],
    oceanDeep: [0.032, 0.1, 0.24],
    oceanShallow: [0.095, 0.28, 0.4],
    oceanFoam: [0.82, 0.76, 0.86],
    sunLight: [0.9, 0.52, 0.38],
    moonLight: [0.58, 0.72, 0.96],
    hemiSky: [0.38, 0.34, 0.58],
    hemiGround: [0.15, 0.14, 0.21],
    cloudTop: [0.84, 0.56, 0.6],
    cloudBottom: [0.24, 0.22, 0.4],
  },
  {
    hour: 20.6, // Starlit Moonlit Night
    skyZenith: [0.034, 0.076, 0.205],
    skyMid: [0.072, 0.138, 0.305],
    skyHorizon: [0.13, 0.22, 0.395],
    sunGlow: [0.46, 0.62, 0.92],
    fog: [0.098, 0.17, 0.31],
    oceanDeep: [0.032, 0.11, 0.25],
    oceanShallow: [0.088, 0.32, 0.46],
    oceanFoam: [0.78, 0.87, 0.96],
    sunLight: [0.38, 0.46, 0.66],
    moonLight: [0.76, 0.88, 1.0],
    hemiSky: [0.35, 0.48, 0.77],
    hemiGround: [0.15, 0.18, 0.25],
    cloudTop: [0.44, 0.56, 0.8],
    cloudBottom: [0.15, 0.22, 0.38],
  },
  {
    hour: 24.0, // Midnight wrap
    skyZenith: [0.032, 0.072, 0.195],
    skyMid: [0.068, 0.132, 0.295],
    skyHorizon: [0.125, 0.215, 0.385],
    sunGlow: [0.46, 0.62, 0.92],
    fog: [0.095, 0.165, 0.305],
    oceanDeep: [0.03, 0.105, 0.245],
    oceanShallow: [0.085, 0.315, 0.455],
    oceanFoam: [0.78, 0.86, 0.96],
    sunLight: [0.38, 0.46, 0.66],
    moonLight: [0.76, 0.88, 1.0],
    hemiSky: [0.34, 0.47, 0.76],
    hemiGround: [0.15, 0.18, 0.25],
    cloudTop: [0.42, 0.54, 0.78],
    cloudBottom: [0.14, 0.21, 0.37],
  },
];

function samplePalette(hours) {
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

  return {
    skyZenith: lerpColor(k0.skyZenith, k1.skyZenith, t),
    skyMid: lerpColor(k0.skyMid, k1.skyMid, t),
    skyHorizon: lerpColor(k0.skyHorizon, k1.skyHorizon, t),
    sunGlow: lerpColor(k0.sunGlow, k1.sunGlow, t),
    fog: lerpColor(k0.fog, k1.fog, t),
    oceanDeep: lerpColor(k0.oceanDeep, k1.oceanDeep, t),
    oceanShallow: lerpColor(k0.oceanShallow, k1.oceanShallow, t),
    oceanFoam: lerpColor(k0.oceanFoam, k1.oceanFoam, t),
    sunLight: lerpColor(k0.sunLight, k1.sunLight, t),
    moonLight: lerpColor(k0.moonLight, k1.moonLight, t),
    hemiSky: lerpColor(k0.hemiSky, k1.hemiSky, t),
    hemiGround: lerpColor(k0.hemiGround, k1.hemiGround, t),
    cloudTop: lerpColor(k0.cloudTop, k1.cloudTop, t),
    cloudBottom: lerpColor(k0.cloudBottom, k1.cloudBottom, t),
    // Backwards-compatible alias
    cloudTint: lerpColor(k0.cloudTop, k1.cloudTop, t),
  };
}

/**
 * Computes full celestial vectors, lighting intensities, and colors for any hour [0, 24).
 */
export function getCelestialState(hours) {
  const h = normalizeHours(hours);
  const sunAngle = ((h - 6) / 24) * Math.PI * 2; // 0 at 06:00, PI/2 at 12:00, PI at 18:00

  // Tilt sun arc toward South (+Z) so golden hour illuminates bay, palms, and lighthouse
  const orbitTilt = 0.52;
  const sunX = Math.cos(sunAngle);
  const sunY = Math.sin(sunAngle);
  const sunZ = Math.sin(sunAngle) * Math.sin(orbitTilt) + 0.52 * Math.sin(sunAngle * 0.5);

  const sunLen = Math.hypot(sunX, sunY, sunZ) || 1;
  const sunDir = [sunX / sunLen, sunY / sunLen, sunZ / sunLen];

  // Scenic lunar arc gliding over the South-West ocean horizon at night (high at midnight)
  const moonAngle = sunAngle + Math.PI;
  const moonX = -Math.cos(moonAngle) * 0.62 - 0.34;
  const moonY = Math.sin(moonAngle) * 0.92;
  const moonZ = Math.sin(moonAngle) * 0.32 + 0.34;
  const moonLen = Math.hypot(moonX, moonY, moonZ) || 1;
  const moonDir = [moonX / moonLen, moonY / moonLen, moonZ / moonLen];

  const sunElevation = sunDir[1];
  const moonElevation = moonDir[1];

  const dayFactor = smoothstep(-0.08, 0.22, sunElevation);
  const nightFactor = 1 - smoothstep(-0.18, 0.08, sunElevation);
  const sunsetFactor =
    smoothstep(-0.14, 0.04, sunElevation) * (1 - smoothstep(0.08, 0.36, sunElevation));

  // Lighthouse, cottage windows, pier lantern, campfire, fireflies turn on gracefully at golden hour & night
  const nightLightsIntensity = 1 - smoothstep(0.08, 0.28, sunElevation);

  // Stars visible during twilight and night
  const starOpacity = smoothstep(0.04, -0.14, sunElevation);

  // Key shadow-casting light switches smoothly between sun (day/dusk) and moon (night)
  const useMoonShadow = sunElevation < -0.02;
  const sunLightIntensity =
    smoothstep(-0.06, 0.14, sunElevation) * (1.9 + 0.65 * smoothstep(0.15, 0.7, sunElevation));
  const moonLightIntensity = smoothstep(-0.04, 0.22, moonElevation) * 1.22 * nightFactor;

  // Generous twilight & moonlight ambient fill so night landscapes remain legible and poetic
  const hemiIntensity = lerp(0.74, 0.98, dayFactor) + sunsetFactor * 0.22;
  const fogDensity = lerp(0.00175, 0.00142, dayFactor) + sunsetFactor * 0.00034;

  const palette = samplePalette(h);
  const phase = getTimePhase(h);

  return {
    hours: h,
    formattedTime: formatTime(h),
    phase,
    sunDir,
    moonDir,
    sunElevation,
    moonElevation,
    dayFactor,
    nightFactor,
    sunsetFactor,
    nightLightsIntensity,
    starOpacity,
    useMoonShadow,
    sunLightIntensity,
    moonLightIntensity,
    hemiIntensity,
    fogDensity,
    palette,
  };
}
