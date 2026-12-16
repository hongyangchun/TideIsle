import * as THREE from 'three';
import { clamp, createRng, fbm2D, lerp } from '../data/islandMath.js';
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
    getForgeStatus: () => ({
      ...forge.getStatus(),
      // Include the remaining Canvas/procedural textures in total GPU estimate where known
      bootstrapExtraBytes:
        (palmBark.map.image?.width || 0) * (palmBark.map.image?.height || 0) * 4 +
        (palmBark.normalMap.image?.width || 0) * (palmBark.normalMap.image?.height || 0) * 4 +
        256 * 256 * 4 * 2 +
        96 * 96 * 4,
    }),
    dispose,
  };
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
    }

    // Natural photographic IBL fill: day 0.55-0.64, golden ~0.52, night 0.28-0.34 (keeps shadow contrast crisp)
    scene.environmentIntensity = lerp(0.30, 0.62, celestial.dayFactor) + celestial.sunsetFactor * 0.06;
  }

  function dispose() {
    dayRT.dispose();
    goldenRT.dispose();
    nightRT.dispose();
  }

  return { update, dispose };
}
