/**
 * F6 story & easter-egg mode data.
 *
 * Everything in this module is pure (no THREE, no DOM) so the interaction rules,
 * override state machine, mode gating and rain budgets can be unit-tested in Node:
 * - hotspot tap classification (press/release displacement < 6 px) and picking
 *   with a 44 px minimum touch target;
 * - the telescope "eyepiece view" override state machine (1.2 s ease-in, slow
 *   sweep, reversible exit) used by createCameraRig;
 * - default-off easter-egg gates (season tint, festival lanterns, rain shower)
 *   parsed from URL/config;
 * - rain density per quality tier (High 1500 / Medium 800 / Low off).
 */

// ============================================================================
// Interaction constants
// ============================================================================

export const STORY_INTERACTION = Object.freeze({
  // A press/release pair counts as a tap only when it moved less than 6 px.
  tapMaxDisplacementPx: 6,
  // Fingers need a real target: the hit circle is never smaller than 44 px across.
  touchMinTargetDiameterPx: 44,
  // Desktop keeps a smaller (but still comfortable) circle; hover shows the pointer.
  desktopMinTargetDiameterPx: 16,
  // Presses longer than this are treated as a drag/hold, not a story tap.
  tapMaxDurationMs: 650,
});

export const STORY_HOTSPOT_IDS = Object.freeze({
  LIGHTHOUSE_LAMP: 'lighthouse-lamp',
  WEST_SCOPE: 'west-scope',
  COTTAGE_PORCH_LAMP: 'cottage-porch-lamp',
  BOAT_BOW_LAMP: 'boat-bow-lamp',
  CAMPFIRE: 'campfire',
});

/**
 * Classifies a pointer press/release pair. Returns 'tap' only for a short,
 * almost-stationary press so orbiting/dragging the camera never triggers a
 * hotspot. Unknown/invalid coordinates return 'ignore'.
 */
export function classifyPointerGesture(down, up, options = {}) {
  if (!down || !up) return 'ignore';
  const { tapMaxDisplacementPx = STORY_INTERACTION.tapMaxDisplacementPx, tapMaxDurationMs = STORY_INTERACTION.tapMaxDurationMs } = options;
  const dx = up.x - down.x;
  const dy = up.y - down.y;
  if (![dx, dy].every(Number.isFinite)) return 'ignore';
  if (Number.isFinite(down.t) && Number.isFinite(up.t) && up.t - down.t > tapMaxDurationMs) return 'drag';
  return Math.hypot(dx, dy) <= tapMaxDisplacementPx ? 'tap' : 'drag';
}

/**
 * Projects a world-space radius to a screen radius in CSS pixels.
 * Used to give every hotspot a fair on-screen target independent of distance.
 */
export function screenRadiusForWorldRadius(worldRadius, distance, fovDeg, viewportHeight) {
  if (!(worldRadius > 0) || !(distance > 0) || !(fovDeg > 0) || !(viewportHeight > 0)) return 0;
  const halfHeight = Math.tan((fovDeg * Math.PI) / 360) * distance;
  if (!(halfHeight > 0)) return 0;
  return (worldRadius / halfHeight) * (viewportHeight * 0.5);
}

/**
 * Picks the most relevant hotspot under the pointer.
 * candidates: [{ id, x, y, radiusPx, priority?, enabled? }]
 * pointer:    { x, y }
 * Touch enforces a >= 44 px hit diameter; desktop >= 16 px. Nearest normalized
 * distance wins, with priority as a tie-breaker.
 */
export function pickStoryHotspot(candidates, pointer, options = {}) {
  if (!candidates || !pointer) return null;
  if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return null;
  const isTouch = Boolean(options.isTouch);
  const minDiameter = isTouch ? STORY_INTERACTION.touchMinTargetDiameterPx : STORY_INTERACTION.desktopMinTargetDiameterPx;
  const minRadius = minDiameter * 0.5;

  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (!c || c.enabled === false) continue;
    if (!Number.isFinite(c.x) || !Number.isFinite(c.y)) continue;
    const radius = Math.max(Number.isFinite(c.radiusPx) ? c.radiusPx : 0, minRadius);
    const dist = Math.hypot(c.x - pointer.x, c.y - pointer.y);
    if (dist > radius) continue;
    const score = dist / radius - (c.priority || 0) * 0.2;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

// ============================================================================
// Telescope eyepiece override (pure state machine)
// ============================================================================

export const TELESCOPE_PHASE = Object.freeze({
  IDLE: 'idle',
  ENTERING: 'entering',
  ACTIVE: 'active',
  EXITING: 'exiting',
});

function easeInOutCubic(t) {
  const x = Math.max(0, Math.min(1, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/**
 * State machine for the spyglass view:
 *   idle -> entering (1.2 s eased) -> active (slow sweep) -> exiting (eased) -> idle.
 * The rig owns the camera; this only tracks phase, progress (0..1 "inside the
 * telescope" amount) and the bounded sweep angles.
 */
export function createTelescopeOverride(options = {}) {
  const enterDuration = options.enterDuration ?? 1.2;
  const exitDuration = options.exitDuration ?? 0.7;
  const sweepSpeed = options.sweepSpeed ?? 0.09;
  const yawAmplitude = options.yawAmplitude ?? 0.13;
  const pitchAmplitude = options.pitchAmplitude ?? 0.04;
  const fov = options.fov ?? 18;

  let phase = TELESCOPE_PHASE.IDLE;
  let elapsed = 0;
  let sweepTime = 0;
  let lastReason = null;

  return {
    enter() {
      if (phase !== TELESCOPE_PHASE.IDLE) return false;
      phase = TELESCOPE_PHASE.ENTERING;
      elapsed = 0;
      sweepTime = 0;
      lastReason = null;
      return true;
    },
    requestExit(reason = 'user') {
      if (phase !== TELESCOPE_PHASE.ENTERING && phase !== TELESCOPE_PHASE.ACTIVE) return false;
      phase = TELESCOPE_PHASE.EXITING;
      elapsed = 0;
      lastReason = reason;
      return true;
    },
    cancel() {
      phase = TELESCOPE_PHASE.IDLE;
      elapsed = 0;
      lastReason = null;
    },
    update(dt) {
      const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
      elapsed += step;
      if (phase === TELESCOPE_PHASE.ENTERING) {
        const raw = Math.min(elapsed / enterDuration, 1);
        if (raw >= 1) {
          phase = TELESCOPE_PHASE.ACTIVE;
          elapsed = 0;
          sweepTime = 0;
        }
        return { phase, progress: easeInOutCubic(raw), sweepTime: 0 };
      }
      if (phase === TELESCOPE_PHASE.ACTIVE) {
        sweepTime += step;
        return { phase, progress: 1, sweepTime };
      }
      if (phase === TELESCOPE_PHASE.EXITING) {
        const raw = Math.min(elapsed / exitDuration, 1);
        if (raw >= 1) {
          phase = TELESCOPE_PHASE.IDLE;
          elapsed = 0;
        }
        return { phase, progress: 1 - easeInOutCubic(raw), sweepTime };
      }
      return { phase, progress: 0, sweepTime };
    },
    /** Bounded slow sweep offsets (radians) around the base look direction. */
    getSweep(time, out = { yaw: 0, pitch: 0 }) {
      const t = Number.isFinite(time) ? time : 0;
      out.yaw = Math.sin(t * sweepSpeed) * yawAmplitude;
      out.pitch = Math.sin(t * sweepSpeed * 0.63 + 1.2) * pitchAmplitude;
      return out;
    },
    getPhase: () => phase,
    getProgress: () => (phase === TELESCOPE_PHASE.ACTIVE ? 1 : 0),
    getReason: () => lastReason,
    getFov: () => fov,
    isLockingControls: () => phase !== TELESCOPE_PHASE.IDLE,
    isActive: () => phase === TELESCOPE_PHASE.ACTIVE,
  };
}

// ============================================================================
// Easter-egg / story modes (all default OFF)
// ============================================================================

export const SEASONS = Object.freeze({
  none: Object.freeze({ id: 'none', label: '常态', tint: Object.freeze([1, 1, 1]) }),
  spring: Object.freeze({ id: 'spring', label: '春', tint: Object.freeze([1.02, 1.05, 0.96]) }),
  summer: Object.freeze({ id: 'summer', label: '夏', tint: Object.freeze([1.04, 1.0, 0.96]) }),
  autumn: Object.freeze({ id: 'autumn', label: '秋', tint: Object.freeze([1.08, 0.95, 0.82]) }),
  winter: Object.freeze({ id: 'winter', label: '冬', tint: Object.freeze([0.9, 0.96, 1.08]) }),
});

export function getSeason(id) {
  return SEASONS[id] || SEASONS.none;
}

/** Multiplies an [r,g,b] palette entry by the season tint into `out`. */
export function applySeasonTint(rgb, seasonId, out = [0, 0, 0]) {
  const tint = getSeason(seasonId).tint;
  out[0] = (rgb ? rgb[0] : 1) * tint[0];
  out[1] = (rgb ? rgb[1] : 1) * tint[1];
  out[2] = (rgb ? rgb[2] : 1) * tint[2];
  return out;
}

export const RAIN_DENSITY = Object.freeze({ high: 1500, medium: 800, low: 0 });
export const RAIN_BOX = Object.freeze({ width: 30, depth: 30, height: 14, fallSpeed: 9.5 });

/** Rain streak budget per quality tier (Low keeps rain off, per the plan). */
export function getRainDensity(tier) {
  return RAIN_DENSITY[tier] ?? RAIN_DENSITY.medium;
}

/** Rain shower mood multipliers applied on top of the day/night palette. */
export const RAIN_LIGHTING = Object.freeze({
  sunScale: 0.55,
  hemiScale: 0.72,
  fogScale: 1.55,
  cloudDarken: 0.35,
  cloudCoverageBoost: 0.22,
});

export function getRainLighting() {
  return RAIN_LIGHTING;
}

export const FESTIVAL_CONFIG = Object.freeze({
  bayLanternCount: 14,
  floatAmplitude: 0.18,
});

function isTruthyParam(value) {
  if (value === null || value === undefined) return false;
  const v = String(value).toLowerCase();
  return v === '1' || v === 'true' || v === 'on' || v === 'yes';
}

/**
 * Parses the default-off story modes from a URL query string (or any config
 * object). Everything stays off unless explicitly requested; rain additionally
 * respects the quality tier (Low never rains).
 */
export function parseStoryOptions(search, tier = 'high') {
  const params = new URLSearchParams(search || '');
  const seasonParam = params.get('season');
  const season = seasonParam && SEASONS[seasonParam] && seasonParam !== 'none' ? seasonParam : 'none';
  const festival = isTruthyParam(params.get('festival')) || isTruthyParam(params.get('festoon'));
  const rainRequested = isTruthyParam(params.get('rain'));
  const rainDensity = getRainDensity(tier);
  const rain = rainRequested && rainDensity > 0;
  return {
    season,
    festival,
    rain,
    rainDensity: rain ? rainDensity : 0,
  };
}

/** True when any default-off story mode is active. */
export function hasStoryModes(options) {
  if (!options) return false;
  return options.season !== 'none' || Boolean(options.festival) || Boolean(options.rain);
}

// ============================================================================
// Lighthouse lamp / small interactive props
// ============================================================================

/** Only existing material coefficients change when the lamp is switched off. */
export function getLampMaterialScales(lit) {
  return lit ? { beam: 1, lens: 1 } : { beam: 0.08, lens: 0.22 };
}

export function createStoryStateBuffer() {
  return {
    lampLit: true,
    lampToggleCount: 0,
    boostKind: null,
    boostStrength: 0,
  };
}

export function toggleLampState(state) {
  if (!state) return false;
  state.lampLit = !state.lampLit;
  state.lampToggleCount = (state.lampToggleCount || 0) + 1;
  return state.lampLit;
}

/** Short HUD line for the tide-pool brass plaque (and the help card). */
export function formatTidePlaqueText(tide) {
  if (!tide) return '潮位 --';
  const level = Number.isFinite(tide.level) ? tide.level : 0;
  const meters = `${level >= 0 ? '+' : ''}${level.toFixed(2)} m`;
  const stateZh = { rising: '涨潮', falling: '退潮', high: '满潮', low: '干潮' }[tide.state] || '潮汐';
  return `${stateZh} · 潮位 ${meters}`;
}
