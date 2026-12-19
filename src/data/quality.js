/**
 * Pure quality tiering and adaptive performance scaling utilities for TideIsle.
 * Ensures smooth 60 FPS on desktop (1440x900) and responsive automatic fallback on mobile (390x844).
 */

export const QUALITY_TIERS = Object.freeze({
  high: Object.freeze({
    tier: 'high',
    maxDpr: 2.0,
    defaultResolutionScale: 0.78,
    terrainSegments: 248,
    oceanRings: 118,
    oceanAngular: 176,
    heightMapSize: 512,
    shadowMapSize: 2048,
    textureSize: 512,
    heroTextureSize: 1024,
    anisotropy: 8,
    aoMode: 'baked-ao+decals',
    usePostProcessing: true,
    bloomEnabled: true,
    bloomScale: 0.5,
    msaaSamples: 2,
    dofEnabled: true,
    mistCount: 84,
    sprayCount: 44,
    enableEnvMap: true,
  }),
  medium: Object.freeze({
    tier: 'medium',
    maxDpr: 1.65,
    defaultResolutionScale: 0.85,
    terrainSegments: 196,
    oceanRings: 92,
    oceanAngular: 140,
    heightMapSize: 512,
    shadowMapSize: 2048,
    textureSize: 512,
    heroTextureSize: 512,
    anisotropy: 4,
    aoMode: 'baked-ao+decals',
    usePostProcessing: true,
    bloomEnabled: true,
    bloomScale: 0.5,
    msaaSamples: 2,
    dofEnabled: false,
    mistCount: 54,
    sprayCount: 28,
    enableEnvMap: true,
  }),
  low: Object.freeze({
    tier: 'low',
    maxDpr: 1.5,
    defaultResolutionScale: 1.0,
    terrainSegments: 148,
    oceanRings: 72,
    oceanAngular: 108,
    heightMapSize: 256,
    shadowMapSize: 1024,
    textureSize: 256,
    heroTextureSize: 256,
    anisotropy: 2,
    aoMode: 'baked',
    usePostProcessing: false,
    bloomEnabled: false,
    bloomScale: 0.35,
    msaaSamples: 0,
    dofEnabled: false,
    mistCount: 34,
    sprayCount: 18,
    enableEnvMap: true,
  }),
});

const MOBILE_UA_RE = /Android|iPhone|iPad|iPod|Mobile|Opera Mini|IEMobile/i;

/**
 * Selects an initial quality tier based on viewport geometry, touch capability, and user agent.
 */
export function detectQualityTier({
  width = 1440,
  height = 900,
  devicePixelRatio = 1,
  isTouch = false,
  userAgent = '',
  hardwareConcurrency = 8,
} = {}) {
  const minDim = Math.min(width, height);
  const maxDim = Math.max(width, height);
  const isMobileUa = MOBILE_UA_RE.test(userAgent || '');

  if (minDim <= 540 || (isMobileUa && maxDim <= 960)) {
    return 'low';
  }
  if (minDim <= 820 || isTouch || hardwareConcurrency <= 4 || devicePixelRatio > 2.5) {
    return 'medium';
  }
  return 'high';
}

/**
 * Returns immutable quality configuration for a tier name (defaults safely to 'medium').
 */
export function getQualityConfig(tier = 'high') {
  return QUALITY_TIERS[tier] || QUALITY_TIERS.medium;
}

/**
 * Computes effective device pixel ratio clamped by the active quality tier.
 */
export function computeEffectiveDpr(rawDpr = 1, config = QUALITY_TIERS.high, scaleFactor = 1.0) {
  const safeRaw = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  return Math.max(1, Math.min(safeRaw, config.maxDpr) * Math.max(0.65, Math.min(1, scaleFactor)));
}

/**
 * Computes the actual renderer pixel ratio including internal resolution scaling.
 * Unlike computeEffectiveDpr (which clamps to >=1 for legacy DPR semantics), this lets
 * DPR=1 screens render at 0.78× internally (e.g. 1123×702 for a 1440×900 canvas) while
 * Retina@0.78 renders at 1.56×. maxDpr constants remain the hard DPR ceiling.
 */
export function computeRenderPixelRatio(
  rawDpr = 1,
  config = QUALITY_TIERS.high,
  resolutionScale = 1.0,
  adaptiveScale = 1.0,
) {
  const safeRaw = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  const cappedDpr = Math.max(1, Math.min(safeRaw, config.maxDpr));
  const resScale = Math.max(0.5, Math.min(1, Number.isFinite(resolutionScale) ? resolutionScale : 1));
  const adaptScale = Math.max(0.5, Math.min(1, Number.isFinite(adaptiveScale) ? adaptiveScale : 1));
  return Math.max(0.45, Math.min(config.maxDpr, cappedDpr * resScale * adaptScale));
}

/**
 * Lightweight hysteresis controller that smoothly trims post-processing/DPR only when
 * FPS stays persistently below target, avoiding frame-time oscillation.
 */
export function createAdaptiveQualityController(initialConfig) {
  let lowFpsStreak = 0;
  let highFpsStreak = 0;
  let dprScale = 1.0;
  let bloomActive = Boolean(initialConfig.bloomEnabled);

  function evaluate(measuredFps) {
    if (!Number.isFinite(measuredFps) || measuredFps <= 0) {
      return { changed: false, dprScale, bloomActive };
    }

    let changed = false;
    if (measuredFps < 40) {
      lowFpsStreak += 1;
      highFpsStreak = 0;
      if (lowFpsStreak >= 4) {
        lowFpsStreak = 0;
        if (dprScale > 0.8) {
          dprScale = 0.78;
          changed = true;
        } else if (bloomActive) {
          bloomActive = false;
          changed = true;
        }
      }
    } else if (measuredFps >= 57) {
      highFpsStreak += 1;
      lowFpsStreak = 0;
      if (highFpsStreak >= 8) {
        highFpsStreak = 0;
        if (!bloomActive && initialConfig.bloomEnabled) {
          bloomActive = true;
          changed = true;
        } else if (dprScale < 1.0) {
          dprScale = 1.0;
          changed = true;
        }
      }
    } else {
      lowFpsStreak = Math.max(0, lowFpsStreak - 1);
      highFpsStreak = Math.max(0, highFpsStreak - 1);
    }

    return { changed, dprScale, bloomActive };
  }

  return {
    evaluate,
    getState: () => ({ dprScale, bloomActive }),
  };
}
