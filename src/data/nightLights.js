/**
 * M2-4 Night-life lighting logic (P0-10 MVP subset).
 *
 * Pure, headless-testable curves shared by the CPU update loop and (via documented
 * duplication) the GLSL window/festoon shader injections in createArchitecture.js.
 * Any change here must be mirrored in the corresponding onBeforeCompile chunks.
 *
 * Light budget contract (M2-4 hard requirement):
 * - Whole-scene PointLight count must stay <= MAX_SCENE_POINT_LIGHTS (currently 4:
 *   lighthouse beacon, village glow, wharf lantern, campfire). All other night life
 *   is emissive materials + instanced seeds + pre-rendered warm glow decals.
 */

/** Hard ceiling for real PointLights in the whole scene (M2-4 budget). */
export const MAX_SCENE_POINT_LIGHTS = 6;

/** Firefly swarm size after the P0-10 trim (was 72 oversized dusk orbs). */
export const FIREFLY_COUNT = 30;

/** Fireflies exist only in true night: sun elevation below -0.02, full below -0.12. */
export const FIREFLY_SUN_ELEV_START = -0.02;
export const FIREFLY_SUN_ELEV_FULL = -0.12;

/** Window shut-down schedule: first windows sleep at 21:45, last at 23:15 (+0.35h fade). */
export const WINDOW_SHUTDOWN_FIRST_HOUR = 21.75;
export const WINDOW_SHUTDOWN_SPREAD_HOURS = 1.5;
export const WINDOW_SHUTDOWN_FADE_HOURS = 0.35;

/** Seed fraction above which a window is a "late-night keeper" (still lit past 23:30). */
export const WINDOW_KEEPER_SEED = 0.87;

/** Late-night keepers themselves fade out just before dawn. */
export const WINDOW_KEEPER_FADE_START_H = 4.6;
export const WINDOW_KEEPER_FADE_END_H = 5.4;

/** Hours before which the "evening shut-off" branch is ignored (pre-dawn wrap). */
export const WINDOW_PREDAWN_WRAP_HOUR = 6.0;

/** Warm light variants (per-window emissive tint), selected from the seed. */
export const WINDOW_VARIANT_WARM_ORANGE = 0;
export const WINDOW_VARIANT_WARM_WHITE = 1;
export const WINDOW_VARIANT_CANDLE = 2;

function smoothstep01(x) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}

function fract(x) {
  return x - Math.floor(x);
}

/** Deterministic hash helpers mirrored in GLSL (fract(seed * k) chains). */
export function windowShutoffPhase(seed) {
  return fract(seed * 7.31);
}

export function windowKeeperPhase(seed) {
  return fract(seed * 3.17);
}

export function windowVariantPhase(seed) {
  return fract(seed * 11.7);
}

export function isLateNightKeeper(seed) {
  return windowKeeperPhase(seed) >= WINDOW_KEEPER_SEED;
}

export function windowShutoffHour(seed) {
  return WINDOW_SHUTDOWN_FIRST_HOUR + windowShutoffPhase(seed) * WINDOW_SHUTDOWN_SPREAD_HOURS;
}

/** 0 = warm orange (majority), 1 = warm white, 2 = deep candle amber. */
export function windowVariantFromSeed(seed) {
  const p = windowVariantPhase(seed);
  if (p < 0.55) return WINDOW_VARIANT_WARM_ORANGE;
  if (p < 0.85) return WINDOW_VARIANT_WARM_WHITE;
  return WINDOW_VARIANT_CANDLE;
}

/**
 * Per-window on/off factor in [0, 1] for a game hour.
 * - Day & evening (>= 6h, before its own shut-off hour): 1 (glow scaled by night amount).
 * - Evening: each window fades out across its own 21:45-23:15 slot.
 * - Pre-dawn wrap (< 6h): only late-night keepers stay lit, fading 4:36-5:24.
 * Mirrored in GLSL inside the windowGlow onBeforeCompile chunk.
 */
export function computeWindowNightFactor(hours, seed) {
  const lateNight = hours < WINDOW_PREDAWN_WRAP_HOUR ? 1 : 0;
  const off = windowShutoffHour(seed);
  const eveningOff = smoothstep01((hours - off) / WINDOW_SHUTDOWN_FADE_HOURS);
  const keeper = isLateNightKeeper(seed);
  const eveningFactor = keeper ? 1 : 1 - eveningOff;
  const dawnFade = smoothstep01(
    (hours - WINDOW_KEEPER_FADE_START_H) / (WINDOW_KEEPER_FADE_END_H - WINDOW_KEEPER_FADE_START_H),
  );
  const predawnFactor = (1 - dawnFade) * (keeper ? 1 : 0);
  return lateNight * predawnFactor + (1 - lateNight) * eveningFactor;
}

/** Lantern breathing: 3-6 Hz composite sine, ±5% (P0-10 ②). */
export function computeLanternBreath(time) {
  return 1 + 0.03 * Math.sin(Math.PI * 2 * 3.6 * time) + 0.02 * Math.sin(Math.PI * 2 * 5.1 * time + 1.3);
}

/** Festoon per-bulb flicker: ±10%, per-seed frequency 2.4-4.6 Hz (P0-10 ②). */
export function festoonFlickerHz(seed) {
  return 2.4 + fract(seed * 5.7) * 2.2;
}

export function computeFestoonFlicker(time, seed) {
  const hz = festoonFlickerHz(seed);
  const wobble = 0.6 + 0.4 * Math.sin(Math.PI * 2 * 0.37 * time + seed * 12.9);
  return 1 + 0.1 * Math.sin(Math.PI * 2 * hz * time + seed * 6.2832) * wobble;
}

/** Lighthouse beam mechanical shimmer (±6%) multiplied onto the night amount² base. */
export function computeBeamPulse(time) {
  return 1 + 0.06 * Math.sin(time * 7.3) + 0.04 * Math.sin(time * 13.7 + 0.7);
}

/**
 * True-night firefly gate (P0-10 ⑤): 0 while the sun is still up or at dusk,
 * ramps to 1 only once the sun is deeper than -0.12 elevation.
 * At the 17:21 golden-hour shot (sun ≈ +0.145) this returns exactly 0.
 */
export function computeFireflyIntensity(sunElevation) {
  const t = (sunElevation - FIREFLY_SUN_ELEV_FULL) / (FIREFLY_SUN_ELEV_START - FIREFLY_SUN_ELEV_FULL);
  return 1 - smoothstep01(t);
}

/**
 * Beam intensity from the celestial state: quadratic night ramp (hard day off,
 * <= 0.15 equivalent in late twilight), times the mechanical shimmer.
 */
export function computeBeamIntensity(nightLightsIntensity, time) {
  return nightLightsIntensity * nightLightsIntensity * 1.15 * computeBeamPulse(time);
}
