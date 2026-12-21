/**
 * F2b lighthouse beam tuning: volumetric ray-march parameters for High and the
 * additive-cone fallback kept on Medium/Low.
 *
 * High marches the beam volume (AABB-clipped truncated cone) with 14 steps,
 * 3D/2D dust-mist noise and exponential distance attenuation. The beam opacity
 * is inversely tied to `dayFactor` so daylight stays at or below `dayMaxOpacity`.
 * All values are pure data so headless tests can lock the budget without WebGL.
 */

export const LIGHT_BEAM_TIERS = Object.freeze({
  high: Object.freeze({
    tier: 'high',
    mode: 'volumetric',
    // 12–16 step budget from the plan; 14 is the sweet spot for a 54 m cone.
    marchSteps: 14,
    // Dust-mist grain: two 3D octaves + one angular 2D band.
    noiseScale: 0.075,
    noiseOctaves: 2,
    grainStrength: 0.55,
    angularNoiseScale: 2.4,
    // Exponential distance fade (1 / (1 + d * falloff)) so the sweep thins offshore.
    distanceFalloff: 0.045,
    // Lateral spread of the grain band as the cone widens with range.
    widthSpread: 0.06,
    density: 1.0,
    radialPower: 1.6,
    axialPower: 0.7,
    // Peak night opacity of the marched volume (additive accumulation cap).
    nightOpacity: 0.62,
    // Hard ceiling in full daylight: plan says <= 0.15 or off.
    dayMaxOpacity: 0.12,
  }),
  medium: Object.freeze({
    tier: 'medium',
    mode: 'cone',
    marchSteps: 0,
    noiseScale: 0,
    noiseOctaves: 0,
    grainStrength: 0,
    angularNoiseScale: 0,
    distanceFalloff: 0.045,
    widthSpread: 0.06,
    density: 1.0,
    radialPower: 1.6,
    axialPower: 0.7,
    nightOpacity: 0.34,
    dayMaxOpacity: 0.12,
  }),
  low: Object.freeze({
    tier: 'low',
    mode: 'cone',
    marchSteps: 0,
    noiseScale: 0,
    noiseOctaves: 0,
    grainStrength: 0,
    angularNoiseScale: 0,
    distanceFalloff: 0.045,
    widthSpread: 0.06,
    density: 1.0,
    radialPower: 1.6,
    axialPower: 0.7,
    nightOpacity: 0.34,
    dayMaxOpacity: 0.12,
  }),
});

const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

/** Returns the beam config for a tier (unknown tiers fall back to High). */
export function getLightBeamConfig(tier = 'high') {
  return LIGHT_BEAM_TIERS[tier] || LIGHT_BEAM_TIERS.high;
}

/**
 * Inverse dayFactor fade: 1 at night, decaying to `dayMaxOpacity` in full day.
 * Quadratic falloff keeps the beam readable through blue hour but caps daylight.
 */
export function computeBeamDayFade(dayFactor, dayMaxOpacity = LIGHT_BEAM_TIERS.high.dayMaxOpacity) {
  const d = clamp01(dayFactor);
  const floor = clamp01(dayMaxOpacity);
  return floor + (1 - floor) * (1 - d) * (1 - d);
}

/** Distance attenuation (1 at the lens, thinning with range) for the sweep. */
export function computeBeamDistanceFade(distance, falloff = LIGHT_BEAM_TIERS.high.distanceFalloff) {
  const d = Math.max(0, Number.isFinite(distance) ? distance : 0);
  const k = Math.max(0, Number.isFinite(falloff) ? falloff : 0);
  return 1 / (1 + d * k);
}

/** Grain band half-width at range: widens linearly as the cone opens offshore. */
export function computeBeamWidthScale(distance, spread = LIGHT_BEAM_TIERS.high.widthSpread) {
  const d = Math.max(0, Number.isFinite(distance) ? distance : 0);
  const s = Math.max(0, Number.isFinite(spread) ? spread : 0);
  return 1 + d * s;
}

/**
 * Blended dust-mist grain multiplier from noise samples in [0,1].
 * Returns 1 when no grain is configured, so cone tiers stay untouched.
 */
export function computeBeamGrain(noise3a, noise3b, noise2d, grainStrength = LIGHT_BEAM_TIERS.high.grainStrength) {
  const g = clamp01(grainStrength);
  if (g <= 0) return 1;
  const n = clamp01(noise3a) * 0.5 + clamp01(noise3b) * 0.3 + clamp01(noise2d) * 0.2;
  return 1 - g + 2 * g * n;
}

/** Final beam opacity from night intensity + inverse dayFactor, clamped to the night cap. */
export function computeBeamOpacity(nightIntensity, dayFactor, config = LIGHT_BEAM_TIERS.high) {
  const night = clamp01(nightIntensity) * clamp01(config.nightOpacity);
  return night * computeBeamDayFade(dayFactor, config.dayMaxOpacity);
}
