/**
 * Pure 24-hour day/night celestial & atmosphere palette calculations for TideIsle.
 * Drives sun/moon arcs, sky dome shader, lighting, fog, ocean tint, and night landmarks.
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

// Keyframed atmosphere presets across 24 hours (RGB in 0..1)
const KEYFRAMES = [
  {
    hour: 0.0, // Midnight
    skyZenith: [0.025, 0.055, 0.145],
    skyHorizon: [0.08, 0.14, 0.27],
    sunGlow: [0.42, 0.56, 0.85],
    fog: [0.068, 0.12, 0.235],
    oceanDeep: [0.02, 0.072, 0.175],
    oceanShallow: [0.055, 0.22, 0.34],
    oceanFoam: [0.68, 0.78, 0.92],
    sunLight: [0.35, 0.42, 0.6],
    moonLight: [0.68, 0.82, 1.0],
    hemiSky: [0.22, 0.33, 0.58],
    hemiGround: [0.09, 0.12, 0.18],
    cloudTint: [0.26, 0.34, 0.52],
  },
  {
    hour: 5.2, // Pre-dawn
    skyZenith: [0.06, 0.09, 0.22],
    skyHorizon: [0.42, 0.24, 0.33],
    sunGlow: [0.95, 0.48, 0.32],
    fog: [0.24, 0.19, 0.28],
    oceanDeep: [0.03, 0.09, 0.19],
    oceanShallow: [0.11, 0.26, 0.34],
    oceanFoam: [0.85, 0.76, 0.78],
    sunLight: [0.95, 0.52, 0.34],
    moonLight: [0.45, 0.58, 0.85],
    hemiSky: [0.38, 0.31, 0.48],
    hemiGround: [0.14, 0.12, 0.16],
    cloudTint: [0.78, 0.49, 0.5],
  },
  {
    hour: 6.4, // Sunrise Golden Hour
    skyZenith: [0.16, 0.34, 0.64],
    skyHorizon: [0.98, 0.63, 0.4],
    sunGlow: [1.0, 0.8, 0.48],
    fog: [0.76, 0.62, 0.56],
    oceanDeep: [0.04, 0.2, 0.36],
    oceanShallow: [0.12, 0.55, 0.58],
    oceanFoam: [1.0, 0.94, 0.88],
    sunLight: [1.0, 0.76, 0.52],
    moonLight: [0.2, 0.3, 0.5],
    hemiSky: [0.68, 0.62, 0.72],
    hemiGround: [0.32, 0.26, 0.22],
    cloudTint: [1.0, 0.8, 0.65],
  },
  {
    hour: 9.5, // Bright Morning
    skyZenith: [0.12, 0.45, 0.84],
    skyHorizon: [0.66, 0.86, 0.97],
    sunGlow: [1.0, 0.96, 0.86],
    fog: [0.64, 0.82, 0.93],
    oceanDeep: [0.02, 0.24, 0.48],
    oceanShallow: [0.06, 0.68, 0.68],
    oceanFoam: [0.97, 0.99, 1.0],
    sunLight: [1.0, 0.96, 0.88],
    moonLight: [0.15, 0.2, 0.35],
    hemiSky: [0.62, 0.82, 0.98],
    hemiGround: [0.36, 0.38, 0.3],
    cloudTint: [0.98, 0.99, 1.0],
  },
  {
    hour: 13.0, // High Noon
    skyZenith: [0.09, 0.4, 0.82],
    skyHorizon: [0.62, 0.85, 0.98],
    sunGlow: [1.0, 0.98, 0.9],
    fog: [0.62, 0.82, 0.94],
    oceanDeep: [0.015, 0.22, 0.46],
    oceanShallow: [0.04, 0.72, 0.71],
    oceanFoam: [0.98, 1.0, 1.0],
    sunLight: [1.0, 0.98, 0.92],
    moonLight: [0.1, 0.15, 0.25],
    hemiSky: [0.66, 0.85, 1.0],
    hemiGround: [0.4, 0.41, 0.34],
    cloudTint: [1.0, 1.0, 1.0],
  },
  {
    hour: 16.3, // Warm Afternoon
    skyZenith: [0.14, 0.42, 0.78],
    skyHorizon: [0.82, 0.8, 0.78],
    sunGlow: [1.0, 0.88, 0.64],
    fog: [0.74, 0.77, 0.8],
    oceanDeep: [0.025, 0.21, 0.42],
    oceanShallow: [0.07, 0.62, 0.62],
    oceanFoam: [0.98, 0.96, 0.92],
    sunLight: [1.0, 0.89, 0.72],
    moonLight: [0.15, 0.22, 0.35],
    hemiSky: [0.64, 0.76, 0.88],
    hemiGround: [0.36, 0.33, 0.26],
    cloudTint: [1.0, 0.93, 0.84],
  },
  {
    hour: 17.75, // Iconic Golden Hour Sunset
    skyZenith: [0.15, 0.26, 0.56],
    skyHorizon: [1.0, 0.54, 0.28],
    sunGlow: [1.0, 0.74, 0.34],
    fog: [0.74, 0.52, 0.45],
    oceanDeep: [0.045, 0.16, 0.32],
    oceanShallow: [0.12, 0.48, 0.52],
    oceanFoam: [1.0, 0.91, 0.81],
    sunLight: [1.0, 0.66, 0.36],
    moonLight: [0.28, 0.38, 0.62],
    hemiSky: [0.7, 0.54, 0.58],
    hemiGround: [0.32, 0.23, 0.18],
    cloudTint: [1.0, 0.7, 0.48],
  },
  {
    hour: 19.1, // Deep Dusk / Violet Twilight
    skyZenith: [0.05, 0.08, 0.22],
    skyHorizon: [0.46, 0.22, 0.32],
    sunGlow: [0.92, 0.38, 0.26],
    fog: [0.21, 0.16, 0.28],
    oceanDeep: [0.025, 0.075, 0.18],
    oceanShallow: [0.08, 0.22, 0.32],
    oceanFoam: [0.74, 0.66, 0.76],
    sunLight: [0.85, 0.38, 0.28],
    moonLight: [0.48, 0.62, 0.92],
    hemiSky: [0.28, 0.24, 0.46],
    hemiGround: [0.1, 0.09, 0.15],
    cloudTint: [0.62, 0.36, 0.46],
  },
  {
    hour: 20.6, // Nightfall
    skyZenith: [0.028, 0.06, 0.155],
    skyHorizon: [0.085, 0.148, 0.285],
    sunGlow: [0.42, 0.56, 0.85],
    fog: [0.072, 0.125, 0.245],
    oceanDeep: [0.022, 0.076, 0.182],
    oceanShallow: [0.058, 0.23, 0.35],
    oceanFoam: [0.7, 0.8, 0.93],
    sunLight: [0.35, 0.42, 0.6],
    moonLight: [0.7, 0.84, 1.0],
    hemiSky: [0.23, 0.34, 0.6],
    hemiGround: [0.09, 0.12, 0.18],
    cloudTint: [0.28, 0.36, 0.54],
  },
  {
    hour: 24.0, // Midnight wrap
    skyZenith: [0.025, 0.055, 0.145],
    skyHorizon: [0.08, 0.14, 0.27],
    sunGlow: [0.42, 0.56, 0.85],
    fog: [0.068, 0.12, 0.235],
    oceanDeep: [0.02, 0.072, 0.175],
    oceanShallow: [0.055, 0.22, 0.34],
    oceanFoam: [0.68, 0.78, 0.92],
    sunLight: [0.35, 0.42, 0.6],
    moonLight: [0.68, 0.82, 1.0],
    hemiSky: [0.22, 0.33, 0.58],
    hemiGround: [0.09, 0.12, 0.18],
    cloudTint: [0.26, 0.34, 0.52],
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
  // Smooth cosine easing between keyframes
  const t = 0.5 - 0.5 * Math.cos(rawT * Math.PI);

  return {
    skyZenith: lerpColor(k0.skyZenith, k1.skyZenith, t),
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
    cloudTint: lerpColor(k0.cloudTint, k1.cloudTint, t),
  };
}

/**
 * Computes full celestial vectors, lighting intensities, and colors for any hour [0, 24).
 * Sun rises at ~06:00 (East/+X), peaks at 12:00 (South-East high sky), sets at ~18:00 (West-SW/-X,+Z).
 */
export function getCelestialState(hours) {
  const h = normalizeHours(hours);
  const sunAngle = ((h - 6) / 24) * Math.PI * 2; // 0 at 06:00, PI/2 at 12:00, PI at 18:00

  // Tilt the celestial arc toward South (+Z) so sunset rakes dramatically across the bay & lighthouse
  const orbitTilt = 0.52;
  const sunX = Math.cos(sunAngle);
  const sunY = Math.sin(sunAngle);
  const sunZ = Math.sin(sunAngle) * Math.sin(orbitTilt) + 0.52 * Math.sin(sunAngle * 0.5);

  const sunLen = Math.hypot(sunX, sunY, sunZ) || 1;
  const sunDir = [sunX / sunLen, sunY / sunLen, sunZ / sunLen];

  // Moon tracks nearly opposite the sun with a scenic southern elevation
  const moonAngle = sunAngle + Math.PI + 0.14;
  const moonX = Math.cos(moonAngle);
  const moonY = Math.sin(moonAngle);
  const moonZ = Math.sin(moonAngle) * 0.36 + 0.26;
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
  const sunLightIntensity = smoothstep(-0.06, 0.14, sunElevation) * (1.85 + 0.7 * smoothstep(0.15, 0.7, sunElevation));
  const moonLightIntensity = smoothstep(-0.04, 0.22, moonElevation) * 0.92 * nightFactor;

  const hemiIntensity = lerp(0.52, 0.96, dayFactor) + sunsetFactor * 0.24;
  const fogDensity = lerp(0.0020, 0.00145, dayFactor) + sunsetFactor * 0.00042;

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
