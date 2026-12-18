/**
 * Pure 24-hour day/night celestial & atmosphere palette calculations for TideIsle.
 * Drives sun/moon arcs, multi-stop sky dome shader, lighting, fog, ocean tint, and night landmarks.
 * Provides both immutable snapshot getCelestialState() and zero-allocation computeCelestialState().
 */

import { clamp, lerp, smoothstep } from './islandMath.js';

export const DEFAULT_START_HOUR = 17.35; // 17:21 Photographic Golden Hour dusk
export const DEFAULT_CYCLE_SPEED = 0.10; // Hours per real second (~240s full 24h day)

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

/**
 * Lunar phase (F5). TideIsle has a single 24h loop and no day counter, so the synodic
 * month is compressed onto that loop (just as the 24h day is compressed into ~240s):
 * phase advances continuously and wraps at midnight with no visible jump
 * (phase(24) === phase(0)). The offset puts the full moon in the late evening.
 */
export const MOON_PHASE_PERIOD_HOURS = 24;
export const MOON_PHASE_OFFSET = 0.62;

/** Moon phase in [0,1): 0 new, 0.25 first quarter, 0.5 full, 0.75 last quarter. */
export function getMoonPhase(hours) {
  const h = normalizeHours(hours);
  const phase = (h / MOON_PHASE_PERIOD_HOURS + MOON_PHASE_OFFSET) % 1;
  return phase < 0 ? phase + 1 : phase;
}

/** Illuminated fraction in [0,1] of the moon disc for a phase in [0,1). */
export function getMoonIllumination(phase) {
  const p = ((phase % 1) + 1) % 1;
  return 0.5 - 0.5 * Math.cos(p * Math.PI * 2);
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

// Calibrated for photographic low-saturation realism with linear HDR + ACESFilmic + sRGB output.
// Eliminates uniform pastel lilac/rose-violet/pink-brown tints across dawn, dusk, day, and night.
const KEYFRAMES = [
  {
    hour: 0.0, // Deep Starlit Night (#081226 / #12233f / #23395a)
    skyZenith: [0.031, 0.071, 0.149],
    skyMid: [0.071, 0.137, 0.247],
    skyHorizon: [0.137, 0.224, 0.353],
    sunGlow: [0.36, 0.50, 0.76],
    fog: [0.059, 0.114, 0.200],
    oceanDeep: [0.059, 0.165, 0.271],
    oceanShallow: [0.106, 0.290, 0.345],
    oceanFoam: [0.561, 0.639, 0.710],
    sunLight: [0.34, 0.44, 0.62],
    moonLight: [0.663, 0.769, 0.918],
    hemiSky: [0.22, 0.32, 0.50],
    hemiGround: [0.07, 0.09, 0.13],
    cloudTop: [0.22, 0.31, 0.46],
    cloudBottom: [0.07, 0.11, 0.20],
  },
  {
    hour: 5.2, // Pre-dawn cool coastal blue-slate & warm horizon band
    skyZenith: [0.068, 0.132, 0.265],
    skyMid: [0.235, 0.325, 0.475],
    skyHorizon: [0.760, 0.560, 0.420],
    sunGlow: [0.98, 0.68, 0.40],
    fog: [0.43, 0.45, 0.50],
    oceanDeep: [0.058, 0.175, 0.305],
    oceanShallow: [0.145, 0.365, 0.425],
    oceanFoam: [0.80, 0.79, 0.78],
    sunLight: [0.98, 0.70, 0.45],
    moonLight: [0.52, 0.64, 0.84],
    hemiSky: [0.36, 0.44, 0.58],
    hemiGround: [0.14, 0.15, 0.16],
    cloudTop: [0.88, 0.70, 0.56],
    cloudBottom: [0.26, 0.32, 0.44],
  },
  {
    hour: 6.4, // Sunrise Coastal Mist & Peach-Gold Horizon (#1c3a66 / #5a7090 / #f0b384)
    skyZenith: [0.110, 0.227, 0.400],
    skyMid: [0.353, 0.439, 0.565],
    skyHorizon: [0.920, 0.702, 0.518],
    sunGlow: [1.0, 0.82, 0.50],
    fog: [0.74, 0.69, 0.64],
    oceanDeep: [0.071, 0.204, 0.333],
    oceanShallow: [0.184, 0.455, 0.502],
    oceanFoam: [0.93, 0.89, 0.84],
    sunLight: [1.0, 0.79, 0.54],
    moonLight: [0.24, 0.34, 0.50],
    hemiSky: [0.54, 0.62, 0.74],
    hemiGround: [0.24, 0.22, 0.18],
    cloudTop: [0.98, 0.84, 0.68],
    cloudBottom: [0.42, 0.48, 0.58],
  },
  {
    hour: 9.5, // Clear Natural Morning (#1b4f96 / #5f9bd6 / #b9d4e8)
    skyZenith: [0.114, 0.325, 0.605],
    skyMid: [0.380, 0.618, 0.845],
    skyHorizon: [0.735, 0.838, 0.912],
    sunGlow: [1.0, 0.95, 0.86],
    fog: [0.765, 0.839, 0.902],
    oceanDeep: [0.047, 0.245, 0.425],
    oceanShallow: [0.114, 0.555, 0.545],
    oceanFoam: [0.933, 0.949, 0.949],
    sunLight: [1.0, 0.950, 0.878],
    moonLight: [0.14, 0.20, 0.32],
    hemiSky: [0.50, 0.70, 0.89],
    hemiGround: [0.23, 0.24, 0.20],
    cloudTop: [0.96, 0.97, 0.98],
    cloudBottom: [0.58, 0.68, 0.79],
  },
  {
    hour: 13.0, // Crisp Photographic High Noon (clear azure sky, deep maritime ocean)
    skyZenith: [0.106, 0.310, 0.588],
    skyMid: [0.373, 0.608, 0.839],
    skyHorizon: [0.725, 0.831, 0.910],
    sunGlow: [1.0, 0.96, 0.88],
    fog: [0.765, 0.839, 0.902],
    oceanDeep: [0.043, 0.239, 0.420],
    oceanShallow: [0.110, 0.549, 0.541],
    oceanFoam: [0.933, 0.949, 0.949],
    sunLight: [1.0, 0.955, 0.890],
    moonLight: [0.10, 0.15, 0.25],
    hemiSky: [0.52, 0.71, 0.90],
    hemiGround: [0.24, 0.25, 0.20],
    cloudTop: [0.97, 0.98, 0.99],
    cloudBottom: [0.59, 0.69, 0.80],
  },
  {
    hour: 16.4, // Late Afternoon Natural Side-Light
    skyZenith: [0.115, 0.285, 0.535],
    skyMid: [0.355, 0.525, 0.720],
    skyHorizon: [0.840, 0.780, 0.685],
    sunGlow: [1.0, 0.86, 0.60],
    fog: [0.73, 0.76, 0.77],
    oceanDeep: [0.062, 0.230, 0.390],
    oceanShallow: [0.145, 0.520, 0.535],
    oceanFoam: [0.945, 0.935, 0.905],
    sunLight: [1.0, 0.86, 0.68],
    moonLight: [0.16, 0.22, 0.34],
    hemiSky: [0.50, 0.63, 0.79],
    hemiGround: [0.23, 0.22, 0.18],
    cloudTop: [0.98, 0.91, 0.80],
    cloudBottom: [0.46, 0.54, 0.66],
  },
  {
    hour: 17.65, // Photographic Golden Hour (#1e3a5f / #4d6584 cool slate mid / warm amber sun horizon)
    skyZenith: [0.118, 0.227, 0.373],
    skyMid: [0.302, 0.396, 0.518],
    skyHorizon: [0.860, 0.675, 0.485],
    sunGlow: [1.0, 0.71, 0.37],
    fog: [0.64, 0.63, 0.61],
    oceanDeep: [0.086, 0.220, 0.353],
    oceanShallow: [0.184, 0.482, 0.525],
    oceanFoam: [0.957, 0.902, 0.831],
    sunLight: [1.0, 0.698, 0.396],
    moonLight: [0.32, 0.44, 0.66],
    hemiSky: [0.44, 0.53, 0.68],
    hemiGround: [0.22, 0.19, 0.16],
    cloudTop: [1.0, 0.769, 0.541],
    cloudBottom: [0.357, 0.416, 0.537],
  },
  {
    hour: 19.05, // Coastal Blue Hour (#162a4a / #3a4e6e / muted slate-amber horizon)
    skyZenith: [0.086, 0.165, 0.290],
    skyMid: [0.227, 0.306, 0.431],
    skyHorizon: [0.540, 0.455, 0.440],
    sunGlow: [0.88, 0.54, 0.34],
    fog: [0.231, 0.290, 0.400],
    oceanDeep: [0.086, 0.196, 0.290],
    oceanShallow: [0.165, 0.329, 0.376],
    oceanFoam: [0.784, 0.800, 0.831],
    sunLight: [0.86, 0.55, 0.36],
    moonLight: [0.663, 0.769, 0.918],
    hemiSky: [0.28, 0.38, 0.56],
    hemiGround: [0.12, 0.14, 0.18],
    cloudTop: [0.50, 0.53, 0.62],
    cloudBottom: [0.18, 0.24, 0.36],
  },
  {
    hour: 20.6, // Starlit Moonlit Night (#081226 / #12233f / #23395a)
    skyZenith: [0.035, 0.076, 0.158],
    skyMid: [0.075, 0.144, 0.256],
    skyHorizon: [0.145, 0.232, 0.362],
    sunGlow: [0.36, 0.50, 0.76],
    fog: [0.064, 0.120, 0.208],
    oceanDeep: [0.062, 0.170, 0.278],
    oceanShallow: [0.110, 0.298, 0.354],
    oceanFoam: [0.575, 0.650, 0.720],
    sunLight: [0.34, 0.44, 0.62],
    moonLight: [0.663, 0.769, 0.918],
    hemiSky: [0.23, 0.33, 0.51],
    hemiGround: [0.07, 0.09, 0.13],
    cloudTop: [0.23, 0.32, 0.47],
    cloudBottom: [0.08, 0.12, 0.21],
  },
  {
    hour: 24.0, // Midnight wrap (exact match to 0.0)
    skyZenith: [0.031, 0.071, 0.149],
    skyMid: [0.071, 0.137, 0.247],
    skyHorizon: [0.137, 0.224, 0.353],
    sunGlow: [0.36, 0.50, 0.76],
    fog: [0.059, 0.114, 0.200],
    oceanDeep: [0.059, 0.165, 0.271],
    oceanShallow: [0.106, 0.290, 0.345],
    oceanFoam: [0.561, 0.639, 0.710],
    sunLight: [0.34, 0.44, 0.62],
    moonLight: [0.663, 0.769, 0.918],
    hemiSky: [0.22, 0.32, 0.50],
    hemiGround: [0.07, 0.09, 0.13],
    cloudTop: [0.22, 0.31, 0.46],
    cloudBottom: [0.07, 0.11, 0.20],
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
    moonPhase: MOON_PHASE_OFFSET,
    moonIllumination: getMoonIllumination(MOON_PHASE_OFFSET),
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
  out.moonPhase = getMoonPhase(h);
  out.moonIllumination = getMoonIllumination(out.moonPhase);
  out.dayFactor = dayFactor;
  out.nightFactor = nightFactor;
  out.sunsetFactor = sunsetFactor;
  out.nightLightsIntensity = 1 - smoothstep(0.08, 0.28, sunElevation);
  out.starOpacity = smoothstep(0.04, -0.14, sunElevation);
  out.useMoonShadow = sunElevation < -0.02;
  out.sunLightIntensity =
    smoothstep(-0.06, 0.14, sunElevation) * (2.05 + 0.65 * smoothstep(0.15, 0.7, sunElevation));
  out.moonLightIntensity = smoothstep(-0.04, 0.22, moonElevation) * 0.68 * nightFactor;
  // Photographic key:fill ratio (~4:1 day, ~6:1 golden, ~0.35 night fill)
  out.hemiIntensity = lerp(0.32, 0.46, dayFactor) + sunsetFactor * 0.08;
  out.fogDensity = lerp(0.00195, 0.00105, dayFactor) + sunsetFactor * 0.00038;

  samplePaletteInto(out.palette, h);
  return out;
}

/**
 * Convenience function returning a fresh celestial state snapshot for tests and one-off calls.
 */
export function getCelestialState(hours) {
  return computeCelestialState(hours, createCelestialStateBuffer());
}
