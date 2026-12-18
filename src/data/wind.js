/**
 * Unified world wind field for TideIsle (plan P0-S3 / P0-07 ⑤).
 *
 * Pure, deterministic, zero-allocation: `getWindState` writes into a caller-owned
 * state buffer so the render loop can drive GPU wind uniforms with one function
 * call and a handful of uniform writes per frame (no per-vertex, no per-plant CPU work).
 *
 * Model:
 * - Day: onshore sea breeze blowing from the southern cove toward the village
 *   (direction unit vector points the way the wind blows).
 * - Night: weaker offshore land breeze in the opposite sense.
 * - Direction slowly wanders (two incommensurate sines) and a gust envelope
 *   (`gust` 0..1) breathes on top of the base `strength`.
 * Vertex shaders combine these uniforms with per-instance phase to produce
 * travelling grass waves, palm frond bending and high-frequency leaf flutter.
 */

export const WIND_CONFIG = Object.freeze({
  /** Sea breeze bearing (radians, atan2(z, x) frame): toward -z, pushing from the cove beach uphill. */
  dayBreezeAngle: -Math.PI / 2 + 0.35,
  /** Land breeze at night: offshore, roughly reversed from the day breeze. */
  nightBreezeAngle: Math.PI / 2 - 0.28,
  /** Slow direction wander amplitudes (radians) and frequencies (rad/s). */
  wanderAmplitudeA: 0.42,
  wanderFrequencyA: 0.043,
  wanderAmplitudeB: 0.21,
  wanderFrequencyB: 0.017,
  /** Base wind strength multipliers fed to shaders (day/night). */
  dayStrength: 1.0,
  nightStrength: 0.38,
  /** Gust envelope: idle floor and modulation amplitude. */
  gustFloor: 0.42,
  gustAmplitude: 0.58,
  /** Gust train frequencies (rad/s), deliberately non-harmonic. */
  gustFrequencyA: 0.47,
  gustFrequencyB: 1.13,
  gustFrequencyC: 0.211,
});

/**
 * Creates a reusable wind state buffer. Reusing one buffer per frame keeps the
 * render loop allocation-free (GC-free steady state).
 */
export function createWindStateBuffer() {
  return {
    /** Wind bearing in radians (atan2(z, x) frame). */
    angle: WIND_CONFIG.dayBreezeAngle,
    /** Normalised horizontal wind direction (cos/sin of angle). */
    dirX: 1,
    dirZ: 0,
    /** Base strength multiplier (night 0.38 .. day 1.0). */
    strength: 1,
    /** Gust envelope in [0, 1]; shaders scale sway amplitude with it. */
    gust: 0,
  };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Evaluates the world wind state at `elapsed` seconds for the given daylight
 * `dayFactor` (0 = deep night, 1 = full day). Writes into `out` and returns it.
 * Deterministic: identical inputs always produce identical outputs.
 */
export function getWindState(elapsed, dayFactor, out = createWindStateBuffer()) {
  const t = Number.isFinite(elapsed) ? elapsed : 0;
  const day = Number.isFinite(dayFactor) ? clamp01(dayFactor) : 0.5;

  const wander =
    WIND_CONFIG.wanderAmplitudeA * Math.sin(t * WIND_CONFIG.wanderFrequencyA + 0.9) +
    WIND_CONFIG.wanderAmplitudeB * Math.sin(t * WIND_CONFIG.wanderFrequencyB + 1.7);
  const angle = WIND_CONFIG.nightBreezeAngle + (WIND_CONFIG.dayBreezeAngle - WIND_CONFIG.nightBreezeAngle) * day + wander;

  out.angle = angle;
  out.dirX = Math.cos(angle);
  out.dirZ = Math.sin(angle);
  out.strength = WIND_CONFIG.nightStrength + (WIND_CONFIG.dayStrength - WIND_CONFIG.nightStrength) * day;

  // Gust train: slow swell + medium push + faint chop, normalised to [0, 1].
  const swell = Math.sin(t * WIND_CONFIG.gustFrequencyA + 0.8);
  const push = Math.sin(t * WIND_CONFIG.gustFrequencyB + 2.1);
  const chop = Math.sin(t * WIND_CONFIG.gustFrequencyC * 3.0 + 4.4);
  const blended = (swell * 0.55 + push * 0.33 + chop * 0.12) / 1.0;
  out.gust = clamp01(WIND_CONFIG.gustFloor + WIND_CONFIG.gustAmplitude * blended);

  return out;
}
