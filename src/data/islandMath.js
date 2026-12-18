/**
 * Pure deterministic math, noise, sculpted multi-landform heightfield, biome/surface zones,
 * creek/footpath/tide-pool/sea-arch geometry queries, and ocean wave utilities for TideIsle.
 * Shared by terrain generation, landforms, prop placement, ocean depth baking, and camera clearance.
 */

export const ISLAND_WORLD_SPAN = 180;
export const SEA_LEVEL = 0;

/**
 * Deterministic PRNG (Mulberry32)
 * @param {number} seed
 * @returns {() => number}
 */
export function createRng(seed = 1337) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

/**
 * Smooth 2D value noise in [-1, 1]
 */
export function noise2D(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;

  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);

  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);

  const val = lerp(lerp(a, b, u), lerp(c, d, u), v);
  return val * 2 - 1;
}

/**
 * Fractal Brownian Motion in roughly [-1, 1]
 */
export function fbm2D(x, z, octaves = 5, lacunarity = 2.05, gain = 0.5) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += amp * noise2D(x * freq, z * freq);
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return norm > 0 ? sum / norm : 0;
}

/**
 * Ridged multifractal noise in [0, 1] for crisp volcanic ridges and cliff ribs.
 */
export function ridgedFbm2D(x, z, octaves = 4) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    const n = 1 - Math.abs(noise2D(x * freq, z * freq));
    sum += amp * n * n;
    norm += amp;
    freq *= 2.1;
    amp *= 0.48;
  }
  return norm > 0 ? sum / norm : 0;
}

function peakedGaussian2D(x, z, cx, cz, rx, rz, angle = 0, sharpness = 0.72) {
  const dx = x - cx;
  const dz = z - cz;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const lx = dx * cosA - dz * sinA;
  const lz = dx * sinA + dz * cosA;
  const d2 = (lx * lx) / (rx * rx) + (lz * lz) / (rz * rz);
  return Math.exp(-Math.pow(d2, sharpness));
}

/**
 * Smooth geological terracing helper: introduces subtle horizontal strata steps
 * on cliffs and volcanic slopes while staying C1-continuous.
 */
function geologicalTerrace(h, stepHeight = 3.1, strength = 0.34) {
  const scaled = h / stepHeight;
  const base = Math.floor(scaled);
  const frac = scaled - base;
  // Sharpen riser slightly while flattening bench
  const stepped = base + smoothstep(0.16, 0.88, frac);
  return lerp(h, stepped * stepHeight, strength);
}

/**
 * Minimum distance & interpolation parameter from (x, z) to a 2D polyline.
 */
function distanceToPolyline(x, z, points) {
  let bestDist = Infinity;
  let bestT = 0;
  let bestWidth = points[0].width || 1.5;
  let bestWaterY = points[0].waterY || 0;
  const segCount = points.length - 1;

  for (let i = 0; i < segCount; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    const abx = b.x - a.x;
    const abz = b.z - a.z;
    const abLenSq = abx * abx + abz * abz || 1;
    const u = clamp(((x - a.x) * abx + (z - a.z) * abz) / abLenSq, 0, 1);
    const px = a.x + abx * u;
    const pz = a.z + abz * u;
    const d = Math.hypot(x - px, z - pz);
    if (d < bestDist) {
      bestDist = d;
      bestT = (i + u) / segCount;
      bestWidth = lerp(a.width || 1.5, b.width || 1.5, u);
      bestWaterY = lerp(a.waterY ?? 0, b.waterY ?? 0, u);
    }
  }
  return { dist: bestDist, t: bestT, width: bestWidth, waterY: bestWaterY };
}

/**
 * Landmarks & key anchor coordinates on TideIsle.
 * Height at each anchor is guaranteed by getIslandHeight / getTerrainHeight.
 */
export const LANDMARKS = Object.freeze({
  lighthouse: Object.freeze({ x: 26.5, z: 2.0 }),
  cottage: Object.freeze({ x: 19.2, z: 5.2 }),
  campfire: Object.freeze({ x: 4.0, z: 19.8 }),
  jettyStart: Object.freeze({ x: -12.2, z: 19.6 }),
  jettyEnd: Object.freeze({ x: -17.4, z: 30.2 }),
  boat: Object.freeze({ x: -21.2, z: 28.6 }),
  summit: Object.freeze({ x: -11.5, z: -12.5 }),
  // Sprint 1 sculpted landforms
  eastSpur: Object.freeze({ x: 8.5, z: -13.5 }),
  westRidge: Object.freeze({ x: -23.5, z: -2.5 }),
  waterfallTop: Object.freeze({ x: -1.2, z: -2.2 }),
  plungePool: Object.freeze({ x: -1.4, z: 4.0 }),
  streamMouth: Object.freeze({ x: -7.5, z: 20.6 }),
  sandSpit: Object.freeze({ x: 17.8, z: 24.5 }),
  seaArch: Object.freeze({ x: 28.5, z: 17.8 }),
  tidePool: Object.freeze({ x: -25.0, z: 19.2 }),
  tidePoolUpper: Object.freeze({ x: -28.4, z: 16.0 }),
  eastStack: Object.freeze({ x: 40.5, z: -8.5 }),
  northIslet: Object.freeze({ x: -24.5, z: -27.5 }),
  westStack: Object.freeze({ x: -35.5, z: 18.0 }),
  // Sprint 2 living fishing village, bridge & coastal narrative anchors
  boathouse: Object.freeze({ x: -14.2, z: 17.8 }),
  netRack: Object.freeze({ x: -9.2, z: 19.3 }),
  creekBridge: Object.freeze({ x: -7.3, z: 20.3 }), // Relocated to low creek-mouth crossing (M1 D-06)
  fisherHouse: Object.freeze({ x: 8.6, z: 11.8 }),
  coveHouse: Object.freeze({ x: 13.8, z: 15.0 }),
  westLookout: Object.freeze({ x: -17.6, z: 12.6 }),
});

/**
 * Architectural & key landmark footprints shared by vegetation scattering and unit tests
 * so trees, bushes, and boulders never clip into buildings, paths, or hero sightlines.
 */
export const ARCHITECTURAL_FOOTPRINTS = Object.freeze([
  Object.freeze({ id: 'lighthouse', x: LANDMARKS.lighthouse.x, z: LANDMARKS.lighthouse.z, radius: 5.6 }),
  Object.freeze({ id: 'cottage', x: LANDMARKS.cottage.x, z: LANDMARKS.cottage.z, radius: 4.8 }),
  Object.freeze({ id: 'boathouse', x: LANDMARKS.boathouse.x, z: LANDMARKS.boathouse.z, radius: 4.0 }),
  Object.freeze({ id: 'netRack', x: LANDMARKS.netRack.x, z: LANDMARKS.netRack.z, radius: 2.8 }),
  Object.freeze({ id: 'creekBridge', x: LANDMARKS.creekBridge.x, z: LANDMARKS.creekBridge.z, radius: 3.1 }),
  Object.freeze({ id: 'fisherHouse', x: LANDMARKS.fisherHouse.x, z: LANDMARKS.fisherHouse.z, radius: 4.6 }),
  Object.freeze({ id: 'coveHouse', x: LANDMARKS.coveHouse.x, z: LANDMARKS.coveHouse.z, radius: 4.5 }),
  Object.freeze({ id: 'westLookout', x: LANDMARKS.westLookout.x, z: LANDMARKS.westLookout.z, radius: 3.4 }),
  Object.freeze({ id: 'campfire', x: LANDMARKS.campfire.x, z: LANDMARKS.campfire.z, radius: 4.6 }),
  Object.freeze({ id: 'jettyStart', x: LANDMARKS.jettyStart.x, z: LANDMARKS.jettyStart.z, radius: 3.8 }),
]);

/**
 * Returns true if (x, z) falls inside any building footprint, waterway, footpath, or key sightline.
 */
export function isInsideClearZone(x, z, extraMargin = 0) {
  for (let i = 0; i < ARCHITECTURAL_FOOTPRINTS.length; i += 1) {
    const fp = ARCHITECTURAL_FOOTPRINTS[i];
    if (Math.hypot(x - fp.x, z - fp.z) < fp.radius + extraMargin) return true;
  }
  const arch = getSeaArchInfo();
  const landformZones = [
    { x: LANDMARKS.waterfallTop.x, z: LANDMARKS.waterfallTop.z, r: 4.6 },
    { x: LANDMARKS.plungePool.x, z: LANDMARKS.plungePool.z, r: 4.8 },
    { x: LANDMARKS.streamMouth.x, z: LANDMARKS.streamMouth.z, r: 3.8 },
    { x: LANDMARKS.sandSpit.x, z: LANDMARKS.sandSpit.z, r: 5.2 },
    { x: arch.center.x, z: arch.center.z, r: 8.6 },
    { x: LANDMARKS.tidePool.x, z: LANDMARKS.tidePool.z, r: 4.0 },
    { x: LANDMARKS.tidePoolUpper.x, z: LANDMARKS.tidePoolUpper.z, r: 3.4 },
    // Preserve foreground sightlines along cove beach and village promenade
    { x: 16.5, z: 24.0, r: 5.5 },
    { x: 8.5, z: 22.0, r: 4.2 },
  ];
  for (let i = 0; i < landformZones.length; i += 1) {
    const zc = landformZones[i];
    if (Math.hypot(x - zc.x, z - zc.z) < zc.r + extraMargin * 0.5) return true;
  }
  // Keep waterfall cascade corridor unobstructed from bay & village viewpoints
  if (x > -5.8 && x < 2.2 && z > -3.0 && z < 11.2) return true;
  const creek = getCreekProximity(x, z);
  if (creek.dist < creek.width + 1.55 + extraMargin * 0.4) return true;
  if (getFootpathMask(x, z) > 0.34) return true;
  if (getTidePoolInfo(x, z).inPool) return true;
  return false;
}

/**
 * Ordered centerline polyline for the mountain creek flowing from the plunge pool into the bay.
 */
export const CREEK_POINTS = Object.freeze([
  Object.freeze({ x: -1.4, z: 4.0, width: 2.45, waterY: 3.15 }),
  Object.freeze({ x: -2.2, z: 7.4, width: 1.55, waterY: 2.38 }),
  Object.freeze({ x: -4.1, z: 11.2, width: 1.48, waterY: 1.65 }),
  Object.freeze({ x: -5.8, z: 15.2, width: 1.65, waterY: 0.92 }),
  Object.freeze({ x: -6.9, z: 18.4, width: 2.05, waterY: 0.30 }),
  Object.freeze({ x: -7.6, z: 21.4, width: 2.75, waterY: -0.05 }),
]);

/**
 * Ordered coastal footpath connecting jetty beach -> creek-mouth low bridge -> campfire terrace ->
 * village square -> keeper's cottage front yard -> south/east wrap around cottage -> lighthouse ridge shoulder.
 * Explicitly avoids clipping inside Keeper's Cottage, Lighthouse tower, Fisherman's House, or Cove House.
 */
export const FOOTPATH_POINTS = Object.freeze([
  Object.freeze({ x: -10.82, z: 19.31, width: 1.3 }),  // Jetty beach head east of jetty-head-2 foot, west of creek bridge landing (round-4 A2: seg-0 stays slabs, 15.2deg)
  Object.freeze({ x: -10.67, z: 19.86, width: 1.4 }), // Creek bridge west landing
  Object.freeze({ x: -7.3, z: 20.3, width: 1.5 }),   // Creek bridge span centre (rendered by bridge)
  Object.freeze({ x: -3.93, z: 20.74, width: 1.4 }), // Creek bridge east landing
  Object.freeze({ x: -1.25, z: 22.75, width: 1.2, landing: true }), // East-bank stair landing pad centre
  Object.freeze({ x: -0.6, z: 20.4, width: 1.3 }),
  Object.freeze({ x: 2.665, z: 19.588, width: 1.35 }), // Round-4 A3: on the seg-7 heading line so seg-6 slabs meet seg-7 treads colinearly
  Object.freeze({ x: 6.109, z: 20.215, width: 1.3 }), // Round-4 A3: on the village-square west-face south-slot normal (seg-7 meets the enlarged square pad dead-normal at along +0.80)
  Object.freeze({ x: 9.4, z: 17.8, width: 1.4 }),  // Village square pad centre (pad mesh centre is offset +2.2m south in createArchitecture)
  Object.freeze({ x: 5.289, z: 18.57, width: 1.25, landing: true }), // Round-4 A3: west-slope landing 1 (seg-8 arrives on its east face; seg-9 leaves its north face)
  Object.freeze({ x: 6.157, z: 13.798, width: 1.25, landing: true }), // Round-4 A3: west-slope landing 2 (seg-9 arrives on its south face; seg-10 slabs leave its west face)
  Object.freeze({ x: 0.933, z: 13.458, width: 1.25 }), // Round-4 A3: west contour slab node west of the Fisherman's House
  Object.freeze({ x: 4.5, z: 11.5, width: 1.25 }),   // Round-4 A3: contour slab node NW of the Fisherman's House west edge
  Object.freeze({ x: 9.0, z: 8.6, width: 1.25 }),   // Round-4 A3: north bench slab node above the Fisherman's House north edge
  Object.freeze({ x: 12.784, z: 9.092, width: 1.25 }), // Round-4 A3: on path-node-10's west-face normal at along -0.55 (NW end, high ground), 3.0m out (seg-13 slab hop onto the pad)
  Object.freeze({ x: 15.961, z: 11.113, width: 1.25, landing: true }), // Mid-slope path switchback landing pad (round-4 A1: moved NE off the Cove House corner so seg-9/seg-10 meet it dead-normal; A3 village re-route ends here)
  Object.freeze({ x: 19.515, z: 12.002, width: 1.35, landing: true }), // Keeper's Cottage yard landing pad centre (round-4 A1: 1.6x3.3m foldback pad, centre shifted SW so seg-11 leaves its north face dead-normal)
  Object.freeze({ x: 21.347, z: 7.895, width: 1.25, landing: true }), // Round-4 A3: yard-to-lighthouse turn landing (seg-16 arrives on its south face; seg-17 leaves its east face)
  Object.freeze({ x: 21.99, z: 8.74, width: 1.25 }), // Lighthouse ridge stair foot (Cottage East Yard; round-4 B: moved SE off the old line so the flight's lower treads clear the hillside bulge and the turn-landing corner — see lighthouse-lower in createArchitecture)
  Object.freeze({ x: 27.4, z: 8.94, width: 1.25, landing: true }), // Lighthouse lower mid terrace (lower flight start)
  Object.freeze({ x: 28.2, z: 7.8, width: 1.25, landing: true }), // Lighthouse ridge stair mid landing centre
  Object.freeze({ x: 24.9, z: 6.1, width: 1.35 }),   // Lighthouse shoulder terrace
]);

/**
 * Secondary branch trails connecting the main coastal path to the West Bluff Lookout,
 * Campfire clearing, Fisherman's Stone House, and Cove Sailor's Cottage.
 */
export const BRANCH_FOOTPATHS = Object.freeze({
  westLookout: Object.freeze([
    Object.freeze({ x: -16.8, z: 19.3, width: 1.15 }),
    Object.freeze({ x: -23.0, z: 18.465, width: 1.15 }), // Landing L1 (west crest, east-face switchback)
    Object.freeze({ x: -18.5, z: 16.795, width: 1.15 }), // Landing L2 (east bench, west-face switchback)
    Object.freeze({ x: -23.4, z: 15.125, width: 1.15 }), // Landing L3 (west crest, east-face switchback)
    Object.freeze({ x: -18.825, z: 14.29, width: 1.15 }), // Landing L4 -> deck west entry
  ]),
  campfire: Object.freeze([
    Object.freeze({ x: 2.8, z: 18.6, width: 1.05 }),
    Object.freeze({ x: 4.0, z: 19.8, width: 1.05 }),
  ]),
  fisherHouse: Object.freeze([
    Object.freeze({ x: 9.4, z: 17.8, width: 1.1 }),
    Object.freeze({ x: 11.46, z: 18.35, width: 1.1 }), // Round-4 A3: Fisher veranda stair foot ESE (searched threading: clear of the square pad, seg-7/8/9/10 corridors and both house footprints); round-4 B: 5cm SW nudge so the last tread clears the Cove House foundation corner (T5)
    Object.freeze({ x: 8.2, z: 14.8, width: 1.1 }),
  ]),
  coveHouse: Object.freeze([
    Object.freeze({ x: 9.4, z: 17.8, width: 1.1 }),
    Object.freeze({ x: 10.8, z: 18.2, width: 1.1 }),
    Object.freeze({ x: 10.09, z: 21.11, width: 1.1 }), // Cove stair foot landing (on the turn-landing west-face normal)
  ]),
});

/**
 * Tide pool basin definitions on the low southwestern rocky coastal reef shelf.
 */
export const TIDE_POOLS = Object.freeze([
  Object.freeze({ x: -25.0, z: 19.2, rx: 2.35, rz: 1.85, waterY: 0.42, bedDepth: 0.52 }),
  Object.freeze({ x: -28.4, z: 16.0, rx: 1.85, rz: 1.55, waterY: 0.62, bedDepth: 0.48 }),
]);

/**
 * Natural Sea Arch geometry specification (shared by landforms mesh + ocean depth/foam baking).
 */
export function getSeaArchInfo() {
  const cx = LANDMARKS.seaArch.x;
  const cz = LANDMARKS.seaArch.z;
  const yaw = 0.54; // Radians: spans roughly WNW <-> ESE off the SE cliff flank
  const halfSpan = 5.4;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  return {
    center: { x: cx, z: cz },
    yaw,
    halfSpan,
    crownHeight: 8.1,
    tunnelClearance: 5.3,
    pierRadius: 2.45,
    pierA: { x: cx - cosY * halfSpan, z: cz - sinY * halfSpan },
    pierB: { x: cx + cosY * halfSpan, z: cz + sinY * halfSpan },
  };
}

/**
 * Evaluates proximity to the island waterfall plunge pool & winding creek.
 */
export function getCreekProximity(x, z) {
  const poly = distanceToPolyline(x, z, CREEK_POINTS);
  const poolDist = Math.hypot(x - LANDMARKS.plungePool.x, z - LANDMARKS.plungePool.z);
  const bankFactor = 1 - smoothstep(poly.width * 0.52, poly.width * 1.95, poly.dist);
  const poolFactor = 1 - smoothstep(1.7, 3.15, poolDist);
  const wetness = Math.max(bankFactor, poolFactor);
  return {
    dist: poly.dist,
    t: poly.t,
    width: poly.width,
    waterY: lerp(poly.waterY, 3.15, poolFactor),
    wetness,
    poolFactor,
    bankFactor,
  };
}

/**
 * Returns [0, 1] mask indicating how strongly (x, z) lies on the packed-earth coastal footpath
 * or one of its connected landmark branch paths.
 */
export function getFootpathMask(x, z) {
  const wobble = noise2D(x * 0.38 + 2.1, z * 0.38 - 1.7) * 0.24;
  const mainPoly = distanceToPolyline(x, z, FOOTPATH_POINTS);
  let best = 1 - smoothstep(mainPoly.width * 0.42, mainPoly.width * 1.08, Math.max(0, mainPoly.dist + wobble));

  const branches = Object.values(BRANCH_FOOTPATHS);
  for (let i = 0; i < branches.length; i += 1) {
    const bp = distanceToPolyline(x, z, branches[i]);
    const m = 1 - smoothstep(bp.width * 0.42, bp.width * 1.05, Math.max(0, bp.dist + wobble * 0.85));
    if (m > best) best = m;
  }
  return best;
}

/**
 * Evaluates whether (x, z) sits inside one of the western rocky tide pools.
 */
export function getTidePoolInfo(x, z) {
  let maxMask = 0;
  let waterY = 0;
  let bedDepth = 0;
  let rimMask = 0;

  for (let i = 0; i < TIDE_POOLS.length; i += 1) {
    const p = TIDE_POOLS[i];
    const normD = Math.hypot((x - p.x) / p.rx, (z - p.z) / p.rz);
    const inner = 1 - smoothstep(0.52, 1.0, normD);
    const rim = smoothstep(0.75, 1.05, normD) * (1 - smoothstep(1.05, 1.48, normD));
    if (inner > maxMask) {
      maxMask = inner;
      waterY = p.waterY;
      bedDepth = p.bedDepth;
    }
    rimMask = Math.max(rimMask, rim);
  }

  return { inPool: maxMask > 0.25, mask: maxMask, rimMask, waterY, bedDepth };
}

/**
 * Procedural sculpted miniature-diorama island heightfield (y = 0 is sea level).
 * Features:
 * - Asymmetric volcanic twin-peak massif (Main Crag Peak ~26.8 + Eastern Twin Spur ~18.2)
 * - Stepped geological strata cliffs & western bluff with tide-pool rock shelf
 * - Waterfall cliff amphitheater, recessed plunge pool, and winding creek into the bay
 * - Sheltered Crescent Lagoon, wide golden beach & sweeping southeastern Sand Spit
 * - Eastern cliff headland plateau for lighthouse & keeper's cottage
 * - Satellite sea stacks & submerged reef shelves
 */
export function getIslandHeight(x, z) {
  const dist = Math.hypot(x, z);
  const angle = Math.atan2(z, x);

  // Organic asymmetric coastline silhouette warp
  const coastWarp =
    fbm2D(x * 0.032 + 4.1, z * 0.032 - 2.7, 3) * 7.8 +
    Math.sin(angle * 3 + 0.55) * 3.6 +
    Math.cos(angle * 2 - 1.05) * 3.4;

  const effectiveRadius = Math.max(0, dist + coastWarp);

  // Broad seabed shelf tapering smoothly to deep abyss (-11.5)
  const shelf = lerp(0.8, -11.5, smoothstep(26, 79, effectiveRadius));

  // Asymmetric main island body
  const mainMass = 6.2 * peakedGaussian2D(x, z, -2.5, -2.0, 31, 25, 0.22, 1.0);

  // 1. Asymmetric Main Crag Peak (NW, sculpted chiseled volcanic spire ~26.2)
  const peakCore = 15.8 * peakedGaussian2D(x, z, -11.5, -12.5, 11.4, 9.6, -0.42, 0.68);
  const peakShoulderNW = 6.8 * peakedGaussian2D(x, z, -20.0, -13.2, 9.2, 6.8, -0.24, 0.78);
  const peakButtressS = 4.6 * peakedGaussian2D(x, z, -10.8, -3.5, 7.6, 6.4, 0.16, 0.85);

  // 2. Eastern Twin Spur (NE, sharp secondary rocky pinnacle ~18.5 with deep saddle at x ~ -1)
  const eastSpur = 11.4 * peakedGaussian2D(x, z, 8.5, -13.5, 8.8, 7.2, 0.34, 0.68);
  const eastSpurNeck = 4.0 * peakedGaussian2D(x, z, 11.8, -6.5, 8.0, 6.6, 0.12, 1.0);

  // 3. Waterfall Saddle Shelf (perched spring at (-1.2, -2.2), dropping sharply at z = 0..2.5)
  const waterfallHead = 6.6 * peakedGaussian2D(x, z, -1.2, -4.6, 6.6, 4.5, 0.05, 1.0);
  const saddleCut = 4.5 * peakedGaussian2D(x, z, -1.0, -9.8, 5.2, 6.2, 0.08, 1.0);

  // 4. Western Coastal Bluff & Terraced Palm Ridge
  const westRidge = 6.4 * peakedGaussian2D(x, z, -23.5, -2.5, 9.5, 8.8, -0.28, 0.82);
  const westMeadow = 3.2 * peakedGaussian2D(x, z, -16.8, 7.6, 10.2, 8.4, 0.18, 1.0);

  // Low Western Tide Pool Rocky Reef Shelf (flat dark basalt coastal shelf around y ~ 0.9)
  const tideShelf = 2.6 * peakedGaussian2D(x, z, -26.4, 17.5, 6.4, 5.2, -0.32, 1.0);

  // 5. Eastern Lighthouse Headland & Cliff Neck
  const headlandBase = 11.4 * peakedGaussian2D(x, z, 26.5, 2.0, 9.4, 8.0, 0.18, 0.95);
  const headlandNeck = 4.8 * peakedGaussian2D(x, z, 17.5, 3.8, 9.0, 5.8, 0.08, 1.0);
  const northCliffFlank = 4.2 * peakedGaussian2D(x, z, 23.0, -7.5, 7.8, 6.0, 0.45, 1.0);

  // 6. Central-East Warm Beach Cove & Sweeping Golden Sand Spit (low delicate sandbar y ~ 0.8..1.6)
  const eastBeach = 2.4 * peakedGaussian2D(x, z, 6.0, 17.8, 10.8, 7.6, -0.25, 1.0);
  const sandSpitMid = 2.1 * peakedGaussian2D(x, z, 14.5, 22.2, 6.8, 3.6, 0.56, 1.0);
  const sandSpitTip = 1.9 * peakedGaussian2D(x, z, 19.2, 25.5, 5.0, 2.6, 0.72, 1.0);

  // 7. Deep Sheltered Crescent Lagoon Carving (crystal turquoise bay) + Sea Arch Channel
  const coveCarve = 8.4 * peakedGaussian2D(x, z, -15.4, 30.8, 14.8, 11.6, 0.22, 1.0);
  const innerBayScoop = 2.8 * peakedGaussian2D(x, z, -11.4, 25.8, 8.8, 6.8, 0.14, 1.0);
  const seArchChannel = 5.8 * peakedGaussian2D(x, z, 28.5, 17.8, 7.6, 6.8, 0.54, 1.0);

  // 8. Satellite Sea Stacks & Islets (for outer surf foam & silhouette)
  const northIslet = 8.4 * peakedGaussian2D(x, z, -24.5, -27.5, 6.0, 4.8, 0.42, 0.76);
  const eastStack = 8.2 * peakedGaussian2D(x, z, 40.5, -8.5, 4.2, 3.8, -0.28, 0.74);
  const westStack = 6.0 * peakedGaussian2D(x, z, -35.5, 18.0, 4.4, 3.9, 0.22, 0.78);

  // Crisp ridged rock detail on mountains and coastal cliffs
  const mountainMass = peakCore + peakShoulderNW + eastSpur + headlandBase * 0.55;
  const ridgeDetail = ridgedFbm2D(x * 0.072 + 1.3, z * 0.072 - 5.2, 4) * 3.8 * smoothstep(3.2, 13.5, mountainMass);

  // Micro natural undulation
  const microNoise = fbm2D(x * 0.055 - 8.4, z * 0.055 + 3.1, 4) * 1.45;
  const fineGrain = fbm2D(x * 0.16 + 2.2, z * 0.16 + 7.7, 3) * 0.32;

  let h =
    shelf +
    mainMass +
    peakCore +
    peakShoulderNW +
    peakButtressS +
    eastSpur +
    eastSpurNeck +
    waterfallHead -
    saddleCut +
    westRidge +
    westMeadow +
    tideShelf +
    headlandBase +
    headlandNeck +
    northCliffFlank +
    eastBeach +
    sandSpitMid +
    sandSpitTip +
    northIslet +
    eastStack +
    westStack +
    ridgeDetail -
    coveCarve -
    innerBayScoop -
    seArchChannel;

  // Attenuate terrain noise smoothly underwater so deep seabed is clean
  const landMask = smoothstep(-6.0, 2.2, h);
  h += (microNoise + fineGrain) * (0.22 + 0.78 * landMask);

  // Apply subtle geological strata terracing above coastal elevation for sculpted cliff benches
  if (h > 4.2) {
    const terraceBlend = smoothstep(4.2, 11.5, h) * 0.38;
    h = lerp(h, geologicalTerrace(h, 3.2, 0.62), terraceBlend);
  }

  // ---- Carve Waterfall Cliff Notch, Plunge Pool & Winding Creek Channel ----
  const wfDist = Math.hypot(x - LANDMARKS.waterfallTop.x, z - LANDMARKS.waterfallTop.z);
  const wfNotch = 1 - smoothstep(1.2, 4.2, wfDist);
  h = lerp(h, 13.6, wfNotch * 0.78);

  // Steep amphitheater cliff drop directly between waterfallTop (z=-2.2) and plungePool (z=4.0)
  const gorgeX = Math.abs(x - (-1.3));
  if (gorgeX < 5.5 && z > -2.5 && z < 5.2) {
    const xMask = 1 - smoothstep(1.8, 5.4, gorgeX);
    const dropT = smoothstep(-1.8, 2.2, z);
    const targetGorgeY = lerp(13.4, 2.2, dropT);
    const zFade = smoothstep(-2.5, -1.2, z) * (1 - smoothstep(3.6, 5.2, z));
    h = lerp(h, targetGorgeY, xMask * zFade * 0.82);
  }

  // Plunge pool depression & gentle sun-catching creek ravine into the bay
  const creek = getCreekProximity(x, z);
  if (creek.poolFactor > 0.001) {
    const poolBedTarget = 2.15;
    h = lerp(h, Math.min(h, poolBedTarget), Math.min(1, creek.poolFactor * 1.04));
  }
  if (creek.bankFactor > 0.001) {
    // Wider, softer grassy/sandy banks avoiding sharp dark gray vertical trench walls
    const channelTarget = creek.waterY - 0.54;
    h = lerp(h, Math.min(h, channelTarget), Math.min(1, creek.bankFactor * 1.02));
  }

  // ---- Sculpt Low Coastal Tide Pools (flat basalt shelf + shallow seawater basins) ----
  const tp = getTidePoolInfo(x, z);
  if (tp.rimMask > 0.001) {
    h = lerp(h, 0.92, tp.rimMask * 0.72);
  }
  if (tp.mask > 0.001) {
    h = lerp(h, tp.waterY - tp.bedDepth, tp.mask * 0.96);
  }

  // ---- Flatten Key Architectural & Coastal Plateaus Firmly ----
  // 1. Lighthouse headland plateau at (26.5, 2.0) -> y = 12.2
  const lhDist = Math.hypot(x - LANDMARKS.lighthouse.x, z - LANDMARKS.lighthouse.z);
  const lhFlat = 1 - smoothstep(3.4, 7.6, lhDist);
  h = lerp(h, 12.2, lhFlat * 0.96);

  // 2. Keeper's cottage shelf at (19.2, 5.2) -> y = 8.6
  const cotDist = Math.hypot(x - LANDMARKS.cottage.x, z - LANDMARKS.cottage.z);
  const cotFlat = 1 - smoothstep(2.6, 5.8, cotDist);
  h = lerp(h, 8.6, cotFlat * 0.88);

  // 3. Campfire golden sand clearing at (3.2, 19.8) -> y = 1.85 (dry warm beach sand)
  const campDist = Math.hypot(x - LANDMARKS.campfire.x, z - LANDMARKS.campfire.z);
  const campFlat = 1 - smoothstep(3.2, 9.0, campDist);
  h = lerp(h, 1.85, campFlat * 0.84);

  // 4. Sweeping golden sand spit crest at (17.8, 24.5) -> low sandy peninsula (~1.15)
  const spitDist = Math.hypot(x - LANDMARKS.sandSpit.x, z - LANDMARKS.sandSpit.z);
  const spitFlat = 1 - smoothstep(3.5, 9.5, spitDist);
  h = lerp(h, 1.18, spitFlat * 0.78);

  // 5. Jetty beach approach at (-12.2, 19.6) -> firmly above waterline (~0.95)
  const jettyStartDist = Math.hypot(x - LANDMARKS.jettyStart.x, z - LANDMARKS.jettyStart.z);
  const jettyFlat = 1 - smoothstep(1.8, 5.0, jettyStartDist);
  h = lerp(h, 0.95, jettyFlat * 0.86);

  // 6. Sprint 2 fishing village architectural terraces (gentle local benches for zero floating foundations)
  const bhDist = Math.hypot(x - LANDMARKS.boathouse.x, z - LANDMARKS.boathouse.z);
  const bhFlat = 1 - smoothstep(2.1, 4.6, bhDist);
  h = lerp(h, 1.35, bhFlat * 0.85);

  const fhDist = Math.hypot(x - LANDMARKS.fisherHouse.x, z - LANDMARKS.fisherHouse.z);
  const fhFlat = 1 - smoothstep(2.4, 5.2, fhDist);
  h = lerp(h, 5.85, fhFlat * 0.86);

  const chDist = Math.hypot(x - LANDMARKS.coveHouse.x, z - LANDMARKS.coveHouse.z);
  const chFlat = 1 - smoothstep(2.4, 5.0, chDist);
  h = lerp(h, 4.62, chFlat * 0.86);

  const wlDist = Math.hypot(x - LANDMARKS.westLookout.x, z - LANDMARKS.westLookout.z);
  const wlFlat = 1 - smoothstep(1.8, 4.2, wlDist);
  h = lerp(h, 6.85, wlFlat * 0.82);

  return h;
}

/**
 * Alias for Sprint 1 & Sprint 2 consumers expecting getTerrainHeight.
 */
export const getTerrainHeight = getIslandHeight;

/**
 * Numerical surface normal of the terrain at (x, z)
 */
export function getIslandNormal(x, z, eps = 0.55) {
  const hL = getIslandHeight(x - eps, z);
  const hR = getIslandHeight(x + eps, z);
  const hD = getIslandHeight(x, z - eps);
  const hU = getIslandHeight(x, z + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

/**
 * Estimates local concavity / ambient occlusion in [0, 1] (0 = deep crevice, 1 = exposed ridge).
 */
export function getTerrainCavity(x, z, radius = 1.6) {
  const hC = getIslandHeight(x, z);
  const avg =
    0.25 *
    (getIslandHeight(x + radius, z) +
      getIslandHeight(x - radius, z) +
      getIslandHeight(x, z + radius) +
      getIslandHeight(x, z - radius));
  const diff = hC - avg;
  return clamp(0.65 + diff * 0.24, 0.18, 1.0);
}

/**
 * Detailed surface zone classification for Sprint 1/2 props, shaders, and tests.
 */
export function getSurfaceZone(x, z) {
  const height = getIslandHeight(x, z);
  const normal = getIslandNormal(x, z, 0.65);
  const slope = 1 - normal[1];
  const creek = getCreekProximity(x, z);
  const tp = getTidePoolInfo(x, z);
  const pathMask = getFootpathMask(x, z);

  let zone = 'deepWater';
  if (tp.inPool) {
    zone = 'tidePool';
  } else if (creek.wetness > 0.55 && height > -0.25) {
    zone = 'creek';
  } else if (height < -2.6) {
    zone = 'deepWater';
  } else if (height < -0.15) {
    zone = 'shallowWater';
  } else if (height < 0.72 && slope < 0.26) {
    zone = 'wetSand';
  } else if (pathMask > 0.45 && height > 0.7 && slope < 0.28) {
    zone = 'footpath';
  } else if (height < 2.55 && slope < 0.24) {
    zone = 'drySand';
  } else if (height > 19.5) {
    zone = 'peak';
  } else if (slope > 0.30 || height > 16.8) {
    zone = 'cliff';
  } else if (height > 10.5 || creek.wetness > 0.22) {
    zone = 'moss';
  } else {
    zone = 'grass';
  }

  return { zone, height, slope, normal, creekWetness: creek.wetness, pathMask, inTidePool: tp.inPool };
}

/**
 * Returns classic biome info for backwards-compatible vertex/prop queries and unit tests.
 */
export function getBiome(x, z) {
  const info = getSurfaceZone(x, z);
  let name = info.zone;
  if (name === 'wetSand' || name === 'drySand') name = 'sand';
  else if (name === 'moss' || name === 'footpath' || name === 'creek') name = 'grass';
  else if (name === 'cliff' || name === 'tidePool') name = 'rock';

  return { name, zone: info.zone, height: info.height, slope: info.slope, normal: info.normal };
}

/**
 * Gerstner-like wave parameters shared between GLSL ocean shader and CPU buoyancy.
 *
 * M2-2 ocean rewrite A-batch: 6 deep-water dispersive components
 * (λ 48/30/18/10.5/6/3.2, plan P0-05 item ①).
 * - `freq` is the deep-water wavenumber k = 2π/λ
 * - `speed` is the deep-water dispersion angular frequency ω = √(g·k)
 * - `steepness` is the per-wave Gerstner steepness Q; the fleet is scaled so
 *   that Σ Q·k·A ≈ 0.50 (sharp-but-loop-free crests, plan target 0.45–0.55)
 * - directions carry a coherent swell bias from the open south-west sea
 *   toward the village/jetty/lagoon shore.
 */
function deepWaterWave(dirX, dirZ, wavelength, amp, steepness) {
  const len = Math.hypot(dirX, dirZ) || 1;
  const freq = (Math.PI * 2) / wavelength;
  return Object.freeze({
    dirX: dirX / len,
    dirZ: dirZ / len,
    wavelength,
    amp,
    freq,
    speed: Math.sqrt(9.81 * freq),
    steepness,
  });
}

export const WAVE_COMPONENTS = Object.freeze([
  deepWaterWave(0.55, -0.83, 48, 0.15, 4.24),
  deepWaterWave(0.72, -0.69, 30, 0.11, 3.61),
  deepWaterWave(0.30, -0.95, 18, 0.075, 3.18),
  deepWaterWave(0.90, -0.36, 10.5, 0.048, 2.90),
  deepWaterWave(0.14, -0.99, 6, 0.028, 2.84),
  deepWaterWave(0.62, -0.78, 3.2, 0.014, 3.03),
]);

/** Shallow-water wave damping: mask shared verbatim by GPU vertex stage & CPU buoyancy. */
export const WAVE_MASK_DEPTHS = Object.freeze({ near: 0.05, far: 3.2 });
/** Radial far-field damp: waves fade out before the horizon rim (255 → 445 world units). */
export const WAVE_MASK_FAR = Object.freeze({ near: 255, far: 445 });

/**
 * Wave mask: calm waterline (no beach clipping), full swell beyond ~3.2 depth,
 * fading out radially toward the horizon rim.
 */
export function getWaveMask(depth, radialDist) {
  const shallow = smoothstep(WAVE_MASK_DEPTHS.near, WAVE_MASK_DEPTHS.far, depth);
  const farDamp = 1 - smoothstep(WAVE_MASK_FAR.near, WAVE_MASK_FAR.far, radialDist);
  return Math.pow(shallow, 0.8) * farDamp;
}

/**
 * Evaluates wave surface elevation at (x, z, time) with the exact GPU mask
 * (shallow damp ^0.8 * far-field damp), so CPU buoyancy matches the visuals.
 */
export function getWaveHeight(x, z, time, terrainHeight = null, tideLevel = 0) {
  const h = terrainHeight === null ? getIslandHeight(x, z) : terrainHeight;
  const tide = Number.isFinite(tideLevel) ? tideLevel : 0;
  const depth = Math.max(0, SEA_LEVEL + tide - h);
  const radialDist = Math.hypot(x, z);
  const mask = getWaveMask(depth, radialDist);

  let y = 0;
  for (let i = 0; i < WAVE_COMPONENTS.length; i += 1) {
    const w = WAVE_COMPONENTS[i];
    const phase = (x * w.dirX + z * w.dirZ) * w.freq + time * w.speed;
    y += Math.sin(phase) * w.amp;
  }
  return tide + y * mask;
}

/**
 * Bakes high-resolution island bathymetry & coastal metadata into an RGBA Uint8Array:
 * - R: normalized terrain + sea-arch-pier height in [minH, maxH] -> [0, 255]
 * - G: creek outflow foam plume mask -> [0, 255]
 * - B: coastal rockiness / cliff surf factor (high near sea arch piers, cliffs & stacks) -> [0, 255]
 * - A: 255
 */
export function bakeIslandHeightField(size = 256, worldSpan = ISLAND_WORLD_SPAN) {
  const data = new Uint8Array(size * size * 4);
  const half = worldSpan * 0.5;
  const minH = -12;
  const maxH = 30;
  const invRange = 1 / (maxH - minH);
  const arch = getSeaArchInfo();

  for (let iz = 0; iz < size; iz += 1) {
    const z = ((iz + 0.5) / size) * worldSpan - half;
    for (let ix = 0; ix < size; ix += 1) {
      const x = ((ix + 0.5) / size) * worldSpan - half;
      let h = getIslandHeight(x, z);

      // Stamp Sea Arch rock piers into bathymetry so ocean waves & foam hug both piers cleanly
      // while keeping the central sea arch tunnel open for flowing water!
      const dPierA = Math.hypot(x - arch.pierA.x, z - arch.pierA.z);
      const dPierB = Math.hypot(x - arch.pierB.x, z - arch.pierB.z);
      const pierA = 1 - smoothstep(arch.pierRadius * 0.55, arch.pierRadius * 1.45, dPierA);
      const pierB = 1 - smoothstep(arch.pierRadius * 0.55, arch.pierRadius * 1.45, dPierB);
      const pierMask = Math.max(pierA, pierB);
      if (pierMask > 0.01) {
        h = Math.max(h, lerp(-2.5, 2.6, pierMask));
      }

      // Creek outflow plume extending gently into the crescent lagoon
      const dMouth = Math.hypot((x - LANDMARKS.streamMouth.x) * 0.9, (z - (LANDMARKS.streamMouth.z + 1.4)) * 0.65);
      const creekPlume = 1 - smoothstep(0.9, 5.2, dMouth);

      // Rocky shore mask (higher around cliffs, stacks, tide pools, and sea arch piers)
      const normal = getIslandNormal(x, z, 0.75);
      const slope = 1 - normal[1];
      const rockiness = clamp(smoothstep(0.16, 0.34, slope) + pierMask * 0.95, 0, 1);

      const normH = clamp((h - minH) * invRange, 0, 1);
      const idx = (iz * size + ix) * 4;
      data[idx] = Math.round(normH * 255);
      data[idx + 1] = Math.round(clamp(creekPlume, 0, 1) * 255);
      data[idx + 2] = Math.round(rockiness * 255);
      data[idx + 3] = 255;
    }
  }
  return { data, size, worldSpan, minH, maxH };
}
