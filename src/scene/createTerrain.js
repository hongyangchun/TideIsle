import * as THREE from 'three';
import {
  ISLAND_WORLD_SPAN,
  clamp,
  fbm2D,
  getIslandHeight,
  lerp,
  smoothstep,
} from '../data/islandMath.js';

/**
 * Generates a lightweight procedural tileable grain/bump CanvasTexture for terrain micro-detail.
 */
function createTerrainDetailTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      // Seamless-friendly trigonometric + hash grain
      const nx = (x / size) * Math.PI * 2;
      const ny = (y / size) * Math.PI * 2;
      const v =
        0.5 +
        0.18 * Math.sin(nx * 4 + Math.cos(ny * 3)) +
        0.14 * Math.cos(ny * 5 - Math.sin(nx * 4)) +
        0.1 * Math.sin((nx + ny) * 9) +
        0.08 * Math.sin(nx * 17) * Math.cos(ny * 19);
      const byte = Math.round(clamp(v, 0, 1) * 255);
      const i = (y * size + x) * 4;
      d[i] = byte;
      d[i + 1] = byte;
      d[i + 2] = byte;
      d[i + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(22, 22);
  return tex;
}

function mixRGB(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

/**
 * Creates the sculpted, multi-biome procedural island terrain mesh.
 */
export function createTerrain() {
  const segments = 216;
  const geo = new THREE.PlaneGeometry(ISLAND_WORLD_SPAN, ISLAND_WORLD_SPAN, segments, segments);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const vertexCount = pos.count;

  for (let i = 0; i < vertexCount; i += 1) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = getIslandHeight(x, z);
    pos.setY(i, y);
  }

  geo.computeVertexNormals();
  const norm = geo.attributes.normal;
  const colors = new Float32Array(vertexCount * 3);

  // Rich naturalistic biome colors (sRGB converted to linear by THREE.Color)
  const colDeepFloor = [0.06, 0.16, 0.22];
  const colShallowSand = [0.58, 0.62, 0.5];
  const colWetSand = [0.54, 0.45, 0.34];
  const colDrySand = [0.87, 0.77, 0.59];
  const colCoastalGrass = [0.33, 0.49, 0.22];
  const colLushJungle = [0.16, 0.34, 0.14];
  const colWarmRock = [0.36, 0.34, 0.31];
  const colDarkCliff = [0.22, 0.22, 0.24];
  const colPeakStone = [0.49, 0.47, 0.43];

  const tmpColor = new THREE.Color();

  for (let i = 0; i < vertexCount; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = norm.getY(i);
    const slope = 1 - clamp(ny, 0, 1);

    const nMacro = fbm2D(x * 0.08 + 5.2, z * 0.08 - 3.7, 3) * 0.5 + 0.5;
    const nDetail = fbm2D(x * 0.24 - 1.9, z * 0.24 + 6.4, 2) * 0.5 + 0.5;
    const strata = Math.sin(y * 1.45 + nMacro * 3.0) * 0.5 + 0.5;

    let rgb;
    if (y < -0.35) {
      const tDepth = smoothstep(-7.5, -0.35, y);
      rgb = mixRGB(colDeepFloor, colShallowSand, tDepth);
    } else if (y < 0.75) {
      const tWet = smoothstep(-0.35, 0.75, y);
      rgb = mixRGB(colWetSand, colDrySand, tWet * 0.75);
    } else {
      // Base transition: dry sand -> coastal grass -> jungle -> alpine peak
      const sandToGrass = smoothstep(1.9, 3.8 + (nMacro - 0.5) * 1.4, y);
      const grassBase = mixRGB(colCoastalGrass, colLushJungle, clamp(nMacro * 0.85 + smoothstep(4, 13, y) * 0.35, 0, 1));
      rgb = mixRGB(colDrySand, grassBase, sandToGrass);

      // High-altitude alpine stone transition
      const peakMix = smoothstep(15.5, 24.5, y + (nMacro - 0.5) * 3.0);
      rgb = mixRGB(rgb, colPeakStone, peakMix * 0.78);
    }

    // Stratified cliff rock blending on steep slopes (above waterline)
    const rockSlopeMask = smoothstep(0.18, 0.38, slope) * smoothstep(-1.2, 1.5, y);
    const rockShade = mixRGB(colDarkCliff, colWarmRock, strata * 0.65 + nDetail * 0.35);
    rgb = mixRGB(rgb, rockShade, rockSlopeMask);

    // Subtle organic micro brightness variation so surfaces never look flat
    const grain = 0.92 + nDetail * 0.16;
    tmpColor.setRGB(
      clamp(rgb[0] * grain, 0, 1),
      clamp(rgb[1] * grain, 0, 1),
      clamp(rgb[2] * grain, 0, 1),
      THREE.SRGBColorSpace,
    );

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const detailTex = createTerrainDetailTexture();
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.03,
    bumpMap: detailTex,
    bumpScale: 0.18,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'IslandTerrain';
  mesh.receiveShadow = true;
  mesh.castShadow = true;

  return { mesh, dispose: () => { geo.dispose(); mat.dispose(); detailTex.dispose(); } };
}
