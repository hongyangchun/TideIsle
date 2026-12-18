/**
 * Tide model for TideIsle (plan P0-S3 ①).
 *
 * Pure, deterministic, allocation-free when given a state buffer:
 * the same `hours` clock that drives the 24h day/night cycle also drives a
 * semidiurnal tide curve (default lunar period 12.42h, ±0.32 world units).
 *
 * - `highLevel` / `lowLevel` are the configurable high / low tide extrema.
 * - `phaseOffsetHours` is the hour of the first high tide (phase control).
 * - `getTideState(hours, config, out)` fills a reusable state buffer for the
 *   render loop (terrain wet-sand line, ocean base level, buoyancy, HUD).
 * - `getTidePoolState(pool, tideLevel, config, out)` maps the open-sea tide
 *   onto the perched western tide pools (high = filled, low = shrunk & exposed).
 */

import { clamp, lerp } from './islandMath.js';

export const TIDE_CONFIG = Object.freeze({
  /** Semidiurnal lunar tidal period in virtual hours (12h 25m). */
  periodHours: 12.42,
  /** High tide sea-surface offset above mean sea level (world units). */
  highLevel: 0.32,
  /** Low tide sea-surface offset below mean sea level (world units). */
  lowLevel: -0.32,
  /** Virtual hour of the first high tide (phase control; 10:00 default). */
  phaseOffsetHours: 10.0,
  /** Fraction of half-range from an extremum where state reads high/low (slack). */
  slackEpsilon: 0.02,
  /** Residual film left in each tide pool at full low tide (fraction of bedDepth). */
  poolMinFill: 0.16,
  /** Water disc radius multiplier when a tide pool is fully drained. */
  poolMinRadiusScale: 0.6,
  /** Water alpha when a tide pool is fully drained. */
  poolMinAlpha: 0.32,
});

const TWO_PI = Math.PI * 2;

function resolveTideConfig(config) {
  const cfg = config && typeof config === 'object' ? config : TIDE_CONFIG;
  const periodHours =
    Number.isFinite(cfg.periodHours) && cfg.periodHours > 0 ? cfg.periodHours : TIDE_CONFIG.periodHours;
  const highRaw = Number.isFinite(cfg.highLevel) ? cfg.highLevel : TIDE_CONFIG.highLevel;
  const lowRaw = Number.isFinite(cfg.lowLevel) ? cfg.lowLevel : TIDE_CONFIG.lowLevel;
  const highLevel = Math.max(highRaw, lowRaw);
  const lowLevel = Math.min(highRaw, lowRaw);
  const phaseOffsetHours = Number.isFinite(cfg.phaseOffsetHours)
    ? cfg.phaseOffsetHours
    : TIDE_CONFIG.phaseOffsetHours;
  const slackEpsilon = Number.isFinite(cfg.slackEpsilon)
    ? clamp(cfg.slackEpsilon, 0, 1)
    : TIDE_CONFIG.slackEpsilon;
  const poolMinFill = Number.isFinite(cfg.poolMinFill) ? clamp(cfg.poolMinFill, 0, 1) : TIDE_CONFIG.poolMinFill;
  const poolMinRadiusScale = Number.isFinite(cfg.poolMinRadiusScale)
    ? clamp(cfg.poolMinRadiusScale, 0.05, 1)
    : TIDE_CONFIG.poolMinRadiusScale;
  const poolMinAlpha = Number.isFinite(cfg.poolMinAlpha)
    ? clamp(cfg.poolMinAlpha, 0, 1)
    : TIDE_CONFIG.poolMinAlpha;
  return { periodHours, highLevel, lowLevel, phaseOffsetHours, slackEpsilon, poolMinFill, poolMinRadiusScale, poolMinAlpha };
}

export function createTideStateBuffer() {
  return {
    hours: 0,
    phase: 0,
    cycle: 0,
    level: 0,
    normalized: 0.5,
    rate: 0,
    rising: true,
    falling: false,
    state: 'rising',
    isHigh: false,
    isLow: false,
    highLevel: TIDE_CONFIG.highLevel,
    lowLevel: TIDE_CONFIG.lowLevel,
    periodHours: TIDE_CONFIG.periodHours,
  };
}

function resolveBuffer(out) {
  if (out && typeof out === 'object') return out;
  return createTideStateBuffer();
}

/**
 * Evaluates the tide state at virtual `hours`.
 * Writes into `out` when provided (zero-allocation contract) and returns it.
 */
export function getTideState(hours, config = TIDE_CONFIG, out = null) {
  const cfg = resolveTideConfig(config);
  const state = resolveBuffer(out);
  const h = Number.isFinite(hours) ? hours : 0;

  const halfRange = (cfg.highLevel - cfg.lowLevel) * 0.5;
  const mean = (cfg.highLevel + cfg.lowLevel) * 0.5;
  const omega = TWO_PI / cfg.periodHours;
  // angle = 0 at high tide (h = phaseOffsetHours), π at low tide.
  const angle = (h - cfg.phaseOffsetHours) * omega;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const level = mean + halfRange * cosA;
  // d(level)/d(hours)
  const rate = -halfRange * omega * sinA;

  const phase = ((angle % TWO_PI) + TWO_PI) % TWO_PI;
  const cycle = ((h - cfg.phaseOffsetHours) / cfg.periodHours % 1 + 1) % 1;
  const normalized = (level - cfg.lowLevel) / Math.max(cfg.highLevel - cfg.lowLevel, 1e-9);

  let tideState = rate >= 0 ? 'rising' : 'falling';
  if (1 - Math.abs(cosA) <= cfg.slackEpsilon) {
    tideState = cosA >= 0 ? 'high' : 'low';
  }

  state.hours = h;
  state.phase = phase;
  state.cycle = cycle;
  state.level = clamp(level, cfg.lowLevel, cfg.highLevel);
  state.normalized = clamp(normalized, 0, 1);
  state.rate = rate;
  state.rising = rate > 0;
  state.falling = rate < 0;
  state.state = tideState;
  state.isHigh = tideState === 'high';
  state.isLow = tideState === 'low';
  state.highLevel = cfg.highLevel;
  state.lowLevel = cfg.lowLevel;
  state.periodHours = cfg.periodHours;
  return state;
}

/**
 * Returns the high/low extrema values and the virtual hours at which they occur
 * within one tidal period (phase offset controlled by config.phaseOffsetHours).
 */
export function getTideExtrema(config = TIDE_CONFIG) {
  const cfg = resolveTideConfig(config);
  const modPeriod = (h) => ((h % cfg.periodHours) + cfg.periodHours) % cfg.periodHours;
  const highHours = modPeriod(cfg.phaseOffsetHours);
  const lowHours = modPeriod(cfg.phaseOffsetHours + cfg.periodHours * 0.5);
  return {
    periodHours: cfg.periodHours,
    highLevel: cfg.highLevel,
    lowLevel: cfg.lowLevel,
    highHours,
    lowHours,
    highHourOffset: cfg.phaseOffsetHours,
  };
}

function resolvePoolBuffer(out) {
  if (out && typeof out === 'object') return out;
  return {
    fill: 0,
    waterLevel: 0,
    radiusScale: 1,
    alpha: 1,
    exposed: 0,
    filled: false,
    exposedDry: false,
    bedY: 0,
    rimY: 0,
  };
}

/**
 * Maps open-sea tide level onto a perched tide pool basin:
 * - High tide: basin completely filled to its rim (radius 1, full alpha).
 * - Low tide: water retreats toward the bed, disc shrinks and turns shallow/transparent
 *   so the wet rim and pool bed are exposed.
 */
export function getTidePoolState(pool, tideLevel, config = TIDE_CONFIG, out = null) {
  const cfg = resolveTideConfig(config);
  const state = resolvePoolBuffer(out);
  const halfRange = Math.max((cfg.highLevel - cfg.lowLevel) * 0.5, 1e-6);
  const mean = (cfg.highLevel + cfg.lowLevel) * 0.5;
  const lvl = Number.isFinite(tideLevel) ? clamp(tideLevel, cfg.lowLevel, cfg.highLevel) : mean;

  const rawFill = clamp((0.5 + (lvl - mean) / (2 * halfRange)), 0, 1);
  // Smoothstep ease so mid-tide transitions read naturally.
  const fill = rawFill * rawFill * (3 - 2 * rawFill);

  const sr = pool && Number.isFinite(pool.waterY) ? pool.waterY : 0.5;
  const depth = pool && Number.isFinite(pool.bedDepth) ? Math.max(pool.bedDepth, 1e-4) : 0.5;
  const bedY = sr - depth;

  state.fill = fill;
  state.bedY = bedY;
  state.rimY = sr;
  state.waterLevel = bedY + depth * lerp(cfg.poolMinFill, 1.0, fill);
  state.radiusScale = lerp(cfg.poolMinRadiusScale, 1.0, Math.sqrt(fill));
  state.alpha = lerp(cfg.poolMinAlpha, 1.0, fill);
  state.exposed = 1 - fill;
  state.filled = fill >= 0.85;
  state.exposedDry = fill <= 0.2;
  return state;
}
