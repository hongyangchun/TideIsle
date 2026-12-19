/**
 * F2c cloud-shadow configuration, projection and degradation policy.
 *
 * The M2-3 2D procedural cloud sheet already drawn on the sky dome is projected
 * onto the ground along the sun direction and sampled analytically in the
 * existing lit-material shaders. No extra render pass, no extra light:
 * - High:   full-rate uniform refresh (every frame)
 * - Medium: half-rate (every other frame)
 * - Low:    disabled
 * - Under a sustained frame-budget miss the feature degrades after reflections
 *   (half-rate -> quarter-rate -> off) before DPR/bloom is touched.
 *
 * Everything here is renderer-free so the projection maths, coverage mapping,
 * day/night fade, cadence and degradation ladder stay unit-testable in Node.
 */

/** Height (world units) of the cloud sheet used for the ground projection. */
export const CLOUD_SHADOW_HEIGHT = 180;

/** Cloud-noise uv units per world unit (one noise tile ~ 278 world units). */
export const CLOUD_SHADOW_UV_SCALE = 0.0036;

/** Maximum direct-sun attenuation at full cloud density. */
export const CLOUD_SHADOW_MAX_STRENGTH = 0.8;

/** Sun elevation (sin) where cloud shadows start appearing / reach full force. */
export const CLOUD_SHADOW_MIN_ELEVATION = 0.03;
export const CLOUD_SHADOW_FULL_ELEVATION = 0.26;

export const CLOUD_SHADOW_PROJECTION = Object.freeze({
  height: CLOUD_SHADOW_HEIGHT,
  uvScale: CLOUD_SHADOW_UV_SCALE,
  maxStrength: CLOUD_SHADOW_MAX_STRENGTH,
  minSunElevation: CLOUD_SHADOW_MIN_ELEVATION,
  fullSunElevation: CLOUD_SHADOW_FULL_ELEVATION,
});

/** Per-quality-tier cloud-shadow settings. */
export const CLOUD_SHADOW_TIERS = Object.freeze({
  high: Object.freeze({
    tier: 'high',
    enabled: true,
    updateIntervalFrames: 1,
    strengthScale: 1.0,
  }),
  medium: Object.freeze({
    tier: 'medium',
    enabled: true,
    updateIntervalFrames: 2,
    strengthScale: 1.0,
  }),
  low: Object.freeze({
    tier: 'low',
    enabled: false,
    updateIntervalFrames: 0,
    strengthScale: 0,
  }),
});

/** Returns the cloud-shadow config for a quality tier (medium fallback). */
export function getCloudShadowConfig(tier = 'high') {
  return CLOUD_SHADOW_TIERS[tier] || CLOUD_SHADOW_TIERS.medium;
}

/**
 * Projects a world-space point up onto the cloud sheet along the sun direction
 * and returns the cloud-noise uv (before the drift offset is added).
 * Allocation-free: writes into `out` and returns it.
 */
export function projectCloudShadowUv(
  point,
  sunDir,
  out = { x: 0, y: 0 },
  params = CLOUD_SHADOW_PROJECTION,
  offset = { x: 0, y: 0 },
) {
  const px = Number.isFinite(point.x) ? point.x : 0;
  const py = Number.isFinite(point.y) ? point.y : 0;
  const pz = Number.isFinite(point.z) ? point.z : 0;
  const sx = Array.isArray(sunDir) ? sunDir[0] : sunDir.x;
  const sy = Array.isArray(sunDir) ? sunDir[1] : sunDir.y;
  const sz = Array.isArray(sunDir) ? sunDir[2] : sunDir.z;
  // Grazing sun: clamp the elevation so the projection stays finite; the fade
  // below kills the term long before this clamp is visible.
  const elev = Math.max(Number.isFinite(sy) ? sy : 0, 0.045);
  const travel = (params.height - py) / elev;
  out.x = (px + (Number.isFinite(sx) ? sx : 0) * travel) * params.uvScale + offset.x;
  out.y = (pz + (Number.isFinite(sz) ? sz : 0) * travel) * params.uvScale + offset.y;
  return out;
}

/**
 * Maps cloud coverage to shadow strength: denser/more covered sky casts a
 * deeper shadow. Monotonic in coverage, clamped to [0.35, 1] x maxStrength so a
 * thin cloud deck still leaves a faint footprint.
 */
export function coverageToShadowStrength(coverage, maxStrength = CLOUD_SHADOW_MAX_STRENGTH) {
  const c = Number.isFinite(coverage) ? Math.min(Math.max(coverage, 0), 1) : 0;
  const t = Math.min(Math.max((c - 0.2) / 0.5, 0), 1);
  return maxStrength * (0.35 + 0.65 * t);
}

/**
 * Day/night and low-sun fade in [0, 1]. Cloud shadows disappear at night
 * (dayFactor 0) and near the horizon (grazing projection, no direct sun).
 */
export function computeCloudShadowFade(
  sunElevation,
  dayFactor = 1,
  params = CLOUD_SHADOW_PROJECTION,
) {
  const elev = Number.isFinite(sunElevation) ? sunElevation : 0;
  const day = Number.isFinite(dayFactor) ? Math.min(Math.max(dayFactor, 0), 1) : 1;
  const range = Math.max(params.fullSunElevation - params.minSunElevation, 1e-4);
  const t = Math.min(Math.max((elev - params.minSunElevation) / range, 0), 1);
  return t * t * (3 - 2 * t) * day;
}

/**
 * Frame-cadence gate for the uniform refresh. Interval 0 (or non-finite) means
 * "never update" (disabled tier).
 */
export function shouldUpdateCloudShadow(frameIndex, intervalFrames) {
  if (!Number.isFinite(intervalFrames) || intervalFrames <= 0) return false;
  const frame = Number.isFinite(frameIndex) ? Math.max(0, Math.floor(frameIndex)) : 0;
  return frame % Math.floor(intervalFrames) === 0;
}

/**
 * Ordered degradation ladder applied on top of the tier config. The uniform
 * refresh stretches first, then the effect switches off (strength 0, shaders
 * stay compiled so recovery never hitches).
 */
export const CLOUD_SHADOW_DEGRADATION_STEPS = Object.freeze([
  Object.freeze({ id: 'half-rate', updateIntervalFrames: 2 }),
  Object.freeze({ id: 'quarter-rate', updateIntervalFrames: 4 }),
  Object.freeze({ id: 'off', enabled: false }),
]);

/** Folds the first `level` degradation steps into a copy of `baseConfig`. */
export function applyCloudShadowDegradation(baseConfig, level = 0) {
  const steps = Math.max(
    0,
    Math.min(CLOUD_SHADOW_DEGRADATION_STEPS.length, Math.floor(level) || 0),
  );
  const cfg = { ...baseConfig };
  for (let i = 0; i < steps; i += 1) {
    Object.assign(cfg, CLOUD_SHADOW_DEGRADATION_STEPS[i]);
  }
  cfg.degradationLevel = steps;
  return cfg;
}

/**
 * Hysteretic cloud-shadow governor: same 4-low / 8-high window cadence as the
 * reflection governor. main.js only lets it move once reflections are
 * exhausted, so the degradation order is reflections -> cloud shadows -> DPR.
 */
export function createCloudShadowGovernor(initialConfig) {
  const base = { ...initialConfig };
  let level = 0;
  let lowStreak = 0;
  let highStreak = 0;

  function getConfig() {
    return applyCloudShadowDegradation(base, level);
  }

  function evaluate(fps) {
    const result = {
      changed: false,
      direction: 'none',
      level,
      config: getConfig(),
      exhausted: level >= CLOUD_SHADOW_DEGRADATION_STEPS.length,
    };
    if (!Number.isFinite(fps) || fps <= 0) return result;

    if (fps < 40) {
      lowStreak += 1;
      highStreak = 0;
      if (lowStreak >= 4 && level < CLOUD_SHADOW_DEGRADATION_STEPS.length) {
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
    result.exhausted = level >= CLOUD_SHADOW_DEGRADATION_STEPS.length;
    return result;
  }

  return {
    evaluate,
    getConfig,
    getLevel: () => level,
    isExhausted: () => level >= CLOUD_SHADOW_DEGRADATION_STEPS.length,
  };
}
