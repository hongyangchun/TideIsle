import * as THREE from 'three';
import {
  CREEK_POINTS,
  LANDMARKS,
  TIDE_POOLS,
  clamp,
  createRng,
  fbm2D,
  getIslandHeight,
  getSeaArchInfo,
  lerp,
  smoothstep,
} from '../data/islandMath.js';
import { createContactShadowDecals, enhanceMaterial, ensureUv1 } from './textureForge.js';
import { TIDE_CONFIG, getTidePoolState } from '../data/tide.js';
import { WATERFALL_SPEC, WATERFALL_SPRAY_ORIGIN_Y, getWaterfallProfile } from '../data/waterfall.js';

/**
 * Generates a chiseled stratified coastal basalt / sandstone crag geometry with horizontal
 * sedimentary ledges, angular fractured faces, baked vertex AO (aAO), and uv1 for aoMap.
 */
export function createStratifiedRockGeometry(radius = 1.2, heightScale = 0.72, seed = 101) {
  const geo = new THREE.IcosahedronGeometry(radius, 2);
  const pos = geo.attributes.position;
  const aoArr = new Float32Array(pos.count);
  const s1 = seed * 0.137;
  const s2 = seed * 0.293;

  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);

    const nMacro = fbm2D(vx * 1.05 + s1, vz * 1.05 + vy * 0.65 + s2, 3);
    // Non-uniform tilted sedimentary strata ledges & gentle basal flare
    const strataStep = Math.sin(vy * 3.9 + vx * 0.45 + nMacro * 2.2) * 0.08;
    const baseFlare = vy < 0 ? 1.12 : lerp(1.06, 0.84, clamp(vy / radius, 0, 1));
    const az = Math.atan2(vz, vx);
    const facet = Math.cos(az * 4.0 + s1) * 0.07 + Math.sin(az * 3.0 - s2) * 0.05;

    const radialScale = (0.88 + nMacro * 0.22 + strataStep + facet) * baseFlare;
    // Natural weathered coastal crag crown (subtle top taper without flat pancake disc look)
    const topShape = vy > 0 ? Math.pow(vy / radius, 0.9) * radius * 0.96 : vy;
    const ny = topShape * heightScale * (0.94 + nMacro * 0.14);

    pos.setXYZ(i, vx * radialScale, ny, vz * radialScale);

    // Multi-scale baked rock vertex AO: crevices + underside occlusion
    const vertFrac = clamp((vy / Math.max(radius, 0.01)) * 0.5 + 0.5, 0, 1);
    const recess = clamp((0.88 - radialScale) * 1.6, 0, 0.35);
    aoArr[i] = clamp(lerp(0.46, 1.0, Math.pow(vertFrac, 0.72)) - recess, 0.32, 1.0);
  }

  geo.setAttribute('aAO', new THREE.BufferAttribute(aoArr, 1));
  ensureUv1(geo);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Samples terrain elevation across a rock footprint (center + 4 cardinal edges)
 * so rocks seated on slopes sink deep enough to never hover on the downhill side.
 */
export function sampleFootprintElevation(x, z, radius) {
  const centerY = getIslandHeight(x, z);
  const hE = getIslandHeight(x + radius, z);
  const hW = getIslandHeight(x - radius, z);
  const hN = getIslandHeight(x, z - radius);
  const hS = getIslandHeight(x, z + radius);
  const minY = Math.min(centerY, hE, hW, hN, hS);
  const maxY = Math.max(centerY, hE, hW, hN, hS);
  return { centerY, minY, maxY, drop: centerY - minY };
}

/**
 * Builds the iconic Natural Stratified Sea Arch off the southeastern headland.
 * Anchored deeply below sea level on both piers with a clear vaulted wave tunnel,
 * horizontal rock strata, dark wet waterline base, and lush mossy crown cap.
 */
function createSeaArch(textures, disposables) {
  const info = getSeaArchInfo();
  const group = new THREE.Group();
  group.name = 'NaturalSeaArch';
  group.position.set(info.center.x, 0, info.center.z);
  group.rotation.y = -info.yaw;

  const span = info.halfSpan; // 5.4
  const crownY = info.crownHeight; // 8.1
  const curveSegs = 40;
  const radialSegs = 16;

  // Catmull-Rom arch spine rising from deep seabed (-5.5) through crown (8.1) back to (-5.5)
  const spinePts = [
    new THREE.Vector3(-span * 1.14, -5.8, 0.25),
    new THREE.Vector3(-span * 1.02, -0.4, 0.1),
    new THREE.Vector3(-span * 0.84, 4.4, -0.15),
    new THREE.Vector3(-span * 0.42, crownY - 0.6, -0.22),
    new THREE.Vector3(0.0, crownY, -0.12),
    new THREE.Vector3(span * 0.44, crownY - 0.85, 0.08),
    new THREE.Vector3(span * 0.86, 4.1, 0.18),
    new THREE.Vector3(span * 1.04, -0.5, 0.06),
    new THREE.Vector3(span * 1.16, -5.8, -0.18),
  ];
  const curve = new THREE.CatmullRomCurve3(spinePts);

  const positions = [];
  const uvs = [];
  const colors = [];
  const indices = [];

  const upRef = new THREE.Vector3(0, 0, 1);
  const tmpColor = new THREE.Color();

  for (let i = 0; i <= curveSegs; i += 1) {
    const t = i / curveSegs;
    const center = curve.getPoint(t);
    const tangent = curve.getTangent(t).normalize();
    const binormal = new THREE.Vector3().crossVectors(tangent, upRef).normalize();
    const normal = new THREE.Vector3().crossVectors(binormal, tangent).normalize();

    // Thick flared buttress piers at ends, sculpted tapering bridge vault at crown
    const archMiddle = Math.sin(t * Math.PI);
    const radiusW = lerp(3.05, 1.85, Math.pow(archMiddle, 0.72));
    const radiusH = lerp(2.75, 1.42, Math.pow(archMiddle, 0.75));

    for (let j = 0; j <= radialSegs; j += 1) {
      const a = (j / radialSegs) * Math.PI * 2;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);

      // Base elliptical ring point
      let px = center.x + binormal.x * cosA * radiusH + normal.x * sinA * radiusW;
      let py = center.y + binormal.y * cosA * radiusH + normal.y * sinA * radiusW;
      let pz = center.z + binormal.z * cosA * radiusH + normal.z * sinA * radiusW;

      // Sculpt stratified horizontal basalt ledges & crag ribs
      const n1 = fbm2D(px * 0.34 + py * 0.22 + 3.7, pz * 0.34 - py * 0.18 + 1.9, 3);
      const strata = Math.sin(py * 2.2 + n1 * 2.5) * 0.24;
      const crag = (n1 * 0.55 + strata) * (0.75 + 0.35 * Math.abs(sinA));

      px += (binormal.x * cosA + normal.x * sinA) * crag;
      py += (binormal.y * cosA + normal.y * sinA) * crag * 0.65;
      pz += (binormal.z * cosA + normal.z * sinA) * crag;

      // Slightly flatten top spine so mossy rock cap sits naturally
      if (py > crownY + 0.85) {
        py = lerp(py, crownY + 0.95, 0.45);
      }

      positions.push(px, py, pz);
      uvs.push(t * 3.2, (j / radialSegs) * 1.8);

      // Per-vertex geological tint: wet dark tidal collar -> sunlit coastal slate & ochre -> mossy crown
      const strataCol = Math.sin(py * 2.1 + n1 * 2.4) * 0.5 + 0.5;
      const wetBase = 1.0 - smoothstep(-0.6, 1.35, py);
      const topMoss = smoothstep(5.4, 7.6, py) * smoothstep(0.15, 0.75, binormal.y * cosA + normal.y * sinA);

      let r = lerp(0.56, 0.78, strataCol);
      let g = lerp(0.55, 0.71, strataCol);
      let b = lerp(0.57, 0.62, strataCol);

      // Dark wet barnacle/algae tidal zone near waterline
      r = lerp(r, 0.24, wetBase * 0.78);
      g = lerp(g, 0.27, wetBase * 0.74);
      b = lerp(b, 0.29, wetBase * 0.70);

      // Sunlit green coastal moss clinging to top arch ridge
      r = lerp(r, 0.34, topMoss * 0.82);
      g = lerp(g, 0.56, topMoss * 0.82);
      b = lerp(b, 0.24, topMoss * 0.82);

      tmpColor.setRGB(r, g, b, THREE.SRGBColorSpace);
      colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
    }
  }

  const stride = radialSegs + 1;
  for (let i = 0; i < curveSegs; i += 1) {
    for (let j = 0; j < radialSegs; j += 1) {
      const a = i * stride + j;
      const b = a + stride;
      indices.push(a, a + 1, b);
      indices.push(a + 1, b + 1, b);
    }
  }

  const archGeo = new THREE.BufferGeometry();
  archGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  archGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  archGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  archGeo.setIndex(indices);
  ensureUv1(archGeo);
  archGeo.computeVertexNormals();

  const archMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: textures.rock.map,
    normalMap: textures.rock.normalMap,
    normalScale: new THREE.Vector2(0.72, 0.72),
    roughnessMap: textures.rock.roughnessMap,
    aoMap: textures.rock.aoMap || null,
    aoMapIntensity: 0.72,
    roughness: 0.88,
    metalness: 0.04,
  });
  enhanceMaterial(archMat, {
    detailNormalMap: textures.detailNormal,
    detailScale: 1.9,
    detailStrength: 0.26,
    dirtStrength: 0.20,
    dirtBaseY: 0.0,
    dirtHeight: 2.2,
    wetStrength: 0.85,
    wetLevel: 0.95,
  });

  const archMesh = new THREE.Mesh(archGeo, archMat);
  archMesh.castShadow = true;
  archMesh.receiveShadow = true;
  group.add(archMesh);
  disposables.push(archGeo, archMat);

  // Wedged stratified abutment crags grounding both Sea Arch piers
  const pierButtressSpecs = [
    { x: -span * 1.05, y: 0.2, z: 1.5, sx: 2.3, sy: 2.5, sz: 1.9, seed: 31 },
    { x: -span * 1.12, y: 0.6, z: -1.4, sx: 2.1, sy: 2.9, sz: 1.8, seed: 37 },
    { x: span * 1.08, y: -0.2, z: 1.3, sx: 2.4, sy: 2.2, sz: 1.9, seed: 41 },
    { x: span * 1.15, y: 0.1, z: -1.5, sx: 1.9, sy: 2.4, sz: 1.7, seed: 43 },
  ];

  const buttressMat = new THREE.MeshStandardMaterial({
    color: '#9c9487',
    map: textures.rock.map,
    normalMap: textures.rock.normalMap,
    normalScale: new THREE.Vector2(0.66, 0.66),
    roughnessMap: textures.rock.roughnessMap,
    aoMap: textures.rock.aoMap || null,
    aoMapIntensity: 0.72,
    roughness: 0.88,
    metalness: 0.03,
  });
  enhanceMaterial(buttressMat, {
    detailNormalMap: textures.detailNormal,
    detailScale: 2.1,
    detailStrength: 0.24,
    dirtStrength: 0.20,
    wetStrength: 0.85,
    wetLevel: 0.9,
    useVertexAO: true,
    aoStrength: 0.45,
  });
  disposables.push(buttressMat);

  for (const b of pierButtressSpecs) {
    const bGeo = createStratifiedRockGeometry(1.1, 1.0, b.seed);
    const mesh = new THREE.Mesh(bGeo, buttressMat);
    mesh.position.set(b.x, b.y, b.z);
    mesh.scale.set(b.sx, b.sy, b.sz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(bGeo);
  }

  return group;
}

/**
 * Builds sculpted stratified sea stacks, waterfall gorge cliff walls, and tide-pool rim rocks.
 */
function createHeroRockFormations(textures, disposables) {
  const group = new THREE.Group();
  group.name = 'StratifiedRockFormations';

  const cliffRockMat = new THREE.MeshStandardMaterial({
    color: '#9e978b',
    map: textures.rock.map,
    normalMap: textures.rock.normalMap,
    normalScale: new THREE.Vector2(0.68, 0.68),
    roughnessMap: textures.rock.roughnessMap,
    aoMap: textures.rock.aoMap || null,
    aoMapIntensity: 0.74,
    roughness: 0.88,
    metalness: 0.03,
  });
  enhanceMaterial(cliffRockMat, {
    detailNormalMap: textures.detailNormal,
    detailScale: 2.2,
    detailStrength: 0.24,
    dirtStrength: 0.22,
    wetStrength: 0.8,
    wetLevel: 0.8,
    useVertexAO: true,
    aoStrength: 0.45,
  });

  const wetRimMat = new THREE.MeshStandardMaterial({
    color: '#5b6166',
    map: textures.rock.map,
    normalMap: textures.rock.normalMap,
    normalScale: new THREE.Vector2(0.62, 0.62),
    roughnessMap: textures.rock.roughnessMap,
    aoMap: textures.rock.aoMap || null,
    aoMapIntensity: 0.65,
    roughness: 0.34,
    metalness: 0.05,
  });
  enhanceMaterial(wetRimMat, {
    detailNormalMap: textures.detailNormal,
    detailScale: 2.6,
    detailStrength: 0.18,
    dirtStrength: 0.15,
    wetStrength: 0.9,
    wetLevel: 1.0,
    useVertexAO: true,
    aoStrength: 0.4,
  });
  disposables.push(cliffRockMat, wetRimMat);

  // Embedded low-profile coastal rock shelves & sea stacks (harmonious with terrain strata, never floating lumps)
  const formations = [
    // Low mossy boulders framing the waterfall plunge pool outlet & banks
    { x: -3.9, z: 3.4, sx: 1.9, sy: 1.4, sz: 1.7, ry: 0.9, seed: 19, yOff: -0.55 },
    { x: 1.5, z: 3.6, sx: 1.8, sy: 1.35, sz: 1.6, ry: -0.8, seed: 23, yOff: -0.55 },
    { x: -3.6, z: 0.4, sx: 2.2, sy: 2.4, sz: 2.0, ry: 0.4, seed: 11, yOff: -1.4 },
    { x: 1.4, z: 0.6, sx: 2.0, sy: 2.2, sz: 1.9, ry: -0.5, seed: 17, yOff: -1.3 },
    // Eastern sea stack stratified limestone cap
    { x: LANDMARKS.eastStack.x, z: LANDMARKS.eastStack.z, sx: 2.8, sy: 2.0, sz: 2.5, ry: 0.3, seed: 53, yOff: -1.6 },
    { x: LANDMARKS.eastStack.x + 2.3, z: LANDMARKS.eastStack.z + 1.6, sx: 1.9, sy: 1.2, sz: 1.7, ry: 1.2, seed: 59, yOff: -0.9 },
    // Northern islet crag shelf
    { x: LANDMARKS.northIslet.x, z: LANDMARKS.northIslet.z, sx: 3.4, sy: 2.2, sz: 2.9, ry: -0.6, seed: 61, yOff: -1.8 },
    // Western coastal stack low weathered slab
    { x: LANDMARKS.westStack.x, z: LANDMARKS.westStack.z, sx: 2.6, sy: 1.5, sz: 2.3, ry: 0.8, seed: 67, yOff: -1.2 },
    // Lighthouse headland coastal base bedrock buttresses (tall deeply-rooted ribs, zero cliff hover)
    { x: 33.4, z: 5.4, sx: 2.3, sy: 2.6, sz: 2.1, ry: 0.25, seed: 71, yOff: -0.95 },
    { x: 33.8, z: -2.0, sx: 2.4, sy: 2.5, sz: 2.2, ry: -0.4, seed: 73, yOff: -0.95 },
  ];

  const rockDecalPlacements = [];
  for (const f of formations) {
    const geo = createStratifiedRockGeometry(1.0, 1.0, f.seed);
    const mesh = new THREE.Mesh(geo, cliffRockMat);
    const footR = Math.max(f.sx, f.sz) * 0.72;
    const elev = sampleFootprintElevation(f.x, f.z, footR);
    // Stretch base height slightly on steep slopes and anchor using downhill minY so underside stays buried
    const effectiveSy = f.sy + Math.max(0, elev.drop * 0.45);
    const anchoredY = Math.min(elev.centerY + f.yOff + f.sy * 0.42, elev.minY + effectiveSy * 0.36);
    mesh.position.set(f.x, anchoredY, f.z);
    mesh.rotation.y = f.ry;
    mesh.scale.set(f.sx, effectiveSy, f.sz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(geo);

    if (elev.centerY > 0.25) {
      rockDecalPlacements.push({
        x: f.x,
        z: f.z,
        rx: f.sx * 1.15,
        rz: f.sz * 1.15,
        yaw: f.ry,
        yOffset: 0.06,
      });
    }
  }
  const rockDecals = createContactShadowDecals(rockDecalPlacements, textures?.contactShadow, disposables, {
    opacity: 0.38,
    name: 'HeroRockContactShadows',
  });
  if (rockDecals) group.add(rockDecals);

  // Flat wet basalt rock rims ringing both western tide pools (batched into 1 InstancedMesh -> saves 25 draw calls!)
  const rng = createRng(5521);
  const rimRockGeo = createStratifiedRockGeometry(0.65, 0.45, 97);
  disposables.push(rimRockGeo);

  const rimCountPerPool = 13;
  const totalRimRocks = TIDE_POOLS.length * rimCountPerPool;
  const rimInst = new THREE.InstancedMesh(rimRockGeo, wetRimMat, totalRimRocks);
  disposables.push(rimInst);
  rimInst.castShadow = true;
  rimInst.receiveShadow = true;
  const rimDummy = new THREE.Object3D();
  let rimIdx = 0;

  for (const pool of TIDE_POOLS) {
    for (let i = 0; i < rimCountPerPool; i += 1) {
      const a = (i / rimCountPerPool) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const rx = pool.rx * lerp(0.95, 1.24, rng());
      const rz = pool.rz * lerp(0.95, 1.24, rng());
      const x = pool.x + Math.cos(a) * rx;
      const z = pool.z + Math.sin(a) * rz;
      const y = getIslandHeight(x, z);

      rimDummy.position.set(x, Math.min(y, pool.waterY + 0.25) - 0.12, z);
      rimDummy.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
      const s = lerp(0.75, 1.28, rng());
      rimDummy.scale.set(s * 1.15, s * 0.45, s);
      rimDummy.updateMatrix();
      rimInst.setMatrixAt(rimIdx, rimDummy.matrix);
      rimIdx += 1;
    }
  }
  rimInst.instanceMatrix.needsUpdate = true;
  group.add(rimInst);

  return group;
}

/**
 * Builds the calm shimmering seawater discs nested inside the western rocky tide pools.
 */
export const TIDE_POOL_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform float uFill;
  uniform float uAlpha;
  uniform vec3 uShallowColor;
  uniform vec3 uSkyColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uSunIntensity;
  uniform sampler2D uReflectionTex;
  uniform float uReflectionStrength;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying vec4 vReflectUv;

  float poolHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float poolNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(poolHash(i), poolHash(i + vec2(1.0, 0.0)), u.x),
      mix(poolHash(i + vec2(0.0, 1.0)), poolHash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  void main() {
    vec2 c = (vUv - 0.5) * 2.0;
    float r = length(c);
    if (r > 1.0) discard;

    vec3 V = normalize(cameraPosition - vWorldPos);
    // F5: two crossed noise-ripple groups drifting in opposing directions.
    vec2 wp = vWorldPos.xz;
    float n1 = poolNoise(wp * 2.3 + vec2(uTime * 0.22, uTime * 0.13));
    float n2 = poolNoise(wp * 3.1 + vec2(-uTime * 0.17, uTime * 0.19) + 7.3);
    float rip1 = (n1 - 0.5) * 2.0;
    float rip2 = (n2 - 0.5) * 2.0;
    vec3 N = normalize(vec3(rip1 * 0.10 + rip2 * 0.035, 1.0, rip2 * 0.10 - rip1 * 0.035));

    float fresnel = 0.08 + 0.92 * pow(max(1.0 - clamp(dot(N, V), 0.0, 1.0), 1e-4), 3.6);
    // High-tide pools read as deep turquoise basins; low-tide remnants read as shallow pale film.
    vec3 deepTint = mix(uShallowColor * 0.62, uShallowColor * 0.92, smoothstep(0.0, 1.0, uFill));
    vec3 col = mix(deepTint, uSkyColor, clamp(fresnel * mix(0.45, 0.78, uFill), 0.0, 0.85));

    vec3 H = normalize(normalize(uSunDir) + V);
    float spec = pow(max(dot(N, H), 1e-4), 160.0) * uSunIntensity * 1.4;
    col += uSunColor * spec;

    float edgeFade = 1.0 - smoothstep(0.74, 1.0, r);
    float rimFoam = smoothstep(0.68, 0.9, r) * mix(0.42, 0.28, uFill);
    col = mix(col, vec3(0.92, 0.96, 0.98), rimFoam);

    // Planar mirror reflection (1/4 res on Medium; off on Low).
    if (uReflectionStrength > 0.001) {
      vec2 ruv = vReflectUv.xy / max(vReflectUv.w, 1e-4);
      if (ruv.x > 0.0 && ruv.x < 1.0 && ruv.y > 0.0 && ruv.y < 1.0) {
        vec3 refl = texture2D(uReflectionTex, ruv).rgb;
        float reflFres = 0.05 + 0.95 * pow(max(1.0 - clamp(dot(N, V), 0.0, 1.0), 1e-4), 3.0);
        col = mix(col, refl, clamp(uReflectionStrength * mix(0.16, 0.78, reflFres), 0.0, 0.85));
      }
    }

    gl_FragColor = vec4(col, edgeFade * 0.72 * uAlpha * mix(0.72, 1.0, smoothstep(0.0, 0.5, uFill)));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function createTidePoolWaters(disposables) {
  const group = new THREE.Group();
  group.name = 'TidePoolWaters';

  const entries = [];
  const poolStateBuffer = {
    fill: 0.5,
    waterLevel: 0,
    radiusScale: 1,
    alpha: 1,
    exposed: 0,
    filled: false,
    exposedDry: false,
    bedY: 0,
    rimY: 0,
  };

  for (const pool of TIDE_POOLS) {
    const uniforms = {
      uTime: { value: 0 },
      uFill: { value: 0.5 },
      uAlpha: { value: 1.0 },
      uShallowColor: { value: new THREE.Color('#27948f') },
      uSkyColor: { value: new THREE.Color('#8ec8ea') },
      uSunDir: { value: new THREE.Vector3(0.5, 0.5, 0.5) },
      uSunColor: { value: new THREE.Color('#ffe5b4') },
      uSunIntensity: { value: 1.0 },
      uReflectionTex: { value: null },
      uReflectionMatrix: { value: new THREE.Matrix4() },
      uReflectionStrength: { value: 0 },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec4 vReflectUv;
        uniform mat4 uReflectionMatrix;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vReflectUv = uReflectionMatrix * wp;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: TIDE_POOL_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
    });
    disposables.push(mat);

    const geo = new THREE.CircleGeometry(1.0, 28);
    geo.rotateX(-Math.PI / 2);
    geo.scale(pool.rx * 1.08, 1, pool.rz * 1.08);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pool.x, pool.waterY, pool.z);
    mesh.renderOrder = 2;
    group.add(mesh);
    disposables.push(geo);
    entries.push({ pool, mesh, uniforms, fallbackLevel: pool.waterY });
  }

  function update(elapsedTime, celestial, tideLevel = 0) {
    const p = celestial.palette;
    for (let i = 0; i < entries.length; i += 1) {
      const e = entries[i];
      const u = e.uniforms;
      u.uTime.value = elapsedTime;
      u.uShallowColor.value.setRGB(p.oceanShallow[0], p.oceanShallow[1], p.oceanShallow[2], THREE.SRGBColorSpace);
      u.uSkyColor.value.setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2], THREE.SRGBColorSpace);
      u.uSunDir.value.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]);
      u.uSunColor.value.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
      u.uSunIntensity.value = celestial.sunLightIntensity;

      // Tide-driven pool fill / exposure (high tide fills the basin, low tide drains & shrinks it).
      getTidePoolState(e.pool, tideLevel, TIDE_CONFIG, poolStateBuffer);
      u.uFill.value = poolStateBuffer.fill;
      u.uAlpha.value = poolStateBuffer.alpha;
      e.mesh.position.y = poolStateBuffer.waterLevel;
      e.mesh.scale.set(poolStateBuffer.radiusScale, 1, poolStateBuffer.radiusScale);
    }
  }

  return { group, update, surfaces: entries.map((e) => ({ mesh: e.mesh, uniforms: e.uniforms, kind: 'tidePool' })) };
}

export const WATERFALL_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec3 p = position;
    float sway = sin(uv.y * 9.0 - uTime * 7.5 + uv.x * 5.0) * 0.07 * sin(uv.y * 3.14159);
    p.z += sway;
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const WATERFALL_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform vec3 uWaterColor;
  uniform vec3 uFoamColor;
  uniform vec3 uSkyColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uSunIntensity;
  varying vec2 vUv;
  varying vec3 vWorldPos;

  float h2(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vn(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), u.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), u.x), u.y);
  }

  void main() {
    float edge = 1.0 - abs(vUv.x - 0.5) * 2.0;
    float t = vUv.y;

    // ---- Layer A: dense aqua core (fast fall, full width) ----
    float coreSpeed = uTime * 4.3;
    float nCore1 = vn(vec2(vUv.x * 10.0, t * 22.0 - coreSpeed));
    float nCore2 = vn(vec2(vUv.x * 19.0 + 3.1, t * 34.0 - coreSpeed * 1.42));
    float coreStreak = smoothstep(0.26, 0.78, nCore1 * 0.6 + nCore2 * 0.4);
    float coreMask = smoothstep(0.0, 0.22, edge);

    // ---- Layer B: thin outer film (1.65x wider, 35% slower, noise-broken edges) ----
    float filmSpeed = uTime * 2.8;
    vec2 filmUv = vec2((vUv.x - 0.5) * 1.65 + 0.5, t * 0.82);
    float nFilm1 = vn(vec2(filmUv.x * 8.0 + 7.3, filmUv.y * 15.0 - filmSpeed));
    float nFilm2 = vn(vec2(filmUv.x * 16.0 + 1.7, filmUv.y * 25.0 - filmSpeed * 1.5));
    float filmNoise = nFilm1 * 0.58 + nFilm2 * 0.42;
    float filmEdge = 1.0 - abs(filmUv.x - 0.5) * 2.0;
    float filmBreak = smoothstep(0.05, 0.58, filmEdge + (filmNoise - 0.5) * 0.55);
    float filmMask = filmBreak * smoothstep(0.34, 0.74, filmNoise + filmEdge * 0.42);
    float filmOnly = filmMask * (1.0 - coreMask * 0.55);

    // Crest foam at the lip & splash foam where the curtain plunges into the plunge pool.
    float crestFoam = 1.0 - smoothstep(0.0, 0.12, t);
    float splashFoam = smoothstep(0.74, 1.0, t);
    float foam = clamp(coreStreak * coreMask * 0.82 + filmMask * 0.24 + crestFoam * 0.55 + splashFoam * 0.88, 0.0, 1.0);

    // Pseudo normal from the vertical streak gradient -> Fresnel sky sheen + sun glint.
    float gx = (nCore2 - nCore1) * coreMask;
    vec3 N = normalize(vec3(gx * 0.65, 0.35, 0.92));
    vec3 V = normalize(cameraPosition - vWorldPos);
    float fresnel = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 3.0);
    vec3 L = normalize(uSunDir);
    vec3 H = normalize(L + V);
    float glint = pow(max(dot(N, H), 1e-4), 48.0) * uSunIntensity * 0.55;
    // Backlit translucency when the sun sits behind the curtain.
    vec3 Lh = normalize(vec3(L.x, 0.25, L.z));
    float backlit = pow(clamp(dot(V, -Lh), 0.0, 1.0), 2.0) * uSunIntensity;

    vec3 coreCol = mix(uWaterColor * 0.88, uFoamColor, clamp(foam * 0.88, 0.0, 1.0));
    vec3 filmCol = mix(uWaterColor * 1.04 + uSkyColor * 0.08, uFoamColor, clamp(foam * 0.58, 0.0, 1.0));
    vec3 col = mix(coreCol, filmCol, clamp(filmOnly, 0.0, 1.0));
    col += uSkyColor * fresnel * 0.26;
    col += uSunColor * (glint + backlit * 0.22 * (coreMask + filmMask));
    col += uSunColor * vec3(0.35, 0.45, 0.48) * backlit * coreMask * 0.18;

    // Both layers stay opaque at the tucked crest & submerged foot (no cut-off fades).
    float alpha = clamp(max(coreMask * 0.9, filmOnly * 0.52) + splashFoam * 0.25 + crestFoam * 0.2, 0.0, 0.97);
    if (alpha < 0.02) discard;

    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Builds the cascading mountain waterfall, turquoise plunge pool, winding stream ribbon,
 * and rising mist & sea-arch spray particles.
 */
function createWaterFeatures(textures, quality, disposables) {
  const group = new THREE.Group();
  group.name = 'WaterfallAndCreek';

  const waterUniforms = {
    uTime: { value: 0 },
    uWaterColor: { value: new THREE.Color('#28a5a3') },
    uFoamColor: { value: new THREE.Color('#f4f9fc') },
    uSkyColor: { value: new THREE.Color('#95c8e8') },
    uSunDir: { value: new THREE.Vector3(0.5, 0.5, 0.5) },
    uSunColor: { value: new THREE.Color('#ffe0a8') },
    uSunIntensity: { value: 1.0 },
    uReflectionTex: { value: null },
    uReflectionMatrix: { value: new THREE.Matrix4() },
    uReflectionStrength: { value: 0 },
  };

  // ---- 1. Cascading Waterfall Curtain (M2-5 ballistic two-layer stream, single draw call) ----
  const wfSegsY = WATERFALL_SPEC.segmentsY;
  const wfSegsX = WATERFALL_SPEC.segmentsX;
  const wfPos = [];
  const wfUvs = [];
  const wfIndices = [];
  const wfProfile = {};
  const wfTopZ = LANDMARKS.waterfallTop.z - WATERFALL_SPEC.lipTuckZ;
  const wfImpactZ = LANDMARKS.plungePool.z + WATERFALL_SPEC.impactZOffset;

  for (let iy = 0; iy <= wfSegsY; iy += 1) {
    const v = iy / wfSegsY; // 0 = tucked crest inside the rock lip, 1 = submerged plunge-pool foot
    getWaterfallProfile(v, wfProfile);
    const z = lerp(wfTopZ, wfImpactZ, wfProfile.zProgress);
    const xCenter = lerp(LANDMARKS.waterfallTop.x, LANDMARKS.plungePool.x, v);
    const y = wfProfile.y;
    const halfW = wfProfile.halfWidth;

    for (let ix = 0; ix <= wfSegsX; ix += 1) {
      const u = ix / wfSegsX;
      const sx = (u - 0.5) * 2.0;
      // Gentle convex water curtain bow outward (+Z)
      const bow = (1.0 - sx * sx) * wfProfile.bow;
      wfPos.push(xCenter + sx * halfW, y, z + bow);
      wfUvs.push(u, v);
    }
  }

  const wfStride = wfSegsX + 1;
  for (let iy = 0; iy < wfSegsY; iy += 1) {
    for (let ix = 0; ix < wfSegsX; ix += 1) {
      const a = iy * wfStride + ix;
      const b = a + wfStride;
      wfIndices.push(a, b, a + 1);
      wfIndices.push(a + 1, b, b + 1);
    }
  }

  const wfGeo = new THREE.BufferGeometry();
  wfGeo.setAttribute('position', new THREE.Float32BufferAttribute(wfPos, 3));
  wfGeo.setAttribute('uv', new THREE.Float32BufferAttribute(wfUvs, 2));
  wfGeo.setIndex(wfIndices);
  wfGeo.computeVertexNormals();

  const wfMat = new THREE.ShaderMaterial({
    uniforms: waterUniforms,
    vertexShader: WATERFALL_VERTEX_SHADER,
    fragmentShader: WATERFALL_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const wfMesh = new THREE.Mesh(wfGeo, wfMat);
  wfMesh.name = 'WaterfallCascade';
  wfMesh.renderOrder = 2;
  group.add(wfMesh);
  disposables.push(wfGeo, wfMat);

  // ---- 2. Turquoise Plunge Pool Water Disc ----
  const poolGeo = new THREE.CircleGeometry(2.65, 36);
  poolGeo.rotateX(-Math.PI / 2);

  const poolMat = new THREE.ShaderMaterial({
    uniforms: waterUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec4 vReflectUv;
      uniform mat4 uReflectionMatrix;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vReflectUv = uReflectionMatrix * wp;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uWaterColor;
      uniform vec3 uFoamColor;
      uniform vec3 uSkyColor;
      uniform sampler2D uReflectionTex;
      uniform float uReflectionStrength;
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec4 vReflectUv;

      void main() {
        vec2 d = (vUv - 0.5) * 2.0;
        float dist = length(d);
        if (dist > 1.0) discard;

        // Impact point slightly north of pool center where waterfall strikes
        float impactDist = length(d - vec2(0.0, -0.22));
        float rings = sin(impactDist * 22.0 - uTime * 5.2) * 0.5 + 0.5;
        float impactFoam = (1.0 - smoothstep(0.0, 0.44, impactDist)) * (0.65 + 0.35 * rings);
        float ringFoam = smoothstep(0.76, 0.95, rings) * (1.0 - smoothstep(0.25, 0.88, impactDist)) * 0.45;
        float foam = clamp(impactFoam + ringFoam, 0.0, 1.0);

        vec3 col = mix(uWaterColor * 0.88, uSkyColor, 0.22);
        col = mix(col, uFoamColor, foam * 0.85);

        // Planar mirror reflection of the static layers (1/2 on High, 1/4 on Medium).
        if (uReflectionStrength > 0.001) {
          vec2 ruv = vReflectUv.xy / max(vReflectUv.w, 1e-4);
          if (ruv.x > 0.0 && ruv.x < 1.0 && ruv.y > 0.0 && ruv.y < 1.0) {
            vec3 refl = texture2D(uReflectionTex, ruv).rgb;
            col = mix(col, refl, clamp(uReflectionStrength * (1.0 - foam * 0.7), 0.0, 0.72));
          }
        }

        float alpha = (1.0 - smoothstep(0.74, 1.0, dist)) * mix(0.84, 0.96, foam);

        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
  });

  const poolMesh = new THREE.Mesh(poolGeo, poolMat);
  poolMesh.name = 'PlungePoolWater';
  poolMesh.position.set(LANDMARKS.plungePool.x, WATERFALL_SPEC.poolSurfaceY, LANDMARKS.plungePool.z - 0.15);
  poolMesh.renderOrder = 2;
  group.add(poolMesh);
  disposables.push(poolGeo, poolMat);

  // ---- 3. Winding Creek Flowing Ribbon into the Crescent Bay ----
  const creekSplinePts = CREEK_POINTS.map((p) => new THREE.Vector3(p.x, p.waterY, p.z));
  const creekCurve = new THREE.CatmullRomCurve3(creekSplinePts);
  const creekSteps = 44;
  const cPos = [];
  const cUvs = [];
  const cIndices = [];

  for (let i = 0; i <= creekSteps; i += 1) {
    const t = i / creekSteps;
    const pt = creekCurve.getPoint(t);
    const tan = creekCurve.getTangent(t);
    const sideX = -tan.z;
    const sideZ = tan.x;
    const sideLen = Math.hypot(sideX, sideZ) || 1;
    const nx = sideX / sideLen;
    const nz = sideZ / sideLen;

    // Interpolate creek width smoothly from polyline points
    const idxF = t * (CREEK_POINTS.length - 1);
    const i0 = Math.floor(idxF);
    const i1 = Math.min(CREEK_POINTS.length - 1, i0 + 1);
    const halfW = lerp(CREEK_POINTS[i0].width, CREEK_POINTS[i1].width, idxF - i0) * 0.92;

    cPos.push(pt.x - nx * halfW, pt.y, pt.z - nz * halfW);
    cPos.push(pt.x + nx * halfW, pt.y, pt.z + nz * halfW);
    cUvs.push(0, t, 1, t);

    if (i < creekSteps) {
      const row = i * 2;
      cIndices.push(row, row + 2, row + 1);
      cIndices.push(row + 1, row + 2, row + 3);
    }
  }

  const creekGeo = new THREE.BufferGeometry();
  creekGeo.setAttribute('position', new THREE.Float32BufferAttribute(cPos, 3));
  creekGeo.setAttribute('uv', new THREE.Float32BufferAttribute(cUvs, 2));
  creekGeo.setIndex(cIndices);
  creekGeo.computeVertexNormals();

  const creekMat = new THREE.ShaderMaterial({
    uniforms: waterUniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec3 uWaterColor;
      uniform vec3 uFoamColor;
      uniform vec3 uSkyColor;
      uniform vec3 uSunColor;
      uniform float uSunIntensity;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      float h2(vec2 p) {
        p = fract(p * vec2(127.1, 311.7));
        p += dot(p, p + 34.53);
        return fract(p.x * p.y);
      }
      float vn(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), u.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), u.x), u.y);
      }

      void main() {
        float across = 1.0 - abs(vUv.x - 0.5) * 2.0;
        float bankFeather = smoothstep(0.0, 0.32, across);
        float mouthFade = 1.0 - smoothstep(0.84, 1.0, vUv.y);
        float poolFade = smoothstep(0.0, 0.08, vUv.y);

        float flow1 = vn(vec2(vUv.x * 6.5, vUv.y * 18.0 - uTime * 2.6));
        float flow2 = vn(vec2(vUv.x * 13.0 + 4.2, vUv.y * 28.0 - uTime * 4.1));
        float rapids = smoothstep(0.42, 0.82, flow1 * 0.6 + flow2 * 0.4);
        float bankFoam = smoothstep(0.12, 0.42, 1.0 - across) * flow2 * 0.65;
        float foam = clamp(rapids * 0.58 + bankFoam, 0.0, 1.0);

        vec3 col = mix(uWaterColor * 0.94, uSkyColor, 0.25);
        col = mix(col, uFoamColor, foam * 0.78);
        col += uSunColor * pow(max(flow2, 1e-4), 4.0) * uSunIntensity * 0.22;

        float alpha = bankFeather * mouthFade * poolFade * mix(0.76, 0.94, foam);
        if (alpha < 0.02) discard;

        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
  });

  const creekMesh = new THREE.Mesh(creekGeo, creekMat);
  creekMesh.name = 'IslandCreek';
  creekMesh.renderOrder = 2;
  group.add(creekMesh);
  disposables.push(creekGeo, creekMat);

  // ---- 4. Rising Waterfall Mist & Sea-Arch Surf Spray Particles (Lifecycle-Faded Shader) ----
  const mistCount = quality.mistCount || 72;
  const sprayCount = quality.sprayCount || 36;
  const totalParticles = mistCount + sprayCount;
  const pPos = new Float32Array(totalParticles * 3);
  const pLife = new Float32Array(totalParticles);
  const pBaseSize = new Float32Array(totalParticles);
  const pSeeds = new Float32Array(totalParticles * 4); // phase, radius, angle, speed
  const rng = createRng(62409);
  const archInfo = getSeaArchInfo();

  for (let i = 0; i < totalParticles; i += 1) {
    pSeeds[i * 4] = rng();
    pSeeds[i * 4 + 1] = i < mistCount ? lerp(0.4, 2.8, rng()) : lerp(0.75, 2.7, rng());
    pSeeds[i * 4 + 2] = rng() * Math.PI * 2;
    pSeeds[i * 4 + 3] = i < mistCount ? lerp(0.24, 0.48, rng()) : lerp(0.32, 0.58, rng());
    pBaseSize[i] = i < mistCount ? lerp(2.2, 3.4, rng()) : lerp(1.5, 2.5, rng());
  }

  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  mistGeo.setAttribute('aLife', new THREE.BufferAttribute(pLife, 1));
  mistGeo.setAttribute('aSize', new THREE.BufferAttribute(pBaseSize, 1));

  const mistUniforms = {
    uMap: { value: textures.mistSprite },
    uColor: { value: new THREE.Color('#eef6fa') },
    uOpacity: { value: 0.32 },
  };
  const mistMat = new THREE.ShaderMaterial({
    uniforms: mistUniforms,
    vertexShader: /* glsl */ `
      attribute float aLife;
      attribute float aSize;
      varying float vAlpha;
      void main() {
        float fadeIn = smoothstep(0.0, 0.18, aLife);
        float fadeOut = 1.0 - smoothstep(0.48, 1.0, aLife);
        vAlpha = fadeIn * fadeOut;
        float growth = mix(0.62, 1.72, aLife);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * growth * (220.0 / max(-mvPos.z, 1.0)), 2.0, 72.0);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vAlpha;
      void main() {
        vec4 tex = texture2D(uMap, gl_PointCoord);
        float alpha = tex.a * vAlpha * uOpacity;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(uColor * tex.rgb, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
  });

  const mistPoints = new THREE.Points(mistGeo, mistMat);
  mistPoints.name = 'WaterfallMistAndSpray';
  mistPoints.renderOrder = 3;
  group.add(mistPoints);
  disposables.push(mistGeo, mistMat);

  function update(elapsedTime, celestial) {
    waterUniforms.uTime.value = elapsedTime;
    const p = celestial.palette;
    waterUniforms.uWaterColor.value.setRGB(p.oceanShallow[0], p.oceanShallow[1], p.oceanShallow[2], THREE.SRGBColorSpace);
    waterUniforms.uFoamColor.value.setRGB(p.oceanFoam[0], p.oceanFoam[1], p.oceanFoam[2], THREE.SRGBColorSpace);
    waterUniforms.uSkyColor.value.setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2], THREE.SRGBColorSpace);
    waterUniforms.uSunDir.value.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]);
    waterUniforms.uSunColor.value.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
    waterUniforms.uSunIntensity.value = celestial.sunLightIntensity;

    // Tint mist softly with atmospheric foam/sky colors
    mistUniforms.uColor.value.setRGB(p.oceanFoam[0], p.oceanFoam[1], p.oceanFoam[2], THREE.SRGBColorSpace);
    mistUniforms.uOpacity.value = lerp(0.16, 0.34, celestial.dayFactor * 0.7 + celestial.sunsetFactor * 0.3);

    const attr = mistGeo.attributes.position;
    const lifeAttr = mistGeo.attributes.aLife;
    for (let i = 0; i < totalParticles; i += 1) {
      const ph = pSeeds[i * 4];
      const rad = pSeeds[i * 4 + 1];
      const ang = pSeeds[i * 4 + 2];
      const spd = pSeeds[i * 4 + 3];
      const cycle = (elapsedTime * spd + ph) % 1.0;
      lifeAttr.setX(i, cycle);

      if (i < mistCount) {
        const spread = rad * (0.45 + cycle * 1.15);
        const x = LANDMARKS.plungePool.x + Math.cos(ang + elapsedTime * 0.35) * spread;
        const z = LANDMARKS.plungePool.z - 0.35 + Math.sin(ang + elapsedTime * 0.3) * spread;
        const y = WATERFALL_SPRAY_ORIGIN_Y + cycle * 4.4;
        attr.setXYZ(i, x, y, z);
      } else {
        const pier = i % 2 === 0 ? archInfo.pierA : archInfo.pierB;
        const spread = rad * (0.55 + cycle * 0.85);
        const x = pier.x + Math.cos(ang + elapsedTime * 0.4) * spread;
        const z = pier.z + Math.sin(ang + elapsedTime * 0.4) * spread;
        const y = 0.22 + Math.sin(cycle * Math.PI) * 2.1;
        attr.setXYZ(i, x, y, z);
      }
    }
    attr.needsUpdate = true;
    lifeAttr.needsUpdate = true;
  }

  return {
    group,
    update,
    surfaces: [{ mesh: poolMesh, uniforms: waterUniforms, kind: 'plungePool' }],
  };
}

/**
 * Orchestrates all sculpted geological landforms & freshwater features for TideIsle Sprint 1.
 */
export function createLandforms({ textures, quality }) {
  const group = new THREE.Group();
  group.name = 'IslandLandforms';
  const disposables = [];

  const seaArch = createSeaArch(textures, disposables);
  const rocks = createHeroRockFormations(textures, disposables);
  const tidePools = createTidePoolWaters(disposables);
  const waterFeatures = createWaterFeatures(textures, quality, disposables);

  group.add(seaArch, rocks, tidePools.group, waterFeatures.group);

  function update(elapsedTime, celestial, tideLevel = 0) {
    tidePools.update(elapsedTime, celestial, tideLevel);
    waterFeatures.update(elapsedTime, celestial);
  }

  function dispose() {
    for (const item of disposables) {
      if (item && typeof item.dispose === 'function') {
        item.dispose();
      }
    }
  }

  return { group, update, dispose, reflectionSurfaces: [...tidePools.surfaces, ...waterFeatures.surfaces] };
}
