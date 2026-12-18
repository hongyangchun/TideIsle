/**
 * Waterfall & freshwater cascade specification (M2-5 ② / plan P0-S2 MVP).
 *
 * Pure constants + parametric ballistic curtain profile shared by the mesh builder,
 * shader tests and freshwater linkage assertions. The waterfall/plunge pool/creek
 * circuit is fed by the mountain spring and is deliberately independent of the
 * ocean tide (no tide input anywhere in this module or its shaders).
 */

import { clamp, lerp } from './islandMath.js';

export const WATERFALL_SPEC = Object.freeze({
  /** Crest height at the cliff lip (tucked 0.32 units inside the rock lip in Z). */
  topY: 14.32,
  lipTuckZ: 0.32,
  /** Fixed plunge-pool surface elevation (never affected by tide). */
  poolSurfaceY: 3.16,
  /** Curtain bottom sits this far below the plunge-pool surface (no fading cut-off). */
  bottomSubmerge: 0.26,
  /** Horizontal impact offset from the plunge-pool centre. */
  impactZOffset: -0.65,
  /** Curtain half-width at the crest and at the plunge pool. */
  widthTop: 0.58,
  widthBottom: 1.86,
  /** Mesh tessellation (48 x 12 = 1,152 tris, single draw call). */
  segmentsX: 12,
  segmentsY: 48,
  /** Ballistic vertical fall exponent (accelerating curtain). */
  fallExponent: 1.86,
  /** Forks/gathers along the fall (bulge modulation). */
  forkFrequency: 3.1,
  forkAmplitude: 0.12,
  /** Outward (+Z) bow of the curtain mid-fall. */
  bowTop: 0.16,
  bowBottom: 0.44,
});

export const WATERFALL_BOTTOM_Y = WATERFALL_SPEC.poolSurfaceY - WATERFALL_SPEC.bottomSubmerge;
export const WATERFALL_SPRAY_ORIGIN_Y = WATERFALL_SPEC.poolSurfaceY + 0.09;

/**
 * Evaluates the ballistic curtain cross-section row at progress v in [0, 1]
 * (0 = tucked crest, 1 = submerged plunge-pool foot).
 */
export function getWaterfallProfile(v, out = null) {
  const t = clamp(v, 0, 1);
  const s = WATERFALL_SPEC;
  const y = lerp(s.topY, WATERFALL_BOTTOM_Y, Math.pow(t, s.fallExponent));
  const zProgress = Math.pow(t, 0.88);
  // x/z anchor interpolation is applied by the mesh builder from LANDMARKS.
  const halfWidth =
    lerp(s.widthTop, s.widthBottom, Math.pow(t, 0.82)) *
    (1 + s.forkAmplitude * Math.sin(t * Math.PI * s.forkFrequency + 0.6));
  const bow = Math.sin(t * Math.PI) * lerp(s.bowTop, s.bowBottom, t);
  const target = out || {};
  target.y = y;
  target.zProgress = zProgress;
  target.halfWidth = halfWidth;
  target.bow = bow;
  return target;
}
