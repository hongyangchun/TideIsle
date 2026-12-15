/**
 * Pure deterministic math, noise, heightfield, biome, and wave utilities for TideIsle.
 * Shared by terrain generation, prop placement, ocean depth baking, and camera clearance.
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

function gaussian2D(x, z, cx, cz, rx, rz, angle = 0) {
  const dx = x - cx;
  const dz = z - cz;
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const lx = dx * cosA - dz * sinA;
  const lz = dx * sinA + dz * cosA;
  const d2 = (lx * lx) / (rx * rx) + (lz * lz) / (rz * rz);
  return Math.exp(-d2);
}

/**
 * Landmarks & key anchor coordinates on TideIsle.
 * Height at each anchor is guaranteed by getIslandHeight.
 */
export const LANDMARKS = Object.freeze({
  lighthouse: { x: 25, z: 3 },
  cottage: { x: 18.2, z: 5.5 },
  campfire: { x: -3.0, z: 20.5 },
  jettyStart: { x: -11.0, z: 20.4 },
  jettyEnd: { x: -16.5, z: 30.5 },
  boat: { x: -20.2, z: 29.0 },
  summit: { x: -4.5, z: -10.5 },
});

/**
 * Procedural island heightfield (y = 0 is sea level).
 * Features:
 * - Main organic island massif with terraced palm midlands
 * - Central volcanic twin-ridge peak (NW-central)
 * - Eastern steep basalt cliff headland with flat plateau for the lighthouse
 * - South-west sheltered crescent lagoon & gently sloping coral-sand beach
 * - Northern & eastern satellite sea-stack islets and smooth submerged shelf
 */
export function getIslandHeight(x, z) {
  const dist = Math.hypot(x, z);
  const angle = Math.atan2(z, x);

  // Organic coastline warp
  const coastWarp =
    fbm2D(x * 0.032 + 4.1, z * 0.032 - 2.7, 3) * 8.5 +
    Math.sin(angle * 3 + 0.6) * 3.8 +
    Math.cos(angle * 2 - 0.9) * 3.2;

  const effectiveRadius = Math.max(0, dist + coastWarp);

  // Broad seabed shelf tapering down to deep ocean (-10.5)
  const shelf = lerp(1.0, -10.5, smoothstep(26, 78, effectiveRadius));

  // Main island base dome
  const mainMass = 8.2 * gaussian2D(x, z, -2, -1, 32, 28, 0.25);

  // Central dramatic twin-ridge peak (summit ~25 units)
  const peakMain = 14.2 * gaussian2D(x, z, -4.5, -10.5, 14.5, 13.5, -0.35);
  const peakRidgeE = 8.4 * gaussian2D(x, z, 7.5, -11.5, 11.5, 8.5, 0.2);
  const peakRidgeW = 7.2 * gaussian2D(x, z, -17.5, -6.5, 11.5, 9.5, -0.5);

  // Ridged rock detail on higher elevations
  const ridgeRaw = 1 - Math.abs(fbm2D(x * 0.075 + 1.3, z * 0.075 - 5.2, 4));
  const ridgeDetail = ridgeRaw * ridgeRaw * 3.6 * smoothstep(3.5, 13, peakMain + peakRidgeE + peakRidgeW);

  // Eastern lighthouse headland cliff
  const headlandBase = 11.2 * gaussian2D(x, z, 25, 3, 10.5, 9.2, 0.15);
  const headlandNeck = 4.6 * gaussian2D(x, z, 15.5, 3.5, 9.5, 6.2, 0.05);

  // Western palm grove terrace
  const palmTerrace = 4.0 * gaussian2D(x, z, -17, 6, 12.5, 11, 0.1);

  // Soft beach spit curving on the south-east of the cove
  const eastBeachSpit = 2.6 * gaussian2D(x, z, 6.5, 17.5, 11.5, 8.5, -0.3);

  // South-west crescent cove carving (creates calm shallow turquoise bay + sandy shore)
  const coveCarve = 8.2 * gaussian2D(x, z, -16.5, 29.5, 13.5, 11.5, 0.25);
  const innerBayScoop = 2.8 * gaussian2D(x, z, -11.5, 24.5, 8.5, 7.2, 0.15);

  // Satellite rock islets & coastal stacks for visual interest & surf foam
  const northIslet = 7.4 * gaussian2D(x, z, -24, -27, 6.8, 5.4, 0.4);
  const eastStack = 6.2 * gaussian2D(x, z, 37, -11, 4.6, 4.2, -0.3);
  const westReef = 3.6 * gaussian2D(x, z, -36, 15, 5.2, 4.6, 0.2);

  // Micro terrain undulation
  const microNoise = fbm2D(x * 0.055 - 8.4, z * 0.055 + 3.1, 4) * 2.1;
  const fineGrain = fbm2D(x * 0.16 + 2.2, z * 0.16 + 7.7, 3) * 0.45;

  let h =
    shelf +
    mainMass +
    peakMain +
    peakRidgeE +
    peakRidgeW +
    ridgeDetail +
    headlandBase +
    headlandNeck +
    palmTerrace +
    eastBeachSpit +
    northIslet +
    eastStack +
    westReef -
    coveCarve -
    innerBayScoop;

  // Attenuate terrain noise smoothly far underwater so abyss floor is clean
  const landMask = smoothstep(-6.0, 2.5, h);
  h += (microNoise + fineGrain) * (0.25 + 0.75 * landMask);

  // Flatten lighthouse plateau gently at (25, 3) so the lighthouse & cottage sit firmly
  const lhDist = Math.hypot(x - LANDMARKS.lighthouse.x, z - LANDMARKS.lighthouse.z);
  const lhFlat = 1 - smoothstep(3.2, 7.8, lhDist);
  h = lerp(h, 11.2, lhFlat * 0.92);

  // Gently level the cottage shelf nearby
  const cotDist = Math.hypot(x - LANDMARKS.cottage.x, z - LANDMARKS.cottage.z);
  const cotFlat = 1 - smoothstep(2.4, 5.8, cotDist);
  h = lerp(h, 8.6, cotFlat * 0.75);

  // Gently level the beach campfire clearing with a wide smooth blend (avoids creating a steep rear cliff step)
  const campDist = Math.hypot(x - LANDMARKS.campfire.x, z - LANDMARKS.campfire.z);
  const campFlat = 1 - smoothstep(2.8, 9.2, campDist);
  h = lerp(h, 2.2, campFlat * 0.48);

  return h;
}

/**
 * Numerical surface normal of the terrain at (x, z)
 */
export function getIslandNormal(x, z, eps = 0.6) {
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
 * Returns biome info for vertex coloring and procedural prop placement.
 */
export function getBiome(x, z) {
  const height = getIslandHeight(x, z);
  const normal = getIslandNormal(x, z, 0.75);
  const slope = 1 - normal[1]; // 0 = flat, 1 = vertical

  let name = 'deepWater';
  if (height < -2.6) {
    name = 'deepWater';
  } else if (height < 0.0) {
    name = 'shallowWater';
  } else if (height < 2.65 && slope < 0.24) {
    name = 'sand';
  } else if (height > 17.5 || slope > 0.34) {
    name = height > 19.0 ? 'peak' : 'rock';
  } else {
    name = 'grass';
  }

  return { name, height, slope, normal };
}

/**
 * Gerstner-like wave parameters shared between GLSL ocean shader and CPU buoyancy.
 */
export const WAVE_COMPONENTS = Object.freeze([
  { dirX: 0.86, dirZ: 0.51, amp: 0.26, freq: 0.085, speed: 1.05 },
  { dirX: -0.45, dirZ: 0.89, amp: 0.17, freq: 0.135, speed: 1.38 },
  { dirX: 0.28, dirZ: -0.96, amp: 0.11, freq: 0.21, speed: 1.75 },
  { dirX: -0.91, dirZ: -0.41, amp: 0.07, freq: 0.31, speed: 2.2 },
]);

/**
 * Evaluates wave surface elevation at (x, z, time), dampened near shallow shoreline.
 */
export function getWaveHeight(x, z, time, terrainHeight = null) {
  const h = terrainHeight === null ? getIslandHeight(x, z) : terrainHeight;
  const depth = Math.max(0, SEA_LEVEL - h);
  const shallowDamp = smoothstep(0.0, 4.2, depth);

  let y = 0;
  for (let i = 0; i < WAVE_COMPONENTS.length; i += 1) {
    const w = WAVE_COMPONENTS[i];
    const phase = (x * w.dirX + z * w.dirZ) * w.freq + time * w.speed;
    y += Math.sin(phase) * w.amp;
  }
  return y * (0.22 + 0.78 * shallowDamp);
}

/**
 * Bakes normalized terrain height data into a Uint8Array (size x size x 4)
 * for sampling exact water depth and shoreline foam in the GLSL ocean shader.
 * Height range [-12, 28] maps to [0, 255] in the R channel.
 */
export function bakeIslandHeightField(size = 256, worldSpan = ISLAND_WORLD_SPAN) {
  const data = new Uint8Array(size * size * 4);
  const half = worldSpan * 0.5;
  const minH = -12;
  const maxH = 28;
  const invRange = 1 / (maxH - minH);

  for (let iz = 0; iz < size; iz += 1) {
    const z = ((iz + 0.5) / size) * worldSpan - half;
    for (let ix = 0; ix < size; ix += 1) {
      const x = ((ix + 0.5) / size) * worldSpan - half;
      const h = getIslandHeight(x, z);
      const norm = clamp((h - minH) * invRange, 0, 1);
      const byte = Math.round(norm * 255);
      const idx = (iz * size + ix) * 4;
      data[idx] = byte;
      data[idx + 1] = byte;
      data[idx + 2] = byte;
      data[idx + 3] = 255;
    }
  }
  return { data, size, worldSpan, minH, maxH };
}
