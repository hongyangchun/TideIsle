import * as THREE from 'three';
import { clamp, getIslandHeight, getIslandNormal, lerp } from '../data/islandMath.js';

// ============================================================================
// Fast Tileable Procedural Noise Primitives (Periodic 2D Value Noise, 6-8 Oct
// FBM, Domain Warp, and Periodic Worley/Voronoi)
// ============================================================================

function hash2i(ix, iy, seed) {
  let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0;
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177) | 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function wrapInt(i, period) {
  const m = i % period;
  return m < 0 ? m + period : m;
}

/**
 * Tileable 2D value noise in [0, 1] at integer period (pX, pY).
 */
function tileValueNoise(u, v, pX, pY, seed) {
  const fx = u * pX;
  const fy = v * pY;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);

  const x0 = wrapInt(ix, pX);
  const x1 = x0 + 1 === pX ? 0 : x0 + 1;
  const y0 = wrapInt(iy, pY);
  const y1 = y0 + 1 === pY ? 0 : y0 + 1;

  const n00 = hash2i(x0, y0, seed);
  const n10 = hash2i(x1, y0, seed);
  const n01 = hash2i(x0, y1, seed);
  const n11 = hash2i(x1, y1, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/**
 * Seamless 6-8 octave periodic FBM in [0, 1] with exact power-of-two period doubling.
 */
function tileFbm(u, v, baseFreqX, baseFreqY, octaves = 6, seed = 17, persistence = 0.52) {
  let sum = 0;
  let norm = 0;
  let amp = 0.5;
  let px = Math.max(1, Math.round(baseFreqX));
  let py = Math.max(1, Math.round(baseFreqY));

  for (let o = 0; o < octaves; o += 1) {
    sum += amp * tileValueNoise(u, v, px, py, seed + o * 97);
    norm += amp;
    px *= 2;
    py *= 2;
    amp *= persistence;
  }
  return norm > 0 ? sum / norm : 0.5;
}

/**
 * Domain-warped periodic FBM in [0, 1].
 */
function tileWarpedFbm(u, v, baseFreqX, baseFreqY, octaves = 6, warpAmp = 0.06, seed = 31) {
  const wx = (tileFbm(u, v, baseFreqX, baseFreqY, 3, seed + 401) - 0.5) * warpAmp;
  const wy = (tileFbm(u, v, baseFreqX, baseFreqY, 3, seed + 809) - 0.5) * warpAmp;
  const wu = u + wx - Math.floor(u + wx);
  const wv = v + wy - Math.floor(v + wy);
  return tileFbm(wu, wv, baseFreqX, baseFreqY, octaves, seed);
}

/**
 * Tileable 2D Worley / Voronoi noise returning { f1, f2, edge, cellHash }.
 * edge = f2 - f1 is near 0 on cell boundaries (cracks, mortar joints, rock fractures).
 */
function tileWorley(u, v, cellsX, cellsY, seed = 101, jitter = 0.82) {
  const gx = u * cellsX;
  const gy = v * cellsY;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);

  let f1Sq = 1e9;
  let f2Sq = 1e9;
  let bestHash = 0;

  for (let dy = -1; dy <= 1; dy += 1) {
    const cy = wrapInt(iy + dy, cellsY);
    for (let dx = -1; dx <= 1; dx += 1) {
      const cx = wrapInt(ix + dx, cellsX);
      const rx = 0.5 + (hash2i(cx, cy, seed) - 0.5) * jitter;
      const ry = 0.5 + (hash2i(cx, cy, seed + 53) - 0.5) * jitter;
      const px = ix + dx + rx - gx;
      const py = iy + dy + ry - gy;
      const dSq = px * px + py * py;
      if (dSq < f1Sq) {
        f2Sq = f1Sq;
        f1Sq = dSq;
        bestHash = hash2i(cx, cy, seed + 131);
      } else if (dSq < f2Sq) {
        f2Sq = dSq;
      }
    }
  }
  const f1 = Math.sqrt(f1Sq);
  const f2 = Math.sqrt(f2Sq);
  return { f1, f2, edge: f2 - f1, cellHash: bestHash };
}

// ============================================================================
// Unified Heightfield -> Normal + ORM (R=AO, G=Roughness, B=Metalness) Builders
// ============================================================================

function configureTexture(tex, { isColor = false, anisotropy = 4 } = {}) {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Derives tangent-space normal map from unified scalar heightfield using wrapped Sobel kernel.
 */
function deriveNormalData(heights, size, strength = 2.8) {
  const data = new Uint8Array(size * size * 4);
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  const at = isPow2
    ? (x, y) => heights[((y & mask) * size) + (x & mask)]
    : (x, y) => heights[wrapInt(y, size) * size + wrapInt(x, size)];

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const tl = at(x - 1, y - 1);
      const tc = at(x, y - 1);
      const tr = at(x + 1, y - 1);
      const ml = at(x - 1, y);
      const mr = at(x + 1, y);
      const bl = at(x - 1, y + 1);
      const bc = at(x, y + 1);
      const br = at(x + 1, y + 1);

      const dx = ((tl + 2 * ml + bl) - (tr + 2 * mr + br)) * 0.25 * strength;
      const dy = ((tl + 2 * tc + tr) - (bl + 2 * bc + br)) * 0.25 * strength;
      const dz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(clamp(dx * invLen * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 1] = Math.round(clamp(dy * invLen * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 2] = Math.round(clamp(dz * invLen * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 3] = 255;
    }
  }
  return data;
}

/**
 * Derives ORM packed map (R=AO from multi-radius negative Laplacian, G=Roughness, B=Metalness)
 * from the unified heightfield + roughness array.
 */
function deriveOrmData(heights, roughArr, size, { aoGain = 2.4, metalness = 0.02 } = {}) {
  const data = new Uint8Array(size * size * 4);
  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  const at = isPow2
    ? (x, y) => heights[((y & mask) * size) + (x & mask)]
    : (x, y) => heights[wrapInt(y, size) * size + wrapInt(x, size)];
  const r2 = Math.max(2, Math.round(size / 128));
  const metalByte = Math.round(clamp(metalness, 0, 1) * 255);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const h = heights[y * size + x];
      const avg1 = 0.25 * (at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1));
      const avg2 = 0.25 * (at(x - r2, y) + at(x + r2, y) + at(x, y - r2) + at(x, y + r2));
      // Concavity: positive when neighbors sit higher than center pixel
      const lap = Math.max(0, (avg1 - h) * 0.6 + (avg2 - h) * 0.4);
      const crevice = (1 - h) * 0.22;
      const ao = clamp(1.0 - lap * aoGain - crevice, 0.28, 1.0);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(ao * 255); // R: AO
      data[idx + 1] = Math.round(clamp(roughArr[y * size + x], 0.08, 0.99) * 255); // G: Roughness
      data[idx + 2] = metalByte; // B: Metalness
      data[idx + 3] = 255;
    }
  }
  return data;
}

function buildPbrBundle(albedoData, heights, roughArr, size, { normalStrength, aoGain, metalness = 0.02, anisotropy = 4 }) {
  const normalData = deriveNormalData(heights, size, normalStrength);
  const ormData = deriveOrmData(heights, roughArr, size, { aoGain, metalness });

  const map = configureTexture(new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat), {
    isColor: true,
    anisotropy,
  });
  const normalMap = configureTexture(new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat), {
    isColor: false,
    anisotropy,
  });
  const ormMap = configureTexture(new THREE.DataTexture(ormData, size, size, THREE.RGBAFormat), {
    isColor: false,
    anisotropy,
  });

  return {
    map,
    normalMap,
    ormMap,
    roughnessMap: ormMap,
    aoMap: ormMap,
    metalnessMap: ormMap,
    size,
  };
}

// ============================================================================
// 6 Hero Material Recipes (Plaster, Wood, RoofTiles, Masonry, Sand, Rock)
// ============================================================================

/**
 * 1. Coastal Lime Plaster / Stucco:
 * Trowel undulation, subtle mottled mineral patches, vertical rain streaks, lower wall damp/moss line.
 */
function generatePlasterArrays(size, seed = 601, variant = 0) {
  const heights = new Float32Array(size * size);
  const roughArr = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const vTint = variant === 1 ? [0.97, 0.96, 0.94] : [1.0, 0.99, 0.97];

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    // Lower damp/capillary moisture band along v -> 0..0.24
    const baseDamp = clamp(1.0 - v / 0.24, 0, 1);
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const macro = tileWarpedFbm(u, v, 3, 3, 6, 0.05, seed);
      const trowel = tileFbm(u, v, 8, 6, 6, seed + 71, 0.55);
      const grit = tileValueNoise(u, v, 64, 64, seed + 193);
      // Gravity-stretched vertical rain streaks
      const streakBase = tileFbm(u, v, 14, 2, 5, seed + 311, 0.56);
      const rainStreak = Math.pow(clamp(streakBase * 1.15 - 0.12, 0, 1), 2.4) * (0.35 + 0.65 * (1 - v));
      // Occasional tiny flaking stucco pit exposing darker mortar beneath
      const chipNoise = tileWorley(u, v, 7, 7, seed + 419);
      const chip = chipNoise.f1 < 0.09 && macro < 0.42 ? clamp((0.09 - chipNoise.f1) / 0.09, 0, 1) : 0;

      const h = clamp(macro * 0.42 + trowel * 0.46 + grit * 0.12 - chip * 0.36, 0, 1);
      const i = y * size + x;
      heights[i] = h;

      const dampMask = clamp(baseDamp * (0.55 + macro * 0.7), 0, 1);
      let r = lerp(0.84, 0.95, macro * 0.6 + trowel * 0.4) * vTint[0];
      let g = lerp(0.83, 0.93, macro * 0.6 + trowel * 0.4) * vTint[1];
      let b = lerp(0.80, 0.90, macro * 0.6 + trowel * 0.4) * vTint[2];

      // Subtle rain runnel darkening
      r *= 1.0 - rainStreak * 0.14;
      g *= 1.0 - rainStreak * 0.13;
      b *= 1.0 - rainStreak * 0.11;

      // Subtle damp green-ochre base staining
      r = lerp(r, 0.52, dampMask * 0.28);
      g = lerp(g, 0.54, dampMask * 0.24);
      b = lerp(b, 0.44, dampMask * 0.28);

      // Exposed mortar chip
      r = lerp(r, 0.58, chip * 0.65);
      g = lerp(g, 0.55, chip * 0.65);
      b = lerp(b, 0.50, chip * 0.65);

      const idx = i * 4;
      albedo[idx] = Math.round(clamp(r, 0, 1) * 255);
      albedo[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      albedo[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      albedo[idx + 3] = 255;

      roughArr[i] = clamp(0.76 + (1 - h) * 0.18 + chip * 0.08 - dampMask * 0.16, 0.52, 0.96);
    }
  }
  return { albedo, heights, roughArr };
}

/**
 * 2. Weathered Maritime Timber Wood:
 * Directional fibers along U (plank length), organic wood knots, plank seams & salt-silver weathering.
 */
function generateWoodArrays(size, seed = 701, variant = 0) {
  const heights = new Float32Array(size * size);
  const roughArr = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const planks = 5;

  // Deterministic knot centers in (u, v)
  const knots = [
    { u: 0.24, v: 0.12, r: 0.055 },
    { u: 0.71, v: 0.34, r: 0.048 },
    { u: 0.42, v: 0.68, r: 0.06 },
    { u: 0.85, v: 0.87, r: 0.045 },
  ];

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const plankF = v * planks;
    const plankIdx = Math.floor(plankF);
    const plankLocal = plankF - plankIdx;
    const plankHash = hash2i(plankIdx, variant + 1, seed + 11);
    const seamDist = Math.min(plankLocal, 1 - plankLocal);
    const seamGroove = 1 - clamp(seamDist / 0.045, 0, 1);

    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const uOff = (u + plankHash * 0.7) % 1;

      // Knot distortion around knot centers
      let knotDeflect = 0;
      let knotDark = 0;
      for (let k = 0; k < knots.length; k += 1) {
        let du = uOff - knots[k].u;
        if (du > 0.5) du -= 1;
        if (du < -0.5) du += 1;
        const dv = (v - knots[k].v) * 2.8;
        const d = Math.hypot(du, dv);
        if (d < knots[k].r * 2.5) {
          const t = clamp(1 - d / (knots[k].r * 2.5), 0, 1);
          knotDeflect += t * t * 0.45;
          if (d < knots[k].r) {
            knotDark = Math.max(knotDark, clamp(1 - d / knots[k].r, 0, 1));
          }
        }
      }

      const warp = tileFbm(uOff, v, 3, 12, 6, seed + 37, 0.54);
      const ringPhase = (v * 26.0 + warp * 5.2 + knotDeflect * 6.0) * Math.PI * 2;
      const grainRings = Math.sin(ringPhase) * 0.5 + 0.5;
      const fineFiber = tileFbm(uOff, v, 4, 48, 6, seed + 91, 0.55);
      const weatherPatch = tileWarpedFbm(uOff, v, 4, 4, 5, 0.05, seed + 173);

      const h = clamp(grainRings * 0.36 + fineFiber * 0.44 + (1 - knotDark) * 0.14 - seamGroove * 0.55, 0, 1);
      const i = y * size + x;
      heights[i] = h;

      // Neutral-warm base wood so material.color tints cleanly into cedar, dark oak, or weathered grey
      const plankShade = lerp(0.74, 0.96, plankHash * 0.45 + grainRings * 0.3 + fineFiber * 0.25);
      let r = plankShade * 1.04;
      let g = plankShade * 0.96;
      let b = plankShade * 0.87;

      // Subtle salt-bleached silvering along exposed grain peaks
      const silverAmt = smoothstepVal(0.58, 0.88, weatherPatch) * (variant === 1 ? 0.45 : 0.25);
      const lum = (r + g + b) * 0.333;
      r = lerp(r, lum * 0.98, silverAmt);
      g = lerp(g, lum * 0.99, silverAmt);
      b = lerp(b, lum * 1.03, silverAmt);

      // Darken knots & plank seams
      const darkFactor = 1.0 - knotDark * 0.46 - seamGroove * 0.58;
      r *= darkFactor;
      g *= darkFactor;
      b *= darkFactor;

      const idx = i * 4;
      albedo[idx] = Math.round(clamp(r, 0, 1) * 255);
      albedo[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      albedo[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      albedo[idx + 3] = 255;

      roughArr[i] = clamp(0.70 + (1 - grainRings) * 0.18 + seamGroove * 0.18 + silverAmt * 0.08, 0.55, 0.96);
    }
  }
  return { albedo, heights, roughArr };
}

/**
 * 3. Overlapping Clay / Slate Roof Tiles:
 * Per-tile kiln color/tilt variation, curved barrel arch, overlap lip AO, moss & soot streaks.
 */
function generateRoofTileArrays(size, seed = 801) {
  const heights = new Float32Array(size * size);
  const roughArr = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const rows = 10;
  const cols = 12;

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const rowLocal = rowF - rowIdx;
    const rowShift = (rowIdx % 2) * 0.5;

    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const colF = (u * cols + rowShift) % cols;
      const colIdx = Math.floor(colF);
      const colLocal = colF - colIdx;

      const tileHash = hash2i(colIdx, rowIdx, seed);
      const tileHash2 = hash2i(colIdx, rowIdx, seed + 67);
      const grain = tileFbm(u, v, 8, 8, 6, seed + 131, 0.52);
      const mossPatch = tileWarpedFbm(u, v, 5, 5, 6, 0.06, seed + 257);

      const arch = Math.sin(colLocal * Math.PI);
      const sideGap = 1.0 - clamp(Math.min(colLocal, 1 - colLocal) / 0.08, 0, 1);
      const lipShadow = 1.0 - clamp(rowLocal / 0.18, 0, 1);
      // Slight per-tile tilt & chipping
      const tilt = (tileHash2 - 0.5) * 0.14 * (colLocal - 0.5);
      const chip = tileHash > 0.88 && rowLocal < 0.22 && Math.abs(colLocal - 0.5) < 0.2 ? 0.25 : 0;

      const h = clamp(
        0.18 + arch * 0.44 + (1 - rowLocal) * 0.28 + grain * 0.12 + tilt - lipShadow * 0.34 - sideGap * 0.24 - chip,
        0,
        1,
      );
      const i = y * size + x;
      heights[i] = h;

      // Neutral-bright tile albedo with kiln variation so material.color tints cleanly
      const base = clamp(0.68 + arch * 0.16 + (tileHash - 0.5) * 0.22 + (grain - 0.5) * 0.12, 0.35, 1.0);
      let r = base * lerp(0.92, 1.08, tileHash);
      let g = base * lerp(0.93, 1.02, tileHash2);
      let b = base * lerp(0.96, 0.88, tileHash);

      // Subtle moss & soot clinging in tile overlaps and side troughs
      const mossAmt = smoothstepVal(0.62, 0.85, mossPatch) * (0.35 + 0.65 * Math.max(lipShadow, sideGap));
      r = lerp(r, 0.38, mossAmt * 0.55);
      g = lerp(g, 0.48, mossAmt * 0.50);
      b = lerp(b, 0.28, mossAmt * 0.55);

      const jointDark = 1.0 - lipShadow * 0.30 - sideGap * 0.26;
      r *= jointDark;
      g *= jointDark;
      b *= jointDark;

      const idx = i * 4;
      albedo[idx] = Math.round(clamp(r, 0, 1) * 255);
      albedo[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      albedo[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      albedo[idx + 3] = 255;

      roughArr[i] = clamp(0.66 + (1 - h) * 0.24 + mossAmt * 0.14, 0.50, 0.96);
    }
  }
  return { albedo, heights, roughArr };
}

/**
 * 4. Irregular Ashlar Stone Masonry:
 * Irregular coursed blocks with domain-warped mortar joints, deep recessed joint AO, chipped edges.
 */
function generateMasonryArrays(size, seed = 901) {
  const heights = new Float32Array(size * size);
  const roughArr = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const rows = 7;

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      // Organic hand-cut stone warp so courses aren't sterile CAD rectangles
      const jWarpX = (tileFbm(u, v, 6, 6, 4, seed + 19) - 0.5) * 0.022;
      const jWarpY = (tileFbm(u, v, 6, 6, 4, seed + 47) - 0.5) * 0.018;
      const wu = u + jWarpX - Math.floor(u + jWarpX);
      const wv = v + jWarpY - Math.floor(v + jWarpY);

      const rowF = wv * rows;
      const rowIdx = Math.floor(rowF);
      const rowLocal = rowF - rowIdx;

      // Irregular block widths per course (3 to 5 blocks)
      const cols = 3 + ((rowIdx * 5 + 1) % 3);
      const shift = hash2i(rowIdx, 3, seed) * 0.8;
      const colF = (wu * cols + shift) % cols;
      const colIdx = Math.floor(colF);
      const colLocal = colF - colIdx;

      const blockHash = hash2i(colIdx, rowIdx, seed + 97);
      const blockHash2 = hash2i(colIdx, rowIdx, seed + 211);

      const edgeY = Math.min(rowLocal, 1 - rowLocal);
      const edgeX = Math.min(colLocal, 1 - colLocal) * (rows / cols);
      const edgeMin = Math.min(edgeY, edgeX);

      // Recessed mortar joint & beveled chipped stone edge
      const mortar = 1.0 - smoothstepVal(0.035, 0.095, edgeMin);
      const bevel = smoothstepVal(0.06, 0.22, edgeMin);
      const stoneGrain = tileWarpedFbm(u, v, 8, 8, 7, 0.04, seed + 307);
      const pits = tileWorley(u, v, 14, 14, seed + 409);
      const chip = pits.edge < 0.06 ? (0.06 - pits.edge) * 3.0 : 0;

      const h = clamp(
        (0.52 + stoneGrain * 0.34 + (blockHash - 0.5) * 0.14) * (0.42 + 0.58 * bevel) - mortar * 0.58 - chip * 0.15,
        0,
        1,
      );
      const i = y * size + x;
      heights[i] = h;

      // Natural warm limestone & cool coastal granite mix
      const shade = lerp(0.56, 0.88, blockHash * 0.52 + stoneGrain * 0.48);
      let r = shade * lerp(0.93, 1.07, blockHash2);
      let g = shade * lerp(0.94, 1.02, blockHash2);
      let b = shade * lerp(0.98, 0.88, blockHash2);

      // Recessed mortar joint tint (sand-lime mortar, darkened in groove)
      r = lerp(r, 0.36, mortar * 0.85);
      g = lerp(g, 0.35, mortar * 0.85);
      b = lerp(b, 0.32, mortar * 0.85);

      const idx = i * 4;
      albedo[idx] = Math.round(clamp(r, 0, 1) * 255);
      albedo[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      albedo[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      albedo[idx + 3] = 255;

      roughArr[i] = clamp(0.74 + (1 - h) * 0.20 + mortar * 0.12, 0.58, 0.98);
    }
  }
  return { albedo, heights, roughArr };
}

/**
 * 5. Natural Coastal Sand:
 * Fine quartz grain, bifurcating asymmetric wind ripples, dark heavy-mineral & shell flecks.
 */
function generateSandArrays(size, seed = 1001) {
  const heights = new Float32Array(size * size);
  const roughArr = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      // Bifurcating wind ripple phase (slightly skewed + domain-warped so ripples fork organically)
      const warp = tileFbm(u, v, 3, 3, 5, seed + 23, 0.52) * 1.45;
      const phase = (u * 10.0 + v * 3.0) * Math.PI * 2 + warp * Math.PI * 2;
      // Asymmetric saw-like wind ripple profile (steeper lee face, gentler windward face)
      const s = Math.sin(phase + 0.38 * Math.sin(phase));
      const ripple = s * 0.5 + 0.5;

      const midGrain = tileFbm(u, v, 16, 16, 6, seed + 89, 0.56);
      const fineQuartz = tileValueNoise(u, v, 128, 128, seed + 197);
      const fleckHash = hash2i(x, y, seed + 313);

      const h = clamp(ripple * 0.52 + midGrain * 0.30 + fineQuartz * 0.18, 0, 1);
      const i = y * size + x;
      heights[i] = h;

      // Desaturated natural coastal sand base (matches colDrySand (0.56,0.46,0.32) in sRGB)
      let r = lerp(0.68, 0.80, ripple * 0.42 + midGrain * 0.42 + fineQuartz * 0.16);
      let g = lerp(0.62, 0.74, ripple * 0.42 + midGrain * 0.42 + fineQuartz * 0.16);
      let b = lerp(0.52, 0.63, ripple * 0.42 + midGrain * 0.42 + fineQuartz * 0.16);

      // Tiny dark heavy-mineral specks & pale crushed shell flecks
      if (fleckHash > 0.965) {
        r = lerp(r, 0.92, 0.55);
        g = lerp(g, 0.90, 0.55);
        b = lerp(b, 0.85, 0.55);
      } else if (fleckHash < 0.045) {
        r *= 0.62;
        g *= 0.60;
        b *= 0.58;
      }

      const idx = i * 4;
      albedo[idx] = Math.round(clamp(r, 0, 1) * 255);
      albedo[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      albedo[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      albedo[idx + 3] = 255;

      // Quartz sparkle flecks slightly lower roughness
      roughArr[i] = clamp(0.84 + (1 - ripple) * 0.10 - (fleckHash > 0.97 ? 0.32 : 0), 0.46, 0.96);
    }
  }
  return { albedo, heights, roughArr };
}

/**
 * 6. Coastal Volcanic / Basalt Cliff Rock:
 * Voronoi fractured blocks + joint fissures + tilted non-uniform strata + lichen/salt-frost/wet-line.
 */
function generateRockArrays(size, seed = 1101, variant = 0) {
  const heights = new Float32Array(size * size);
  const roughArr = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const dip = variant === 1 ? -0.14 : 0.12;

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const warp = tileWarpedFbm(u, v, 4, 4, 7, 0.075, seed + 17);
      const warpX = (tileFbm(u, v, 3, 3, 3, seed + 401) - 0.5) * 0.12;
      const warpY = (tileFbm(u, v, 3, 3, 3, seed + 809) - 0.5) * 0.12;
      const wu = u + warpX - Math.floor(u + warpX);
      const wv = v + warpY - Math.floor(v + warpY);
      // Soft domain-warped rock fracture blocks (no hard black Voronoi wireframe)
      const wMacro = tileWorley(wu, wv, 4, 4, seed + 59, 0.88);
      const wMid = tileWorley(wu, wv, 8, 7, seed + 137, 0.85);
      const jointMask = 0.62 + 0.38 * warp;
      const jointCrack = (1.0 - smoothstepVal(0.0, 0.16, wMacro.edge)) * jointMask;
      const microCrack = (1.0 - smoothstepVal(0.0, 0.13, wMid.edge)) * 0.55;

      // Tilted, non-repeating geological strata (breaks regular horizontal rings)
      const tiltedCoord = v + u * dip + warp * 0.24 + (wMacro.cellHash - 0.5) * 0.09;
      const strataA = Math.sin(tiltedCoord * Math.PI * 10.0) * 0.5 + 0.5;
      const strataB = Math.sin(tiltedCoord * Math.PI * 23.0 + warp * 4.0) * 0.5 + 0.5;
      const micro = tileFbm(u, v, 16, 16, 6, seed + 241, 0.58);

      const blockFacet = clamp(0.45 + wMacro.cellHash * 0.25 + (1 - wMacro.f1) * 0.30, 0, 1);
      const h = clamp(
        blockFacet * 0.42 + strataA * 0.24 + strataB * 0.10 + micro * 0.26 - jointCrack * 0.20 - microCrack * 0.08,
        0,
        1,
      );
      const i = y * size + x;
      heights[i] = h;

      // Natural coastal basalt-slate with muted warm mineral veins & subtle lichen/salt flecks
      const shade = lerp(0.46, 0.80, h * 0.65 + blockFacet * 0.35);
      const warmVein = smoothstepVal(0.72, 0.94, strataA * 0.65 + strataB * 0.35);
      let r = shade * lerp(0.92, 1.09, warmVein);
      let g = shade * lerp(0.94, 1.02, warmVein);
      let b = shade * lerp(0.98, 0.88, warmVein);

      // Subtle pale coastal lichen/salt frost on high exposed faces
      const lichen = smoothstepVal(0.68, 0.86, warp) * smoothstepVal(0.55, 0.85, h) * (1 - jointCrack);
      r = lerp(r, 0.66, lichen * 0.22);
      g = lerp(g, 0.69, lichen * 0.25);
      b = lerp(b, 0.56, lichen * 0.18);

      // Soft shadowed rock crevices (kept subtle: 0.24 joint + 0.10 micro darkening max)
      const crackDark = 1.0 - jointCrack * 0.24 - microCrack * 0.10;
      r *= crackDark;
      g *= crackDark;
      b *= crackDark;

      const idx = i * 4;
      albedo[idx] = Math.round(clamp(r, 0, 1) * 255);
      albedo[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      albedo[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      albedo[idx + 3] = 255;

      roughArr[i] = clamp(0.74 + (1 - h) * 0.20 + jointCrack * 0.12 - lichen * 0.06, 0.54, 0.98);
    }
  }
  return { albedo, heights, roughArr };
}

/**
 * Shared high-frequency micro detail normal map (256^2) for close-up surface grain.
 */
function createDetailNormalMap(size = 256, anisotropy = 4) {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      heights[y * size + x] = tileFbm(u, v, 12, 12, 5, 1409, 0.56);
    }
  }
  const normalData = deriveNormalData(heights, size, 1.8);
  return configureTexture(new THREE.DataTexture(normalData, size, size, THREE.RGBAFormat), {
    isColor: false,
    anisotropy,
  });
}

/**
 * Soft radial contact-shadow decal texture (alpha-weighted ambient darkening at object bases).
 */
export function createContactShadowTexture(size = 128) {
  const data = new Uint8Array(size * size * 4);
  const half = (size - 1) * 0.5;
  for (let y = 0; y < size; y += 1) {
    const dy = (y - half) / half;
    for (let x = 0; x < size; x += 1) {
      const dx = (x - half) / half;
      const r = Math.hypot(dx, dy);
      // Smooth bell-shaped ambient occlusion falloff reaching exact 0 at circle edge
      const t = clamp(1.0 - r, 0, 1);
      const alpha = t * t * (3 - 2 * t) * Math.pow(t, 0.45);
      const idx = (y * size + x) * 4;
      data[idx] = 16;
      data[idx + 1] = 20;
      data[idx + 2] = 26;
      data[idx + 3] = Math.round(clamp(alpha, 0, 1) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function smoothstepVal(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Builds a single-draw-call InstancedMesh of terrain-aligned radial contact-shadow decals
 * grounding buildings, boulders, tree trunks, boats, and jetty pilings onto the terrain.
 * Each item: { x, z, rx, rz = rx, yaw = 0, yOffset = 0.045, y = null }
 */
export function createContactShadowDecals(placements, contactShadowTex, disposables, { opacity = 0.42, name = 'ContactShadowDecals' } = {}) {
  if (!contactShadowTex || !placements || placements.length === 0) return null;

  const geo = new THREE.PlaneGeometry(2, 2);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    map: contactShadowTex,
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  disposables.push(geo, mat);

  const inst = new THREE.InstancedMesh(geo, mat, placements.length);
  disposables.push(inst);
  inst.name = name;
  inst.renderOrder = 0;

  const up = new THREE.Vector3(0, 1, 0);
  const normalVec = new THREE.Vector3();
  const quatAlign = new THREE.Quaternion();
  const quatYaw = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const mat4 = new THREE.Matrix4();

  for (let i = 0; i < placements.length; i += 1) {
    const p = placements[i];
    const groundY = p.y !== undefined && p.y !== null ? p.y : getIslandHeight(p.x, p.z);
    // Larger decals sample a wider terrain footprint so they tilt to the average slope instead of hovering.
    const n = getIslandNormal(p.x, p.z, Math.max(0.65, Math.max(p.rx, p.rz || p.rx) * 0.35));
    normalVec.set(n[0], n[1], n[2]).normalize();
    quatAlign.setFromUnitVectors(up, normalVec);
    quatYaw.setFromAxisAngle(up, p.yaw || 0);
    quatAlign.multiply(quatYaw);

    const lift = p.yOffset !== undefined ? p.yOffset : 0.045;
    pos.set(
      p.x + normalVec.x * lift,
      groundY + normalVec.y * lift,
      p.z + normalVec.z * lift,
    );
    scale.set(p.rx, 1, p.rz ?? p.rx);
    mat4.compose(pos, quatAlign, scale);
    inst.setMatrixAt(i, mat4);
  }
  inst.instanceMatrix.needsUpdate = true;
  return inst;
}

// ============================================================================
// Geometry UV1 Helper & World-Space Material Enhancer (Detail Normal, Dirt, Wet, AO)
// ============================================================================

/**
 * Ensures a BufferGeometry has a `uv1` attribute so Three.js `aoMap` (channel 1) samples cleanly.
 */
export function ensureUv1(geometry) {
  if (!geometry || !geometry.attributes) return geometry;
  if (!geometry.attributes.uv1 && geometry.attributes.uv) {
    geometry.setAttribute('uv1', geometry.attributes.uv);
  }
  return geometry;
}

/**
 * Injects world-space weathering, micro detail normal (UDN blend), base damp/wetness,
 * and optional vertex AO into any MeshStandardMaterial via onBeforeCompile.
 * Uses stable customProgramCacheKey and supports InstancedMesh batching cleanly.
 */
export function enhanceMaterial(
  material,
  {
    detailNormalMap = null,
    detailScale = 3.2,
    detailStrength = 0.22,
    dirtStrength = 0.18,
    dirtBaseY = 0.0,
    dirtHeight = 1.6,
    wetStrength = 0.0,
    wetLevel = 0.75,
    useVertexAO = false,
    aoStrength = 0.45,
  } = {},
) {
  if (!material || material.userData?.forgeEnhanced) return material;
  material.userData = { ...material.userData, forgeEnhanced: true };

  const key = [
    'tf1',
    detailNormalMap ? 1 : 0,
    detailScale.toFixed(1),
    detailStrength.toFixed(2),
    dirtStrength.toFixed(2),
    dirtBaseY.toFixed(1),
    dirtHeight.toFixed(1),
    wetStrength.toFixed(2),
    wetLevel.toFixed(2),
    useVertexAO ? 1 : 0,
    aoStrength.toFixed(2),
  ].join('|');

  const prevCompile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    if (typeof prevCompile === 'function') prevCompile(shader, renderer);

    shader.uniforms.uForgeDetailMap = { value: detailNormalMap };
    shader.uniforms.uForgeDetailScale = { value: detailScale };
    shader.uniforms.uForgeDetailStrength = { value: detailStrength };
    shader.uniforms.uForgeDirtStrength = { value: dirtStrength };
    shader.uniforms.uForgeDirtBaseY = { value: dirtBaseY };
    shader.uniforms.uForgeDirtHeight = { value: dirtHeight };
    shader.uniforms.uForgeWetStrength = { value: wetStrength };
    shader.uniforms.uForgeWetLevel = { value: wetLevel };
    shader.uniforms.uForgeAoStrength = { value: aoStrength };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vForgeWorldPos;
        varying vec3 vForgeWorldNormal;
        ${useVertexAO ? 'attribute float aAO; varying float vForgeAO;' : ''}`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 forgeWp = vec4(transformed, 1.0);
        vec3 forgeWn = objectNormal;
        #ifdef USE_INSTANCING
          forgeWp = instanceMatrix * forgeWp;
          forgeWn = mat3(instanceMatrix) * forgeWn;
        #endif
        vForgeWorldPos = (modelMatrix * forgeWp).xyz;
        vForgeWorldNormal = normalize(mat3(modelMatrix) * forgeWn);
        ${useVertexAO ? 'vForgeAO = aAO;' : ''}`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uForgeDetailMap;
        uniform float uForgeDetailScale;
        uniform float uForgeDetailStrength;
        uniform float uForgeDirtStrength;
        uniform float uForgeDirtBaseY;
        uniform float uForgeDirtHeight;
        uniform float uForgeWetStrength;
        uniform float uForgeWetLevel;
        uniform float uForgeAoStrength;
        varying vec3 vForgeWorldPos;
        varying vec3 vForgeWorldNormal;
        ${useVertexAO ? 'varying float vForgeAO;' : ''}

        float forgeHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.53);
          return fract(p.x * p.y);
        }
        float forgeNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(forgeHash(i), forgeHash(i + vec2(1.0, 0.0)), u.x),
            mix(forgeHash(i + vec2(0.0, 1.0)), forgeHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Gravity-stretched coastal weathering & base damp/dirt
        float forgeStreak = forgeNoise(vec2(vForgeWorldPos.x * 1.45 + vForgeWorldPos.z * 1.45, vForgeWorldPos.y * 0.28));
        float forgeMottle = forgeNoise(vForgeWorldPos.xz * 0.55 + vec2(vForgeWorldPos.y * 0.35, -vForgeWorldPos.y * 0.25));
        float forgeLowBand = 1.0 - smoothstep(uForgeDirtBaseY, uForgeDirtBaseY + uForgeDirtHeight, vForgeWorldPos.y);
        float forgeDirt = clamp((forgeStreak * 0.55 + forgeMottle * 0.45) * (0.42 + 0.58 * forgeLowBand), 0.0, 1.0) * uForgeDirtStrength;
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.54, 0.56, 0.48), forgeDirt);

        // World-space coastal wetness mask (shoreline / spray zone)
        float forgeWetMask = 0.0;
        if (uForgeWetStrength > 0.001) {
          float wetEdge = uForgeWetLevel + (forgeMottle - 0.5) * 0.35;
          forgeWetMask = (1.0 - smoothstep(wetEdge - 0.55, wetEdge + 0.25, vForgeWorldPos.y)) * uForgeWetStrength;
          diffuseColor.rgb *= mix(1.0, 0.55, forgeWetMask);
        }
        ${useVertexAO ? 'diffuseColor.rgb *= mix(1.0 - uForgeAoStrength, 1.0, clamp(vForgeAO, 0.0, 1.0));' : ''}`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + forgeDirt * 0.14, 0.08, 0.98);
        if (forgeWetMask > 0.001) {
          roughnessFactor *= mix(1.0, 0.35, forgeWetMask);
        }`,
      );

    if (detailNormalMap && detailStrength > 0.001) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec3 wn = normalize(vForgeWorldNormal);
          vec3 an = abs(wn);
          vec2 dUv = an.y > 0.6
            ? vForgeWorldPos.xz
            : (an.x > an.z ? vForgeWorldPos.zy : vForgeWorldPos.xy);
          vec3 dN1 = texture2D(uForgeDetailMap, dUv * uForgeDetailScale).xyz * 2.0 - 1.0;
          vec3 dN2 = texture2D(uForgeDetailMap, dUv * (uForgeDetailScale * 2.31) + vec2(0.37, 0.61)).xyz * 2.0 - 1.0;
          float wetDamp = 1.0 - forgeWetMask * 0.6;
          // Build a proper world tangent basis from the world normal so detail normals
          // tilt correctly on vertical walls as well as flat ground.
          vec3 tW = normalize(cross(an.y > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0), wn));
          vec3 bW = cross(wn, tW);
          vec2 dXY = (dN1.xy + dN2.xy * 0.5) * uForgeDetailStrength * wetDamp;
          vec3 detailWorld = tW * dXY.x + bW * dXY.y;
          normal = normalize(normal + mat3(viewMatrix) * detailWorld);
        }`,
      );
    }
  };
  material.customProgramCacheKey = () => key;
  return material;
}

// ============================================================================
// Worker Job Descriptors (pure, structured-clone friendly raw pixel arrays)
// ============================================================================

const FORGE_JOB_DEFS = Object.freeze({
  plaster: { generate: (size) => generatePlasterArrays(size, 601, 0), normalStrength: 1.9, aoGain: 1.8 },
  wood: { generate: (size) => generateWoodArrays(size, 701, 0), normalStrength: 2.5, aoGain: 2.2 },
  roofTiles: { generate: (size) => generateRoofTileArrays(size, 801), normalStrength: 3.6, aoGain: 2.6 },
  masonry: { generate: (size) => generateMasonryArrays(size, 901), normalStrength: 3.9, aoGain: 2.8 },
  sand: { generate: (size) => generateSandArrays(size, 1001), normalStrength: 2.4, aoGain: 1.6 },
  rock: { generate: (size) => generateRockArrays(size, 1101, 0), normalStrength: 2.7, aoGain: 2.8 },
});

/**
 * Executes one texture-forge upgrade job and returns transferable raw arrays.
 * Shared by the Web Worker (so generation never blocks the main thread) and tests.
 */
export function computeForgeJobData(name, size, { albedoOnly = false } = {}) {
  const def = FORGE_JOB_DEFS[name];
  if (!def) throw new Error(`Unknown textureForge job: ${name}`);
  const arr = def.generate(size);
  if (albedoOnly) {
    return { mode: 'albedo', albedo: arr.albedo };
  }
  const normal = deriveNormalData(arr.heights, size, def.normalStrength);
  const orm = deriveOrmData(arr.heights, arr.roughArr, size, { aoGain: def.aoGain, metalness: 0.02 });
  return { mode: 'bundle', albedo: arr.albedo, normal, orm };
}

// ============================================================================
// TextureForge Lite Factory (256^2 Boot -> Web Worker 512^2 Upgrades + 1 Hero 1024^2 Rock Albedo)
// ============================================================================

/**
 * Generates the 6 hero procedural PBR material bundles (plaster, wood, roofTiles,
 * masonry, sand, rock), shared detailNormal, and contactShadow decal texture.
 *
 * Quality tiers:
 * - high: 512^2 initial (non-blocking), idle-sliced upgrade of 2 hero albedo maps (rock, masonry) to 1024^2, anisotropy 8
 * - medium: 512^2, anisotropy 4
 * - low: 256^2, anisotropy 2
 */
export function createTextureForge({ quality = null, renderer = null, synchronous = false } = {}) {
  const bootT0 = typeof performance !== 'undefined' && performance.now ? performance.now() : 0;
  const tier = quality?.tier || 'high';
  const targetSize = quality?.textureSize || (tier === 'low' ? 256 : 512);
  // Only ONE hero 1024^2 albedo (rock) is upgraded on High tier to stay inside the +32MB GPU budget.
  const heroSize = tier === 'high' ? (quality?.heroTextureSize || 1024) : targetSize;
  const maxGpuAniso = renderer?.capabilities?.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 8;
  const anisotropy = Math.min(quality?.anisotropy || (tier === 'low' ? 2 : 4), maxGpuAniso);

  // Instant 256^2 synchronous boot (~180ms) followed by non-blocking idle-sliced upgrades to 512^2
  // (and up to 2 hero 1024^2 albedo maps on High tier) so first paint never stalls.
  const bootSize = synchronous ? Math.min(targetSize, 512) : Math.min(targetSize, 256);

  const plasterArr = generatePlasterArrays(bootSize, 601, 0);
  const plaster = buildPbrBundle(plasterArr.albedo, plasterArr.heights, plasterArr.roughArr, bootSize, {
    normalStrength: 1.9,
    aoGain: 1.8,
    anisotropy,
  });

  const plasterVarArr = generatePlasterArrays(Math.min(bootSize, 256), 647, 1);
  const plasterWarm = buildPbrBundle(plasterVarArr.albedo, plasterVarArr.heights, plasterVarArr.roughArr, Math.min(bootSize, 256), {
    normalStrength: 1.8,
    aoGain: 1.8,
    anisotropy,
  });

  const woodArr = generateWoodArrays(bootSize, 701, 0);
  const wood = buildPbrBundle(woodArr.albedo, woodArr.heights, woodArr.roughArr, bootSize, {
    normalStrength: 2.5,
    aoGain: 2.2,
    anisotropy,
  });

  const woodVarArr = generateWoodArrays(Math.min(bootSize, 256), 757, 1);
  const woodWeathered = buildPbrBundle(woodVarArr.albedo, woodVarArr.heights, woodVarArr.roughArr, Math.min(bootSize, 256), {
    normalStrength: 2.4,
    aoGain: 2.2,
    anisotropy,
  });

  const roofArr = generateRoofTileArrays(bootSize, 801);
  const roofTiles = buildPbrBundle(roofArr.albedo, roofArr.heights, roofArr.roughArr, bootSize, {
    normalStrength: 3.6,
    aoGain: 2.6,
    anisotropy,
  });

  const masonryArr = generateMasonryArrays(bootSize, 901);
  const masonry = buildPbrBundle(masonryArr.albedo, masonryArr.heights, masonryArr.roughArr, bootSize, {
    normalStrength: 3.9,
    aoGain: 2.8,
    anisotropy,
  });

  const sandArr = generateSandArrays(bootSize, 1001);
  const sand = buildPbrBundle(sandArr.albedo, sandArr.heights, sandArr.roughArr, bootSize, {
    normalStrength: 2.4,
    aoGain: 1.6,
    anisotropy,
  });

  const rockArr = generateRockArrays(bootSize, 1101, 0);
  const rock = buildPbrBundle(rockArr.albedo, rockArr.heights, rockArr.roughArr, bootSize, {
    normalStrength: 2.7,
    aoGain: 2.8,
    anisotropy,
  });

  const detailNormal = createDetailNormalMap(tier === 'low' ? 128 : 256, anisotropy);
  const contactShadow = createContactShadowTexture(128);

  const perfNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  const bootMs = perfNow() - bootT0;
  const bundles = { plaster, wood, roofTiles, masonry, sand, rock };

  // Progressive upgrade queue: 6 hero bundles 256^2 -> 512^2 plus ONE hero 1024^2 rock albedo.
  // Generation runs inside a Vite module Web Worker; the main thread only swaps texture image
  // references + flags needsUpdate (one tiny GPU upload per message), eliminating 67–289ms jank.
  const upgradeQueue = [];
  if (targetSize > bootSize) {
    for (const name of ['rock', 'sand', 'masonry', 'plaster', 'wood', 'roofTiles']) {
      upgradeQueue.push({ name, size: targetSize, albedoOnly: false });
    }
  }
  if (heroSize > targetSize) {
    upgradeQueue.push({ name: 'rock', size: heroSize, albedoOnly: true });
  }
  const totalUpgrades = upgradeQueue.length;

  let disposed = false;
  let pendingUpgrades = 0;
  let completedUpgrades = 0;
  let workerGenMs = 0;
  let upgradeStartMs = 0;
  let upgradeWallMs = 0;
  let activeJobId = 0;
  let jobSeq = 0;
  let worker = null;
  let forgeMode = 'none';

  function applyJobResult(name, size, albedoOnly, data) {
    if (disposed) return;
    const bundle = bundles[name];
    if (!bundle) return;
    if (albedoOnly) {
      bundle.map.image = { data: data.albedo, width: size, height: size };
      bundle.map.needsUpdate = true;
      bundle.albedoSize = size;
    } else {
      bundle.map.image = { data: data.albedo, width: size, height: size };
      bundle.map.needsUpdate = true;
      bundle.normalMap.image = { data: data.normal, width: size, height: size };
      bundle.normalMap.needsUpdate = true;
      bundle.ormMap.image = { data: data.orm, width: size, height: size };
      bundle.ormMap.needsUpdate = true;
      bundle.size = size;
    }
  }

  if (synchronous) {
    forgeMode = 'sync';
    while (upgradeQueue.length > 0) {
      const job = upgradeQueue.shift();
      const data = computeForgeJobData(job.name, job.size, { albedoOnly: job.albedoOnly });
      applyJobResult(job.name, job.size, job.albedoOnly, data);
      completedUpgrades += 1;
    }
    pendingUpgrades = 0;
  } else if (upgradeQueue.length > 0 && typeof Worker === 'function' && typeof URL === 'function') {
    try {
      worker = new Worker(new URL('./textureForgeWorker.js', import.meta.url), { type: 'module' });
      forgeMode = 'worker';
      pendingUpgrades = upgradeQueue.length;
      upgradeStartMs = perfNow();
      const postNextJob = () => {
        if (disposed || !worker || upgradeQueue.length === 0) {
          if (upgradeQueue.length === 0 && upgradeWallMs === 0) upgradeWallMs = perfNow() - upgradeStartMs;
          return;
        }
        const job = upgradeQueue.shift();
        jobSeq += 1;
        activeJobId = jobSeq;
        worker.postMessage({ id: jobSeq, name: job.name, size: job.size, albedoOnly: job.albedoOnly });
      };
      worker.onmessage = (event) => {
        if (disposed) return;
        const msg = event.data || {};
        if (msg.id !== activeJobId) return;
        if (msg.error) {
          // Degrade gracefully: keep the current texture resolution and continue next job
          completedUpgrades += 1;
          pendingUpgrades = upgradeQueue.length;
          postNextJob();
          return;
        }
        applyJobResult(msg.name, msg.size, Boolean(msg.albedoOnly), msg.data);
        workerGenMs += Number(msg.ms) || 0;
        completedUpgrades += 1;
        pendingUpgrades = upgradeQueue.length;
        if (pendingUpgrades === 0) upgradeWallMs = perfNow() - upgradeStartMs;
        postNextJob();
      };
      worker.onerror = () => {
        // Worker failed to initialise: stop upgrades cleanly instead of blocking the main thread
        if (worker) {
          worker.terminate();
          worker = null;
        }
        upgradeQueue.length = 0;
        pendingUpgrades = 0;
        forgeMode = 'fallback-boot';
      };
      postNextJob();
    } catch {
      worker = null;
      forgeMode = 'fallback-boot';
      pendingUpgrades = 0;
      upgradeQueue.length = 0;
    }
  } else if (upgradeQueue.length > 0) {
    // No Worker available: intentionally keep boot-size textures rather than blocking main thread
    forgeMode = 'fallback-boot';
    pendingUpgrades = 0;
    upgradeQueue.length = 0;
  }

  function disposeBundle(b) {
    if (!b) return;
    if (b.map) b.map.dispose();
    if (b.normalMap) b.normalMap.dispose();
    if (b.ormMap) b.ormMap.dispose();
  }

  function estimateMemoryBytes() {
    const bytesFor = (tex) => {
      const w = tex?.image?.width || 0;
      const h = tex?.image?.height || 0;
      // RGBA8 + full mip chain (~1/3 extra)
      return Math.round(w * h * 4 * (4 / 3));
    };
    let total = 0;
    for (const b of Object.values(bundles)) {
      total += bytesFor(b.map) + bytesFor(b.normalMap) + bytesFor(b.ormMap);
    }
    total += bytesFor(plasterWarm.map) + bytesFor(plasterWarm.normalMap) + bytesFor(plasterWarm.ormMap);
    total += bytesFor(woodWeathered.map) + bytesFor(woodWeathered.normalMap) + bytesFor(woodWeathered.ormMap);
    total += bytesFor(detailNormal) + bytesFor(contactShadow);
    return total;
  }

  function getStatus() {
    const textureSizes = {};
    for (const [k, b] of Object.entries(bundles)) {
      textureSizes[k] = {
        albedo: b.map?.image?.width || 0,
        normal: b.normalMap?.image?.width || 0,
        orm: b.ormMap?.image?.width || 0,
      };
    }
    return {
      mode: forgeMode,
      pending: pendingUpgrades,
      completed: completedUpgrades,
      total: totalUpgrades,
      bootMs: Number(bootMs.toFixed(1)),
      workerGenMs: Number(workerGenMs.toFixed(1)),
      upgradeWallMs: Number(upgradeWallMs.toFixed(1)),
      memoryBytes: estimateMemoryBytes(),
      memoryMB: Number((estimateMemoryBytes() / (1024 * 1024)).toFixed(2)),
      textureSizes,
    };
  }

  function dispose() {
    disposed = true;
    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      worker = null;
    }
    upgradeQueue.length = 0;
    pendingUpgrades = 0;
    disposeBundle(plaster);
    disposeBundle(plasterWarm);
    disposeBundle(wood);
    disposeBundle(woodWeathered);
    disposeBundle(roofTiles);
    disposeBundle(masonry);
    disposeBundle(sand);
    disposeBundle(rock);
    detailNormal.dispose();
    contactShadow.dispose();
  }

  return {
    plaster,
    plasterWarm,
    wood,
    woodWeathered,
    roofTiles,
    masonry,
    sand,
    rock,
    detailNormal,
    contactShadow,
    anisotropy,
    baseSize: targetSize,
    heroSize,
    get pendingUpgrades() {
      return pendingUpgrades;
    },
    getStatus,
    estimateMemoryBytes,
    dispose,
  };
}
