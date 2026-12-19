import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  CREEK_POINTS,
  LANDMARKS,
  clamp,
  createRng,
  fbm2D,
  getBiome,
  getCreekProximity,
  getIslandHeight,
  getSeaArchInfo,
  getSurfaceZone,
  isInsideClearZone,
  lerp,
} from '../data/islandMath.js';
import { FIREFLY_COUNT, computeFireflyIntensity } from '../data/nightLights.js';
import { createStratifiedRockGeometry, sampleFootprintElevation } from './createLandforms.js';
import { createContactShadowDecals, enhanceMaterial } from './textureForge.js';
import { createLeafCardAtlasTexture, LEAF_CARD_CELLS } from './createProceduralTextures.js';
import { getWindState, createWindStateBuffer } from '../data/wind.js';

/**
 * Shared GPU wind uniforms. All wind-swayed vegetation materials reference these
 * exact value objects via onBeforeCompile, so the render loop updates four floats
 * per frame (one getWindState call) and every plant in the world responds —
 * zero per-vertex or per-instance CPU work.
 */
function createWindUniforms() {
  return {
    uTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2(1, 0) },
    uWindStrength: { value: 1 },
    uWindGust: { value: 0.4 },
  };
}

/**
 * Attaches unified wind-field vertex sway to a MeshStandardMaterial via onBeforeCompile.
 * The wind direction/strength/gust come from the shared world-wind uniforms so gusts
 * travel across the island coherently; per-instance phase scatters the motion so
 * neighbouring plants ripple organically instead of moving in lockstep.
 * Zero CPU per-vertex overhead.
 */
function attachWindSway(material, windUniforms, { amp = 0.14, freq = 1.6, heightScale = 1.0, instanceAmpAttribute = null } = {}) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniforms.uTime;
    shader.uniforms.uWindDir = windUniforms.uWindDir;
    shader.uniforms.uWindStrength = windUniforms.uWindStrength;
    shader.uniforms.uWindGust = windUniforms.uWindGust;
    shader.uniforms.uWindAmp = { value: amp };
    shader.uniforms.uWindFreq = { value: freq };
    shader.uniforms.uWindHeightScale = { value: heightScale };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uWindTime;
        uniform vec2 uWindDir;
        uniform float uWindStrength;
        uniform float uWindGust;
        uniform float uWindAmp;
        uniform float uWindFreq;
        uniform float uWindHeightScale;
        ${instanceAmpAttribute ? `attribute float ${instanceAmpAttribute};` : ''}
        `,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        float windMask = clamp(max(position.y, position.z * 0.45) * uWindHeightScale, 0.0, 1.5);
        ${instanceAmpAttribute ? `float instAmp = ${instanceAmpAttribute};` : 'float instAmp = 1.0;'}
        vec3 instOrigin = vec3(0.0);
        #ifdef USE_INSTANCING
          instOrigin = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #endif
        // Travelling gust wave: phase advances along the world wind direction so
        // gust fronts sweep across meadows as visible grass waves.
        float waveCoord = dot(instOrigin.xz, uWindDir) * 0.42 + position.x * 0.6 + position.z * 0.5;
        float travel = uWindTime * uWindFreq * (0.85 + uWindStrength * 0.9);
        float gustWave = sin(waveCoord - travel) * 0.62 + 0.38 * sin(waveCoord * 1.83 - travel * 2.13 + 1.1);
        float sway = uWindAmp * instAmp * uWindStrength * (0.58 + 0.6 * uWindGust) * (0.5 + 0.5 * gustWave);
        transformed.x += uWindDir.x * sway * windMask;
        transformed.z += uWindDir.y * sway * windMask;
        transformed.y -= abs(gustWave) * uWindAmp * instAmp * 0.13 * uWindStrength * windMask;
        // High-frequency leaf flutter, gated by gust energy.
        float flutter = sin(uWindTime * (6.5 + uWindStrength * 3.5) + waveCoord * 2.7)
          * uWindAmp * instAmp * 0.2 * uWindStrength * (0.35 + uWindGust) * windMask;
        transformed.x += flutter * 0.6;
        transformed.z -= flutter * 0.45;
        `,
      );
  };
  material.customProgramCacheKey = () => `tideisle-wind-${amp}-${freq}-${heightScale}-${instanceAmpAttribute || 'u'}`;
}

/**
 * Merges an array of BufferGeometries (position, normal, optional uv, optional color)
 * into a single static BufferGeometry for ultra-fast single-draw-call rendering.
 */
function mergeSimpleGeometries(geometries) {
  let totalVerts = 0;
  let totalIndices = 0;
  const hasColors = geometries.every((g) => Boolean(g.attributes.color));
  const hasUvs = geometries.every((g) => Boolean(g.attributes.uv));

  for (const g of geometries) {
    totalVerts += g.attributes.position.count;
    totalIndices += g.index ? g.index.count : g.attributes.position.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = hasUvs ? new Float32Array(totalVerts * 2) : null;
  const colors = hasColors ? new Float32Array(totalVerts * 3) : null;
  const indices = new Uint32Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;
  for (const g of geometries) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position;
    const norm = g.attributes.normal;
    const uv = g.attributes.uv;
    const col = g.attributes.color;

    positions.set(pos.array, vOffset * 3);
    normals.set(norm.array, vOffset * 3);
    if (uvs && uv) uvs.set(uv.array, vOffset * 2);
    if (colors && col) colors.set(col.array, vOffset * 3);

    if (g.index) {
      const idx = g.index.array;
      for (let i = 0; i < idx.length; i += 1) {
        indices[iOffset + i] = idx[i] + vOffset;
      }
      iOffset += idx.length;
    } else {
      for (let i = 0; i < pos.count; i += 1) {
        indices[iOffset + i] = vOffset + i;
      }
      iOffset += pos.count;
    }
    vOffset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (uvs) merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  return merged;
}

/**
 * Builds a richly sculpted pinnate coconut palm frond with arched central rachis and
 * 15 pairs of individual splayed, gently drooping leaflets + sunlit-to-deep vertex color grading.
 */
function createDetailedPalmFrondGeometry() {
  const positions = [];
  const colors = [];
  const indices = [];
  const tmpColor = new THREE.Color();

  const rachisSegs = 14;
  const frondLen = 3.85;

  const evalSpine = (t) => {
    const z = t * frondLen;
    // Graceful upward arch then lush weeping droop at tip
    const y = Math.sin(t * Math.PI * 0.72) * 0.76 - Math.pow(t, 2.2) * 1.18;
    return [0, y, z];
  };

  // 1. Slender tapered central rib (rachis)
  for (let i = 0; i <= rachisSegs; i += 1) {
    const t = i / rachisSegs;
    const [, y, z] = evalSpine(t);
    const w = lerp(0.055, 0.012, t);
    positions.push(-w, y + 0.015, z);
    positions.push(w, y + 0.015, z);
    tmpColor.setRGB(lerp(0.45, 0.34, t), lerp(0.56, 0.48, t), lerp(0.18, 0.14, t), THREE.SRGBColorSpace);
    colors.push(tmpColor.r, tmpColor.g, tmpColor.b, tmpColor.r, tmpColor.g, tmpColor.b);

    if (i < rachisSegs) {
      const r = i * 2;
      indices.push(r, r + 2, r + 1);
      indices.push(r + 1, r + 2, r + 3);
    }
  }

  // 2. 15 pairs of individually splayed, pointed, drooping pinnate leaflets along both sides
  const leafletPairs = 15;
  for (let i = 1; i <= leafletPairs; i += 1) {
    const t = lerp(0.1, 0.96, (i - 1) / (leafletPairs - 1));
    const [, sy, sz] = evalSpine(t);
    const envelope = Math.sin(Math.pow(t, 0.68) * Math.PI);
    const leafLen = lerp(0.28, 0.98, envelope);
    const leafHalfW = lerp(0.045, 0.095, envelope);
    const forwardSweep = lerp(0.22, 0.46, t);
    const droop = lerp(0.18, 0.42, envelope);

    for (const side of [-1, 1]) {
      const baseIdx = positions.length / 3;
      // 4 vertices per leaflet: base-back, base-front, mid-ridge, drooping pointed tip
      const midX = side * leafLen * 0.56;
      const midY = sy - droop * 0.28 + 0.03;
      const midZ = sz + forwardSweep * 0.42;

      const tipX = side * leafLen;
      const tipY = sy - droop;
      const tipZ = sz + forwardSweep;

      positions.push(
        0, sy, sz - leafHalfW * 0.7,
        0, sy, sz + leafHalfW * 0.7,
        midX, midY, midZ + leafHalfW * 0.65,
        midX, midY, midZ - leafHalfW * 0.65,
        tipX, tipY, tipZ,
      );

      // Warm yellow-green rachis base -> crisp emerald blade -> slightly darker drooping tip
      tmpColor.setRGB(0.32, 0.52, 0.17, THREE.SRGBColorSpace);
      const r0 = tmpColor.r; const g0 = tmpColor.g; const b0 = tmpColor.b;
      tmpColor.setRGB(0.24, 0.48, 0.16, THREE.SRGBColorSpace);
      const r1 = tmpColor.r; const g1 = tmpColor.g; const b1 = tmpColor.b;
      tmpColor.setRGB(0.16, 0.36, 0.12, THREE.SRGBColorSpace);
      const r2 = tmpColor.r; const g2 = tmpColor.g; const b2 = tmpColor.b;

      colors.push(
        r0, g0, b0,
        r0, g0, b0,
        r1, g1, b1,
        r1, g1, b1,
        r2, g2, b2,
      );

      if (side > 0) {
        indices.push(baseIdx, baseIdx + 1, baseIdx + 2);
        indices.push(baseIdx, baseIdx + 2, baseIdx + 3);
        indices.push(baseIdx + 3, baseIdx + 2, baseIdx + 4);
      } else {
        indices.push(baseIdx, baseIdx + 2, baseIdx + 1);
        indices.push(baseIdx, baseIdx + 3, baseIdx + 2);
        indices.push(baseIdx + 3, baseIdx + 4, baseIdx + 2);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a single gracefully curved, bark-ringed coconut palm trunk with UVs & root flare.
 */
function createCurvedPalmTrunkGeometry(height, bendX, bendZ) {
  const segs = 12;
  const radial = 9;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    // Smooth organic S-curve / coastal wind bend
    const arc = Math.pow(t, 1.55);
    const cx = bendX * arc;
    const cy = height * t;
    const cz = bendZ * arc;
    const rootFlare = t < 0.15 ? 1.0 + Math.pow((0.15 - t) / 0.15, 2) * 0.42 : 1.0;
    const ringBulge = 1.0 + Math.sin(t * Math.PI * 24) * 0.055;
    const radius = lerp(0.32, 0.135, Math.pow(t, 0.72)) * rootFlare * ringBulge;

    for (let j = 0; j <= radial; j += 1) {
      const a = (j / radial) * Math.PI * 2;
      positions.push(cx + Math.cos(a) * radius, cy, cz + Math.sin(a) * radius);
      uvs.push(j / radial, t * 4.5);
    }
  }

  const stride = radial + 1;
  for (let i = 0; i < segs; i += 1) {
    for (let j = 0; j < radial; j += 1) {
      const a = i * stride + j;
      const b = a + stride;
      indices.push(a, b, a + 1);
      indices.push(a + 1, b, b + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a multi-blade arched tropical grass clump (replaces spiky cones completely).
 */
function createGrassClumpGeometry() {
  const geos = [];
  const blades = 6;
  const rng = createRng(707);

  for (let b = 0; b < blades; b += 1) {
    const yaw = (b / blades) * Math.PI * 2 + (rng() - 0.5) * 0.55;
    const bladeH = lerp(0.55, 1.02, rng());
    const lean = lerp(0.24, 0.58, rng());
    const baseW = lerp(0.06, 0.095, rng());
    const segs = 4;

    const pos = [];
    const col = [];
    const idx = [];
    const cTmp = new THREE.Color();
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    for (let s = 0; s <= segs; s += 1) {
      const t = s / segs;
      const y = bladeH * t - t * t * lean * 0.35;
      const rOut = t * t * lean;
      const hw = baseW * (1.0 - t * 0.92);

      // Offset blade slightly from clump center
      const ox = cosY * (0.08 + rOut);
      const oz = sinY * (0.08 + rOut);
      const px = -sinY * hw;
      const pz = cosY * hw;

      pos.push(ox - px, y, oz - pz);
      pos.push(ox + px, y, oz + pz);

      cTmp.setRGB(lerp(0.32, 0.62, t), lerp(0.46, 0.74, t), lerp(0.18, 0.28, t), THREE.SRGBColorSpace);
      col.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);

      if (s < segs) {
        const row = s * 2;
        idx.push(row, row + 2, row + 1);
        idx.push(row + 1, row + 2, row + 3);
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    geos.push(g);
  }

  return mergeSimpleGeometries(geos);
}

/**
 * Builds a lush radial tropical fern rosette (7 arched tapered fern fronds).
 */
function createFernRosetteGeometry() {
  const geos = [];
  const fronds = 7;

  for (let f = 0; f < fronds; f += 1) {
    const yaw = (f / fronds) * Math.PI * 2 + (f % 2) * 0.18;
    const len = 1.05 + (f % 3) * 0.14;
    const archH = 0.42 + (f % 2) * 0.12;
    const segs = 6;
    const pos = [];
    const col = [];
    const idx = [];
    const cTmp = new THREE.Color();
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    for (let s = 0; s <= segs; s += 1) {
      const t = s / segs;
      const r = t * len;
      const y = Math.sin(t * Math.PI * 0.78) * archH - t * t * 0.18;
      const env = Math.sin(Math.pow(t, 0.65) * Math.PI);
      const notch = s > 0 && s < segs && s % 2 === 1 ? 0.74 : 1.0;
      const hw = 0.24 * env * notch;

      const cx = cosY * r;
      const cz = sinY * r;
      const sx = -sinY * hw;
      const sz = cosY * hw;

      pos.push(cx - sx, y - hw * 0.2, cz - sz);
      pos.push(cx, y + 0.03, cz);
      pos.push(cx + sx, y - hw * 0.2, cz + sz);

      cTmp.setRGB(lerp(0.18, 0.34, t), lerp(0.42, 0.62, t), lerp(0.16, 0.22, t), THREE.SRGBColorSpace);
      col.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);

      if (s < segs) {
        const row = s * 3;
        const next = (s + 1) * 3;
        idx.push(row, next, row + 1, row + 1, next, next + 1);
        idx.push(row + 1, next + 1, row + 2, row + 2, next + 1, next + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    geos.push(g);
  }
  return mergeSimpleGeometries(geos);
}

/**
 * Builds a dramatic tropical Banana / Giant Broadleaf plant clump (5 sweeping paddle leaves).
 */
function createBananaClumpGeometry() {
  const geos = [];
  const leaves = 5;

  for (let l = 0; l < leaves; l += 1) {
    const yaw = (l / leaves) * Math.PI * 2 + 0.25;
    const stemH = 0.72 + (l % 2) * 0.24;
    const len = 1.55 + (l % 3) * 0.16;
    const segs = 6;
    const pos = [];
    const col = [];
    const idx = [];
    const cTmp = new THREE.Color();
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    for (let s = 0; s <= segs; s += 1) {
      const t = s / segs;
      const r = 0.08 + t * len;
      const y = stemH + Math.sin(t * Math.PI * 0.76) * 0.85 - Math.pow(t, 2.2) * 0.68;
      const env = Math.sin(Math.pow(clamp((t - 0.08) / 0.92, 0, 1), 0.6) * Math.PI);
      const hw = 0.34 * env;

      const cx = cosY * r;
      const cz = sinY * r;
      const sx = -sinY * hw;
      const sz = cosY * hw;

      pos.push(cx - sx, y - hw * 0.22, cz - sz);
      pos.push(cx, y + 0.04, cz);
      pos.push(cx + sx, y - hw * 0.22, cz + sz);

      cTmp.setRGB(lerp(0.24, 0.44, t), lerp(0.54, 0.74, t), lerp(0.16, 0.22, t), THREE.SRGBColorSpace);
      col.push(cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b, cTmp.r, cTmp.g, cTmp.b);

      if (s < segs) {
        const row = s * 3;
        const next = (s + 1) * 3;
        idx.push(row, next, row + 1, row + 1, next, next + 1);
        idx.push(row + 1, next + 1, row + 2, row + 2, next + 1, next + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    geos.push(g);
  }
  return mergeSimpleGeometries(geos);
}

/**
 * Builds a multi-lobe sculpted organic leafy shrub geometry (eliminates single-blob bushes).
 */
function createOrganicShrubGeometry() {
  const lobes = [
    { x: 0, y: 0.45, z: 0, rx: 0.68, ry: 0.56, rz: 0.64 },
    { x: 0.44, y: 0.32, z: 0.24, rx: 0.48, ry: 0.42, rz: 0.46 },
    { x: -0.42, y: 0.34, z: 0.18, rx: 0.5, ry: 0.44, rz: 0.48 },
    { x: 0.06, y: 0.32, z: -0.44, rx: 0.52, ry: 0.42, rz: 0.46 },
    { x: -0.14, y: 0.72, z: -0.08, rx: 0.44, ry: 0.38, rz: 0.42 },
  ];
  const geos = [];
  const cTmp = new THREE.Color();

  for (let l = 0; l < lobes.length; l += 1) {
    const lb = lobes[l];
    const g = new THREE.IcosahedronGeometry(1.0, 1);
    const pos = g.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i += 1) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const n = 0.84 + 0.32 * (fbm2D(vx * 2.1 + l * 3.1, vz * 2.1 + vy * 1.4, 2) * 0.5 + 0.5);
      const fx = vx * lb.rx * n + lb.x;
      const fy = Math.max(0.02, vy * lb.ry * n + lb.y);
      const fz = vz * lb.rz * n + lb.z;
      pos.setXYZ(i, fx, fy, fz);

      // Sunlit upper canopy leaves brighter than shaded under-foliage (built-in micro AO!)
      const topShade = clamp(fy / 1.05, 0.28, 1.0);
      cTmp.setRGB(lerp(0.62, 1.06, topShade), lerp(0.68, 1.08, topShade), lerp(0.62, 0.96, topShade), THREE.SRGBColorSpace);
      cols[i * 3] = cTmp.r;
      cols[i * 3 + 1] = cTmp.g;
      cols[i * 3 + 2] = cTmp.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.computeVertexNormals();
    geos.push(g);
  }
  return mergeSimpleGeometries(geos);
}

/**
 * Builds sculpted organic seagull wing segment geometry (swept tapered airfoil feather blade).
 */
function createGullWingSegmentGeo(span, rootChord, tipChord, sweepBack, droopY) {
  const shape = new THREE.Shape();
  shape.moveTo(0, rootChord * 0.5);
  shape.quadraticCurveTo(span * 0.45, rootChord * 0.56 - sweepBack * 0.25, span, tipChord * 0.4 - sweepBack);
  shape.lineTo(span, -tipChord * 0.6 - sweepBack);
  shape.quadraticCurveTo(span * 0.5, -rootChord * 0.42 - sweepBack * 0.35, 0, -rootChord * 0.5);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.026,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 1,
    curveSegments: 6,
  });
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const t = clamp(vx / Math.max(span, 0.001), 0, 1);
    pos.setY(i, vy + droopY * t * t);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Orchestrates all upgraded Sprint 2 vegetation, tropical ecology, hanging vines,
 * grounded boulders, articulated seagulls, daytime butterflies/dragonflies & night fireflies.
 */
/**
 * Builds the shared crossed-quad card geometry for instanced foliage cards.
 * Base sits at y=0, 1×1 world units (instances scale it). UVs span the full
 * atlas; the per-instance `aCardCell` attribute remaps them in the vertex shader.
 * Normals point up (ground-like lighting) so cards shade softly like the terrain.
 */
function createFoliageCardGeometry() {
  const geo = new THREE.BufferGeometry();
  const quads = [
    // (x0, z0, x1, z1, normal) — two crossed quads
    [-0.5, 0, 0.5, 0, [0, 0, 1]],
    [0, -0.5, 0, 0.5, [1, 0, 0]],
  ];
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  let v = 0;
  for (const [x0, z0, x1, z1, n] of quads) {
    positions.push(
      x0, 0, z0,
      x1, 0, z1,
      x1, 1, z1,
      x0, 1, z0,
    );
    for (let i = 0; i < 4; i += 1) normals.push(n[0], n[1], n[2]);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    indices.push(v, v + 1, v + 2, v, v + 2, v + 3);
    v += 4;
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

export function createVegetationAndEcology(textures, disposables) {
  const group = new THREE.Group();
  group.name = 'IslandEcology';

  const windUniforms = createWindUniforms();
  const windState = createWindStateBuffer();
  windState.angle = 0;
  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();

  // ============================================================================
  // 1. REBUILT HERO COCONUT PALMS (MERGED TRUNKS + INSTANCED FRONDS/COCONUTS/SHEATHS)
  // ============================================================================
  const palmGroup = new THREE.Group();
  palmGroup.name = 'HeroPalmGrove';
  group.add(palmGroup);

  const trunkMat = new THREE.MeshStandardMaterial({
    color: '#9c7e62',
    map: textures?.palmBark?.map || null,
    normalMap: textures?.palmBark?.normalMap || null,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughness: 0.92,
  });
  const crownSheathMat = new THREE.MeshStandardMaterial({ color: '#4f5e32', roughness: 0.86 });
  const frondMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.66,
    side: THREE.DoubleSide,
  });
  attachWindSway(frondMat, windUniforms, { amp: 0.2, freq: 1.65, heightScale: 0.36 });

  const frondSunMat = new THREE.MeshStandardMaterial({
    color: '#d9ebb4',
    vertexColors: true,
    roughness: 0.64,
    side: THREE.DoubleSide,
  });
  attachWindSway(frondSunMat, windUniforms, { amp: 0.22, freq: 1.78, heightScale: 0.38 });

  const coconutRipeMat = new THREE.MeshStandardMaterial({ color: '#53351d', roughness: 0.82 });
  const coconutGreenMat = new THREE.MeshStandardMaterial({ color: '#4d7329', roughness: 0.72 });

  const frondGeo = createDetailedPalmFrondGeometry();
  const coconutGeo = new THREE.SphereGeometry(0.16, 7, 6);
  const sheathGeo = new THREE.CylinderGeometry(0.18, 0.16, 0.58, 8);
  disposables.push(trunkMat, crownSheathMat, frondMat, frondSunMat, coconutRipeMat, coconutGreenMat, frondGeo, coconutGeo, sheathGeo);

  const rngPalm = createRng(20269);
  const palmPlaced = [];
  const palmTrunkGeos = [];
  const sheathMatrices = [];
  const coconutRipeMatrices = [];
  const coconutGreenMatrices = [];
  const frondShadeMatrices = [];
  const frondSunMatrices = [];

  // Hand-curated scenic hero palms framing the cove, boathouse, village & ridges without blocking cameras
  const heroPalms = [
    [-19.2, 16.5],
    [-14.2, 12.6],
    [-9.6, 12.4],
    [1.8, 12.8],
    [5.8, 15.8],
    [12.2, 19.2],
    [16.8, 12.2],
    [-21.2, 8.8],
    [-14.8, 7.2],
    [6.4, 7.6],
    [12.4, 7.2],
    [22.2, 9.6],
  ];

  const palmCandidates = [...heroPalms];
  for (let i = 0; i < 260 && palmCandidates.length < 84; i += 1) {
    palmCandidates.push([lerp(-32, 25, rngPalm()), lerp(-24, 24, rngPalm())]);
  }

  for (const [x, z] of palmCandidates) {
    if (palmPlaced.length >= 34) break;
    if (isInsideClearZone(x, z, 0.4)) continue;

    const biome = getBiome(x, z);
    if (biome.height < 1.3 || biome.height > 12.4 || biome.slope > 0.27) continue;

    let tooClose = false;
    for (const p of palmPlaced) {
      if (Math.hypot(x - p[0], z - p[1]) < 3.6) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    palmPlaced.push([x, z]);

    const height = lerp(5.4, 9.6, rngPalm());
    const outAngle = Math.atan2(z, x) + (rngPalm() - 0.5) * 0.85;
    const leanMag = lerp(1.05, 2.55, rngPalm());
    const bendX = Math.cos(outAngle) * leanMag;
    const bendZ = Math.sin(outAngle) * leanMag;
    const baseY = biome.height - 0.28;

    const trunkGeo = createCurvedPalmTrunkGeometry(height, bendX, bendZ);
    trunkGeo.translate(x, baseY, z);
    palmTrunkGeos.push(trunkGeo);

    const crownX = x + bendX;
    const crownY = baseY + height;
    const crownZ = z + bendZ;

    // Sheath instance
    dummy.position.set(crownX, crownY - 0.14, crownZ);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    sheathMatrices.push(dummy.matrix.clone());

    // Clustered green & brown coconuts
    for (let c = 0; c < 4; c += 1) {
      const ca = (c / 4) * Math.PI * 2 + rngPalm() * 0.5;
      dummy.position.set(crownX + Math.cos(ca) * 0.24, crownY - 0.24 - (c % 2) * 0.08, crownZ + Math.sin(ca) * 0.24);
      dummy.rotation.set(0, ca, 0);
      dummy.scale.set(0.95, 1.12, 0.95);
      dummy.updateMatrix();
      if (c % 2 === 0) coconutRipeMatrices.push(dummy.matrix.clone());
      else coconutGreenMatrices.push(dummy.matrix.clone());
    }

    // 11–12 multi-tiered drooping pinnate fronds (all GPU-instanced + wind-swayed!)
    const frondCount = 11 + (palmPlaced.length % 2);
    const crownScale = lerp(0.84, 1.18, rngPalm());
    for (let f = 0; f < frondCount; f += 1) {
      const yaw = (f / frondCount) * Math.PI * 2 + (rngPalm() - 0.5) * 0.22;
      const tierIdx = f % 3;
      const pitch = tierIdx === 0 ? -0.24 : tierIdx === 1 ? 0.08 : 0.34;
      const s = crownScale * (tierIdx === 0 ? 0.86 : 1.04) * lerp(0.9, 1.1, rngPalm());

      dummy.position.set(crownX, crownY, crownZ);
      dummy.rotation.set(pitch + (rngPalm() - 0.5) * 0.12, yaw, (rngPalm() - 0.5) * 0.1);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      if (tierIdx === 0) frondSunMatrices.push(dummy.matrix.clone());
      else frondShadeMatrices.push(dummy.matrix.clone());
    }
  }

  if (palmTrunkGeos.length > 0) {
    const mergedTrunksGeo = mergeSimpleGeometries(palmTrunkGeos);
    const mergedTrunks = new THREE.Mesh(mergedTrunksGeo, trunkMat);
    mergedTrunks.castShadow = true;
    mergedTrunks.receiveShadow = true;
    palmGroup.add(mergedTrunks);
    disposables.push(mergedTrunksGeo);
  }

  const addMatrixBatch = (parent, geo, mat, matrices, castShadow = false, receiveShadow = false) => {
    if (matrices.length === 0) return null;
    const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
    inst.castShadow = castShadow;
    inst.receiveShadow = receiveShadow;
    for (let i = 0; i < matrices.length; i += 1) {
      inst.setMatrixAt(i, matrices[i]);
    }
    inst.instanceMatrix.needsUpdate = true;
    parent.add(inst);
    return inst;
  };

  addMatrixBatch(palmGroup, sheathGeo, crownSheathMat, sheathMatrices, false, false);
  addMatrixBatch(palmGroup, coconutGeo, coconutRipeMat, coconutRipeMatrices, false, false);
  addMatrixBatch(palmGroup, coconutGeo, coconutGreenMat, coconutGreenMatrices, false, false);
  addMatrixBatch(palmGroup, frondGeo, frondMat, frondShadeMatrices, true, false);
  addMatrixBatch(palmGroup, frondGeo, frondSunMat, frondSunMatrices, true, false);

  // ============================================================================
  // 2. TROPICAL BROADLEAF CANOPY TREES (MERGED TRUNKS + INSTANCED CANOPIES)
  // ============================================================================
  const broadleafGroup = new THREE.Group();
  broadleafGroup.name = 'TropicalBroadleafTrees';
  group.add(broadleafGroup);

  const barkBroadMat = new THREE.MeshStandardMaterial({
    color: '#5b4634',
    map: textures?.wood?.map || null,
    normalMap: textures?.wood?.normalMap || null,
    roughness: 0.92,
  });
  const canopyGeo = createOrganicShrubGeometry();
  const canopyMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.78,
  });
  attachWindSway(canopyMat, windUniforms, { amp: 0.08, freq: 1.35, heightScale: 0.5 });
  disposables.push(barkBroadMat, canopyGeo, canopyMat);

  const rngBroad = createRng(54021);
  const broadleafCoords = [
    [15.4, 8.8],
    [11.6, 8.6],
    [5.0, 9.2],
    [16.8, 17.6],
    [-12.2, 8.5],
    [-17.5, 6.2],
    [-22.2, 11.2],
    [-8.6, 6.8],
    [19.2, -1.6],
    [14.2, -2.5],
    [-16.4, 0.8],
    [3.8, 2.5],
    [-6.2, 1.2],
    [8.2, 2.8],
    [-24.2, 4.2],
    [22.8, 12.2],
  ];

  const broadTrunkGeos = [];
  const broadPlaced = [];
  const canopyClusters = [];
  const broadPalette = ['#2f692b', '#3c7830', '#4a8533', '#295b27', '#588c38'];

  for (const [bx, bz] of broadleafCoords) {
    if (isInsideClearZone(bx, bz, 0.2)) continue;
    const b = getBiome(bx, bz);
    if (b.height < 2.4 || b.height > 14.5 || b.slope > 0.34) continue;
    broadPlaced.push([bx, bz]);

    const treeH = lerp(2.8, 4.6, rngBroad());
    const leanX = (rngBroad() - 0.5) * 0.65;
    const leanZ = (rngBroad() - 0.5) * 0.65;

    const trunkGeo = createCurvedPalmTrunkGeometry(treeH, leanX, leanZ);
    trunkGeo.scale(1.18, 1.0, 1.18);
    trunkGeo.translate(bx, b.height - 0.25, bz);
    broadTrunkGeos.push(trunkGeo);

    // 4 overlapping sculpted foliage clusters forming an umbrella/banyan coastal canopy
    const crownX = bx + leanX;
    const crownY = b.height + treeH - 0.35;
    const crownZ = bz + leanZ;
    const baseS = lerp(1.35, 2.05, rngBroad());

    canopyClusters.push({ x: crownX, y: crownY + 0.35, z: crownZ, sx: baseS * 1.15, sy: baseS * 0.85, sz: baseS * 1.15 });
    for (let c = 0; c < 3; c += 1) {
      const ca = (c / 3) * Math.PI * 2 + rngBroad() * 0.6;
      const cr = baseS * 0.68;
      canopyClusters.push({
        x: crownX + Math.cos(ca) * cr,
        y: crownY + lerp(-0.15, 0.28, rngBroad()),
        z: crownZ + Math.sin(ca) * cr,
        sx: baseS * lerp(0.75, 0.98, rngBroad()),
        sy: baseS * lerp(0.62, 0.84, rngBroad()),
        sz: baseS * lerp(0.75, 0.98, rngBroad()),
      });
    }
  }

  if (broadTrunkGeos.length > 0) {
    const mergedBroadTrunksGeo = mergeSimpleGeometries(broadTrunkGeos);
    const mergedBroadTrunks = new THREE.Mesh(mergedBroadTrunksGeo, barkBroadMat);
    mergedBroadTrunks.castShadow = true;
    mergedBroadTrunks.receiveShadow = true;
    broadleafGroup.add(mergedBroadTrunks);
    disposables.push(mergedBroadTrunksGeo);
  }

  if (canopyClusters.length > 0) {
    const canopyInst = new THREE.InstancedMesh(canopyGeo, canopyMat, canopyClusters.length);
    canopyInst.castShadow = true;
    canopyInst.receiveShadow = true;
    canopyClusters.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, rngBroad() * Math.PI * 2, 0);
      dummy.scale.set(p.sx, p.sy, p.sz);
      dummy.updateMatrix();
      canopyInst.setMatrixAt(idx, dummy.matrix);
      colorTmp.set(broadPalette[Math.floor(rngBroad() * broadPalette.length)]);
      canopyInst.setColorAt(idx, colorTmp);
    });
    canopyInst.instanceMatrix.needsUpdate = true;
    if (canopyInst.instanceColor) canopyInst.instanceColor.needsUpdate = true;
    broadleafGroup.add(canopyInst);
  }

  // ============================================================================
  // 3. BANANA PLANTS, FERNS, FLOWERING SHRUBS, GRASS CLUMPS & REEDS (INSTANCED)
  // ============================================================================
  const rngVeg = createRng(99142);

  // ---- 3A. Banana / Giant Broadleaf Tropical Clumps ----
  const bananaGeo = createBananaClumpGeometry();
  const bananaMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.64,
    side: THREE.DoubleSide,
  });
  attachWindSway(bananaMat, windUniforms, { amp: 0.11, freq: 1.5, heightScale: 0.6 });
  disposables.push(bananaGeo, bananaMat);

  const bananaSpots = [
    // Curated village garden & creekside banana clumps
    [LANDMARKS.cottage.x - 3.6, LANDMARKS.cottage.z + 1.8],
    [LANDMARKS.cottage.x + 3.8, LANDMARKS.cottage.z - 1.6],
    [LANDMARKS.fisherHouse.x - 3.8, LANDMARKS.fisherHouse.z - 1.4],
    [LANDMARKS.fisherHouse.x + 4.1, LANDMARKS.fisherHouse.z - 0.8],
    [LANDMARKS.coveHouse.x + 3.6, LANDMARKS.coveHouse.z - 1.5],
    [LANDMARKS.coveHouse.x - 3.6, LANDMARKS.coveHouse.z - 1.8],
    [LANDMARKS.boathouse.x - 3.0, LANDMARKS.boathouse.z - 1.8],
    [-4.2, 6.2],
    [1.6, 6.5],
    [-6.8, 12.2],
  ];
  const bananaPlacements = [];
  for (const [x, z] of bananaSpots) {
    const h = getIslandHeight(x, z);
    if (h > 1.2) bananaPlacements.push({ x, y: h - 0.1, z, s: lerp(0.85, 1.22, rngVeg()) });
  }
  for (let i = 0; i < 240 && bananaPlacements.length < 44; i += 1) {
    const x = lerp(-26, 22, rngVeg());
    const z = lerp(-12, 20, rngVeg());
    if (isInsideClearZone(x, z, -0.35)) continue;
    const b = getBiome(x, z);
    if (b.height < 1.8 || b.height > 11.5 || b.slope > 0.28) continue;
    bananaPlacements.push({ x, y: b.height - 0.12, z, s: lerp(0.72, 1.18, rngVeg()) });
  }
  if (bananaPlacements.length > 0) {
    const bananaInst = new THREE.InstancedMesh(bananaGeo, bananaMat, bananaPlacements.length);
    bananaInst.castShadow = true;
    bananaInst.receiveShadow = true;
    bananaPlacements.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, rngVeg() * Math.PI * 2, 0);
      dummy.scale.setScalar(p.s);
      dummy.updateMatrix();
      bananaInst.setMatrixAt(idx, dummy.matrix);
      colorTmp.set(idx % 2 === 0 ? '#e8f5d2' : '#d6ecc2');
      bananaInst.setColorAt(idx, colorTmp);
    });
    bananaInst.instanceMatrix.needsUpdate = true;
    if (bananaInst.instanceColor) bananaInst.instanceColor.needsUpdate = true;
    group.add(bananaInst);
  }

  // ---- 3B. Lush Fern Rosettes (Waterfall Gorge, Plunge Pool, Creek & Slopes) ----
  const fernGeo = createFernRosetteGeometry();
  const fernMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  attachWindSway(fernMat, windUniforms, { amp: 0.08, freq: 1.9, heightScale: 0.8 });
  disposables.push(fernGeo, fernMat);

  const fernPlacements = [];
  // Prioritize lush ferns hugging the creek banks & plunge pool edge!
  for (let i = 0; i < 480 && fernPlacements.length < 92; i += 1) {
    const nearCreek = i < 180;
    const x = nearCreek ? lerp(-10, 4, rngVeg()) : lerp(-28, 25, rngVeg());
    const z = nearCreek ? lerp(1, 19, rngVeg()) : lerp(-18, 21, rngVeg());
    const ck = getCreekProximity(x, z);
    if (nearCreek && (ck.dist < ck.width * 0.75 || ck.dist > ck.width + 3.2)) continue;
    if (!nearCreek && isInsideClearZone(x, z, -0.5)) continue;
    const b = getBiome(x, z);
    if (b.height < 1.1 || b.height > 14.2 || b.slope > 0.34) continue;
    fernPlacements.push({ x, y: b.height - 0.06, z, s: lerp(0.65, 1.32, rngVeg()) });
  }
  if (fernPlacements.length > 0) {
    const fernInst = new THREE.InstancedMesh(fernGeo, fernMat, fernPlacements.length);
    fernInst.receiveShadow = true;
    const fernPalette = ['#d8ecc6', '#c5e2b5', '#e4f0ca', '#b8dbab'];
    fernPlacements.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set((rngVeg() - 0.5) * 0.18, rngVeg() * Math.PI * 2, (rngVeg() - 0.5) * 0.18);
      dummy.scale.setScalar(p.s);
      dummy.updateMatrix();
      fernInst.setMatrixAt(idx, dummy.matrix);
      colorTmp.set(fernPalette[idx % fernPalette.length]);
      fernInst.setColorAt(idx, colorTmp);
    });
    fernInst.instanceMatrix.needsUpdate = true;
    if (fernInst.instanceColor) fernInst.instanceColor.needsUpdate = true;
    group.add(fernInst);
  }

  // ---- 3C. Sculpted Multi-Lobe Tropical Shrubs & Hibiscus / Plumeria Blossom Accents ----
  const shrubPlacements = [];
  for (let i = 0; i < 420 && shrubPlacements.length < 110; i += 1) {
    const x = lerp(-32, 28, rngVeg());
    const z = lerp(-24, 21, rngVeg());
    if (isInsideClearZone(x, z, -0.35)) continue;
    const b = getBiome(x, z);
    if (b.height < 2.2 || b.height > 15.2 || b.slope > 0.31) continue;
    shrubPlacements.push({ x, y: b.height - 0.12, z, s: lerp(0.65, 1.38, rngVeg()) });
  }

  const blossomPlacements = [];
  if (shrubPlacements.length > 0) {
    const shrubInst = new THREE.InstancedMesh(canopyGeo, canopyMat, shrubPlacements.length);
    shrubInst.castShadow = true;
    shrubInst.receiveShadow = true;
    const shrubPalette = ['#2d6428', '#39732d', '#498233', '#255625', '#558736'];

    shrubPlacements.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, rngVeg() * Math.PI * 2, 0);
      dummy.scale.set(p.s * lerp(0.9, 1.2, rngVeg()), p.s * lerp(0.75, 1.05, rngVeg()), p.s * lerp(0.9, 1.2, rngVeg()));
      dummy.updateMatrix();
      shrubInst.setMatrixAt(idx, dummy.matrix);
      colorTmp.set(shrubPalette[Math.floor(rngVeg() * shrubPalette.length)]);
      shrubInst.setColorAt(idx, colorTmp);

      // Add restrained coral hibiscus / warm plumeria flower accents on ~33% of coastal/village shrubs
      if (idx % 3 === 0 && p.z > -4) {
        for (let fl = 0; fl < 3; fl += 1) {
          const fa = rngVeg() * Math.PI * 2;
          const fr = p.s * lerp(0.22, 0.54, rngVeg());
          blossomPlacements.push({
            x: p.x + Math.cos(fa) * fr,
            y: p.y + p.s * lerp(0.55, 0.88, rngVeg()),
            z: p.z + Math.sin(fa) * fr,
            s: lerp(0.11, 0.18, rngVeg()),
            tone: fl % 3,
          });
        }
      }
    });
    shrubInst.instanceMatrix.needsUpdate = true;
    if (shrubInst.instanceColor) shrubInst.instanceColor.needsUpdate = true;
    group.add(shrubInst);
  }

  // Blossom rendering moved to the FoliageDetailCards batch (section 3G):
  // atlas alpha-card flowers instead of icosahedron blobs, same single draw call.

  // ---- 3D. Wind-Swayed Multi-Blade Coastal Grass Clumps + Creek Reeds ----
  const grassGeo = createGrassClumpGeometry();
  const grassMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.76,
    side: THREE.DoubleSide,
  });
  attachWindSway(grassMat, windUniforms, { amp: 0.13, freq: 2.1, heightScale: 1.0 });
  disposables.push(grassGeo, grassMat);

  const grassPlacements = [];
  for (let i = 0; i < 640 && grassPlacements.length < 230; i += 1) {
    const x = lerp(-30, 27, rngVeg());
    const z = lerp(-20, 24, rngVeg());
    if (Math.hypot(x - LANDMARKS.campfire.x, z - LANDMARKS.campfire.z) < 3.0) continue;
    const b = getBiome(x, z);
    if (b.height < 1.35 || b.height > 12.2 || b.slope > 0.25) continue;
    grassPlacements.push({ x, y: b.height - 0.05, z, s: lerp(0.62, 1.25, rngVeg()) });
  }
  if (grassPlacements.length > 0) {
    const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, grassPlacements.length);
    grassInst.receiveShadow = true;
    const grassTints = ['#dce8b8', '#cce2ac', '#e6e8bc', '#bfd99e'];
    grassPlacements.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, rngVeg() * Math.PI * 2, 0);
      dummy.scale.set(p.s, p.s * lerp(0.85, 1.3, rngVeg()), p.s);
      dummy.updateMatrix();
      grassInst.setMatrixAt(idx, dummy.matrix);
      colorTmp.set(grassTints[idx % grassTints.length]);
      grassInst.setColorAt(idx, colorTmp);
    });
    grassInst.instanceMatrix.needsUpdate = true;
    if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
    group.add(grassInst);
  }

  // Creekside Reeds (taller slender blades hugging creek margins & plunge pool)
  const reedPlacements = [];
  for (let i = 0; i < CREEK_POINTS.length - 1; i += 1) {
    const a = CREEK_POINTS[i];
    const b = CREEK_POINTS[i + 1];
    for (let s = 0; s < 5; s += 1) {
      const t = (s + 0.3) / 5;
      const cx = lerp(a.x, b.x, t);
      const cz = lerp(a.z, b.z, t);
      const side = s % 2 === 0 ? 1 : -1;
      const w = lerp(a.width, b.width, t) * 0.92;
      const rx = cx + side * (w + lerp(0.15, 0.55, rngVeg()));
      const rz = cz + (rngVeg() - 0.5) * 0.8;
      if (Math.hypot(rx - LANDMARKS.creekBridge.x, rz - LANDMARKS.creekBridge.z) < 2.2) continue;
      const ry = getIslandHeight(rx, rz);
      if (ry > 0.1) reedPlacements.push({ x: rx, y: ry - 0.08, z: rz, s: lerp(1.15, 1.75, rngVeg()) });
    }
  }
  if (reedPlacements.length > 0) {
    const reedInst = new THREE.InstancedMesh(grassGeo, grassMat, reedPlacements.length);
    reedPlacements.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, rngVeg() * Math.PI * 2, 0);
      dummy.scale.set(p.s * 0.72, p.s * 1.45, p.s * 0.72);
      dummy.updateMatrix();
      reedInst.setMatrixAt(idx, dummy.matrix);
      colorTmp.set('#a7c786');
      reedInst.setColorAt(idx, colorTmp);
    });
    reedInst.instanceMatrix.needsUpdate = true;
    if (reedInst.instanceColor) reedInst.instanceColor.needsUpdate = true;
    group.add(reedInst);
  }

  // ---- 3G. Instanced Foliage Detail Cards (leaf-atlas alphaTest batch, 1 draw call) ----
  // Ecological density zoning: meadow grass patches (cluster-noise suitability),
  // dune/beach grass on the coastal sand band, broadleaf sprigs & fern fronds filling
  // out existing shrubs/ferns, atlas flower cards, coastal palm ground cover and
  // 5-10% dry straw tufts — all sharing ONE atlas material (alphaTest, opaque queue).
  const cardAtlas = textures?.leafCards || createLeafCardAtlasTexture(1024, 4);
  const cardGeo = createFoliageCardGeometry();
  const cardMat = new THREE.MeshStandardMaterial({
    map: cardAtlas,
    alphaTest: 0.45,
    side: THREE.DoubleSide,
    roughness: 0.68,
    metalness: 0.0,
  });
  attachWindSway(cardMat, windUniforms, { amp: 0.26, freq: 2.0, heightScale: 1.0, instanceAmpAttribute: 'aSwayAmp' });
  disposables.push(cardGeo, cardMat);
  if (!textures?.leafCards) disposables.push(cardAtlas);

  const cardPlacements = [];
  const pushCard = (x, y, z, s, cell, sway, tintHex) => {
    cardPlacements.push({ x, y, z, s, cell, sway, tintHex });
  };

  const cardRng = createRng(4477);
  let duneCardCount = 0;
  let meadowCardCount = 0;
  const tintOf = (hBase, sBase, lBase, hJitter, sJitter, lJitter) => {
    colorTmp.setHSL(
      hBase + (cardRng() - 0.5) * hJitter,
      clamp(sBase + (cardRng() - 0.5) * sJitter, 0.05, 0.85),
      clamp(lBase + (cardRng() - 0.5) * lJitter, 0.2, 0.85),
      THREE.SRGBColorSpace,
    );
    return `#${colorTmp.getHexString(THREE.SRGBColorSpace)}`;
  };

  // (a) Coastal dune & beach grass on the sand band (dense at the dune line, sparse near wet sand)
  for (let i = 0; i < 3000 && duneCardCount < 190; i += 1) {
    const x = lerp(-34, 30, cardRng());
    const z = lerp(-26, 26, cardRng());
    const zone = getSurfaceZone(x, z);
    if (zone.zone !== 'drySand' && zone.zone !== 'wetSand') continue;
    if (zone.height < 0.32 || zone.slope > 0.24) continue;
    if (zone.pathMask > 0.32) continue;
    const duneNoise = fbm2D(x * 0.21 + 3.7, z * 0.21 - 1.9, 3);
    if (cardRng() > clamp(0.62 + duneNoise * 1.1, 0.06, 0.95)) continue;
    const cell = zone.height < 0.85 && cardRng() < 0.3 ? LEAF_CARD_CELLS.GROUND_COVER : LEAF_CARD_CELLS.DUNE_GRASS;
    if (cell === LEAF_CARD_CELLS.DUNE_GRASS) duneCardCount += 1;
    pushCard(
      x, zone.height - 0.04, z,
      lerp(0.5, 1.05, cardRng()),
      cell,
      lerp(0.75, 1.1, cardRng()),
      tintOf(0.2, 0.26, 0.84, 0.03, 0.1, 0.08),
    );
  }

  // (b) Meadow grass cards on inland grass/moss zones, patchy via cluster noise
  for (let i = 0; i < 3200 && meadowCardCount < 520; i += 1) {
    const x = lerp(-32, 28, cardRng());
    const z = lerp(-24, 24, cardRng());
    const zone = getSurfaceZone(x, z);
    if (zone.zone !== 'grass' && zone.zone !== 'moss') continue;
    if (zone.height < 2.2 || zone.height > 14.6 || zone.slope > 0.3) continue;
    if (zone.pathMask > 0.38) continue;
    if (isInsideClearZone(x, z, -0.45)) continue;
    // Cluster suitability: dense drifts with bare patches, denser on lower mossy slopes
    const cluster = fbm2D(x * 0.15 + 7.3, z * 0.15 - 3.1, 3);
    const suitability = clamp(0.62 + cluster * 1.1 + (zone.zone === 'moss' ? 0.14 : 0), 0.06, 0.95);
    if (cardRng() > suitability) continue;
    // 5-10% dry straw tufts (枯黄抽穗) for seasonal variety
    const cell = cardRng() < 0.08 ? LEAF_CARD_CELLS.DRY_GRASS : LEAF_CARD_CELLS.MEADOW_GRASS;
    meadowCardCount += 1;
    pushCard(
      x, zone.height - 0.05, z,
      lerp(0.55, 1.2, cardRng()),
      cell,
      lerp(0.85, 1.2, cardRng()),
      tintOf(0.22, 0.24, 0.86, 0.04, 0.1, 0.08),
    );
  }

  // (c) Broadleaf sprig cards filling out existing shrub silhouettes (variety across species)
  for (const p of shrubPlacements) {
    if (cardRng() > 0.62) continue;
    const nCards = cardRng() < 0.4 ? 2 : 1;
    for (let c = 0; c < nCards; c += 1) {
      const a = cardRng() * Math.PI * 2;
      const r = p.s * lerp(0.1, 0.45, cardRng());
      pushCard(
        p.x + Math.cos(a) * r, p.y + p.s * lerp(0.12, 0.5, cardRng()), p.z + Math.sin(a) * r,
        p.s * lerp(0.85, 1.3, cardRng()),
        LEAF_CARD_CELLS.BROADLEAF_SPRIG,
        lerp(0.4, 0.6, cardRng()),
        tintOf(0.25, 0.26, 0.8, 0.03, 0.1, 0.07),
      );
    }
  }

  // (d) Fern frond cards hugging the existing fern rosettes (creek & gorge wet zones)
  for (const p of fernPlacements) {
    if (cardRng() > 0.5) continue;
    const a = cardRng() * Math.PI * 2;
    const r = p.s * lerp(0.15, 0.4, cardRng());
    pushCard(
      p.x + Math.cos(a) * r, p.y - 0.02, p.z + Math.sin(a) * r,
      p.s * lerp(0.7, 1.0, cardRng()),
      LEAF_CARD_CELLS.FERN_FROND,
      lerp(0.5, 0.75, cardRng()),
      tintOf(0.24, 0.28, 0.8, 0.03, 0.1, 0.07),
    );
  }

  // (e) Atlas flower cards replacing the old icosahedron blossoms (5-petal hibiscus/plumeria)
  for (const bp of blossomPlacements) {
    pushCard(
      bp.x, bp.y - bp.s * 0.4, bp.z,
      bp.s * lerp(2.4, 3.2, cardRng()),
      bp.tone === 1 ? LEAF_CARD_CELLS.PLUMERIA : LEAF_CARD_CELLS.HIBISCUS,
      lerp(0.3, 0.45, cardRng()),
      '#ffffff',
    );
  }

  // (f) Coastal ground-cover sprigs at palm trunk bases (ties the grove to the sand)
  for (const [px, pz] of palmPlaced) {
    if (cardRng() > 0.75) continue;
    const a = cardRng() * Math.PI * 2;
    const r = lerp(0.5, 1.3, cardRng());
    const gx = px + Math.cos(a) * r;
    const gz = pz + Math.sin(a) * r;
    const gh = getIslandHeight(gx, gz);
    if (gh < 0.4) continue;
    pushCard(
      gx, gh - 0.03, gz,
      lerp(0.55, 0.95, cardRng()),
      LEAF_CARD_CELLS.GROUND_COVER,
      lerp(0.7, 1.0, cardRng()),
      tintOf(0.22, 0.26, 0.82, 0.03, 0.1, 0.07),
    );
  }

  if (cardPlacements.length > 0) {
    const cardInst = new THREE.InstancedMesh(cardGeo, cardMat, cardPlacements.length);
    cardInst.name = 'FoliageDetailCards';
    cardInst.castShadow = false; // grass/fern/shrub/flower cards never cast (perf plan P0-07 ⑥)
    cardInst.receiveShadow = true;
    const cellAttr = new Float32Array(cardPlacements.length);
    const swayAttr = new Float32Array(cardPlacements.length);
    cardPlacements.forEach((p, idx) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(0, cardRng() * Math.PI * 2, 0);
      dummy.scale.set(p.s, p.s * lerp(0.9, 1.25, cardRng()), p.s);
      dummy.updateMatrix();
      cardInst.setMatrixAt(idx, dummy.matrix);
      colorTmp.set(p.tintHex);
      cardInst.setColorAt(idx, colorTmp);
      cellAttr[idx] = p.cell;
      swayAttr[idx] = p.sway;
    });
    cardInst.instanceMatrix.needsUpdate = true;
    if (cardInst.instanceColor) cardInst.instanceColor.needsUpdate = true;
    cardInst.geometry.setAttribute('aCardCell', new THREE.InstancedBufferAttribute(cellAttr, 1));
    cardInst.geometry.setAttribute('aSwayAmp', new THREE.InstancedBufferAttribute(swayAttr, 1));
    // Remap full-atlas card UVs into the 4x2 cell selected by aCardCell (vertex stage).
    const prevOnBeforeCompile = cardMat.onBeforeCompile;
    cardMat.onBeforeCompile = (shader, renderer) => {
      prevOnBeforeCompile(shader, renderer);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute float aCardCell;
          `,
        )
        .replace(
          '#include <uv_vertex>',
          /* glsl */ `
          #include <uv_vertex>
          #ifdef USE_MAP
            #ifdef USE_INSTANCING
              float cardCol = mod(aCardCell, 4.0);
              float cardRow = floor(aCardCell / 4.0);
              // flipY=false atlas: canvas rows map straight to v; flip v inside the
              // cell so card base (v=0) samples the canvas cell bottom (blade roots).
              vMapUv = (vec2(cardCol, cardRow) + vec2(vMapUv.x, 1.0 - vMapUv.y)) * vec2(0.25, 0.5);
            #endif
          #endif
          `,
        );
    };
    cardMat.customProgramCacheKey = () => 'tideisle-foliage-card-v1';
    group.add(cardInst);
  }

  // ---- 3E. Floating Water Lilies & Blossoms on the Plunge Pool Margin ----
  const lilyGeo = new THREE.CircleGeometry(0.32, 12, 0.25, Math.PI * 1.85);
  lilyGeo.rotateX(-Math.PI / 2);
  const lilyMat = new THREE.MeshStandardMaterial({ color: '#397c3b', roughness: 0.55, side: THREE.DoubleSide });
  const lotusMat = new THREE.MeshStandardMaterial({ color: '#f9e6df', roughness: 0.5 });
  const lotusGeo = new THREE.DodecahedronGeometry(0.1, 0);
  disposables.push(lilyGeo, lilyMat, lotusMat, lotusGeo);

  const lilySpecs = [
    [-2.85, 3.19, 4.65, true],
    [-2.45, 3.19, 5.15, false],
    [0.25, 3.19, 4.75, true],
    [0.55, 3.19, 4.18, false],
    [-2.62, 3.19, 3.45, false],
    [-0.2, 3.19, 5.25, true],
    [-2.8, 2.39, 7.6, false],
    [-3.4, 1.67, 10.6, true],
  ];
  // M2-4 batch: pads & blossoms collapse into 2 static InstancedMeshes (was 12 draw calls).
  const lilyPadInst = new THREE.InstancedMesh(lilyGeo, lilyMat, lilySpecs.length);
  lilyPadInst.name = 'WaterLilyPads';
  lilyPadInst.renderOrder = 2;
  const bloomSpecs = lilySpecs.filter((s) => s[3]);
  const lilyBloomInst = new THREE.InstancedMesh(lotusGeo, lotusMat, bloomSpecs.length);
  lilyBloomInst.name = 'WaterLilyBlooms';
  const lilyMat4 = new THREE.Matrix4();
  const lilyQ = new THREE.Quaternion();
  const lilyE = new THREE.Euler();
  const lilyP = new THREE.Vector3();
  const lilyS = new THREE.Vector3();
  let bloomIdx = 0;
  for (let i = 0; i < lilySpecs.length; i += 1) {
    const [lx, ly, lz, hasBloom] = lilySpecs[i];
    const s = lerp(0.75, 1.18, (i * 0.37) % 1);
    lilyE.set(0, i * 1.1, 0);
    lilyQ.setFromEuler(lilyE);
    lilyP.set(lx, ly, lz);
    lilyS.set(s, s, s);
    lilyMat4.compose(lilyP, lilyQ, lilyS);
    lilyPadInst.setMatrixAt(i, lilyMat4);
    if (hasBloom) {
      lilyE.set(0, i * 1.1, 0);
      lilyQ.setFromEuler(lilyE);
      lilyP.set(lx, ly + 0.06, lz);
      lilyS.set(1.0, 0.65, 1.0);
      lilyMat4.compose(lilyP, lilyQ, lilyS);
      lilyBloomInst.setMatrixAt(bloomIdx, lilyMat4);
      bloomIdx += 1;
    }
  }
  lilyPadInst.instanceMatrix.needsUpdate = true;
  lilyBloomInst.instanceMatrix.needsUpdate = true;
  group.add(lilyPadInst, lilyBloomInst);

  // ---- 3F. Hanging Coastal Vines on Sea Arch Crown & Waterfall Cliff Overhang ----
  const archInfo = getSeaArchInfo();
  const vineMat = new THREE.MeshStandardMaterial({ color: '#3a6c2d', roughness: 0.82 });
  attachWindSway(vineMat, windUniforms, { amp: 0.09, freq: 1.4, heightScale: 0.5 });
  const vineGeo = new THREE.CylinderGeometry(0.035, 0.015, 1.0, 5);
  vineGeo.translate(0, -0.5, 0);
  disposables.push(vineMat, vineGeo);

  const vineAnchors = [];
  // Drape vines across the vaulted Sea Arch underside & crown rim
  const cosArch = Math.cos(archInfo.yaw);
  const sinArch = Math.sin(archInfo.yaw);
  for (let i = -3; i <= 3; i += 1) {
    const off = i * 1.05;
    const vx = archInfo.center.x + cosArch * off + (rngVeg() - 0.5) * 0.5;
    const vz = archInfo.center.z + sinArch * off + (rngVeg() - 0.5) * 0.5;
    const vy = archInfo.crownHeight - Math.abs(i) * 0.35 + 0.3;
    vineAnchors.push({ x: vx, y: vy, z: vz, len: lerp(1.3, 2.5, rngVeg()) });
  }
  // Waterfall gorge upper rock ledges
  for (const [vx, vy, vz] of [[-3.1, 11.8, -1.6], [0.8, 11.5, -1.5], [-2.8, 9.6, -0.2], [0.9, 9.2, 0.0]]) {
    vineAnchors.push({ x: vx, y: vy, z: vz, len: lerp(1.6, 2.8, rngVeg()) });
  }
  const vineInst = new THREE.InstancedMesh(vineGeo, vineMat, vineAnchors.length);
  vineAnchors.forEach((v, idx) => {
    dummy.position.set(v.x, v.y, v.z);
    dummy.rotation.set((rngVeg() - 0.5) * 0.14, rngVeg() * Math.PI * 2, (rngVeg() - 0.5) * 0.14);
    dummy.scale.set(1.2, v.len, 1.2);
    dummy.updateMatrix();
    vineInst.setMatrixAt(idx, dummy.matrix);
  });
  vineInst.instanceMatrix.needsUpdate = true;
  group.add(vineInst);

  // ============================================================================
  // 4. DEEPLY GROUNDED STRATIFIED COASTAL BOULDERS (FOOTPRINT DROP VALIDATED)
  // ============================================================================
  const rockGeo = createStratifiedRockGeometry(1.0, 0.76, 307);
  const rockMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    map: textures?.rock?.map || null,
    normalMap: textures?.rock?.normalMap || null,
    normalScale: new THREE.Vector2(0.88, 0.88),
    roughnessMap: textures?.rock?.roughnessMap || null,
    aoMap: textures?.rock?.aoMap || null,
    aoMapIntensity: 0.72,
    roughness: 0.88,
    metalness: 0.03,
  });
  enhanceMaterial(rockMat, {
    detailNormalMap: textures?.detailNormal || null,
    detailScale: 2.3,
    detailStrength: 0.22,
    dirtStrength: 0.20,
    wetStrength: 0.75,
    wetLevel: 0.75,
    useVertexAO: true,
    aoStrength: 0.45,
  });

  // Every preset & scattered rock passes unified slope + perimeter drop checks (zero hovering!)
  const rockCandidates = [
    { x: 16.8, z: 19.6, s: 1.25 },
    { x: 11.2, z: 23.4, s: 1.15 },
    { x: -3.2, z: 8.6, s: 0.9 },
    { x: -6.4, z: 13.4, s: 0.85 },
    { x: -24.2, z: 21.8, s: 1.1 },
  ];
  for (let i = 0; i < 360 && rockCandidates.length < 180; i += 1) {
    rockCandidates.push({ x: lerp(-35, 34, rngVeg()), z: lerp(-28, 25, rngVeg()), s: lerp(0.58, 1.28, rngVeg()) });
  }

  const rockPlacements = [];
  for (const cand of rockCandidates) {
    if (rockPlacements.length >= 44) break;
    if (isInsideClearZone(cand.x, cand.z, 0.25)) continue;
    const b = getBiome(cand.x, cand.z);
    const nearCoast = b.height > -0.7 && b.height < 2.2 && b.slope < 0.20;
    const onGentleBank = b.height >= 2.2 && b.height < 9.2 && b.slope < 0.21;
    if (!nearCoast && !onGentleBank) continue;

    // Validate footprint elevation drop across all 4 perimeter edges so underside never exposes on slopes
    const elev = sampleFootprintElevation(cand.x, cand.z, cand.s * 0.85);
    if (elev.drop > 0.62) continue;
    rockPlacements.push({ ...cand, anchorY: elev.minY - cand.s * 0.24 });
  }

  if (rockPlacements.length > 0) {
    const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, rockPlacements.length);
    rockInst.castShadow = true;
    rockInst.receiveShadow = true;
    const rockPalette = ['#9a948a', '#aba294', '#868482', '#b4aa98', '#8d8c86'];

    rockPlacements.forEach((p, idx) => {
      dummy.position.set(p.x, p.anchorY, p.z);
      dummy.rotation.set(rngVeg() * 0.12, rngVeg() * Math.PI * 2, rngVeg() * 0.12);
      dummy.scale.set(p.s * lerp(0.95, 1.25, rngVeg()), p.s * lerp(0.68, 0.94, rngVeg()), p.s * lerp(0.95, 1.22, rngVeg()));
      dummy.updateMatrix();
      rockInst.setMatrixAt(idx, dummy.matrix);
      colorTmp.set(rockPalette[Math.floor(rngVeg() * rockPalette.length)]);
      rockInst.setColorAt(idx, colorTmp);
    });
    rockInst.instanceMatrix.needsUpdate = true;
    if (rockInst.instanceColor) rockInst.instanceColor.needsUpdate = true;
    group.add(rockInst);
  }
  disposables.push(rockGeo, rockMat);

  // Single-draw-call contact shadow decals grounding palm trunks, broadleaf trees, and large boulders
  const ecoDecals = [];
  for (const [px, pz] of palmPlaced) {
    ecoDecals.push({ x: px, z: pz, rx: 1.55, rz: 1.55, yOffset: 0.05 });
  }
  for (const [bx, bz] of broadPlaced) {
    ecoDecals.push({ x: bx, z: bz, rx: 2.35, rz: 2.35, yOffset: 0.055 });
  }
  for (const r of rockPlacements) {
    if (r.anchorY > 0.05 && r.s >= 0.72) {
      ecoDecals.push({ x: r.x, z: r.z, rx: r.s * 1.25, rz: r.s * 1.25, yOffset: 0.045 });
    }
  }
  const ecoContactShadows = createContactShadowDecals(ecoDecals, textures?.contactShadow, disposables, {
    opacity: 0.36,
    name: 'EcologyContactShadows',
  });
  if (ecoContactShadows) group.add(ecoContactShadows);

  // ============================================================================
  // 5. ARTICULATED SEAGULLS — INSTANCED FLOCK (M2-4: 3 draw calls, was 70)
  // Body+beak+tail merge into one vertex-tinted geometry; wings stay separate instances
  // so the flap articulation is preserved via per-instance matrices.
  // ============================================================================
  const gullGroup = new THREE.Group();
  gullGroup.name = 'SeagullFlock';
  group.add(gullGroup);

  const gullSkinMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.65, vertexColors: true });
  const mantleMat = new THREE.MeshStandardMaterial({ color: '#cfd7e0', roughness: 0.72 });
  const tipMat = new THREE.MeshStandardMaterial({ color: '#27303a', roughness: 0.78 });

  /** Fill a constant vertex-color attribute so parts can merge into one material batch. */
  function tintGullPart(geo, hex) {
    const c = new THREE.Color(hex);
    const count = geo.attributes.position.count;
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i += 1) {
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return geo;
  }

  const lathePts = [
    new THREE.Vector2(0.005, -0.46),
    new THREE.Vector2(0.055, -0.32),
    new THREE.Vector2(0.115, -0.1),
    new THREE.Vector2(0.132, 0.08),
    new THREE.Vector2(0.095, 0.24),
    new THREE.Vector2(0.072, 0.34),
    new THREE.Vector2(0.032, 0.43),
    new THREE.Vector2(0.004, 0.46),
  ];
  // ExtrudeGeometry (tail) is non-indexed while Lathe/Cone are indexed — mergeGeometries
  // requires a consistent layout, so all three parts are expanded to non-indexed first.
  const bodyGeo = tintGullPart(new THREE.LatheGeometry(lathePts, 10).toNonIndexed(), '#f8f9fb');
  bodyGeo.rotateX(Math.PI / 2);
  const beakGeo = tintGullPart(new THREE.ConeGeometry(0.026, 0.16, 6).toNonIndexed(), '#e8a832');
  beakGeo.rotateX(Math.PI / 2);
  beakGeo.translate(0, -0.01, 0.5);

  const tailShape = new THREE.Shape();
  tailShape.moveTo(0, 0);
  tailShape.lineTo(0.17, -0.26);
  tailShape.quadraticCurveTo(0, -0.22, -0.17, -0.26);
  tailShape.closePath();
  const tailGeo = tintGullPart(new THREE.ExtrudeGeometry(tailShape, { depth: 0.016, bevelEnabled: false }), '#f8f9fb');
  tailGeo.rotateX(-Math.PI / 2);
  tailGeo.translate(0, 0.01, -0.4);

  const mergedBodyGeo = mergeGeometries([bodyGeo, beakGeo, tailGeo], false);
  const innerWingGeo = createGullWingSegmentGeo(0.46, 0.25, 0.2, 0.06, 0.06);
  const outerWingGeo = createGullWingSegmentGeo(0.52, 0.19, 0.055, 0.22, -0.1);
  disposables.push(gullSkinMat, mantleMat, tipMat, bodyGeo, beakGeo, tailGeo, mergedBodyGeo, innerWingGeo, outerWingGeo);

  const rngGull = createRng(7177);
  const gulls = [];
  const orbitSpecs = [
    { cx: 22, cz: 4, rx: 19, rz: 16, alt: 25, speed: 0.22 },
    { cx: 26, cz: -4, rx: 24, rz: 19, alt: 29, speed: -0.19 },
    { cx: 14, cz: 22, rx: 22, rz: 16, alt: 19, speed: 0.24 },
    { cx: -14, cz: 32, rx: 20, rz: 14, alt: 18, speed: -0.21 },
    { cx: -28, cz: 14, rx: 18, rz: 16, alt: 22, speed: 0.2 },
    { cx: 6, cz: 28, rx: 26, rz: 14, alt: 22, speed: 0.18 },
    { cx: 34, cz: 12, rx: 18, rz: 18, alt: 27, speed: -0.23 },
    { cx: -6, cz: 22, rx: 30, rz: 16, alt: 29, speed: 0.16 },
    { cx: 18, cz: -14, rx: 22, rz: 16, alt: 31, speed: -0.17 },
    { cx: -20, cz: 26, rx: 16, rz: 12, alt: 17, speed: 0.25 },
  ];

  const gullBodyInst = new THREE.InstancedMesh(mergedBodyGeo, gullSkinMat, orbitSpecs.length);
  const gullInnerInst = new THREE.InstancedMesh(innerWingGeo, mantleMat, orbitSpecs.length * 2);
  const gullOuterInst = new THREE.InstancedMesh(outerWingGeo, tipMat, orbitSpecs.length * 2);
  gullBodyInst.name = 'GullBodies';
  gullInnerInst.name = 'GullInnerWings';
  gullOuterInst.name = 'GullOuterWings';
  gullBodyInst.frustumCulled = false;
  gullInnerInst.frustumCulled = false;
  gullOuterInst.frustumCulled = false;
  gullGroup.add(gullBodyInst, gullInnerInst, gullOuterInst);

  // Reusable per-frame matrix scratch (no allocations in the update loop)
  const gullBodyM = new THREE.Matrix4();
  const gullM = new THREE.Matrix4();
  const gullT = new THREE.Matrix4();
  const gullR = new THREE.Matrix4();
  const gullSx = new THREE.Matrix4();
  const gullE = new THREE.Euler();
  const gullQ = new THREE.Quaternion();
  const gullP = new THREE.Vector3();
  const gullS = new THREE.Vector3();
  const insBodyM = new THREE.Matrix4();
  const insM = new THREE.Matrix4();
  const insT = new THREE.Matrix4();
  const insRz = new THREE.Matrix4();
  const insSx = new THREE.Matrix4();
  const insE = new THREE.Euler();
  const insQ = new THREE.Quaternion();
  const insP = new THREE.Vector3();
  const insS = new THREE.Vector3(1, 1, 1);

  for (let i = 0; i < orbitSpecs.length; i += 1) {
    const spec = orbitSpecs[i];
    gulls.push({
      centerX: spec.cx,
      centerZ: spec.cz,
      radiusX: spec.rx,
      radiusZ: spec.rz,
      altitude: spec.alt,
      angularSpeed: spec.speed,
      phase: rngGull() * Math.PI * 2,
      flapSpeed: lerp(4.8, 6.8, rngGull()),
      bobAmp: lerp(0.6, 1.35, rngGull()),
      glideSpeed: (Math.PI * 2) / lerp(6.0, 10.0, rngGull()), // 6-10 s glide cycle
      scale: lerp(0.58, 0.84, rngGull()),
    });
  }

  // ============================================================================
  // 6. DAYTIME INSECTS — INSTANCED BATCH (M2-4: 5 draw calls, was 28)
  // ============================================================================
  const insectGroup = new THREE.Group();
  insectGroup.name = 'DaytimeInsects';
  group.add(insectGroup);

  const wingGeo = new THREE.CircleGeometry(0.11, 6);
  wingGeo.translate(0.09, 0, 0);
  const dfBodyGeo = new THREE.CylinderGeometry(0.015, 0.01, 0.34, 5);
  dfBodyGeo.rotateX(Math.PI / 2);
  const dfWingGeo = new THREE.PlaneGeometry(0.32, 0.065);
  dfWingGeo.rotateX(-Math.PI / 2);

  const bflyMats = [
    new THREE.MeshStandardMaterial({ color: '#f3c158', roughness: 0.5, side: THREE.DoubleSide }),
    new THREE.MeshStandardMaterial({ color: '#f5efe0', roughness: 0.5, side: THREE.DoubleSide }),
    new THREE.MeshStandardMaterial({ color: '#58b4d8', roughness: 0.45, side: THREE.DoubleSide }),
  ];
  const dfMat = new THREE.MeshStandardMaterial({ color: '#2ea88e', roughness: 0.35, metalness: 0.4 });
  const dfWingMat = new THREE.MeshStandardMaterial({
    color: '#d9f3f8',
    transparent: true,
    opacity: 0.65,
    side: THREE.DoubleSide,
  });
  disposables.push(wingGeo, dfBodyGeo, dfWingGeo, dfMat, dfWingMat, ...bflyMats);

  const butterflies = [];
  const bflyCenters = [
    [LANDMARKS.cottage.x - 1.5, LANDMARKS.cottage.z + 3.2],
    [LANDMARKS.fisherHouse.x - 1.2, LANDMARKS.fisherHouse.z + 2.8],
    [LANDMARKS.coveHouse.x - 1.5, LANDMARKS.coveHouse.z + 2.5],
    [LANDMARKS.coveHouse.x + 2.5, LANDMARKS.coveHouse.z + 1.2],
    [-4.8, 15.2],
    [1.2, 16.4],
    [-12.5, 16.5],
    [10.2, 13.8],
  ];
  const rngIns = createRng(6012);
  for (let i = 0; i < bflyCenters.length; i += 1) {
    const [cx, cz] = bflyCenters[i];
    const baseY = getIslandHeight(cx, cz) + lerp(1.1, 2.2, rngIns());
    butterflies.push({
      cx,
      baseY,
      cz,
      rx: lerp(1.0, 2.2, rngIns()),
      rz: lerp(1.0, 2.2, rngIns()),
      speed: lerp(0.55, 0.95, rngIns()),
      phase: rngIns() * Math.PI * 2,
      variant: i % bflyMats.length,
    });
  }

  const dragonflies = [];
  const dfCenters = [
    [-1.4, 3.85, 4.4],
    [-2.4, 3.05, 7.6],
    [-4.2, 2.35, 11.4],
    [-5.6, 1.75, 15.2],
  ];
  for (let i = 0; i < dfCenters.length; i += 1) {
    const [cx, cy, cz] = dfCenters[i];
    dragonflies.push({
      cx,
      cy,
      cz,
      rx: lerp(1.2, 2.0, rngIns()),
      rz: lerp(1.0, 1.8, rngIns()),
      speed: lerp(1.1, 1.65, rngIns()),
      phase: rngIns() * Math.PI * 2,
    });
  }

  // One InstancedMesh per butterfly wing colour (2 mirrored instances each) + shared
  // dragonfly body/wing batches — identical motion, fraction of the draw calls.
  const bflyVariantCount = [0, 0, 0];
  for (const b of butterflies) bflyVariantCount[b.variant] += 1;
  const bflyWingInsts = bflyMats.map((mat, v) => {
    const inst = new THREE.InstancedMesh(wingGeo, mat, bflyVariantCount[v] * 2);
    inst.name = `ButterflyWingsV${v}`;
    inst.frustumCulled = false;
    insectGroup.add(inst);
    return inst;
  });
  const dfBodyInst = new THREE.InstancedMesh(dfBodyGeo, dfMat, dfCenters.length);
  const dfWingInst = new THREE.InstancedMesh(dfWingGeo, dfWingMat, dfCenters.length * 2);
  dfBodyInst.name = 'DragonflyBodies';
  dfWingInst.name = 'DragonflyWings';
  dfBodyInst.frustumCulled = false;
  dfWingInst.frustumCulled = false;
  insectGroup.add(dfBodyInst, dfWingInst);

  // ============================================================================
  // 7. FIREFLIES — TRUE-NIGHT WET-BAND SWARM (M2-4 rewrite)
  // 30 compact 3-7px blinking motes restricted to creek/tide-pool/plunge-pool moisture
  // bands, gated by sun elevation (invisible at dusk & day — was a 72-orb dusk spectacle).
  // ============================================================================
  const rngFf = createRng(44991);
  const ffCount = FIREFLY_COUNT;
  const ffBase = new Float32Array(ffCount * 3);
  const ffPos = new Float32Array(ffCount * 3);
  const ffPhases = new Float32Array(ffCount);
  const ffPeriods = new Float32Array(ffCount);

  const ffWetZones = [
    { x: LANDMARKS.tidePool.x, z: LANDMARKS.tidePool.z, r: 6.5 },
    { x: LANDMARKS.tidePoolUpper.x, z: LANDMARKS.tidePoolUpper.z, r: 5.0 },
    { x: LANDMARKS.plungePool.x, z: LANDMARKS.plungePool.z, r: 5.5 },
    { x: LANDMARKS.waterfallTop.x, z: LANDMARKS.waterfallTop.z, r: 4.5 },
    { x: LANDMARKS.streamMouth.x, z: LANDMARKS.streamMouth.z, r: 6.0 },
  ];

  let ffPlaced = 0;
  for (let i = 0; i < 700 && ffPlaced < ffCount; i += 1) {
    const x = lerp(-26, 20, rngFf());
    const z = lerp(-8, 24, rngFf());
    const h = getIslandHeight(x, z);
    if (h < 0.8 || h > 11.0) continue;
    const creekWetness = getCreekProximity(x, z).wetness;
    let zoneWetness = 0;
    for (const wz of ffWetZones) {
      zoneWetness = Math.max(zoneWetness, 1 - Math.hypot(x - wz.x, z - wz.z) / wz.r);
    }
    const moisture = Math.max(creekWetness, zoneWetness);
    if (rngFf() > 0.18 + 0.82 * moisture) continue;
    ffBase[ffPlaced * 3] = x;
    ffBase[ffPlaced * 3 + 1] = h + lerp(0.5, 1.9, rngFf());
    ffBase[ffPlaced * 3 + 2] = z;
    ffPhases[ffPlaced] = rngFf() * Math.PI * 2;
    ffPeriods[ffPlaced] = lerp(1.8, 3.6, rngFf());
    ffPlaced += 1;
  }

  const ffGeo = new THREE.BufferGeometry();
  ffGeo.setAttribute('position', new THREE.BufferAttribute(ffPos, 3));
  ffGeo.setAttribute('aPhase', new THREE.BufferAttribute(ffPhases, 1));
  ffGeo.setAttribute('aPeriod', new THREE.BufferAttribute(ffPeriods, 1));
  ffGeo.setDrawRange(0, ffPlaced);

  const ffUniforms = { uTime: { value: 0 }, uIntensity: { value: 0 } };
  const ffMat = new THREE.ShaderMaterial({
    uniforms: ffUniforms,
    vertexShader: /* glsl */ `
      attribute float aPhase;
      attribute float aPeriod;
      uniform float uTime;
      uniform float uIntensity;
      varying float vPulse;
      void main() {
        // True firefly blinking: cubic sine pulses with per-fly 1.8-3.6s periods.
        float blink = pow(0.5 + 0.5 * sin(uTime * 6.2832 / max(aPeriod, 0.5) + aPhase * 3.0), 3.0);
        vPulse = blink * uIntensity;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp((3.5 + 4.0 * blink) * (26.0 / max(-mvPos.z, 1.0)), 2.5, 7.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vPulse;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5 || vPulse < 0.01) discard;
        float glow = exp(-d * d * 18.0);
        vec3 col = mix(vec3(0.65, 1.0, 0.35), vec3(1.0, 0.94, 0.52), glow);
        gl_FragColor = vec4(col, glow * vPulse * 0.55);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const fireflies = new THREE.Points(ffGeo, ffMat);
  fireflies.name = 'Fireflies';
  fireflies.renderOrder = 3;
  group.add(fireflies);
  disposables.push(ffGeo, ffMat);

  // ---- M2-4: vegetation night desaturation registry ----
  // Green-dominant standard materials drift ~25% toward grey-green at night (P0-10 ①).
  const nightDesatTargets = [];
  {
    const seenMats = new Set();
    group.traverse((obj) => {
      const m = obj.material;
      if (!m || !m.isMeshStandardMaterial || seenMats.has(m.uuid)) return;
      seenMats.add(m.uuid);
      const c = m.color;
      if (c.g > c.r * 1.02 && c.g > c.b) {
        const hsl = { h: 0, s: 0, l: 0 };
        c.getHSL(hsl, THREE.SRGBColorSpace);
        const desat = new THREE.Color().setHSL(hsl.h, hsl.s * 0.72, Math.min(1, hsl.l * 0.94), THREE.SRGBColorSpace);
        nightDesatTargets.push({ mat: m, base: c.clone(), desat });
      }
    });
  }

  // ---- Per-Frame Update ----
  function update(elapsedTime, celestial) {
    // Unified world wind field -> 4 uniform writes per frame (see src/data/wind.js).
    getWindState(elapsedTime, celestial.dayFactor, windState);
    windUniforms.uTime.value = elapsedTime;
    windUniforms.uWindDir.value.set(windState.dirX, windState.dirZ);
    windUniforms.uWindStrength.value = windState.strength;
    windUniforms.uWindGust.value = windState.gust;

    // 1. Instanced seagull flock — body + 4 wing instances per bird (3 draw calls total)
    const speedScale = lerp(0.62, 1.0, celestial.dayFactor);
    for (let i = 0; i < gulls.length; i += 1) {
      const g = gulls[i];
      const t = elapsedTime * g.angularSpeed * speedScale + g.phase;
      const x = g.centerX + Math.cos(t) * g.radiusX;
      const z = g.centerZ + Math.sin(t) * g.radiusZ;
      // 2nd-order harmonic on top of the base bob: slow altitude swell + wing-beat bob.
      const y =
        g.altitude +
        Math.sin(t * 2.0 + g.phase) * g.bobAmp +
        Math.sin(t * 0.37 + g.phase * 1.7) * g.bobAmp * 0.75;

      const vx = -Math.sin(t) * g.radiusX * g.angularSpeed;
      const vz = Math.cos(t) * g.radiusZ * g.angularSpeed;

      const glideCycle = Math.sin(elapsedTime * g.glideSpeed + g.phase * 2.1);
      const flapBlend = clamp((glideCycle + 0.2) * 1.4, 0, 1);
      const beatPhase = elapsedTime * g.flapSpeed + g.phase;
      const innerAngle = lerp(0.24, Math.sin(beatPhase) * 0.42 + Math.sin(beatPhase * 2.0) * 0.06 + 0.14, flapBlend);
      const outerAngle = lerp(-0.36, Math.sin(beatPhase - 0.6) * 0.48 - 0.24, flapBlend);

      // Bank into the turn (turn-rate proportional) with a slow roll wobble.
      const bank = clamp(-g.angularSpeed * speedScale * 2.6 + Math.sin(elapsedTime * 0.6 + g.phase) * 0.12, -0.55, 0.55);
      gullE.set(0, Math.atan2(vx, vz), bank);
      gullQ.setFromEuler(gullE);
      gullP.set(x, y, z);
      gullS.set(g.scale, g.scale, g.scale);
      gullBodyM.compose(gullP, gullQ, gullS);
      gullBodyInst.setMatrixAt(i, gullBodyM);

      gullM.copy(gullBodyM)
        .multiply(gullT.makeTranslation(0.06, 0.04, 0.06))
        .multiply(gullR.makeRotationZ(innerAngle));
      gullInnerInst.setMatrixAt(i * 2, gullM);
      gullM.multiply(gullT.makeTranslation(0.45, 0.06, -0.06)).multiply(gullR.makeRotationZ(outerAngle));
      gullOuterInst.setMatrixAt(i * 2, gullM);

      gullM.copy(gullBodyM)
        .multiply(gullT.makeTranslation(-0.06, 0.04, 0.06))
        .multiply(gullR.makeRotationZ(-innerAngle))
        .multiply(gullSx.makeScale(-1, 1, 1));
      gullInnerInst.setMatrixAt(i * 2 + 1, gullM);
      gullM.multiply(gullT.makeTranslation(0.45, 0.06, -0.06)).multiply(gullR.makeRotationZ(outerAngle));
      gullOuterInst.setMatrixAt(i * 2 + 1, gullM);
    }
    gullBodyInst.instanceMatrix.needsUpdate = true;
    gullInnerInst.instanceMatrix.needsUpdate = true;
    gullOuterInst.instanceMatrix.needsUpdate = true;

    // 3. Daytime insects (visible in daylight & golden hour, hidden at night) — instanced
    const showInsects = celestial.dayFactor > 0.18 || celestial.sunsetFactor > 0.25;
    insectGroup.visible = showInsects;
    if (showInsects) {
      const wingCursor = [0, 0, 0];
      for (let i = 0; i < butterflies.length; i += 1) {
        const b = butterflies[i];
        const t = elapsedTime * b.speed + b.phase;
        const x = b.cx + Math.sin(t) * b.rx;
        const z = b.cz + Math.cos(t * 0.82) * b.rz;
        const y = b.baseY + Math.sin(t * 2.7) * 0.35;
        insE.set(0, Math.atan2(Math.cos(t) * b.rx, -Math.sin(t * 0.82) * b.rz * 0.82), 0);
        insQ.setFromEuler(insE);
        insP.set(x, y, z);
        insS.set(1, 1, 1);
        insBodyM.compose(insP, insQ, insS);
        const flap = Math.sin(elapsedTime * 15.0 + b.phase) * 0.78;
        const inst = bflyWingInsts[b.variant];
        const k = wingCursor[b.variant] * 2;
        wingCursor[b.variant] += 1;
        insM.copy(insBodyM).multiply(insT.makeRotationY(flap));
        inst.setMatrixAt(k, insM);
        insM.copy(insBodyM).multiply(insT.makeRotationY(-flap)).multiply(insSx.makeScale(-1, 1, 1));
        inst.setMatrixAt(k + 1, insM);
      }
      for (const inst of bflyWingInsts) inst.instanceMatrix.needsUpdate = true;

      for (let i = 0; i < dragonflies.length; i += 1) {
        const d = dragonflies[i];
        const t = elapsedTime * d.speed + d.phase;
        const x = d.cx + Math.cos(t) * d.rx;
        const z = d.cz + Math.sin(t * 1.35) * d.rz;
        const y = d.cy + Math.sin(t * 2.1) * 0.22;
        insE.set(0, Math.atan2(-Math.sin(t) * d.rx, Math.cos(t * 1.35) * d.rz * 1.35), 0);
        insQ.setFromEuler(insE);
        insP.set(x, y, z);
        insS.set(1, 1, 1);
        insBodyM.compose(insP, insQ, insS);
        dfBodyInst.setMatrixAt(i, insBodyM);
        const buzz = Math.sin(elapsedTime * 36.0 + d.phase) * 0.26;
        insM.copy(insBodyM).multiply(insT.makeTranslation(0, 0, 0.04)).multiply(insRz.makeRotationZ(buzz));
        dfWingInst.setMatrixAt(i * 2, insM);
        insM.copy(insBodyM).multiply(insT.makeTranslation(0, 0, -0.04)).multiply(insRz.makeRotationZ(-buzz));
        dfWingInst.setMatrixAt(i * 2 + 1, insM);
      }
      dfBodyInst.instanceMatrix.needsUpdate = true;
      dfWingInst.instanceMatrix.needsUpdate = true;
    }

    // 4. True-night fireflies — hard sun-elevation gate (dusk sky stays firefly-free)
    const ffInt = computeFireflyIntensity(celestial.sunElevation);
    ffUniforms.uTime.value = elapsedTime;
    ffUniforms.uIntensity.value = ffInt;
    fireflies.visible = ffInt > 0.02;
    if (fireflies.visible) {
      const attr = ffGeo.attributes.position;
      for (let i = 0; i < ffPlaced; i += 1) {
        const bx = ffBase[i * 3];
        const by = ffBase[i * 3 + 1];
        const bz = ffBase[i * 3 + 2];
        const ph = ffPhases[i];
        attr.setXYZ(
          i,
          bx + Math.sin(elapsedTime * 0.55 + ph) * 0.8,
          by + Math.sin(elapsedTime * 0.9 + ph * 1.7) * 0.35,
          bz + Math.cos(elapsedTime * 0.48 + ph * 1.3) * 0.8,
        );
      }
      attr.needsUpdate = true;
    }

    // 5. Night vegetation desaturation — greens drift ~25% toward grey-green at full night
    const desatAmt = celestial.nightFactor * 0.25;
    for (let i = 0; i < nightDesatTargets.length; i += 1) {
      const entry = nightDesatTargets[i];
      entry.mat.color.copy(entry.base).lerp(entry.desat, desatAmt);
    }
  }

  return { group, update, windUniforms, windState, nightDesatTargets, fireflyCount: ffPlaced };
}
