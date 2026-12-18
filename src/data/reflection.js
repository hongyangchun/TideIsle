/**
 * Pure reflection quality, update-cadence and degradation policy for TideIsle's
 * sea-surface reflections (P1-02 / plan "海面 B 批").
 *
 * Kept free of three.js so the update strategy stays unit-testable:
 * - High: realtime 128² CubeCamera refreshed every 2 frames + 1/2-res planar mirror.
 * - Medium/Low: pre-baked PMREM environment (6/3 roughness levels) instead of a cube pass;
 *   Medium keeps a 1/4-res planar mirror, Low disables it.
 * - When the frame budget is missed, reflections degrade BEFORE DPR/bloom
 *   (plan §quality order ③: "拉长/停 CubeCamera").
 */

/** Height-field ray-march steps used for island shadows inside the sea reflection. */
export const REFLECTION_RAY_MARCH_STEPS = 5;

/** Starting march distance (world units) and per-step growth for the island-shadow ray. */
export const REFLECTION_RAY_START = 8.0;
export const REFLECTION_RAY_GROWTH = 1.55;

/** Layers reserved for the reflection pass (main camera never uses them). */
export const REFLECTION_LAYER = 2;

export const REFLECTION_TIERS = Object.freeze({
  high: Object.freeze({
    tier: 'high',
    mode: 'realtime',
    cubeSize: 128,
    updateIntervalFrames: 2,
    cubeMipBias: 0.2,
    planarScale: 0.5,
    planarEnabled: true,
    planarUpdateIntervalFrames: 2,
    pmremLevels: 0,
    pmremRoughness: 0.0,
  }),
  medium: Object.freeze({
    tier: 'medium',
    mode: 'pmrem',
    cubeSize: 0,
    updateIntervalFrames: 0,
    cubeMipBias: 0.0,
    planarScale: 0.25,
    planarEnabled: true,
    planarUpdateIntervalFrames: 4,
    pmremLevels: 6,
    pmremRoughness: 0.22,
  }),
  low: Object.freeze({
    tier: 'low',
    mode: 'pmrem',
    cubeSize: 0,
    updateIntervalFrames: 0,
    cubeMipBias: 0.0,
    planarScale: 0,
    planarEnabled: false,
    planarUpdateIntervalFrames: 0,
    pmremLevels: 3,
    pmremRoughness: 0.5,
  }),
});

/** Returns the immutable reflection config for a quality tier (medium fallback). */
export function getReflectionConfig(tier = 'high') {
  return REFLECTION_TIERS[tier] || REFLECTION_TIERS.medium;
}

/**
 * Frame-cadence gate for the CubeCamera pass. Interval 0 (or non-finite) means
 * "never update" (pre-baked / disabled); otherwise update on interval multiples.
 */
export function shouldUpdateReflection(frameIndex, intervalFrames) {
  if (!Number.isFinite(intervalFrames) || intervalFrames <= 0) return false;
  const frame = Number.isFinite(frameIndex) ? Math.max(0, Math.floor(frameIndex)) : 0;
  return frame % Math.floor(intervalFrames) === 0;
}

/**
 * Ordered degradation ladder applied on top of the High realtime config.
 * Resolution and update cadence always give way before the planar mirror, and
 * the whole realtime cube is the last thing switched off.
 */
export const REFLECTION_DEGRADATION_STEPS = Object.freeze([
  Object.freeze({ id: 'cube-half-res', cubeSize: 64 }),
  Object.freeze({ id: 'cube-update-4', updateIntervalFrames: 4 }),
  Object.freeze({ id: 'cube-quarter-res', cubeSize: 32 }),
  Object.freeze({ id: 'cube-update-6', updateIntervalFrames: 6 }),
  Object.freeze({ id: 'planar-quarter', planarScale: 0.25 }),
  Object.freeze({ id: 'planar-off', planarEnabled: false, planarUpdateIntervalFrames: 0 }),
  Object.freeze({ id: 'cube-off', cubeSize: 0, updateIntervalFrames: 0 }),
]);

/** Folds the first `level` degradation steps into a copy of `baseConfig`. */
export function applyReflectionDegradation(baseConfig, level = 0) {
  const steps = Math.max(0, Math.min(REFLECTION_DEGRADATION_STEPS.length, Math.floor(level) || 0));
  const cfg = { ...baseConfig };
  for (let i = 0; i < steps; i += 1) {
    Object.assign(cfg, REFLECTION_DEGRADATION_STEPS[i]);
  }
  cfg.degradationLevel = steps;
  return cfg;
}

/**
 * Hysteretic reflection governor. Same 4-low / 8-high window cadence as the
 * legacy adaptive controller, but it only moves along the reflection ladder.
 * The caller forwards FPS to the legacy DPR/bloom controller once the ladder is
 * exhausted (or while recovering after it).
 */
export function createReflectionGovernor(initialConfig) {
  const base = { ...initialConfig };
  let level = 0;
  let lowStreak = 0;
  let highStreak = 0;

  function getConfig() {
    return applyReflectionDegradation(base, level);
  }

  function evaluate(fps) {
    const result = {
      changed: false,
      direction: 'none',
      level,
      config: getConfig(),
      exhausted: level >= REFLECTION_DEGRADATION_STEPS.length,
    };
    if (!Number.isFinite(fps) || fps <= 0) return result;

    if (fps < 40) {
      lowStreak += 1;
      highStreak = 0;
      if (lowStreak >= 4 && level < REFLECTION_DEGRADATION_STEPS.length) {
        lowStreak = 0;
        level += 1;
        result.changed = true;
        result.direction = 'down';
      }
    } else if (fps >= 57) {
      highStreak += 1;
      lowStreak = 0;
      if (highStreak >= 8 && level > 0) {
        highStreak = 0;
        level -= 1;
        result.changed = true;
        result.direction = 'up';
      }
    } else {
      lowStreak = Math.max(0, lowStreak - 1);
      highStreak = Math.max(0, highStreak - 1);
    }

    result.level = level;
    result.config = getConfig();
    result.exhausted = level >= REFLECTION_DEGRADATION_STEPS.length;
    return result;
  }

  return {
    evaluate,
    getConfig,
    getLevel: () => level,
    isExhausted: () => level >= REFLECTION_DEGRADATION_STEPS.length,
  };
}
