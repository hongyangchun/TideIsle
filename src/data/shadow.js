/**
 * Pure shadow-pipeline configuration for the CSM (cascaded shadow maps) + PCSS
 * (percentage-closer soft shadows) upgrade.
 *
 * Everything here is renderer-free so it can be unit-tested in Node:
 * - per-tier cascade ranges / shadow-map sizes / PCSS enablement
 * - normalized CSM split breaks + the CSM custom-split callback
 * - the throttle policy deciding when static shadow maps re-render
 * - cascade layer classification for shadow casters (keeps the shadow pass
 *   draw-call count at the legacy single-cascade level)
 * - the GLSL source of the PCSS shadow-sampling override.
 */

/** Cascade depth ranges in world units from the camera, per quality tier. */
export const CSM_CASCADE_RANGES = Object.freeze({
  high: Object.freeze([
    Object.freeze([0, 25]),
    Object.freeze([25, 65]),
    Object.freeze([65, 150]),
  ]),
  medium: Object.freeze([
    Object.freeze([0, 40]),
    Object.freeze([40, 150]),
  ]),
  low: Object.freeze([Object.freeze([0, 150])]),
});

/**
 * Per-tier shadow pipeline settings.
 * - high: 3 cascades, 2048 near map, PCSS penumbra
 * - medium: 2 cascades, PCFSoft (no PCSS)
 * - low: legacy single 1024 map (no CSM)
 */
export const SHADOW_QUALITY = Object.freeze({
  high: Object.freeze({
    tier: 'high',
    mode: 'csm',
    cascades: 3,
    maxFar: 150,
    cascadeMapSizes: Object.freeze([2048, 1024, 1024]),
    pcss: true,
    shadowType: 'PCSS',
    updateIntervalFrames: 2,
    /** Round-robin: each frame refreshes at most this many cascades. */
    maxCascadesPerFrame: 1,
    sunDotEpsilon: 0.0004,
    cameraMoveEpsilon: 0.02,
  }),
  medium: Object.freeze({
    tier: 'medium',
    mode: 'csm',
    cascades: 2,
    maxFar: 150,
    cascadeMapSizes: Object.freeze([2048, 1024]),
    pcss: false,
    shadowType: 'PCFSoft',
    updateIntervalFrames: 2,
    maxCascadesPerFrame: 1,
    sunDotEpsilon: 0.0004,
    cameraMoveEpsilon: 0.02,
  }),
  low: Object.freeze({
    tier: 'low',
    mode: 'legacy',
    cascades: 1,
    maxFar: 150,
    cascadeMapSizes: Object.freeze([1024]),
    pcss: false,
    shadowType: 'PCFSoft',
    updateIntervalFrames: 2,
    maxCascadesPerFrame: 1,
    sunDotEpsilon: 0.0004,
    cameraMoveEpsilon: 0.02,
  }),
});

/** PCSS tuning defaults (texel-space). Tuned against the High A/B budget. */
export const PCSS_DEFAULTS = Object.freeze({
  /** Blocker-search taps (8 or 16 per the plan). */
  blockerSearchTaps: 8,
  /** Variable-radius PCF taps (16–25 per the plan). */
  pcfTaps: 16,
  /** Base blocker-search radius in texels (multiplied by shadowRadius). */
  searchRadiusTexels: 16,
  /** Penumbra growth: normalized-depth gap -> texels. */
  penumbraScale: 220,
  /** Clamp for the variable PCF radius, in texels. */
  minPenumbraTexels: 1.25,
  maxPenumbraTexels: 10,
});

/** Draw-call budget for the High A/B (shadow pass included). */
export const SHADOW_DRAW_CALL_BUDGET = 6;
/** Allowed average-FPS regression for the High A/B, as a fraction. */
export const SHADOW_FPS_BUDGET = 0.1;

/** Returns the shadow config for a quality tier (medium fallback). */
export function getShadowQualityConfig(tier = 'high') {
  return SHADOW_QUALITY[tier] || SHADOW_QUALITY.medium;
}

/**
 * Normalized cascade breaks for CSM: fraction of maxFar where each cascade ends.
 * CSM expects ascending values with the last one equal to 1.
 */
export function computeCascadeBreaks(ranges, maxFar = 150) {
  const safeFar = Number.isFinite(maxFar) && maxFar > 0 ? maxFar : 150;
  if (!Array.isArray(ranges) || ranges.length === 0) return [1];
  return ranges.map((range) => {
    const end = Array.isArray(range) ? range[1] : Number(range);
    return Math.min(1, Math.max(0, (Number.isFinite(end) ? end : safeFar) / safeFar));
  });
}

/**
 * Builds the callback CSM calls for `mode: 'custom'` splits. The callback receives
 * (cascades, near, far, target) and must push `cascades` normalized fractions.
 */
export function createCsmSplitCallback(ranges, maxFar = 150) {
  const breaks = computeCascadeBreaks(ranges, maxFar);
  return (cascades, near, far, target) => {
    for (let i = 0; i < cascades; i += 1) {
      target.push(breaks[i] !== undefined ? breaks[i] : 1);
    }
  };
}

/**
 * Returns the indices of cascades whose depth range overlaps [depthMin, depthMax].
 * Used to put a shadow caster on the cascade layers it can actually affect.
 */
export function classifyCascade(depthMin, depthMax, ranges) {
  if (!Array.isArray(ranges) || ranges.length === 0) return [];
  const min = Math.min(depthMin, depthMax);
  const max = Math.max(depthMin, depthMax);
  const out = [];
  for (let i = 0; i < ranges.length; i += 1) {
    const [start, end] = ranges[i];
    if (max >= start && min <= end) out.push(i);
  }
  return out;
}

/**
 * Caps how many cascades one caster may belong to. Keeps the total shadow-pass
 * draw calls within the +6 budget while preserving the most-overlapping cascade.
 */
export function selectCascades(depthMin, depthMax, ranges, maxPerObject = 2) {
  const hits = classifyCascade(depthMin, depthMax, ranges);
  if (hits.length <= maxPerObject) return hits;
  const overlap = (i) => {
    const [start, end] = ranges[i];
    return Math.max(0, Math.min(depthMax, end) - Math.max(depthMin, start));
  };
  return hits
    .slice()
    .sort((a, b) => overlap(b) - overlap(a) || a - b)
    .slice(0, Math.max(1, maxPerObject))
    .sort((a, b) => a - b);
}

/** Squared distance helper (avoids allocation in the per-frame policy). */
function distSq(ax, ay, az, bx, by, bz) {
  const dx = ax - bx;
  const dy = ay - by;
  const dz = az - bz;
  return dx * dx + dy * dy + dz * dz;
}

/** Normalizes a 3-component direction (returns null for degenerate input). */
function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 1e-8)) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

/**
 * Decides when static shadow maps need re-rendering.
 * Updates at most every `intervalFrames`, and only when the sun direction or the
 * camera moved beyond an epsilon (or when forced). This lets a paused, static
 * scene skip the whole shadow pass while a moving camera or sun keeps it fresh.
 */
export function createShadowUpdatePolicy({
  intervalFrames = 2,
  sunDotEpsilon = 0.0004,
  cameraMoveEpsilon = 0.02,
  cascades = 3,
  maxCascadesPerFrame = 1,
} = {}) {
  const safeInterval = Math.max(1, Math.floor(intervalFrames) || 1);
  const safeCascades = Math.max(1, Math.floor(cascades) || 1);
  const perFrame = Math.max(1, Math.min(safeCascades, Math.floor(maxCascadesPerFrame) || 1));
  let lastFrame = -Infinity;
  let lastSun = null;
  let lastCamera = null;
  let cursor = 0;
  let updates = 0;

  function shouldUpdate({ frame = 0, sunDirection = null, cameraPosition = null, force = false } = {}) {
    const f = Number.isFinite(frame) ? frame : 0;
    const sun = sunDirection && sunDirection.length >= 3 ? sunDirection : null;
    const cam = cameraPosition ? cameraPosition : null;

    if (force || lastSun === null || lastCamera === null) {
      lastFrame = f;
      const sunN = sun ? normalize3(sun) : null;
      if (sunN) lastSun = sunN;
      if (cam) lastCamera = [cam.x, cam.y, cam.z];
      updates += 1;
      return true;
    }
    if (f - lastFrame < safeInterval) return false;

    let changed = false;
    const sunN = sun ? normalize3(sun) : null;
    if (sunN) {
      const dot = lastSun[0] * sunN[0] + lastSun[1] * sunN[1] + lastSun[2] * sunN[2];
      // Epsilon is expressed on (1 - dot) so it is scale-free for unit vectors.
      if (1 - dot > sunDotEpsilon) changed = true;
    }
    if (!changed && cam) {
      const eps = cameraMoveEpsilon * cameraMoveEpsilon;
      if (distSq(cam.x, cam.y, cam.z, lastCamera[0], lastCamera[1], lastCamera[2]) > eps) changed = true;
    }
    if (!changed) return false;

    lastFrame = f;
    if (sunN) lastSun = sunN;
    if (cam) lastCamera = [cam.x, cam.y, cam.z];
    updates += 1;
    return true;
  }

  /** Which cascade lights to refresh this frame (round-robin over `cascades`). */
  function nextCascades() {
    const out = [];
    for (let i = 0; i < perFrame; i += 1) {
      out.push(cursor % safeCascades);
      cursor = (cursor + 1) % safeCascades;
    }
    return out;
  }

  return {
    shouldUpdate,
    nextCascades,
    getState: () => ({ lastFrame, cursor, updates, intervalFrames: safeInterval, perFrame }),
    reset: () => {
      lastFrame = -Infinity;
      lastSun = null;
      lastCamera = null;
      cursor = 0;
    },
  };
}

/** Deterministic low-discrepancy disk offsets for the PCSS taps. */
export function generateDiskOffsets(count) {
  const n = Math.max(1, Math.floor(count) || 1);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const offsets = [];
  for (let i = 0; i < n; i += 1) {
    const radius = Math.sqrt((i + 0.5) / n);
    const angle = i * goldenAngle;
    offsets.push([Number((Math.cos(angle) * radius).toFixed(4)), Number((Math.sin(angle) * radius).toFixed(4))]);
  }
  return offsets;
}

function glslVec2(offset) {
  return `vec2( ${offset[0].toFixed(4)}, ${offset[1].toFixed(4)} )`;
}

/**
 * Builds the fragment-shader chunk that replaces the stock shadow sampling.
 * The stock `getShadow` is renamed to `getShadowBase` and a PCSS implementation
 * is appended under the original name, so every existing call site keeps working.
 */
export function buildPcssChunk(baseChunk, params = PCSS_DEFAULTS) {
  const cfg = { ...PCSS_DEFAULTS, ...params };
  const blocker = generateDiskOffsets(cfg.blockerSearchTaps);
  const pcf = generateDiskOffsets(cfg.pcfTaps);

  const blockerTaps = blocker
    .map(
      (o) => `    sampleDepth = unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + ${glslVec2(o)} * searchRadius * texelSize ) );
    if ( sampleDepth < shadowCoord.z ) { blockerSum += sampleDepth; blockerCount += 1.0; }`,
    )
    .join('\n');

  const pcfTaps = pcf
    .map(
      (o) => `      lit += step( shadowCoord.z, unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + ${glslVec2(o)} * radius * texelSize ) ) );`,
    )
    .join('\n');

  const renamedBase = String(baseChunk).replace('float getShadow(', 'float getShadowBase(');

  return `${renamedBase}

	// ---- PCSS penumbra (TideIsle F2a): blocker search + variable-radius PCF ----
	float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {

		float shadow = 1.0;

		shadowCoord.xyz /= shadowCoord.w;
		shadowCoord.z += shadowBias;

		bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
		bool frustumTest = inFrustum && shadowCoord.z <= 1.0;

		if ( frustumTest ) {

			vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
			float searchRadius = max( shadowRadius, 1.0 ) * ${Number(cfg.searchRadiusTexels).toFixed(1)};
			float blockerSum = 0.0;
			float blockerCount = 0.0;
			float sampleDepth;

${blockerTaps}

			if ( blockerCount > 0.0 ) {

				float avgBlocker = blockerSum / blockerCount;
				float penumbra = ( shadowCoord.z - avgBlocker ) * ${Number(cfg.penumbraScale).toFixed(1)};
				float radius = clamp( penumbra, ${Number(cfg.minPenumbraTexels).toFixed(2)}, ${Number(cfg.maxPenumbraTexels).toFixed(2)} );
				float lit = 0.0;

${pcfTaps}

				shadow = lit / ${pcf.length.toFixed(1)};

			}

		}

		return mix( 1.0, shadow, shadowIntensity );

	}
`;
}
