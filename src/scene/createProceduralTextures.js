import * as THREE from 'three';
import { clamp, createRng, fbm2D, lerp, smoothstep } from '../data/islandMath.js';
import { createTextureForge } from './textureForge.js';

/**
 * Converts a scalar heightfield (Float32Array size*size) into a tileable tangent-space NormalMap DataTexture.
 */
function buildNormalMapFromHeight(heights, size, strength = 2.6) {
  const data = new Uint8Array(size * size * 4);
  const sample = (x, y) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heights[wy * size + wx];
  };

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const hL = sample(x - 1, y);
      const hR = sample(x + 1, y);
      const hD = sample(x, y - 1);
      const hU = sample(x, y + 1);

      const dx = (hL - hR) * strength;
      const dy = (hD - hU) * strength;
      const dz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(clamp((dx * invLen) * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 1] = Math.round(clamp((dy * invLen) * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 2] = Math.round(clamp((dz * invLen) * 0.5 + 0.5, 0, 1) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Seamless 2D periodic noise helper so procedural textures tile cleanly without visible seams.
 */
function periodicNoise(u, v, freqX, freqY, seedOffset = 0) {
  const ax = u * Math.PI * 2;
  const ay = v * Math.PI * 2;
  const cx = Math.cos(ax) * freqX;
  const sx = Math.sin(ax) * freqX;
  const cy = Math.cos(ay) * freqY;
  const sy = Math.sin(ay) * freqY;
  return (
    fbm2D(cx + sy * 0.5 + seedOffset, sx + cy * 0.5 - seedOffset, 3) * 0.65 +
    fbm2D(cx * 2.1 - cy * 0.4 + seedOffset * 1.7, sx * 2.1 + sy * 0.4, 2) * 0.35
  );
}

/**
 * Generates stratified coastal basalt / sandstone PBR textures (albedo, normal, roughness).
 */
function createStratifiedRockTextures(size = 256) {
  const heights = new Float32Array(size * size);
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const warp = periodicNoise(u, v, 1.4, 1.4, 3.1) * 0.14;
      const strataWave = Math.sin((v + warp) * Math.PI * 14.0) * 0.5 + 0.5;
      const fineStrata = Math.sin((v + warp * 1.4) * Math.PI * 34.0) * 0.5 + 0.5;
      const grain = periodicNoise(u, v, 4.8, 4.8, 11.4) * 0.5 + 0.5;
      const crack = Math.pow(clamp(1.0 - Math.abs(periodicNoise(u, v, 3.2, 1.8, 7.2)), 0, 1), 6.0);

      const h = clamp(strataWave * 0.52 + fineStrata * 0.16 + grain * 0.32 - crack * 0.42, 0, 1);
      heights[y * size + x] = h;

      // Sun-bleached coastal limestone & slate strata coloring (bright enough to blend cleanly with terrain cliffs)
      const warmTint = strataWave * 0.58 + grain * 0.42;
      const shade = clamp(0.76 + h * 0.24 - crack * 0.22, 0.48, 1.0);
      const r = clamp(shade * lerp(0.95, 1.07, warmTint), 0, 1);
      const g = clamp(shade * lerp(0.95, 1.03, warmTint), 0, 1);
      const b = clamp(shade * lerp(0.99, 0.94, warmTint), 0, 1);

      const idx = (y * size + x) * 4;
      albedoData[idx] = Math.round(r * 255);
      albedoData[idx + 1] = Math.round(g * 255);
      albedoData[idx + 2] = Math.round(b * 255);
      albedoData[idx + 3] = 255;

      const rough = clamp(0.76 + (1.0 - h) * 0.18 + crack * 0.1, 0.55, 0.98);
      const rByte = Math.round(rough * 255);
      roughData[idx] = rByte;
      roughData[idx + 1] = rByte;
      roughData[idx + 2] = rByte;
      roughData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const normalMap = buildNormalMapFromHeight(heights, size, 3.4);

  return { map, normalMap, roughnessMap };
}

/**
 * Generates weathered maritime timber wood PBR textures (albedo, normal, roughness).
 */
function createWoodTextures(size = 256) {
  const heights = new Float32Array(size * size);
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      // Elongated wood fibers along X with subtle knot undulations
      const fiber = Math.sin(v * Math.PI * 36.0 + periodicNoise(u, v, 1.2, 3.2, 2.5) * 4.5) * 0.5 + 0.5;
      const micro = periodicNoise(u, v, 2.2, 7.5, 9.1) * 0.5 + 0.5;
      const seam = Math.min(Math.abs(((v * 4) % 1) - 0.5) * 2, 1);
      const groove = seam > 0.94 ? 0.35 : 0.0;

      const h = clamp(fiber * 0.55 + micro * 0.45 - groove, 0, 1);
      heights[y * size + x] = h;

      const shade = clamp(0.68 + h * 0.32 - groove * 0.45, 0.3, 1.0);
      const idx = (y * size + x) * 4;
      albedoData[idx] = Math.round(clamp(shade * 1.05, 0, 1) * 255);
      albedoData[idx + 1] = Math.round(clamp(shade * 0.96, 0, 1) * 255);
      albedoData[idx + 2] = Math.round(clamp(shade * 0.86, 0, 1) * 255);
      albedoData[idx + 3] = 255;

      const rough = clamp(0.74 + (1.0 - fiber) * 0.2 + groove * 0.2, 0.6, 0.96);
      const rByte = Math.round(rough * 255);
      roughData[idx] = rByte;
      roughData[idx + 1] = rByte;
      roughData[idx + 2] = rByte;
      roughData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const normalMap = buildNormalMapFromHeight(heights, size, 2.4);

  return { map, normalMap, roughnessMap };
}

/**
 * Generates tactile lime-plaster / stucco micro-normal & roughness maps for lighthouse & cottage.
 */
function createPlasterTextures(size = 128) {
  const heights = new Float32Array(size * size);
  const roughData = new Uint8Array(size * size * 4);
  const rng = createRng(6021);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const n = periodicNoise(u, v, 3.6, 3.6, 4.7) * 0.5 + 0.5;
      const grit = rng() * 0.2;
      const h = clamp(n * 0.8 + grit, 0, 1);
      heights[y * size + x] = h;

      const rough = clamp(0.72 + (1.0 - h) * 0.24, 0.62, 0.96);
      const rByte = Math.round(rough * 255);
      const idx = (y * size + x) * 4;
      roughData[idx] = rByte;
      roughData[idx + 1] = rByte;
      roughData[idx + 2] = rByte;
      roughData[idx + 3] = 255;
    }
  }

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const normalMap = buildNormalMapFromHeight(heights, size, 1.5);
  return { normalMap, roughnessMap };
}

/**
 * Creates a soft painterly radial cloud/mist sprite texture for waterfall mist & sea spray.
 */
function createSoftMistTexture(size = 96) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size * 0.5;
  const grad = ctx.createRadialGradient(cx, cx, size * 0.04, cx, cx, cx);
  grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.92)');
  grad.addColorStop(0.38, 'rgba(244, 250, 255, 0.52)');
  grad.addColorStop(0.72, 'rgba(225, 240, 255, 0.16)');
  grad.addColorStop(1.0, 'rgba(220, 238, 255, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Generates coursed coastal ashlar stone masonry PBR textures (albedo, normal, roughness).
 */
function createStoneMasonryTextures(size = 256) {
  const heights = new Float32Array(size * size);
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);

  const rows = 8;
  const cols = 4;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const rowLocal = rowF - rowIdx;
    const offsetU = (rowIdx % 2) * 0.5;

    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const colF = (u * cols + offsetU) % cols;
      const colIdx = Math.floor(colF);
      const colLocal = colF - colIdx;

      // Mortar joints between ashlar blocks
      const jointY = Math.min(rowLocal, 1 - rowLocal);
      const jointX = Math.min(colLocal, 1 - colLocal);
      const mortar = Math.max(
        1 - clamp(jointY / 0.085, 0, 1),
        1 - clamp(jointX / 0.055, 0, 1),
      );

      // Per-block warm/cool limestone variation
      const blockHash = Math.abs(Math.sin(rowIdx * 127.1 + colIdx * 311.7) * 43758.5453) % 1;
      const grain = periodicNoise(u, v, 5.2, 5.2, 13.7) * 0.5 + 0.5;
      const bevel = clamp(Math.min(jointY / 0.16, jointX / 0.11), 0, 1);

      const h = clamp((0.58 + grain * 0.34 + blockHash * 0.1) * (0.45 + 0.55 * bevel) - mortar * 0.55, 0, 1);
      heights[y * size + x] = h;

      const baseShade = lerp(0.62, 0.88, blockHash * 0.55 + grain * 0.45);
      let r = baseShade * lerp(0.95, 1.07, blockHash);
      let g = baseShade * lerp(0.94, 1.02, blockHash);
      let b = baseShade * lerp(0.94, 0.90, blockHash);

      // Warm lime-sand mortar groove tint
      r = lerp(r, 0.46, mortar * 0.82);
      g = lerp(g, 0.44, mortar * 0.82);
      b = lerp(b, 0.40, mortar * 0.82);

      const idx = (y * size + x) * 4;
      albedoData[idx] = Math.round(clamp(r, 0, 1) * 255);
      albedoData[idx + 1] = Math.round(clamp(g, 0, 1) * 255);
      albedoData[idx + 2] = Math.round(clamp(b, 0, 1) * 255);
      albedoData[idx + 3] = 255;

      const rough = clamp(0.76 + (1 - h) * 0.18 + mortar * 0.14, 0.62, 0.98);
      const rByte = Math.round(rough * 255);
      roughData[idx] = rByte;
      roughData[idx + 1] = rByte;
      roughData[idx + 2] = rByte;
      roughData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const normalMap = buildNormalMapFromHeight(heights, size, 3.8);
  return { map, normalMap, roughnessMap };
}

/**
 * Generates overlapping coastal clay/slate roof shingle tile textures (albedo, normal, roughness).
 * Neutral-bright albedo allows tinting roofs cleanly into terracotta, weathered slate-blue, or cedar.
 */
function createRoofTileTextures(size = 256) {
  const heights = new Float32Array(size * size);
  const albedoData = new Uint8Array(size * size * 4);
  const roughData = new Uint8Array(size * size * 4);

  const rows = 10;
  const cols = 12;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    const rowF = v * rows;
    const rowIdx = Math.floor(rowF);
    const rowLocal = rowF - rowIdx;
    const shift = (rowIdx % 2) * 0.5;

    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const colF = (u * cols + shift) % cols;
      const colIdx = Math.floor(colF);
      const colLocal = colF - colIdx;

      // Curved barrel-tile arch profile across X, overlapping lip shadow along Y
      const arch = Math.sin(colLocal * Math.PI);
      const overlap = clamp(rowLocal / 0.18, 0, 1);
      const tileVar = Math.abs(Math.sin(rowIdx * 73.1 + colIdx * 197.3) * 19283.1) % 1;
      const grain = periodicNoise(u, v, 4.0, 4.0, 22.1) * 0.5 + 0.5;

      const h = clamp(arch * 0.52 + (1 - rowLocal) * 0.34 + grain * 0.14 - (1 - overlap) * 0.38, 0, 1);
      heights[y * size + x] = h;

      // Subtle lichen & kiln color variation per tile
      const shade = clamp(0.68 + arch * 0.2 + (tileVar - 0.5) * 0.16 + grain * 0.08 - (1 - overlap) * 0.24, 0.35, 1.0);
      const idx = (y * size + x) * 4;
      albedoData[idx] = Math.round(clamp(shade * lerp(0.96, 1.04, tileVar), 0, 1) * 255);
      albedoData[idx + 1] = Math.round(clamp(shade * lerp(0.95, 1.02, tileVar), 0, 1) * 255);
      albedoData[idx + 2] = Math.round(clamp(shade * lerp(0.94, 1.0, 1 - tileVar), 0, 1) * 255);
      albedoData[idx + 3] = 255;

      const rough = clamp(0.70 + (1 - h) * 0.22, 0.55, 0.96);
      const rByte = Math.round(rough * 255);
      roughData[idx] = rByte;
      roughData[idx + 1] = rByte;
      roughData[idx + 2] = rByte;
      roughData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.needsUpdate = true;

  const roughnessMap = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const normalMap = buildNormalMapFromHeight(heights, size, 3.6);
  return { map, normalMap, roughnessMap };
}

/**
 * Generates ringed fibrous coconut palm bark PBR textures (albedo & normal).
 */
function createPalmBarkTextures(size = 128) {
  const heights = new Float32Array(size * size);
  const albedoData = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const ringWave = Math.sin(v * Math.PI * 26.0 + periodicNoise(u, v, 2.0, 2.0, 5.1) * 1.4) * 0.5 + 0.5;
      const scar = Math.pow(ringWave, 2.2);
      const fibers = periodicNoise(u, v, 6.5, 2.2, 17.3) * 0.5 + 0.5;
      const h = clamp(scar * 0.65 + fibers * 0.35, 0, 1);
      heights[y * size + x] = h;

      const shade = lerp(0.46, 0.88, h);
      const idx = (y * size + x) * 4;
      albedoData[idx] = Math.round(clamp(shade * 1.08, 0, 1) * 255);
      albedoData[idx + 1] = Math.round(clamp(shade * 0.94, 0, 1) * 255);
      albedoData[idx + 2] = Math.round(clamp(shade * 0.78, 0, 1) * 255);
      albedoData[idx + 3] = 255;
    }
  }

  const map = new THREE.DataTexture(albedoData, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.needsUpdate = true;
  const normalMap = buildNormalMapFromHeight(heights, size, 3.2);
  return { map, normalMap };
}

/**
 * Leaf-card atlas for instanced vegetation cards (plan P0-07 ①):
 * a 4×2 cell sheet of alpha-cut plant silhouettes drawn with soft antialiased
 * canvas gradients — meadow grass, dune grass with seed heads, broadleaf sprig,
 * fern frond, hibiscus & plumeria blossoms, dry straw tuft and coastal ground cover.
 * Cards are alphaTest-cut (opaque queue, no transparency sorting) with clean cell
 * padding so mip bleeding stays inside each cell.
 */
export const LEAF_CARD_CELLS = Object.freeze({
  MEADOW_GRASS: 0,
  DUNE_GRASS: 1,
  BROADLEAF_SPRIG: 2,
  FERN_FROND: 3,
  HIBISCUS: 4,
  PLUMERIA: 5,
  DRY_GRASS: 6,
  GROUND_COVER: 7,
});

export function createLeafCardAtlasTexture(size = 1024, anisotropy = 4) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size / 2;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const cellW = size / 4;
  const cellH = size / 4;
  const rng = createRng(24018);

  // Base anchor for a cell: horizontal centre of the cell, bottom edge (canvas y
  // grows downward, so plant bases sit on the cell's bottom line and grow upward).
  const cellRect = (cell) => ({
    x: ((cell % 4) + 0.5) * cellW,
    y: (Math.floor(cell / 4) + 1) * cellH,
  });

  // Draws a tapered curved blade along a quadratic spine (base -> tip), the workhorse
  // for grass/fern/straw shapes. Crisp AA edges + base-to-tip luminance gradient.
  function drawBlade(cx, cy, baseX, baseY, ctrlX, ctrlY, tipX, tipY, wBase, wTip, colBase, colTip, leanAlpha = 1) {
    const grad = ctx.createLinearGradient(baseX, baseY, tipX, tipY);
    grad.addColorStop(0, colBase);
    grad.addColorStop(1, colTip);
    ctx.fillStyle = grad;
    ctx.globalAlpha = leanAlpha;

    const steps = 10;
    const left = [];
    const right = [];
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const mt = 1 - t;
      const px = mt * mt * baseX + 2 * mt * t * ctrlX + t * t * tipX;
      const py = mt * mt * baseY + 2 * mt * t * ctrlY + t * t * tipY;
      const dx = 2 * mt * (ctrlX - baseX) + 2 * t * (tipX - ctrlX);
      const dy = 2 * mt * (ctrlY - baseY) + 2 * t * (tipY - ctrlY);
      const len = Math.hypot(dx, dy) || 1;
      const w = (wBase + (wTip - wBase) * t) * 0.5;
      left.push([px - (dy / len) * w, py + (dx / len) * w]);
      right.push([px + (dy / len) * w, py - (dx / len) * w]);
    }
    ctx.beginPath();
    ctx.moveTo(left[0][0], left[0][1]);
    for (let i = 1; i <= steps; i += 1) ctx.lineTo(left[i][0], left[i][1]);
    for (let i = steps; i >= 0; i -= 1) ctx.lineTo(right[i][0], right[i][1]);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  function drawOvalLeaf(cx, cy, x, y, len, wid, angleDeg, colBase, colEdge, veinCol) {
    ctx.save();
    ctx.translate(cx + x, cy + y);
    ctx.rotate((angleDeg * Math.PI) / 180);
    const grad = ctx.createLinearGradient(0, -len / 2, 0, len / 2);
    grad.addColorStop(0, colBase);
    grad.addColorStop(1, colEdge);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.ellipse(0, 0, wid * 0.5, len * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = veinCol;
    ctx.lineWidth = Math.max(0.8, wid * 0.09);
    ctx.beginPath();
    ctx.moveTo(0, -len * 0.42);
    ctx.lineTo(0, len * 0.42);
    ctx.stroke();
    ctx.restore();
  }

  function drawSeedHead(cx, cy, x, y, len, col) {
    ctx.save();
    ctx.translate(cx + x, cy + y);
    ctx.fillStyle = col;
    for (let i = 0; i < 7; i += 1) {
      const a = (i / 7) * Math.PI * 2 + 0.4;
      const r = len * 0.32;
      ctx.beginPath();
      ctx.ellipse(Math.cos(a) * r * 0.6, -len * 0.5 + Math.sin(a) * r * 0.6, len * 0.16, len * 0.22, a, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawFlower(cx, cy, petalCount, petalLen, colOuter, colInner, colCore, baseAngle = 0) {
    ctx.save();
    ctx.translate(cx, cy);
    for (let p = 0; p < petalCount; p += 1) {
      const a = baseAngle + (p / petalCount) * Math.PI * 2;
      ctx.save();
      ctx.rotate(a);
      const grad = ctx.createLinearGradient(0, 0, 0, -petalLen);
      grad.addColorStop(0, colInner);
      grad.addColorStop(0.55, colOuter);
      grad.addColorStop(1, colOuter);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(0, -petalLen * 0.52, petalLen * 0.34, petalLen * 0.55, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = colCore;
    ctx.beginPath();
    ctx.arc(0, 0, petalLen * 0.22, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // ---- Cell 0: lush meadow grass tuft (thin fanned blades, dark base -> lime tips)
  {
    const { x: cx, y: cy } = cellRect(LEAF_CARD_CELLS.MEADOW_GRASS);
    const n = 11;
    for (let i = 0; i < n; i += 1) {
      const t = i / (n - 1);
      const spread = (t - 0.5) * cellW * 0.62;
      const h = cellH * lerp(0.52, 0.94, rng());
      const bend = spread * lerp(0.55, 1.15, rng());
      const shade = lerp(0.85, 1.12, rng());
      drawBlade(
        cx, cy,
        cx + spread * 0.22, cy - 2,
        cx + spread * 0.55 + bend * 0.35, cy - h * 0.55,
        cx + spread + bend * 0.5, cy - h,
        cellW * 0.052, 0.8,
        `rgb(${Math.round(46 * shade)},${Math.round(84 * shade)},${Math.round(38 * shade)})`,
        `rgb(${Math.round(138 * shade)},${Math.round(178 * shade)},${Math.round(74 * shade)})`,
      );
    }
  }

  // ---- Cell 1: silvery dune grass with tan seed heads (wider blades, sage-blue cast)
  {
    const { x: cx, y: cy } = cellRect(LEAF_CARD_CELLS.DUNE_GRASS);
    for (let i = 0; i < 8; i += 1) {
      const t = i / 7;
      const spread = (t - 0.5) * cellW * 0.6;
      const h = cellH * lerp(0.55, 0.92, rng());
      drawBlade(
        cx, cy,
        cx + spread * 0.2, cy - 2,
        cx + spread * 0.6, cy - h * 0.6,
        cx + spread * 1.25, cy - h,
        cellW * 0.07, 1.1,
        'rgb(96,124,88)',
        'rgb(176,196,142)',
      );
      if (i % 3 === 1) {
        drawBlade(cx, cy, cx + spread * 0.5, cy - 2, cx + spread * 0.9, cy - h * 0.8, cx + spread * 1.1, cy - h, cellW * 0.045, 0.9, 'rgb(140,140,96)', 'rgb(196,186,132)');
        drawSeedHead(cx, cy, spread * 1.1, -h, cellH * 0.2, 'rgb(206,192,138)');
      }
    }
  }

  // ---- Cell 2: broadleaf shrub sprig (stem + veined oval leaves)
  {
    const { x: cx, y: cy } = cellRect(LEAF_CARD_CELLS.BROADLEAF_SPRIG);
    ctx.strokeStyle = 'rgb(78,64,42)';
    ctx.lineWidth = cellW * 0.05;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.quadraticCurveTo(cx + cellW * 0.06, cy - cellH * 0.42, cx - cellW * 0.04, cy - cellH * 0.72);
    ctx.stroke();
    const leaves = [
      [-cellW * 0.26, -cellH * 0.30, -58],
      [cellW * 0.24, -cellH * 0.36, 54],
      [-cellW * 0.30, -cellH * 0.52, -64],
      [cellW * 0.28, -cellH * 0.56, 62],
      [-cellW * 0.16, -cellH * 0.72, -48],
      [cellW * 0.15, -cellH * 0.76, 45],
      [0, -cellH * 0.88, -4],
    ];
    for (const [lx, ly, ang] of leaves) {
      const tone = lerp(0.82, 1.16, rng());
      drawOvalLeaf(cx, cy, lx, ly, cellH * lerp(0.2, 0.3, rng()), cellW * lerp(0.16, 0.22, rng()), ang,
        `rgb(${Math.round(42 * tone)},${Math.round(92 * tone)},${Math.round(40 * tone)})`,
        `rgb(${Math.round(96 * tone)},${Math.round(150 * tone)},${Math.round(62 * tone)})`,
        'rgba(24,52,22,0.7)');
    }
  }

  // ---- Cell 3: fern frond (arched rachis with paired tapered pinnae)
  {
    const { x: cx, y: cy } = cellRect(LEAF_CARD_CELLS.FERN_FROND);
    const rachisSegs = 9;
    const rachis = [];
    for (let i = 0; i <= rachisSegs; i += 1) {
      const t = i / rachisSegs;
      const px = cx + (t - 0.5) * cellW * 0.72 + Math.sin(t * 2.6) * cellW * 0.1;
      const py = cy - Math.sin(t * Math.PI * 0.82) * cellH * 0.85;
      rachis.push([px, py]);
    }
    ctx.strokeStyle = 'rgb(64,96,48)';
    ctx.lineWidth = cellW * 0.035;
    ctx.beginPath();
    ctx.moveTo(rachis[0][0], rachis[0][1]);
    for (const [px, py] of rachis) ctx.lineTo(px, py);
    ctx.stroke();
    for (let i = 1; i < rachisSegs; i += 1) {
      const t = i / rachisSegs;
      const [px, py] = rachis[i];
      const pinLen = cellH * lerp(0.3, 0.1, t);
      const tone = lerp(0.85, 1.1, rng());
      for (const side of [-1, 1]) {
        drawBlade(cx, cy,
          px, py,
          px + side * pinLen * 0.5, py - pinLen * 0.28,
          px + side * pinLen * 0.85, py + pinLen * 0.24,
          cellW * 0.055, 0.8,
          `rgb(${Math.round(52 * tone)},${Math.round(104 * tone)},${Math.round(46 * tone)})`,
          `rgb(${Math.round(120 * tone)},${Math.round(170 * tone)},${Math.round(80 * tone)})`,
        );
      }
    }
  }

  // ---- Cell 4: coral hibiscus (5 petals + stamen column)
  {
    const { x: cx, y: cy } = cellRect(LEAF_CARD_CELLS.HIBISCUS);
    drawFlower(cx, cy - cellH * 0.55, 5, cellH * 0.44, '#d85546', '#f0825e', '#f7d9a0', 0.35);
    ctx.strokeStyle = '#f7d9a0';
    ctx.lineWidth = cellW * 0.03;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + cellW * 0.16, cy - cellH * 0.75);
    ctx.stroke();
  }

  // ---- Cell 5: cream plumeria (pinwheel petals, yellow throat)
  {
    const { x: cx, y: cy } = cellRect(LEAF_CARD_CELLS.PLUMERIA);
    drawFlower(cx, cy - cellH * 0.55, 5, cellH * 0.42, '#f4ecd8', '#fbf7ea', '#e8b84c', -0.3);
  }

  // ---- Cell 6: dry straw grass (pale tan blades + seed spikes, 5-10% of cards)
  {
    const { x: cx, y: cy } = cellRect(LEAF_CARD_CELLS.DRY_GRASS);
    for (let i = 0; i < 9; i += 1) {
      const t = i / 8;
      const spread = (t - 0.5) * cellW * 0.6;
      const h = cellH * lerp(0.5, 0.9, rng());
      const dry = lerp(0.86, 1.08, rng());
      drawBlade(cx, cy,
        cx + spread * 0.2, cy - 2,
        cx + spread * 0.7, cy - h * 0.55,
        cx + spread * 1.4, cy - h,
        cellW * 0.045, 0.7,
        `rgb(${Math.round(158 * dry)},${Math.round(142 * dry)},${Math.round(88 * dry)})`,
        `rgb(${Math.round(212 * dry)},${Math.round(198 * dry)},${Math.round(140 * dry)})`,
      );
      if (i % 4 === 2) drawSeedHead(cx, cy, spread * 1.35, -h, cellH * 0.18, 'rgb(216,200,150)');
    }
  }

  // ---- Cell 7: coastal ground-cover sprig (three short palm-like pinnate leaflets)
  {
    const { x: cx, y: cy } = cellRect(LEAF_CARD_CELLS.GROUND_COVER);
    for (let f = 0; f < 3; f += 1) {
      const a = (f - 1) * 0.85;
      const tipX = cx + Math.sin(a) * cellW * 0.4;
      const tipY = cy - cellH * (0.62 + f * 0.08) * (1 - Math.abs(a) * 0.12);
      ctx.strokeStyle = 'rgb(88,110,58)';
      ctx.lineWidth = cellW * 0.04;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(cx + Math.sin(a) * cellW * 0.16, cy - cellH * 0.4, tipX, tipY);
      ctx.stroke();
      const pairs = 5;
      for (let i = 1; i <= pairs; i += 1) {
        const t = i / (pairs + 1);
        const px = cx + (tipX - cx) * t;
        const py = cy + (tipY - cy) * t - Math.sin(t * Math.PI) * cellH * 0.08;
        const pinLen = cellW * lerp(0.24, 0.14, t);
        const tone = lerp(0.88, 1.12, rng());
        for (const side of [-1, 1]) {
          drawBlade(cx, cy, px, py, px + side * pinLen * 0.6, py - pinLen * 0.3, px + side * pinLen, py + pinLen * 0.1,
            cellW * 0.05, 0.7,
            `rgb(${Math.round(60 * tone)},${Math.round(112 * tone)},${Math.round(50 * tone)})`,
            `rgb(${Math.round(132 * tone)},${Math.round(180 * tone)},${Math.round(88 * tone)})`);
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  // Atlas: flipY off so cell rows map directly to canvas rows (v = y/height),
  // and clamp so card UVs can never bleed across cells. Mipmaps reduce shimmer.
  tex.flipY = false;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates subtle coastal woven canvas striped awning texture (zero external image).
 */
function createAwningTexture(size = 128) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#efe5d2';
  ctx.fillRect(0, 0, size, size);

  const stripes = 8;
  const sw = size / stripes;
  for (let i = 0; i < stripes; i += 2) {
    ctx.fillStyle = '#b7523a';
    ctx.fillRect(i * sw, 0, sw, size);
  }
  // Fine linen weave
  ctx.fillStyle = 'rgba(40, 28, 18, 0.06)';
  for (let y = 0; y < size; y += 4) {
    ctx.fillRect(0, y, size, 1);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Generates a delicate translucent knotted fishing-net CanvasTexture.
 */
function createFishingNetTexture(size = 128) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(218, 202, 174, 0.92)';
  ctx.lineWidth = 2.4;
  const step = 16;
  for (let i = -size; i <= size * 2; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(i, size);
    ctx.lineTo(i + size, 0);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2.5, 1.5);
  return tex;
}

/**
 * Creates the shared procedural PBR texture library (100% zero external files).
 * Delegates the 6 hero PBR materials (rock, wood, plaster, masonry, roofTiles, sand)
 * plus detailNormal and contactShadow to textureForge Lite with quality-tier sizing.
 */
export function createProceduralTextureLibrary({ renderer = null, quality = null } = {}) {
  const forge = createTextureForge({ renderer, quality });
  const palmBarkSize = quality?.tier === 'low' ? 128 : 256;
  const palmBark = createPalmBarkTextures(palmBarkSize);
  const awning = createAwningTexture(256);
  const fishingNet = createFishingNetTexture(256);
  const mistSprite = createSoftMistTexture(96);
  const leafCardSize = quality?.tier === 'high' ? 1024 : 512;
  const leafCards = createLeafCardAtlasTexture(leafCardSize, forge.anisotropy);

  if (forge.anisotropy > 1) {
    palmBark.map.anisotropy = forge.anisotropy;
    palmBark.normalMap.anisotropy = forge.anisotropy;
    awning.anisotropy = forge.anisotropy;
  }

  function dispose() {
    forge.dispose();
    palmBark.map.dispose();
    palmBark.normalMap.dispose();
    awning.dispose();
    fishingNet.dispose();
    mistSprite.dispose();
    leafCards.dispose();
  }

  return {
    rock: forge.rock,
    wood: forge.wood,
    woodWeathered: forge.woodWeathered,
    plaster: forge.plaster,
    plasterWarm: forge.plasterWarm,
    masonry: forge.masonry,
    roofTiles: forge.roofTiles,
    sand: forge.sand,
    detailNormal: forge.detailNormal,
    contactShadow: forge.contactShadow,
    palmBark,
    awning,
    fishingNet,
    mistSprite,
    leafCards,
    getForgeStatus: () => ({
      ...forge.getStatus(),
      // Include the remaining Canvas/procedural textures in total GPU estimate where known
      bootstrapExtraBytes:
        (palmBark.map.image?.width || 0) * (palmBark.map.image?.height || 0) * 4 +
        (palmBark.normalMap.image?.width || 0) * (palmBark.normalMap.image?.height || 0) * 4 +
        256 * 256 * 4 * 2 +
        96 * 96 * 4 +
        leafCards.image?.width * leafCards.image?.height * 4 || 0,
    }),
    dispose,
  };
}

/**
 * M2-2 ocean A-batch ②: tileable water tangent-space normal texture.
 *
 * Periodic heightfield built from `components` integer-wavenumber sinusoids
 * (mx, mz ∈ [-7,7]) so the tile wraps seamlessly in both axes; converted to a
 * tangent-space normal map (R = -dh/dx, G = -dh/dz, B = up) with wrapped
 * finite differences. Sampled by the ocean fragment shader as 3 rotated /
 * dual-phase scrolled scales to break tiling.
 */
export function createWaterNormalTextures(size = 256, components = 22, seed = 90210) {
  const rng = createRng(seed);
  const waves = [];
  const seen = new Set();
  let guard = 0;
  while (waves.length < components && guard < components * 60) {
    guard += 1;
    const mx = Math.round((rng() * 2 - 1) * 7);
    const mz = Math.round((rng() * 2 - 1) * 7);
    const key = `${mx},${mz}`;
    if ((mx === 0 && mz === 0) || seen.has(key)) continue;
    seen.add(key);
    const kNorm = Math.hypot(mx, mz);
    waves.push({ mx, mz, amp: Math.pow(kNorm, -0.62) * (0.65 + rng() * 0.7), phase: rng() * Math.PI * 2 });
  }

  const heights = new Float32Array(size * size);
  let minH = Infinity;
  let maxH = -Infinity;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let h = 0;
      for (let i = 0; i < waves.length; i += 1) {
        const w = waves[i];
        h += w.amp * Math.sin((Math.PI * 2 * (w.mx * x + w.mz * y)) / size + w.phase);
      }
      heights[y * size + x] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  const invRange = 1 / Math.max(maxH - minH, 1e-6);
  for (let i = 0; i < heights.length; i += 1) {
    heights[i] = (heights[i] - minH) * invRange * 2 - 1;
  }

  const normalTex = buildNormalMapFromHeight(heights, size, 1.35);
  const tex = new THREE.DataTexture(normalTex.image.data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * M2-2 ocean A-batch ⑤: pre-generated Voronoi bubble-cell foam texture.
 * R=Gbubbles: thin cell-edge network, G: bubble dots, B: per-cell tone jitter,
 * A: combined foam alpha mask used directly by the shore/bubble foam layers.
 * Static (no bake animation); the shader scrolls/breaks it up procedurally.
 */
export function createFoamBubbleTexture(size = 256, cells = 14, seed = 70707) {
  const rng = createRng(seed);
  const points = [];
  for (let cy = 0; cy < cells; cy += 1) {
    for (let cx = 0; cx < cells; cx += 1) {
      const px = (cx + 0.5 + (rng() * 2 - 1) * 0.38) / cells;
      const py = (cy + 0.5 + (rng() * 2 - 1) * 0.38) / cells;
      points.push({ x: px, y: py, tone: 0.7 + rng() * 0.3, dot: rng() > 0.42, dotR: (0.22 + rng() * 0.3) / cells });
    }
  }

  const data = new Uint8Array(size * size * 4);
  const wrap = (v) => ((v % cells) + cells) % cells;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      let f1 = Infinity;
      let f2 = Infinity;
      let nearest = null;
      const cx0 = Math.floor(u * cells);
      const cy0 = Math.floor(v * cells);
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          const cellIdx = wrap(cy0 + oy) * cells + wrap(cx0 + ox);
          const p = points[cellIdx];
          let dx = u - p.x;
          let dy = v - p.y;
          // toroidal wrap correction for points sampled across the seam
          if (dx > 0.5) dx -= 1;
          if (dx < -0.5) dx += 1;
          if (dy > 0.5) dy -= 1;
          if (dy < -0.5) dy += 1;
          const d2 = dx * dx + dy * dy;
          if (d2 < f1) {
            f2 = f1;
            f1 = d2;
            nearest = p;
          } else if (d2 < f2) {
            f2 = d2;
          }
        }
      }
      f1 = Math.sqrt(f1);
      f2 = Math.sqrt(f2);
      const edgeBand = f2 - f1;
      const edge = 1 - smoothstep(0.002, 0.012, edgeBand);
      let dot = 0;
      if (nearest && nearest.dot) {
        let dx = u - nearest.x;
        let dy = v - nearest.y;
        if (dx > 0.5) dx -= 1;
        if (dx < -0.5) dx += 1;
        if (dy > 0.5) dy -= 1;
        if (dy < -0.5) dy += 1;
        const d = Math.hypot(dx, dy);
        dot = (1 - smoothstep(nearest.dotR * 0.55, nearest.dotR, d)) * (nearest.tone > 0.95 ? 1 : 0.55);
      }
      const alpha = clamp(edge * 0.48 + dot * 0.6, 0, 1);
      const idx = (y * size + x) * 4;
      data[idx] = Math.round(255 * (nearest ? nearest.tone : 1));
      data[idx + 1] = Math.round(235 * alpha + 20);
      data[idx + 2] = Math.round(255 * (nearest ? nearest.tone : 1));
      data[idx + 3] = Math.round(alpha * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * M2-3: tileable 4-channel cloud noise texture (plan P0-06 ② / textureForge 512²).
 *
 * Channels: R broad domain-warped Perlin field (cumulus bodies), G mid detail,
 * B high-frequency erosion, A inverted Worley cells (cirrus breakup + edges).
 * Fully periodic: lattice/toroidal wrap on every source field so the sheet
 * tiles seamlessly while the wind field scrolls it.
 * Returns a DataTexture; `getSharedCloudNoiseTexture` memoizes one instance so
 * the sky dome and the ocean reflection sample the very same texture.
 */
export function createCloudNoiseTexture(size = 512, seed = 70411) {
  const rng = createRng(seed);

  const makeCells = (cells) => {
    const pts = [];
    for (let i = 0; i < cells * cells; i += 1) {
      const cx = i % cells;
      const cy = Math.floor(i / cells);
      pts.push({
        x: (cx + 0.5 + (rng() * 2 - 1) * 0.4) / cells,
        y: (cy + 0.5 + (rng() * 2 - 1) * 0.4) / cells,
      });
    }
    return pts;
  };
  const worleyA = makeCells(8);
  const worleyB = makeCells(14);
  const wrapIdx = (i, cells) => ((i % cells) + cells) % cells;

  // Toroidal F1 distance to the nearest feature point (uv space).
  const worleyF1 = (u, v, cells, pts) => {
    const cx0 = Math.floor(u * cells);
    const cy0 = Math.floor(v * cells);
    let f1 = Infinity;
    for (let oy = -1; oy <= 1; oy += 1) {
      const row = wrapIdx(cy0 + oy, cells) * cells;
      for (let ox = -1; ox <= 1; ox += 1) {
        const p = pts[row + wrapIdx(cx0 + ox, cells)];
        let dx = u - p.x;
        let dy = v - p.y;
        if (dx > 0.5) dx -= 1;
        if (dx < -0.5) dx += 1;
        if (dy > 0.5) dy -= 1;
        if (dy < -0.5) dy += 1;
        const d2 = dx * dx + dy * dy;
        if (d2 < f1) f1 = d2;
      }
    }
    return Math.sqrt(f1);
  };

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;

      // R: domain-warped broad field of smooth low-frequency blobs (cumulus
      // outlines stay rounded; texture comes from the G/B detail channels)
      const wx = periodicNoise(u, v, 3, 3, 4.2 + (seed * 0.011) % 7);
      const wy = periodicNoise(u + 0.31, v + 0.77, 3, 3, 9.1 + (seed * 0.017) % 5);
      const circleBlob = (fu, fv, freq, s) => {
        const ax2 = fu * Math.PI * 2;
        const ay2 = fv * Math.PI * 2;
        return fbm2D(Math.cos(ax2) * freq + Math.sin(ay2) * freq * 0.5 + s, Math.sin(ax2) * freq + Math.cos(ay2) * freq * 0.5 - s, 1);
      };
      const broad =
        circleBlob(u + wx * 0.45, v + wy * 0.45, 2.3, 1.7) * 0.68 +
        circleBlob(u, v, 4.6, 5.3) * 0.32;
      const broad01 = broad * 0.5 + 0.5;
      const rField = smoothstep(0.40, 0.60, broad01);

      // G: mid detail (two periodic octaves, clump-scale erosion)
      const detail01 =
        (periodicNoise(u, v, 9, 9, 21.4) * 0.6 + periodicNoise(u, v, 19, 19, 27.8) * 0.4) * 0.5 + 0.5;

      // B: high-frequency erosion from a fine Worley field
      const erosion = clamp(worleyF1(u, v, 14, worleyB) * 16, 0, 1);

      // A: inverted Worley cells (cirrus breakup)
      const worleyInvert = 1 - clamp(worleyF1(u, v, 8, worleyA) * 6.5, 0, 1);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(255 * rField);
      data[idx + 1] = Math.round(255 * detail01);
      data[idx + 2] = Math.round(255 * erosion);
      data[idx + 3] = Math.round(255 * worleyInvert);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** Memoized shared instance so sky dome & ocean reflection sample one texture. */
let sharedCloudNoiseTex = null;
export function getSharedCloudNoiseTexture(size = 512, seed = 70411) {
  if (!sharedCloudNoiseTex) sharedCloudNoiseTex = createCloudNoiseTexture(size, seed);
  return sharedCloudNoiseTex;
}

/**
 * Generates a single procedural atmospheric cubemap via PMREMGenerator (zero external HDRI).
 */
function bakeAtmosphericEnvMap(pmrem, { zenith, horizon, ground, sunColor, sunPos }) {
  const envScene = new THREE.Scene();

  const domeGeo = new THREE.SphereGeometry(20, 24, 16);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uZenith: { value: new THREE.Color().setRGB(zenith[0], zenith[1], zenith[2], THREE.SRGBColorSpace) },
      uHorizon: { value: new THREE.Color().setRGB(horizon[0], horizon[1], horizon[2], THREE.SRGBColorSpace) },
      uGround: { value: new THREE.Color().setRGB(ground[0], ground[1], ground[2], THREE.SRGBColorSpace) },
      uSunColor: { value: new THREE.Color().setRGB(sunColor[0], sunColor[1], sunColor[2], THREE.SRGBColorSpace) },
      uSunDir: { value: new THREE.Vector3(sunPos[0], sunPos[1], sunPos[2]).normalize() },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uSunColor;
      uniform vec3 uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec3 col = d.y >= 0.0
          ? mix(uHorizon, uZenith, pow(max(d.y, 1e-4), 0.6))
          : mix(uHorizon * 0.72, uGround, pow(max(-d.y, 1e-4), 0.55));
        float sunAmt = pow(max(dot(d, uSunDir), 1e-4), 24.0) * 1.85;
        col += uSunColor * sunAmt;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  const dome = new THREE.Mesh(domeGeo, domeMat);
  envScene.add(dome);

  const rt = pmrem.fromScene(envScene, 0.04, 0.1, 60);
  domeGeo.dispose();
  domeMat.dispose();
  return rt;
}

/**
 * Pre-bakes 3 atmospheric PMREM IBL environment maps (Day, Golden Hour, Starlit Night)
 * at startup for physically-based sky/ocean reflections & soft bounce light with zero per-frame cost.
 */
export function createProceduralEnvironments(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const dayRT = bakeAtmosphericEnvMap(pmrem, {
    zenith: [0.11, 0.31, 0.59],
    horizon: [0.73, 0.83, 0.91],
    ground: [0.12, 0.22, 0.28],
    sunColor: [1.0, 0.95, 0.88],
    sunPos: [0.35, 0.78, 0.45],
  });

  const goldenRT = bakeAtmosphericEnvMap(pmrem, {
    zenith: [0.12, 0.23, 0.37],
    horizon: [0.84, 0.68, 0.50],
    ground: [0.14, 0.17, 0.20],
    sunColor: [1.0, 0.72, 0.40],
    sunPos: [-0.82, 0.22, 0.48],
  });

  const nightRT = bakeAtmosphericEnvMap(pmrem, {
    zenith: [0.03, 0.07, 0.15],
    horizon: [0.14, 0.22, 0.35],
    ground: [0.04, 0.08, 0.14],
    sunColor: [0.66, 0.77, 0.92],
    sunPos: [0.45, 0.65, 0.55],
  });

  pmrem.dispose();

  let activeMode = '';
  let activeTexture = null;

  function update(scene, celestial) {
    let targetMode = 'day';
    if (celestial.nightFactor > 0.58) {
      targetMode = 'night';
    } else if (celestial.sunsetFactor > 0.36) {
      targetMode = 'golden';
    }

    if (targetMode !== activeMode) {
      activeMode = targetMode;
      if (targetMode === 'night') scene.environment = nightRT.texture;
      else if (targetMode === 'golden') scene.environment = goldenRT.texture;
      else scene.environment = dayRT.texture;
      activeTexture = scene.environment;
    }

    // Natural photographic IBL fill: day 0.55-0.64, golden ~0.52, night 0.28-0.34 (keeps shadow contrast crisp)
    scene.environmentIntensity = lerp(0.30, 0.62, celestial.dayFactor) + celestial.sunsetFactor * 0.06;
  }

  function dispose() {
    dayRT.dispose();
    goldenRT.dispose();
    nightRT.dispose();
  }

  return {
    update,
    dispose,
    /** Active pre-baked PMREM CubeUV texture (also used by the ocean on Medium/Low). */
    getActiveTexture: () => activeTexture,
    /** All baked tiers, keyed by lighting mode. */
    getTextures: () => ({ day: dayRT.texture, golden: goldenRT.texture, night: nightRT.texture }),
  };
}
