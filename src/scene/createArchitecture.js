import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BRANCH_FOOTPATHS,
  CREEK_POINTS,
  FOOTPATH_POINTS,
  LANDMARKS,
  TIDE_POOLS,
  clamp,
  createRng,
  getCreekProximity,
  getIslandHeight,
  getIslandNormal,
  getWaveHeight,
  lerp,
} from '../data/islandMath.js';
import {
  ARCH_METRICS,
  classifyPathSlope,
  computePilingMetrics,
  planShingleGrid,
  planStairFlight,
} from '../data/architectureMetrics.js';
import {
  MAX_SCENE_POINT_LIGHTS,
  computeBeamIntensity,
  computeLanternBreath,
} from '../data/nightLights.js';
import {
  CREEK_STEPPING_STONES,
  LIFE_METRICS,
  SPIT_BOARDWALK,
  SPIT_CAMP,
  VILLAGE_WORK_YARD,
  WATERFALL_LISTEN_PERCH,
  computeBoardwalkFlights,
} from '../data/lifeDetails.js';
import {
  computeBeamDayFade,
  getLightBeamConfig,
} from '../data/lightBeam.js';
import {
  FESTIVAL_CONFIG,
  STORY_HOTSPOT_IDS,
  createStoryStateBuffer,
  getLampMaterialScales,
  toggleLampState,
} from '../data/storyMode.js';
import {
  createGroundedPost,
  createLandingPad,
  createRailingRun,
  createSteepPathWarning,
  createStoneStairFlight,
  createTrailLampPost,
  createWoodenSignpost,
  getPadEdgePoint,
  getPadFacePoint,
  getPadTopY,
  getSceneGeometryLog,
  recordScenePad,
  recordSceneProp,
  recordSceneRailing,
  recordSceneSlab,
  recordSceneStructure,
  recordSceneStructureFromMesh,
  resetSceneGeometryLog,
  resolvePadAnchoredEndpoints,
} from './createStairs.js';
import { createContactShadowDecals, enhanceMaterial, ensureUv1 } from './textureForge.js';

/**
 * F3 tiled roofs: a single low-poly shingle used by every roof InstancedMesh.
 *
 * Two triangles (the allowed 2–4 range), 1×1 nominal size: width along X,
 * length along −Z (the downhill direction), with a slight fold across the
 * diagonal so per-instance rotations catch the light differently instead of
 * every shingle shading as one flat plane.
 */
function createRoofShingleGeometry() {
  const geo = new THREE.BufferGeometry();
  const positions = new Float32Array([
    -0.5, 0.0, 0.0,
    0.5, 0.0, 0.0,
    -0.5, 0.085, -1.0,
    0.5, 0.015, -1.0,
  ]);
  const uvs = new Float32Array([0.05, 0.05, 0.55, 0.05, 0.05, 0.55, 0.55, 0.55]);
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex([0, 1, 2, 2, 1, 3]);
  geo.computeVertexNormals();
  geo.userData.roofShingle = true;
  return geo;
}

/**
 * Merges indexed geometries that share the position/normal/uv layout into one
 * BufferGeometry. Used by F3 to keep the lighthouse's red/white material bands at
 * two draw calls instead of one per band.
 */
function mergeIndexedGeometries(list) {
  let vertexCount = 0;
  let indexCount = 0;
  for (const g of list) {
    vertexCount += g.attributes.position.count;
    indexCount += g.index.count;
  }
  const position = new Float32Array(vertexCount * 3);
  const normal = new Float32Array(vertexCount * 3);
  const uv = new Float32Array(vertexCount * 2);
  const index = new Uint32Array(indexCount);
  let vOff = 0;
  let iOff = 0;
  for (const g of list) {
    position.set(g.attributes.position.array, vOff * 3);
    normal.set(g.attributes.normal.array, vOff * 3);
    uv.set(g.attributes.uv.array, vOff * 2);
    const idx = g.index.array;
    for (let i = 0; i < idx.length; i += 1) index[iOff + i] = idx[i] + vOff;
    vOff += g.attributes.position.count;
    iOff += idx.length;
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(position, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normal, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.setIndex(new THREE.BufferAttribute(index, 1));
  merged.computeBoundingSphere();
  return merged;
}

// ============================================================================
// F6 story helpers: merged vertex-coloured critters with in-shader idle motion
// ============================================================================

/** Paints a geometry with a flat vertex colour (one material serves every part). */
function paintStoryGeometry(geo, hex) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(hex);
  const count = g.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

/** Tags every vertex with a story part id (0 body, 1 head, 2 tail). */
function tagStoryPart(geo, part) {
  const count = geo.attributes.position.count;
  const arr = new Float32Array(count).fill(part);
  geo.setAttribute('aStoryPart', new THREE.BufferAttribute(arr, 1));
  return geo;
}

/**
 * Injects a tiny vertex-shader idle animation into a MeshStandardMaterial.
 * Keeps lighting/fog/shadows intact and costs no extra draw call.
 */
function attachStoryVertexAnimation(material, uniforms, cacheKey, declares, body) {
  material.onBeforeCompile = (shader) => {
    for (const key of Object.keys(uniforms)) shader.uniforms[key] = uniforms[key];
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float aStoryPart;\n${declares}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${body}`);
  };
  material.customProgramCacheKey = () => cacheKey;
  return material;
}

/** Harbour seal: body + head + tail merged, each tagged for the idle shader. */
function createSealGeometry() {
  const parts = [];
  const ellipsoid = (hex, sx, sy, sz, x, y, z, part, seg = 10) => {
    const g = paintStoryGeometry(new THREE.SphereGeometry(1, seg, Math.max(6, seg - 2)), hex);
    g.scale(sx, sy, sz);
    g.translate(x, y, z);
    parts.push(tagStoryPart(g, part));
  };
  // Plump body, wet dark-grey back.
  ellipsoid('#5b6068', 0.30, 0.20, 0.58, 0, 0.20, 0, 0, 12);
  ellipsoid('#7d838c', 0.22, 0.13, 0.42, 0, 0.12, 0.12, 0, 10);
  // Head + muzzle + nose.
  ellipsoid('#6b717a', 0.15, 0.14, 0.16, 0, 0.36, 0.47, 1, 10);
  ellipsoid('#8d939c', 0.09, 0.07, 0.10, 0, 0.33, 0.60, 1, 8);
  ellipsoid('#22242a', 0.035, 0.028, 0.03, 0, 0.335, 0.685, 1, 6);
  // Front flippers.
  ellipsoid('#4c5158', 0.13, 0.035, 0.07, -0.24, 0.11, 0.16, 0, 6);
  ellipsoid('#4c5158', 0.13, 0.035, 0.07, 0.24, 0.11, 0.16, 0, 6);
  // Tail fluke.
  ellipsoid('#4c5158', 0.10, 0.028, 0.16, 0, 0.16, -0.52, 2, 6);
  ellipsoid('#565b63', 0.20, 0.022, 0.07, 0, 0.16, -0.64, 2, 6);
  return mergeGeometries(parts, false);
}

/** Porch cat: curled orange body, head and a slowly swaying tail. */
function createCatGeometry() {
  const parts = [];
  const ellipsoid = (hex, sx, sy, sz, x, y, z, part, seg = 10) => {
    const g = paintStoryGeometry(new THREE.SphereGeometry(1, seg, Math.max(6, seg - 2)), hex);
    g.scale(sx, sy, sz);
    g.translate(x, y, z);
    parts.push(tagStoryPart(g, part));
  };
  ellipsoid('#d9873f', 0.20, 0.11, 0.26, 0, 0.11, 0, 0, 10);
  ellipsoid('#e6a35c', 0.12, 0.075, 0.15, 0, 0.15, 0.16, 0, 8);
  ellipsoid('#d9873f', 0.095, 0.085, 0.09, 0, 0.22, 0.24, 1, 9);
  // Ears.
  const earL = paintStoryGeometry(new THREE.ConeGeometry(0.035, 0.07, 5), '#c9762f');
  earL.translate(-0.055, 0.30, 0.24);
  parts.push(tagStoryPart(earL, 1));
  const earR = paintStoryGeometry(new THREE.ConeGeometry(0.035, 0.07, 5), '#c9762f');
  earR.translate(0.055, 0.30, 0.24);
  parts.push(tagStoryPart(earR, 1));
  // Tail: three tapering segments curving back and up.
  const tailSpecs = [
    [0.05, 0.06, 0.05, 0.05, 0.12, -0.16],
    [0.042, 0.05, 0.042, 0.09, 0.15, -0.27],
    [0.032, 0.045, 0.032, 0.14, 0.20, -0.36],
    [0.022, 0.04, 0.022, 0.18, 0.26, -0.42],
  ];
  for (const [sx, sy, sz, x, y, z] of tailSpecs) {
    ellipsoid('#e09a50', sx, sy, sz, x, y, z, 2, 6);
  }
  return mergeGeometries(parts, false);
}

/**
 * Flat text panel texture (keeper rules / tide gauge). Returns the texture plus
 * a redraw hook so the tide plaque can be re-rendered only when the level moves.
 */
function createStoryPanelTexture(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const redraw = (payload) => {
    draw(ctx, canvas, payload);
    texture.needsUpdate = true;
  };
  redraw(null);
  return { texture, canvas, ctx, redraw };
}


/**
 * Volumetric lighthouse light-beam cone shader with smooth axial and Fresnel edge falloff.
 * M2-4: adds camera-distance attenuation so the additive cone thins out with range instead
 * of staying a constant white wedge (负分修复：光束距离衰减), plus a JS-driven shimmer uniform.
 */
function createBeamMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color('#ffebb2') },
      uIntensity: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying float vDist;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vDist = -mvPos.z;
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying float vDist;
      void main() {
        float axial = pow(max(clamp(vUv.y, 0.0, 1.0), 1e-4), 1.45) * smoothstep(0.0, 0.16, vUv.y);
        float edge = pow(max(abs(dot(normalize(vNormal), normalize(vViewDir))), 1e-4), 1.35);
        float distAtt = clamp(26.0 / (vDist * 0.55 + 6.0), 0.3, 1.15);
        float alpha = axial * edge * uIntensity * 0.34 * distAtt;
        if (alpha < 0.002) discard;
        gl_FragColor = vec4(uColor, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });
}

/**
 * F2b High-tier volumetric beam: 14-step ray-march clipped to the beam's AABB
 * (truncated cone in beam-local space), with 3D/2D dust-mist grain and distance
 * attenuation. Additive, depth-tested, no depth write: one draw call per beam.
 * The march runs in the beam material itself (no extra post pass / render target)
 * so the effect stays inside the plan's pass and memory budgets.
 */
function createVolumetricBeamMaterial(config) {
  const steps = Math.max(12, Math.min(16, config.marchSteps || 14));
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color('#ffebb2') },
      uIntensity: { value: 0.0 },
      uDayFade: { value: 0.0 },
      uOpacity: { value: config.nightOpacity ?? 0.62 },
      uTime: { value: 0 },
      uApex: { value: new THREE.Vector3() },
      uAxis: { value: new THREE.Vector3(0, 0, 1) },
      uLength: { value: 54.0 },
      uRadius: { value: 5.6 },
      uNoiseScale: { value: config.noiseScale ?? 0.075 },
      uGrain: { value: config.grainStrength ?? 0.55 },
      uAngularScale: { value: config.angularNoiseScale ?? 2.4 },
      uWidthSpread: { value: config.widthSpread ?? 0.06 },
      uDensity: { value: config.density ?? 1.0 },
      uRadialPower: { value: config.radialPower ?? 1.6 },
      uAxialPower: { value: config.axialPower ?? 0.7 },
      uDistanceFalloff: { value: config.distanceFalloff ?? 0.045 },
    },
    vertexShader: /* glsl */ `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      #define BEAM_STEPS ${steps}
      uniform vec3 uColor;
      uniform float uIntensity;
      uniform float uDayFade;
      uniform float uOpacity;
      uniform float uTime;
      uniform vec3 uApex;
      uniform vec3 uAxis;
      uniform float uLength;
      uniform float uRadius;
      uniform float uNoiseScale;
      uniform float uGrain;
      uniform float uAngularScale;
      uniform float uWidthSpread;
      uniform float uDensity;
      uniform float uRadialPower;
      uniform float uAxialPower;
      uniform float uDistanceFalloff;
      varying vec3 vWorldPos;

      float hash13(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.zyx + 31.32);
        return fract((p.x + p.y) * p.z);
      }
      float vnoise3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float n000 = hash13(i);
        float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
        float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
        float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
        float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
        float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
        float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
        float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
        return mix(
          mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
          mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
          f.z
        );
      }
      float vnoise2(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash13(vec3(i, 0.0));
        float b = hash13(vec3(i + vec2(1.0, 0.0), 0.0));
        float c = hash13(vec3(i + vec2(0.0, 1.0), 0.0));
        float d = hash13(vec3(i + vec2(1.0, 1.0), 0.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      // Truncated-cone intersection: apex at uApex, opening along uAxis, half-angle
      // set by uRadius / uLength. Returns (tNear, tFar), clamped to the axial span.
      vec2 coneHit(vec3 ro, vec3 rd) {
        vec3 oc = ro - uApex;
        float k = uRadius / uLength;
        float dz = dot(rd, uAxis);
        float oz = dot(oc, uAxis);
        vec3 dr = rd - uAxis * dz;
        vec3 orr = oc - uAxis * oz;
        float a = dot(dr, dr) - k * k * dz * dz;
        float b = 2.0 * (dot(orr, dr) - k * k * oz * dz);
        float c = dot(orr, orr) - k * k * oz * oz;
        float t0 = -1e9;
        float t1 = 1e9;
        if (abs(a) < 1e-6) {
          if (abs(b) > 1e-6) {
            float t = -c / b;
            t0 = max(t0, t);
            t1 = min(t1, t);
          }
        } else {
          float disc = b * b - 4.0 * a * c;
          if (disc < 0.0) return vec2(-1.0);
          float sq = sqrt(disc);
          float ta = (-b - sq) / (2.0 * a);
          float tb = (-b + sq) / (2.0 * a);
          if (ta > tb) { float tmp = ta; ta = tb; tb = tmp; }
          t0 = max(t0, ta);
          t1 = min(t1, tb);
        }
        if (abs(dz) < 1e-6) {
          if (oz < 0.0 || oz > uLength) return vec2(-1.0);
        } else {
          float tz0 = (0.0 - oz) / dz;
          float tz1 = (uLength - oz) / dz;
          if (tz0 > tz1) { float tmp = tz0; tz0 = tz1; tz1 = tmp; }
          t0 = max(t0, tz0);
          t1 = min(t1, tz1);
        }
        if (t1 <= max(t0, 0.0)) return vec2(-1.0);
        return vec2(max(t0, 0.0), t1);
      }

      void main() {
        vec3 ro = cameraPosition;
        vec3 rd = normalize(vWorldPos - ro);
        float tFrag = length(vWorldPos - ro);
        vec2 hit = coneHit(ro, rd);
        if (hit.x < 0.0) discard;
        float t0 = hit.x;
        float t1 = min(hit.y, tFrag);
        if (t1 <= t0) discard;

        vec3 t1v = normalize(cross(uAxis, abs(uAxis.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
        vec3 t2v = cross(uAxis, t1v);

        float dt = (t1 - t0) / float(BEAM_STEPS);
        // Per-pixel jitter hides the discrete slice banding in the dust grain.
        float jitter = hash13(vec3(gl_FragCoord.xy, uTime));
        float trans = 1.0;
        vec3 acc = vec3(0.0);
        for (int i = 0; i < BEAM_STEPS; i++) {
          float t = t0 + (float(i) + jitter) * dt;
          vec3 p = ro + rd * t;
          vec3 rel = p - uApex;
          float z = dot(rel, uAxis);
          float zt = clamp(z / uLength, 0.0, 1.0);
          float r = length(rel - uAxis * z);
          float rMax = max(zt * uRadius, 0.05);
          float radial = clamp(r / rMax, 0.0, 1.0);
          float radialD = pow(1.0 - radial, uRadialPower);
          float axial = smoothstep(0.0, 0.06, zt) * pow(1.0 - zt, uAxialPower);

          // Grain cells widen with range so the dust stays coherent as the cone opens.
          float widthScale = 1.0 + t * uWidthSpread;
          float n3a = vnoise3(p * (uNoiseScale / widthScale) + vec3(0.0, uTime * 0.35, uTime * 0.11));
          float n3b = vnoise3(p * (uNoiseScale * 2.7 / widthScale) - vec3(uTime * 0.2, 0.0, uTime * 0.17));
          float ang = atan(dot(rel, t2v), dot(rel, t1v));
          float n2 = vnoise2(vec2(ang * uAngularScale, zt * 7.0 - uTime * 0.45));
          float grain = 1.0 - uGrain + 2.0 * uGrain * (n3a * 0.5 + n3b * 0.3 + n2 * 0.2);

          float distAtt = 1.0 / (1.0 + t * uDistanceFalloff);
          float dens = radialD * axial * grain * uDensity * distAtt;
          float stepAlpha = clamp(dens * dt * 0.5, 0.0, 0.35);
          acc += uColor * stepAlpha * trans;
          trans *= (1.0 - stepAlpha);
          if (trans < 0.02) break;
        }

        vec3 col = acc * uIntensity * uDayFade * uOpacity;
        if (max(col.r, max(col.g, col.b)) < 0.0015) discard;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    blending: THREE.AdditiveBlending,
  });
  material.userData.beamMode = 'volumetric';
  material.userData.marchSteps = steps;
  return material;
}

/**
 * M2-4 night-life: deterministic per-window seed sequence (golden-ratio scrambled so
 * variant/keeper/shut-off phases distribute evenly across the village). Reset per build
 * so repeated headless builds stay reproducible.
 */
let nightWindowSeedCounter = 0;
const nightWindowRegistry = [];
const nightFestoonRegistry = [];
function nextNightWindowSeed() {
  const seed = (0.6180339887 * nightWindowSeedCounter + 0.1234) % 1;
  nightWindowSeedCounter += 1;
  nightWindowRegistry.push(seed);
  return seed;
}

/**
 * GLSL emissive injections giving window panes & festoon bulbs per-instance night life
 * from a single material (zero extra draw calls). The curves mirror src/data/nightLights.js
 * exactly — any change there must be reflected here.
 */
function injectNightSeedShader(mat, withHours) {
  const uniforms = {
    uTime: { value: 0 },
    uHours: { value: 17.35 },
  };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uHours = uniforms.uHours;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aNightSeed;\nvarying float vNightSeed;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvNightSeed = aNightSeed;');
    const fragHead = withHours
      ? 'uniform float uTime;\nuniform float uHours;\nvarying float vNightSeed;'
      : 'uniform float uTime;\nvarying float vNightSeed;';
    const emissiveChunk = withHours
      ? `
float offH = 21.75 + fract(vNightSeed * 7.31) * 1.5;
float keeper = step(0.87, fract(vNightSeed * 3.17));
float lateNight = 1.0 - step(6.0, uHours);
float eveningFactor = mix(1.0 - smoothstep(0.0, 0.35, uHours - offH), 1.0, keeper);
float predawnFactor = (1.0 - smoothstep(4.6, 5.4, uHours)) * keeper;
float winF = mix(eveningFactor, predawnFactor, lateNight);
float varP = fract(vNightSeed * 11.7);
vec3 winCol = mix(
  mix(vec3(1.0, 0.62, 0.28), vec3(1.0, 0.85, 0.62), step(0.55, varP)),
  vec3(1.0, 0.5, 0.2),
  step(0.85, varP)
);
vec3 totalEmissiveRadiance = winCol * emissive * winF;
`
      : `
float hz = 2.4 + fract(vNightSeed * 5.7) * 2.2;
float wobble = 0.6 + 0.4 * sin(6.2832 * 0.37 * uTime + vNightSeed * 12.9);
float flickerF = 1.0 + 0.1 * sin(6.2832 * hz * uTime + vNightSeed * 6.2832) * wobble;
vec3 totalEmissiveRadiance = emissive * flickerF;
`;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${fragHead}`)
      .replace('vec3 totalEmissiveRadiance = emissive;', emissiveChunk);
  };
  mat.userData.nightUniforms = uniforms;
  mat.userData.nightSeedHours = Boolean(withHours);
  return uniforms;
}

/**
 * Reusable helper: builds a detailed recessed mullioned window with sill, dark timber frame,
 * optional painted wooden shutters, and optional terracotta flower box.
 */
function addDetailedWindow(parent, opts, mats, geos) {
  const {
    x = 0,
    y = 0,
    z = 0,
    ry = 0,
    w = 0.78,
    h = 0.88,
    shutters = true,
    shutterMat = mats.shutterBlue,
    flowerBox = false,
  } = opts;

  const wg = new THREE.Group();
  wg.position.set(x, y, z);
  wg.rotation.y = ry;

  // Outer timber frame box (recessed silhouette)
  const frame = new THREE.Mesh(geos.unitBox, mats.darkWood);
  frame.scale.set(w + 0.14, h + 0.14, 0.12);
  wg.add(frame);

  // Warm glowing glass pane slightly inset — carries a per-window night seed so the
  // shared windowGlow material can stagger variants & shut-offs in-shader (M2-4, 0 extra lights).
  const pane = new THREE.Mesh(geos.paneBox, mats.windowGlow);
  pane.userData.nightSeed = nextNightWindowSeed();
  pane.scale.set(w - 0.04, h - 0.04, 0.13);
  pane.position.z = 0.01;
  wg.add(pane);

  // Cross muntin bars (4-pane cottage window feel)
  const vBar = new THREE.Mesh(geos.unitBox, mats.darkWood);
  vBar.scale.set(0.045, h, 0.15);
  vBar.position.z = 0.02;
  const hBar = new THREE.Mesh(geos.unitBox, mats.darkWood);
  hBar.scale.set(w, 0.045, 0.15);
  hBar.position.z = 0.02;
  wg.add(vBar, hBar);

  // Protruding stone/wood sill with a drip lip under the front edge (F3)
  const sill = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  sill.scale.set(w + 0.30, 0.10, 0.30);
  sill.position.set(0, -h * 0.5 - 0.06, 0.07);
  sill.castShadow = true;
  const sillDrip = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  sillDrip.scale.set(w + 0.26, 0.035, 0.06);
  sillDrip.position.set(0, -h * 0.5 - 0.125, 0.21);
  sillDrip.castShadow = true;
  wg.add(sill, sillDrip);

  if (shutters) {
    const shW = w * 0.44;
    for (const side of [-1, 1]) {
      // Thicker boarded shutter + two battens (F3), as one small yawed group.
      const shGroup = new THREE.Group();
      shGroup.position.set(side * (w * 0.5 + shW * 0.5 + 0.08), 0, 0.05);
      shGroup.rotation.y = side * -0.18;
      const sh = new THREE.Mesh(geos.unitBox, shutterMat);
      sh.scale.set(shW, h + 0.06, 0.10);
      sh.castShadow = true;
      shGroup.add(sh);
      for (const by of [0.32]) {
        const batten = new THREE.Mesh(geos.unitBox, shutterMat);
        batten.scale.set(shW * 0.94, 0.06, 0.12);
        batten.position.set(0, by * h, 0);
        batten.castShadow = true;
        shGroup.add(batten);
      }
      wg.add(shGroup);
    }
  }

  if (flowerBox) {
    const box = new THREE.Mesh(geos.unitBox, mats.wood);
    box.scale.set(w + 0.12, 0.18, 0.24);
    box.position.set(0, -h * 0.5 - 0.18, 0.12);
    wg.add(box);

    // Tiny leafy foliage & warm blooms inside flower box
    for (let i = -1; i <= 1; i += 1) {
      const leaf = new THREE.Mesh(geos.smallSphere, mats.ivy);
      leaf.scale.set(0.14, 0.1, 0.12);
      leaf.position.set(i * (w * 0.28), -h * 0.5 - 0.06, 0.14);
      wg.add(leaf);

      const bloom = new THREE.Mesh(geos.smallSphere, i === 0 ? mats.flowerCoral : mats.flowerCream);
      bloom.scale.set(0.065, 0.065, 0.065);
      bloom.position.set(i * (w * 0.28) + 0.03, -h * 0.5 + 0.01, 0.16);
      wg.add(bloom);
    }
  }

  parent.add(wg);
  return wg;
}

/**
 * Reusable helper: adds a hanging warm wrought-iron porch/wharf lantern.
 */
function addHangingLantern(parent, x, y, z, mats, geos) {
  const lg = new THREE.Group();
  lg.position.set(x, y, z);

  const chain = new THREE.Mesh(geos.unitCyl, mats.iron);
  chain.scale.set(0.018, 0.24, 0.018);
  chain.position.y = 0.12;
  const cap = new THREE.Mesh(geos.smallCone, mats.iron);
  cap.scale.set(0.17, 0.13, 0.17);
  cap.position.y = 0.0;
  const glass = new THREE.Mesh(geos.unitCyl, mats.lanternGlow);
  glass.scale.set(0.105, 0.2, 0.105);
  glass.position.y = -0.14;
  const base = new THREE.Mesh(geos.unitCyl, mats.iron);
  base.scale.set(0.12, 0.04, 0.12);
  base.position.y = -0.25;

  lg.add(chain, cap, glass, base);
  parent.add(lg);
  return lg;
}

/**
 * Reusable helper: creates a wooden oak barrel with dark iron hoops.
 */
function addBarrel(parent, x, y, z, scale, mats, geos) {
  const bg = new THREE.Group();
  bg.position.set(x, y, z);
  bg.scale.setScalar(scale);

  const body = new THREE.Mesh(geos.barrelBody, mats.wood);
  body.castShadow = true;
  body.receiveShadow = true;
  bg.add(body);

  for (const hy of [-0.2, 0.2]) {
    const hoop = new THREE.Mesh(geos.barrelHoop, mats.iron);
    hoop.position.y = hy;
    bg.add(hoop);
  }
  parent.add(bg);
  return bg;
}

/**
 * Reusable helper: creates a wooden shipping/fish crate with cross-slat trim.
 */
function addCrate(parent, x, y, z, sx, sy, sz, ry, mats, geos) {
  const cg = new THREE.Group();
  cg.position.set(x, y, z);
  cg.rotation.y = ry;

  const core = new THREE.Mesh(geos.unitBox, mats.plankLight);
  core.scale.set(sx, sy, sz);
  core.castShadow = true;
  core.receiveShadow = true;
  cg.add(core);

  const trimTop = new THREE.Mesh(geos.unitBox, mats.darkWood);
  trimTop.scale.set(sx + 0.04, 0.06, sz + 0.04);
  trimTop.position.y = sy * 0.46;
  const trimBot = new THREE.Mesh(geos.unitBox, mats.darkWood);
  trimBot.scale.set(sx + 0.04, 0.06, sz + 0.04);
  trimBot.position.y = -sy * 0.46;
  cg.add(trimTop, trimBot);

  parent.add(cg);
  return cg;
}

/**
 * Reusable helper: builds a catenary festoon string light between two world points.
 */
function addFestoonStringLights(parent, pStart, pEnd, sag, bulbCount, mats, geos, disposables) {
  const pts = [];
  const segs = 14;
  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    const x = lerp(pStart.x, pEnd.x, t);
    const z = lerp(pStart.z, pEnd.z, t);
    const y = lerp(pStart.y, pEnd.y, t) - Math.sin(t * Math.PI) * sag;
    pts.push(new THREE.Vector3(x, y, z));
  }
  const curve = new THREE.CatmullRomCurve3(pts);
  const cableGeo = new THREE.TubeGeometry(curve, 16, 0.018, 5, false);
  const cable = new THREE.Mesh(cableGeo, mats.iron);
  parent.add(cable);
  disposables.push(cableGeo);

  for (let i = 1; i <= bulbCount; i += 1) {
    const t = i / (bulbCount + 1);
    const pt = curve.getPoint(t);
    // Per-bulb world-position hash drives the independent ±10% flicker (M2-4, in-shader).
    const bulbSeed = (((pt.x * 0.1031 + pt.z * 0.1137 + 0.47) % 1) + 1) % 1;
    const bulb = new THREE.Mesh(geos.bulbSphere, mats.festoonGlow);
    bulb.userData.nightSeed = bulbSeed;
    nightFestoonRegistry.push(bulbSeed);
    bulb.scale.setScalar(0.085);
    bulb.position.set(pt.x, pt.y - 0.08, pt.z);
    parent.add(bulb);
  }
}

/**
 * Builds a handcrafted pointed-bow clinker wooden fishing skiff geometry (DoubleSide solid hull).
 */
function createClinkerBoatGeometry(length = 4.6, beam = 1.95, depth = 0.72) {
  const stations = 18;
  const profilePts = 10; // across hull section from port gunwale -> keel -> starboard gunwale
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= stations; i += 1) {
    const u = i / stations; // 0 = stern, 1 = bow
    const z = (u - 0.5) * length;
    // Pointed bow, gently tapered transom/double-ended skiff
    const bowTaper = Math.sin(Math.pow(u, 0.78) * Math.PI);
    const halfW = (beam * 0.5) * Math.pow(Math.max(bowTaper, 0.0), 0.72);
    // Graceful upward sheer curve at bow & stern
    const sheerY = 0.14 * Math.pow((u - 0.48) * 2.0, 2.0) + (u > 0.5 ? (u - 0.5) * 0.18 : 0);
    const localDepth = depth * (0.35 + 0.65 * Math.pow(Math.max(bowTaper, 0.0), 0.5));

    for (let j = 0; j <= profilePts; j += 1) {
      const v = j / profilePts; // 0..1 across section
      const s = (v - 0.5) * 2.0; // -1..+1
      const absS = Math.abs(s);
      // Rounded clinker hull section with subtle chine
      const x = s * halfW;
      const y = sheerY - localDepth * Math.pow(Math.max(1 - absS * absS, 0), 0.62);
      positions.push(x, y, z);
      uvs.push(u, v);
    }
  }

  const stride = profilePts + 1;
  for (let i = 0; i < stations; i += 1) {
    for (let j = 0; j < profilePts; j += 1) {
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
 * Builds an individual sculpted clinker fishing skiff with inner ribs, slatted floorboards,
 * gunwale trim, thwarts, oars in oarlocks, bow lantern & coiled net.
 */
function createDetailedRowboat(mats, geos, disposables, { hullColor = '#8f462f', accentColor = '#e7dac4', scale = 1.0 } = {}) {
  const boat = new THREE.Group();
  boat.scale.setScalar(scale);

  const hullMat = new THREE.MeshStandardMaterial({
    color: hullColor,
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const trimMat = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.68 });
  disposables.push(hullMat, trimMat);

  const hullGeo = createClinkerBoatGeometry(4.65, 2.0, 0.74);
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.position.y = 0.44;
  hull.castShadow = true;
  hull.receiveShadow = true;
  boat.add(hull);
  disposables.push(hullGeo);

  // Slatted wooden inner floorboards
  for (let s = -2; s <= 2; s += 1) {
    const slat = new THREE.Mesh(geos.unitBox, mats.darkWood);
    const len = 3.15 - Math.abs(s) * 0.42;
    slat.scale.set(0.16, 0.04, len);
    slat.position.set(s * 0.21, 0.04, -0.05);
    slat.receiveShadow = true;
    boat.add(slat);
  }

  // Painted sheer gunwale rail curves (port & starboard)
  for (const side of [-1, 1]) {
    const railPts = [];
    for (let i = 0; i <= 14; i += 1) {
      const u = i / 14;
      const z = (u - 0.5) * 4.65;
      const bowTaper = Math.sin(Math.pow(u, 0.78) * Math.PI);
      const halfW = 1.0 * Math.pow(Math.max(bowTaper, 0.0), 0.72);
      const sheerY = 0.45 + 0.14 * Math.pow((u - 0.48) * 2.0, 2.0) + (u > 0.5 ? (u - 0.5) * 0.18 : 0);
      railPts.push(new THREE.Vector3(side * halfW, sheerY, z));
    }
    const railGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPts), 16, 0.055, 6, false);
    const rail = new THREE.Mesh(railGeo, trimMat);
    rail.castShadow = true;
    boat.add(rail);
    disposables.push(railGeo);
  }

  // Bow & stern deck triangles + 3 wooden thwart seats
  const seatSpecs = [
    { z: 1.55, w: 0.9, d: 0.52, y: 0.42 }, // bow foredeck
    { z: 0.48, w: 1.72, d: 0.36, y: 0.34 }, // forward thwart
    { z: -0.62, w: 1.62, d: 0.36, y: 0.34 }, // aft thwart
    { z: -1.55, w: 0.92, d: 0.46, y: 0.42 }, // stern seat
  ];
  for (const st of seatSpecs) {
    const seat = new THREE.Mesh(geos.unitBox, mats.plankLight);
    seat.scale.set(st.w, 0.075, st.d);
    seat.position.set(0, st.y, st.z);
    seat.castShadow = true;
    seat.receiveShadow = true;
    boat.add(seat);
  }

  // Carved stempost finial at bow
  const stem = new THREE.Mesh(geos.unitBox, trimMat);
  stem.scale.set(0.08, 0.38, 0.14);
  stem.position.set(0, 0.62, 2.24);
  stem.rotation.x = 0.25;
  boat.add(stem);

  // Pair of wooden oars resting diagonally inside thwarts
  for (const side of [-1, 1]) {
    const oar = new THREE.Group();
    const shaft = new THREE.Mesh(geos.unitCyl, trimMat);
    shaft.rotation.x = Math.PI / 2;
    shaft.scale.set(0.032, 2.65, 0.032);
    const blade = new THREE.Mesh(geos.unitBox, mats.plankLight);
    blade.scale.set(0.18, 0.03, 0.62);
    blade.position.set(0, 0, -1.25);
    oar.add(shaft, blade);
    oar.position.set(side * 0.56, 0.44, -0.08);
    oar.rotation.y = side * -0.14;
    oar.rotation.x = 0.04;
    boat.add(oar);
  }

  // Coiled fishing net & small glowing brass lantern tucked in the bow
  const netBundle = new THREE.Mesh(geos.smallSphere, mats.rope);
  netBundle.scale.set(0.32, 0.16, 0.36);
  netBundle.position.set(-0.22, 0.16, 1.05);
  boat.add(netBundle);

  const bowLamp = new THREE.Mesh(geos.unitCyl, mats.lanternGlow);
  bowLamp.scale.set(0.07, 0.14, 0.07);
  bowLamp.position.set(0.0, 0.54, 1.72);
  const bowLampCap = new THREE.Mesh(geos.smallCone, mats.iron);
  bowLampCap.scale.set(0.11, 0.08, 0.11);
  bowLampCap.position.set(0.0, 0.63, 1.72);
  boat.add(bowLamp, bowLampCap);

  return boat;
}

/**
 * Shared animated chimney smoke system (serves Keeper's Cottage + Fishing Village chimneys)
 * using a custom per-particle lifecycle shader (smooth fade-in, gradual expansion, wispy dissolve).
 */
function createChimneySmokeSystem(chimneyAnchors, textures, disposables) {
  const puffsPerChimney = 26;
  const total = chimneyAnchors.length * puffsPerChimney;
  const positions = new Float32Array(total * 3);
  const lives = new Float32Array(total);
  const sizes = new Float32Array(total);
  const seeds = new Float32Array(total * 4); // phase, speed, driftX, driftZ
  const rng = createRng(77412);

  for (let i = 0; i < total; i += 1) {
    seeds[i * 4] = (i % puffsPerChimney) / puffsPerChimney + rng() * 0.03;
    seeds[i * 4 + 1] = lerp(0.13, 0.19, rng());
    seeds[i * 4 + 2] = lerp(-0.26, 0.34, rng());
    seeds[i * 4 + 3] = lerp(-0.26, 0.26, rng());
    sizes[i] = lerp(1.6, 2.5, rng());
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aLife', new THREE.BufferAttribute(lives, 1));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

  const uniforms = {
    uMap: { value: textures?.mistSprite || null },
    uColor: { value: new THREE.Color('#e8e4dc') },
    uOpacity: { value: 0.28 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aLife;
      attribute float aSize;
      varying float vAlpha;
      void main() {
        float fadeIn = smoothstep(0.0, 0.16, aLife);
        float fadeOut = 1.0 - smoothstep(0.45, 1.0, aLife);
        vAlpha = fadeIn * fadeOut;
        float expansion = mix(0.55, 1.95, aLife);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * expansion * (195.0 / max(-mvPos.z, 1.0)), 2.0, 64.0);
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

  const points = new THREE.Points(geo, mat);
  points.name = 'ChimneySmokePlumes';
  points.renderOrder = 3;
  disposables.push(geo, mat);

  function update(elapsedTime, celestial) {
    const warmAmt = celestial.nightLightsIntensity * 0.65 + celestial.sunsetFactor * 0.45;
    uniforms.uColor.value.setRGB(
      lerp(0.92, 1.0, clamp(warmAmt, 0, 1)),
      lerp(0.92, 0.80, clamp(warmAmt, 0, 1)),
      lerp(0.94, 0.64, clamp(warmAmt, 0, 1)),
      THREE.SRGBColorSpace,
    );
    uniforms.uOpacity.value = lerp(0.2, 0.3, celestial.dayFactor * 0.5 + celestial.sunsetFactor * 0.5);

    const attr = geo.attributes.position;
    const lifeAttr = geo.attributes.aLife;
    let idx = 0;
    for (let c = 0; c < chimneyAnchors.length; c += 1) {
      const ch = chimneyAnchors[c];
      for (let p = 0; p < puffsPerChimney; p += 1) {
        const ph = seeds[idx * 4];
        const spd = seeds[idx * 4 + 1];
        const dx = seeds[idx * 4 + 2];
        const dz = seeds[idx * 4 + 3];
        const cycle = (elapsedTime * spd + ph) % 1.0;
        lifeAttr.setX(idx, cycle);

        const rise = cycle * ch.height;
        const sway = Math.sin(elapsedTime * 1.1 + ph * 6.28 + cycle * 4.0) * 0.26 * cycle;
        const x = ch.x + cycle * (1.25 + dx) + sway;
        const y = ch.y + rise;
        const z = ch.z + cycle * (-0.85 + dz) + sway * 0.6;
        attr.setXYZ(idx, x, y, z);
        idx += 1;
      }
    }
    attr.needsUpdate = true;
    lifeAttr.needsUpdate = true;
  }

  return { points, update };
}

/**
 * M2-4 night life: pre-rendered warm radial glow decals grounding lanterns, windows and the
 * campfire with cheap additive light pools — zero real PointLights, one InstancedMesh draw call.
 * Opacity is driven per-frame from nightLightsIntensity (invisible in daylight → no dusk残留).
 */
function createWarmGlowDecalTexture(disposables) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  grad.addColorStop(0, 'rgba(255, 214, 150, 1)');
  grad.addColorStop(0.4, 'rgba(255, 164, 82, 0.55)');
  grad.addColorStop(1, 'rgba(255, 120, 40, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  disposables.push(tex);
  return tex;
}

function createWarmGlowDecals(placements, disposables, { name = 'WarmGlowPools' } = {}) {
  if (!placements || placements.length === 0) return null;
  const tex = createWarmGlowDecalTexture(disposables);
  const geo = new THREE.PlaneGeometry(2, 2);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  disposables.push(geo, mat);

  const inst = new THREE.InstancedMesh(geo, mat, placements.length);
  disposables.push(inst);
  inst.name = name;
  inst.renderOrder = 2;

  const up = new THREE.Vector3(0, 1, 0);
  const normalVec = new THREE.Vector3();
  const quatAlign = new THREE.Quaternion();
  const quatYaw = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const mat4 = new THREE.Matrix4();
  const tint = new THREE.Color();

  for (let i = 0; i < placements.length; i += 1) {
    const p = placements[i];
    const groundY = getIslandHeight(p.x, p.z);
    const n = getIslandNormal(p.x, p.z, Math.max(0.5, Math.max(p.rx, p.rz ?? p.rx) * 0.3));
    normalVec.set(n[0], n[1], n[2]).normalize();
    quatAlign.setFromUnitVectors(up, normalVec);
    quatYaw.setFromAxisAngle(up, p.yaw || 0);
    quatAlign.multiply(quatYaw);
    const lift = (p.yOffset !== undefined ? p.yOffset : 0.075) + 0.028;
    pos.set(p.x + normalVec.x * lift, groundY + normalVec.y * lift, p.z + normalVec.z * lift);
    scale.set(p.rx, 1, p.rz ?? p.rx);
    mat4.compose(pos, quatAlign, scale);
    inst.setMatrixAt(i, mat4);
    tint.setRGB(p.tint[0] * (p.boost || 1), p.tint[1] * (p.boost || 1), p.tint[2] * (p.boost || 1), THREE.SRGBColorSpace);
    inst.setColorAt(i, tint);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  return { inst, mat };
}

/**
 * Collapses repeated static architectural meshes sharing (geometry, material, shadow flags)
 * into InstancedMeshes in world space — cutting hundreds of static draw calls while preserving
 * exact transforms and keeping animated subtrees (userData.dynamic = true) untouched.
 */
function batchStaticArchitectureMeshes(root, disposables = null) {
  root.updateMatrixWorld(true);
  const buckets = new Map();

  function walk(obj) {
    if (obj.userData && obj.userData.dynamic) return;
    if (obj.isMesh && !obj.isInstancedMesh && obj.geometry && obj.material && !Array.isArray(obj.material)) {
      if (obj.material.aoMap) {
        ensureUv1(obj.geometry);
      }
      const key = `${obj.geometry.uuid}|${obj.material.uuid}|${obj.castShadow ? 1 : 0}|${obj.receiveShadow ? 1 : 0}|${obj.renderOrder}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(obj);
    }
    const children = obj.children;
    for (let i = 0; i < children.length; i += 1) {
      walk(children[i]);
    }
  }
  walk(root);

  const batchGroup = new THREE.Group();
  batchGroup.name = 'BatchedStaticArchitecture';

  for (const meshes of buckets.values()) {
    if (meshes.length < 2) continue;
    const sample = meshes[0];
    const inst = new THREE.InstancedMesh(sample.geometry, sample.material, meshes.length);
    inst.castShadow = sample.castShadow;
    inst.receiveShadow = sample.receiveShadow;
    inst.renderOrder = sample.renderOrder;
    // M2-4 night life: collapse per-mesh night seeds (window panes / festoon bulbs) into a
    // per-instance attribute so one shared material keeps its staggered shut-offs & flickers.
    if (
      sample.geometry.userData.nightSeedExclusive &&
      meshes.every((m) => typeof m.userData.nightSeed === 'number') &&
      !sample.geometry.getAttribute('aNightSeed')
    ) {
      const seeds = new Float32Array(meshes.length);
      for (let i = 0; i < meshes.length; i += 1) seeds[i] = meshes[i].userData.nightSeed;
      sample.geometry.setAttribute('aNightSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    }
    for (let i = 0; i < meshes.length; i += 1) {
      inst.setMatrixAt(i, meshes[i].matrixWorld);
      if (meshes[i].parent) {
        meshes[i].parent.remove(meshes[i]);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (disposables) disposables.push(inst);
    batchGroup.add(inst);
  }

  if (batchGroup.children.length > 0) {
    root.add(batchGroup);
  }
}

/**
 * Builds all handcrafted Sprint 2 architecture, fishing village, jetty/boats,
 * campfire camp, coastal path, creek footbridge & shoreline life details.
 */
export function createArchitecture(textures, disposables, quality = null, options = {}) {
  const beamConfig = getLightBeamConfig(quality?.tier || 'high');
  // QA hook (?beam=cone|volumetric) for same-machine A/B captures; defaults to the tier config.
  const beamModeOverride =
    options.beamMode === 'cone' || options.beamMode === 'volumetric' ? options.beamMode : null;
  const volumetricBeamMode = (beamModeOverride || beamConfig.mode) === 'volumetric';
  // Reset the dev geometry registry per build so repeated builds/tests never accumulate records.
  resetSceneGeometryLog();
  nightWindowSeedCounter = 0;
  nightWindowRegistry.length = 0;
  nightFestoonRegistry.length = 0;
  const group = new THREE.Group();
  group.name = 'TideIsleArchitecture';

  // ---- Shared Reusable Geometries (all equipped with uv1 for ORM aoMap) ----
  const geos = {
    unitBox: ensureUv1(new THREE.BoxGeometry(1, 1, 1)),
    unitCyl: ensureUv1(new THREE.CylinderGeometry(1, 1, 1, 10)),
    smallCone: ensureUv1(new THREE.ConeGeometry(1, 1, 8)),
    smallSphere: ensureUv1(new THREE.SphereGeometry(1, 8, 6)),
    barrelBody: ensureUv1(new THREE.CylinderGeometry(0.24, 0.22, 0.66, 10)),
    barrelHoop: ensureUv1(new THREE.TorusGeometry(0.245, 0.018, 5, 12)),
    // Dedicated geometries for night-seeded emissive instancing (M2-4): only window panes
    // (paneBox) and festoon bulbs (bulbSphere) use these, so the batcher can safely attach
    // the per-instance aNightSeed InstancedBufferAttribute without cross-bucket aliasing.
    paneBox: ensureUv1(new THREE.BoxGeometry(1, 1, 1)),
    bulbSphere: ensureUv1(new THREE.SphereGeometry(1, 8, 6)),
    roofShingle: ensureUv1(createRoofShingleGeometry()),
  };
  geos.paneBox.userData.nightSeedExclusive = true;
  geos.bulbSphere.userData.nightSeedExclusive = true;
  geos.barrelHoop.rotateX(Math.PI / 2);
  disposables.push(...Object.values(geos));

  // ---- Shared Handcrafted PBR Materials (powered by textureForge Lite ORM + detail normal + weathering) ----
  const masonryMap = textures?.masonry?.map || null;
  const masonryNorm = textures?.masonry?.normalMap || null;
  const masonryRough = textures?.masonry?.roughnessMap || null;
  const masonryAo = textures?.masonry?.aoMap || null;
  const roofMap = textures?.roofTiles?.map || null;
  const roofNorm = textures?.roofTiles?.normalMap || null;
  const roofRough = textures?.roofTiles?.roughnessMap || null;
  const roofAo = textures?.roofTiles?.aoMap || null;
  const woodMap = textures?.wood?.map || null;
  const woodNorm = textures?.wood?.normalMap || null;
  const woodRough = textures?.wood?.roughnessMap || null;
  const woodAo = textures?.wood?.aoMap || null;
  const woodWeathMap = textures?.woodWeathered?.map || woodMap;
  const woodWeathNorm = textures?.woodWeathered?.normalMap || woodNorm;
  const woodWeathRough = textures?.woodWeathered?.roughnessMap || woodRough;
  const woodWeathAo = textures?.woodWeathered?.aoMap || woodAo;
  const plasterMap = textures?.plaster?.map || null;
  const plasterNorm = textures?.plaster?.normalMap || null;
  const plasterRough = textures?.plaster?.roughnessMap || null;
  const plasterAo = textures?.plaster?.aoMap || null;
  const plasterWarmMap = textures?.plasterWarm?.map || plasterMap;
  const plasterWarmNorm = textures?.plasterWarm?.normalMap || plasterNorm;
  const plasterWarmRough = textures?.plasterWarm?.roughnessMap || plasterRough;
  const plasterWarmAo = textures?.plasterWarm?.aoMap || plasterAo;
  const detailNorm = textures?.detailNormal || null;

  const mats = {
    masonry: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#a89f92',
        map: masonryMap,
        normalMap: masonryNorm,
        normalScale: new THREE.Vector2(1.05, 1.05),
        roughnessMap: masonryRough,
        aoMap: masonryAo,
        aoMapIntensity: 0.78,
        roughness: 0.90,
      }),
      { detailNormalMap: detailNorm, detailScale: 2.8, detailStrength: 0.22, dirtStrength: 0.24, dirtHeight: 2.2 },
    ),
    stoneTrim: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#beb5a6',
        map: masonryMap,
        normalMap: masonryNorm,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: masonryRough,
        aoMap: masonryAo,
        aoMapIntensity: 0.65,
        roughness: 0.86,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.0, detailStrength: 0.18, dirtStrength: 0.18, dirtHeight: 1.8 },
    ),
    darkStone: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#736f69',
        map: textures?.rock?.map || null,
        normalMap: textures?.rock?.normalMap || null,
        normalScale: new THREE.Vector2(0.88, 0.88),
        roughnessMap: textures?.rock?.roughnessMap || null,
        aoMap: textures?.rock?.aoMap || null,
        aoMapIntensity: 0.75,
        roughness: 0.92,
      }),
      { detailNormalMap: detailNorm, detailScale: 2.5, detailStrength: 0.22, dirtStrength: 0.22, wetStrength: 0.55, wetLevel: 0.9 },
    ),
    stuccoCream: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#ebe2d1',
        map: plasterMap,
        normalMap: plasterNorm,
        normalScale: new THREE.Vector2(0.72, 0.72),
        roughnessMap: plasterRough,
        aoMap: plasterAo,
        aoMapIntensity: 0.62,
        roughness: 0.88,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.4, detailStrength: 0.20, dirtStrength: 0.22, dirtHeight: 1.9 },
    ),
    stuccoOchre: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#d9c39e',
        map: plasterWarmMap,
        normalMap: plasterWarmNorm,
        normalScale: new THREE.Vector2(0.72, 0.72),
        roughnessMap: plasterWarmRough,
        aoMap: plasterWarmAo,
        aoMapIntensity: 0.62,
        roughness: 0.88,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.4, detailStrength: 0.20, dirtStrength: 0.22, dirtHeight: 1.9 },
    ),
    stuccoWhite: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#e5e2da',
        map: plasterMap,
        normalMap: plasterNorm,
        normalScale: new THREE.Vector2(0.76, 0.76),
        roughnessMap: plasterRough,
        aoMap: plasterAo,
        aoMapIntensity: 0.65,
        roughness: 0.89,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.4, detailStrength: 0.20, dirtStrength: 0.24, dirtHeight: 2.0 },
    ),
    roofTerracotta: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#a84f39',
        map: roofMap,
        normalMap: roofNorm,
        normalScale: new THREE.Vector2(1.05, 1.05),
        roughnessMap: roofRough,
        aoMap: roofAo,
        aoMapIntensity: 0.78,
        roughness: 0.80,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.0, detailStrength: 0.16, dirtStrength: 0.16, dirtHeight: 1.0 },
    ),
    roofSlate: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#4e606f',
        map: roofMap,
        normalMap: roofNorm,
        normalScale: new THREE.Vector2(1.05, 1.05),
        roughnessMap: roofRough,
        aoMap: roofAo,
        aoMapIntensity: 0.78,
        roughness: 0.78,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.0, detailStrength: 0.16, dirtStrength: 0.16, dirtHeight: 1.0 },
    ),
    roofCedar: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#75533a',
        map: roofMap,
        normalMap: roofNorm,
        normalScale: new THREE.Vector2(0.95, 0.95),
        roughnessMap: roofRough,
        aoMap: roofAo,
        aoMapIntensity: 0.74,
        roughness: 0.84,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.0, detailStrength: 0.16, dirtStrength: 0.16, dirtHeight: 1.0 },
    ),
    wood: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#6b4b32',
        map: woodMap,
        normalMap: woodNorm,
        normalScale: new THREE.Vector2(0.90, 0.90),
        roughnessMap: woodRough,
        aoMap: woodAo,
        aoMapIntensity: 0.72,
        roughness: 0.86,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.5, detailStrength: 0.18, dirtStrength: 0.18, wetStrength: 0.45, wetLevel: 0.65 },
    ),
    plankLight: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#8f7154',
        map: woodWeathMap,
        normalMap: woodWeathNorm,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughnessMap: woodWeathRough,
        aoMap: woodWeathAo,
        aoMapIntensity: 0.72,
        roughness: 0.86,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.5, detailStrength: 0.18, dirtStrength: 0.18, wetStrength: 0.55, wetLevel: 0.6 },
    ),
    darkWood: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#463324',
        map: woodMap,
        normalMap: woodNorm,
        normalScale: new THREE.Vector2(0.88, 0.88),
        roughnessMap: woodRough,
        aoMap: woodAo,
        aoMapIntensity: 0.74,
        roughness: 0.88,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.5, detailStrength: 0.18, dirtStrength: 0.18, wetStrength: 0.65, wetLevel: 0.65 },
    ),
    boathouseSiding: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#5a6b75',
        map: woodWeathMap,
        normalMap: woodWeathNorm,
        normalScale: new THREE.Vector2(0.92, 0.92),
        roughnessMap: woodWeathRough,
        aoMap: woodWeathAo,
        aoMapIntensity: 0.72,
        roughness: 0.84,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.2, detailStrength: 0.18, dirtStrength: 0.22, wetStrength: 0.45, wetLevel: 0.8 },
    ),
    shutterBlue: new THREE.MeshStandardMaterial({ color: '#45687a', roughness: 0.72 }),
    shutterSage: new THREE.MeshStandardMaterial({ color: '#58755d', roughness: 0.74 }),
    shutterTerracotta: new THREE.MeshStandardMaterial({ color: '#9c4c39', roughness: 0.74 }),
    iron: new THREE.MeshStandardMaterial({ color: '#242a32', roughness: 0.4, metalness: 0.74 }),
    brass: new THREE.MeshStandardMaterial({ color: '#d4a64a', roughness: 0.28, metalness: 0.82 }),
    copper: new THREE.MeshStandardMaterial({ color: '#3b6a61', roughness: 0.36, metalness: 0.6 }),
    rope: new THREE.MeshStandardMaterial({ color: '#c8b187', roughness: 0.95 }),
    awning: new THREE.MeshStandardMaterial({
      map: textures?.awning || null,
      roughness: 0.88,
      side: THREE.DoubleSide,
    }),
    fishingNet: new THREE.MeshStandardMaterial({
      map: textures?.fishingNet || null,
      color: '#dfd2ba',
      transparent: true,
      alphaTest: 0.15,
      roughness: 0.92,
      side: THREE.DoubleSide,
    }),
    ivy: new THREE.MeshStandardMaterial({ color: '#386d31', roughness: 0.84 }),
    flowerCoral: new THREE.MeshStandardMaterial({ color: '#df6956', roughness: 0.72 }),
    flowerCream: new THREE.MeshStandardMaterial({ color: '#f6ebd0', roughness: 0.72 }),
    lifebuoyRed: new THREE.MeshStandardMaterial({ color: '#c84231', roughness: 0.65 }),
    lifebuoyWhite: new THREE.MeshStandardMaterial({ color: '#f3eee4', roughness: 0.65 }),
    floatTeal: new THREE.MeshStandardMaterial({ color: '#439c96', roughness: 0.25, metalness: 0.1 }),
    floatAmber: new THREE.MeshStandardMaterial({ color: '#d98a3c', roughness: 0.35 }),
    glass: new THREE.MeshStandardMaterial({
      color: '#d8edf4',
      roughness: 0.1,
      metalness: 0.18,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    }),
    lensGlow: new THREE.MeshStandardMaterial({
      color: '#fff6d8',
      emissive: new THREE.Color('#ffcb68'),
      emissiveIntensity: 0.85,
      roughness: 0.18,
    }),
    // M2-4: emissive is white; hue comes per-instance from the injected night-seed chunk
    // (warm orange / warm white / candle variants) so one material & one draw call serve
    // every window while still staggering shut-offs 21:45-23:15.
    windowGlow: new THREE.MeshStandardMaterial({
      color: '#4e3f32',
      emissive: new THREE.Color('#ffffff'),
      emissiveIntensity: 0.2,
      roughness: 0.28,
    }),
    lanternGlow: new THREE.MeshStandardMaterial({
      color: '#ffebc2',
      emissive: new THREE.Color('#ffaa3d'),
      emissiveIntensity: 0.6,
      roughness: 0.2,
    }),
    festoonGlow: new THREE.MeshStandardMaterial({
      color: '#fff0cc',
      emissive: new THREE.Color('#ffb54f'),
      emissiveIntensity: 0.5,
      roughness: 0.22,
    }),
  };
  injectNightSeedShader(mats.windowGlow, true);
  injectNightSeedShader(mats.festoonGlow, false);
  disposables.push(...Object.values(mats));

  const chimneyAnchors = [];

  // ---- F3: instanced tiled roofs -------------------------------------------------
  // Every shingle/ridge-cap is a Mesh sharing one 2-triangle geometry, so the final
  // static batcher collapses the whole island into one InstancedMesh per roof material
  // (terracotta / slate / cedar) instead of hundreds of draws.
  const roofTileStats = {
    totalTiles: 0,
    totalRidgeCaps: 0,
    perRoof: {},
    perBuilding: {},
    byMaterial: {},
  };

  function addTiledRoof(
    plate,
    {
      building = 'unknown',
      roof = 'main',
      material = mats.roofTerracotta,
      materialKey = 'terracotta',
      tileWidth = 0.34,
      rowPitch = 0.28,
      tileLength = 0.42,
      margin = 0.06,
      ridgeCaps = true,
      fascia = true,
      seed = 1,
    } = {},
  ) {
    if (!plate || !plate.geometry || !plate.geometry.parameters) return null;
    const parent = plate.parent;
    if (!parent) return null;
    const rng = createRng(seed);
    const params = plate.geometry.parameters;
    const scX = Math.abs(plate.scale.x) || 1;
    const scY = Math.abs(plate.scale.y) || 1;
    const scZ = Math.abs(plate.scale.z) || 1;
    const width = (params.width ?? 1) * scX;
    const thickness = (params.height ?? 0.2) * scY;
    const depth = (params.depth ?? 1) * scZ;

    const q = plate.quaternion;
    const localX = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
    const localY = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
    const localZ = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    // A roof slope is tilted about exactly one local axis: the axis with the larger
    // vertical component runs downhill, the other one runs across the eave.
    const slopeIsX = Math.abs(localX.y) >= Math.abs(localZ.y);
    const slopeAxis = slopeIsX ? localX : localZ;
    const acrossAxis = (slopeIsX ? localZ : localX).clone();
    const downhill = slopeAxis.clone().multiplyScalar(slopeAxis.y > 0 ? -1 : 1);
    const uphill = downhill.clone().negate();
    if (acrossAxis.clone().cross(localY).dot(uphill) < 0) acrossAxis.negate();
    const acrossLen = slopeIsX ? depth : width;
    const slopeLen = slopeIsX ? width : depth;
    const grid = planShingleGrid({ acrossLen, slopeLen, tileWidth, rowPitch, tileLength, margin });

    const frame = new THREE.Group();
    frame.name = `TiledRoof-${building}-${roof}`;
    frame.position.copy(plate.position).addScaledVector(localY, thickness * 0.5 + 0.012);
    frame.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(acrossAxis, localY, uphill));
    parent.add(frame);

    const x0 = -grid.spanAcross * 0.5;
    const zTop = grid.spanSlope * 0.5;
    let tiles = 0;
    for (let row = 0; row < grid.rows; row += 1) {
      const stagger = (row % 2) * grid.stagger * grid.stepX;
      const z = zTop - row * grid.pitch - tileLength * 0.5;
      for (let col = 0; col < grid.cols; col += 1) {
        const x = x0 + (col + 0.5) * grid.stepX + stagger;
        if (Math.abs(x) > acrossLen * 0.5 - margin * 0.25) continue;
        const tile = new THREE.Mesh(geos.roofShingle, material);
        tile.position.set(x, (row % 2) * 0.006, z);
        tile.rotation.y = (rng() - 0.5) * 0.07;
        tile.scale.set(grid.stepX * 1.06, 1, tileLength * (0.96 + rng() * 0.08));
        tile.castShadow = true;
        tile.receiveShadow = true;
        frame.add(tile);
        tiles += 1;
      }
    }

    let caps = 0;
    if (ridgeCaps && grid.spanAcross > 0.2) {
      const capCount = Math.max(1, Math.round(grid.spanAcross / 0.34));
      const capStep = grid.spanAcross / capCount;
      for (let i = 0; i < capCount; i += 1) {
        const cap = new THREE.Mesh(geos.roofShingle, material);
        cap.rotation.y = Math.PI / 2;
        cap.position.set(x0 + capStep * (i + 0.5), 0.05, zTop + 0.03);
        cap.scale.set(0.36, 1, capStep * 1.08);
        cap.castShadow = true;
        cap.receiveShadow = true;
        frame.add(cap);
        caps += 1;
      }
    }

    if (fascia) {
      const eaveCenter = plate.position
        .clone()
        .addScaledVector(localY, thickness * 0.5)
        .addScaledVector(downhill, slopeLen * 0.5 - margin * 0.3);
      const yaw = Math.atan2(-acrossAxis.z, acrossAxis.x);
      const board = new THREE.Mesh(geos.unitBox, mats.wood);
      board.position.copy(eaveCenter).add(new THREE.Vector3(0, -0.07, 0));
      board.rotation.y = yaw;
      board.scale.set(acrossLen * 0.98, 0.15, 0.055);
      board.castShadow = true;
      parent.add(board);
      const drip = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
      drip.position.copy(eaveCenter).add(new THREE.Vector3(0, -0.155, 0));
      drip.rotation.y = yaw;
      drip.scale.set(acrossLen * 0.96, 0.035, 0.09);
      drip.castShadow = true;
      parent.add(drip);
    }

    const key = `${building}:${roof}`;
    roofTileStats.perRoof[key] = { building, roof, material: materialKey, tiles, ridgeCaps: caps, rows: grid.rows, cols: grid.cols };
    const b = roofTileStats.perBuilding[building] || (roofTileStats.perBuilding[building] = { tiles: 0, ridgeCaps: 0, roofs: 0 });
    b.tiles += tiles;
    b.ridgeCaps += caps;
    b.roofs += 1;
    roofTileStats.totalTiles += tiles;
    roofTileStats.totalRidgeCaps += caps;
    roofTileStats.byMaterial[materialKey] = (roofTileStats.byMaterial[materialKey] || 0) + tiles + caps;
    return roofTileStats.perRoof[key];
  }

  // F3 building details: protruding door casing + threshold, and alternating corner quoins.
  // Both use the shared unit box so the static batcher folds them into existing material
  // buckets (no extra draw calls).
  function addDoorCasing(parent, { x, y, z, w, h, depth = 0.13, mat = mats.darkWood, sillMat = mats.stoneTrim }) {
    const jambW = 0.10;
    for (const sx of [-1, 1]) {
      const jamb = new THREE.Mesh(geos.unitBox, mat);
      jamb.scale.set(jambW, h + 0.10, depth);
      jamb.position.set(x + sx * (w * 0.5 + jambW * 0.5), y, z);
      jamb.castShadow = true;
      parent.add(jamb);
    }
    const header = new THREE.Mesh(geos.unitBox, mat);
    header.scale.set(w + jambW * 2, 0.13, depth + 0.03);
    header.position.set(x, y + h * 0.5 + 0.065, z);
    header.castShadow = true;
    parent.add(header);
    const threshold = new THREE.Mesh(geos.unitBox, sillMat);
    threshold.scale.set(w + jambW * 2 + 0.08, 0.07, depth + 0.18);
    threshold.position.set(x, y - h * 0.5 - 0.035, z + 0.02);
    threshold.castShadow = true;
    parent.add(threshold);
  }

  function addQuoins(parent, { cx, cz, nx, nz, y0, count = 7, step = 0.27, wide = 0.46, narrow = 0.16, mat = mats.stoneTrim }) {
    for (let i = 0; i < count; i += 1) {
      const long = i % 2 === 0;
      const q = new THREE.Mesh(geos.unitBox, mat);
      q.scale.set(long ? wide : narrow, step * 0.8, long ? narrow : wide);
      q.position.set(
        cx - nx * (long ? wide * 0.33 : -0.02),
        y0 + i * step,
        cz - nz * (long ? -0.02 : wide * 0.33),
      );
      q.castShadow = true;
      parent.add(q);
    }
  }

  // ============================================================================
  // 1. HERO LANDMARK: SCULPTED CLIFFSIDE LIGHTHOUSE (LANDMARKS.lighthouse)
  // ============================================================================
  const lhPos = LANDMARKS.lighthouse;
  const lhY = getIslandHeight(lhPos.x, lhPos.z);
  const towerGroup = new THREE.Group();
  towerGroup.name = 'SculptedLighthouse';
  towerGroup.position.set(lhPos.x, lhY - 0.55, lhPos.z);
  group.add(towerGroup);

  // F3: the tower shaft is built as independent red/white material bands (48 radial
  // segments) instead of one painted canvas texture, so each band shades and weathers
  // on its own. Radii still interpolate the original rBot -> rTop taper exactly.
  const SHAFT_SEGMENTS = 48;
  const lhBandMaterials = {
    white: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#efe9db',
        normalMap: plasterNorm,
        normalScale: new THREE.Vector2(0.62, 0.62),
        roughnessMap: plasterRough,
        aoMap: plasterAo,
        aoMapIntensity: 0.52,
        roughness: 0.84,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.1, detailStrength: 0.16, dirtStrength: 0.20, dirtBaseY: 5.0, dirtHeight: 5.5 },
    ),
    red: enhanceMaterial(
      new THREE.MeshStandardMaterial({
        color: '#b23a2a',
        normalMap: plasterNorm,
        normalScale: new THREE.Vector2(0.62, 0.62),
        roughnessMap: plasterRough,
        aoMap: plasterAo,
        aoMapIntensity: 0.52,
        roughness: 0.80,
      }),
      { detailNormalMap: detailNorm, detailScale: 3.1, detailStrength: 0.16, dirtStrength: 0.22, dirtBaseY: 5.0, dirtHeight: 5.5 },
    ),
  };
  disposables.push(lhBandMaterials.white, lhBandMaterials.red);

  // Tiered octagonal carved stone masonry plinth + deep retaining skirt (eliminates downhill overhang)
  const plinthRetainGeo = ensureUv1(new THREE.CylinderGeometry(3.82, 4.55, 2.35, 8));
  const plinthRetain = new THREE.Mesh(plinthRetainGeo, mats.masonry);
  plinthRetain.position.y = -0.95;
  plinthRetain.castShadow = true;
  plinthRetain.receiveShadow = true;
  towerGroup.add(plinthRetain);
  recordSceneStructure('lighthouse-plinth', {
    shape: 'circle',
    category: 'plinth',
    x: lhPos.x,
    z: lhPos.z,
    radius: 4.55,
  });

  const plinthFootGeo = ensureUv1(new THREE.CylinderGeometry(3.2, 3.85, 1.35, 8));
  const plinthFoot = new THREE.Mesh(plinthFootGeo, mats.masonry);
  plinthFoot.position.y = 0.65;
  plinthFoot.castShadow = true;
  plinthFoot.receiveShadow = true;
  towerGroup.add(plinthFoot);

  const plinthUpperGeo = ensureUv1(new THREE.CylinderGeometry(2.62, 3.05, 1.45, 8));
  const plinthUpper = new THREE.Mesh(plinthUpperGeo, mats.masonry);
  plinthUpper.position.y = 1.95;
  plinthUpper.castShadow = true;
  plinthUpper.receiveShadow = true;
  towerGroup.add(plinthUpper);

  const plinthCorniceGeo = ensureUv1(new THREE.CylinderGeometry(2.74, 2.74, 0.22, 8));
  const plinthCornice = new THREE.Mesh(plinthCorniceGeo, mats.stoneTrim);
  plinthCornice.position.y = 2.68;
  plinthCornice.castShadow = true;
  towerGroup.add(plinthCornice);
  disposables.push(plinthRetainGeo, plinthFootGeo, plinthUpperGeo, plinthCorniceGeo);

  // 8 stone corner buttress pilasters around the plinth
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    const pil = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
    pil.scale.set(0.36, 2.35, 0.44);
    pil.position.set(Math.cos(a) * 2.86, 1.45, Math.sin(a) * 2.86);
    pil.rotation.y = -a + Math.PI * 0.5;
    pil.castShadow = true;
    towerGroup.add(pil);
  }

  // Stone entrance portico, 2.05m wooden door, threshold & curved stone wrap terrace (replaces floating 3 steps!)
  const entryAngle = Math.atan2(LANDMARKS.cottage.z - lhPos.z, LANDMARKS.cottage.x - lhPos.x);
  const entryGroup = new THREE.Group();
  entryGroup.rotation.y = -entryAngle + Math.PI * 0.5;
  towerGroup.add(entryGroup);

  const doorHousing = new THREE.Mesh(geos.unitBox, mats.masonry);
  doorHousing.scale.set(1.62, 2.55, 0.98);
  doorHousing.position.set(0, 1.92, 2.85);
  doorHousing.castShadow = true;
  doorHousing.receiveShadow = true;
  entryGroup.add(doorHousing);

  const doorLintel = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  doorLintel.scale.set(1.88, 0.24, 1.16);
  doorLintel.position.set(0, 3.24, 2.88);
  doorLintel.castShadow = true;
  entryGroup.add(doorLintel);

  const doorSillStone = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  doorSillStone.scale.set(1.52, 0.16, 0.65);
  doorSillStone.position.set(0, 0.72, 3.35);
  doorSillStone.receiveShadow = true;
  entryGroup.add(doorSillStone);

  const doorPanel = new THREE.Mesh(geos.unitBox, mats.wood);
  doorPanel.scale.set(0.95, 2.05, 0.14);
  doorPanel.position.set(0, 1.80, 3.32);
  entryGroup.add(doorPanel);

  // Iron door hinges & brass knob
  for (const hy of [1.22, 2.34]) {
    const strap = new THREE.Mesh(geos.unitBox, mats.iron);
    strap.scale.set(0.58, 0.06, 0.04);
    strap.position.set(-0.18, hy, 3.40);
    entryGroup.add(strap);
  }
  const doorHandle = new THREE.Mesh(geos.smallSphere, mats.brass);
  doorHandle.scale.setScalar(0.055);
  doorHandle.position.set(0.34, 1.72, 3.41);
  entryGroup.add(doorHandle);
  addHangingLantern(entryGroup, 0.68, 2.86, 3.52, mats, geos);

  // Curved wrapped stone entrance landing terrace around SW/S flank of lighthouse plinth
  // Connects door sill (world y=12.55) to the natural southern ridge shoulder (24.9, 6.1, H=12.38)
  const lhTerracePts = [];
  const lhWrapSegs = 6;
  const wrapStartA = entryAngle; // ~2.73 rad (WNW/SW facing cottage)
  const wrapEndA = 2.02; // Stops short of the stair exit on the shoulder terrace
  for (let i = 0; i <= lhWrapSegs; i += 1) {
    const t = i / lhWrapSegs;
    const a = lerp(wrapStartA, wrapEndA, t);
    const rad = lerp(4.15, 4.25, t);
    const wx = lhPos.x + Math.cos(a) * rad;
    const wz = lhPos.z + Math.sin(a) * rad;
    const wy = lerp(lhY - 0.55 + 0.72, 12.38, t); // 12.55 down smoothly to 12.38
    lhTerracePts.push({ x: wx, y: wy, z: wz, a });

    createLandingPad(group, {
      name: `lighthouse-terrace-${i}`,
      x: wx,
      z: wz,
      topY: wy,
      width: 1.35,
      depth: 1.30,
      yaw: -a,
      mat: mats.masonry,
      topMat: mats.stoneTrim,
      geos,
      embed: 1.0,
    });
  }
  // Outer iron safety handrail along the curved lighthouse entrance terrace
  for (let i = 0; i < lhTerracePts.length - 1; i += 1) {
    const p0 = lhTerracePts[i];
    const p1 = lhTerracePts[i + 1];
    const rOff = 0.72;
    createRailingRun(
      group,
      new THREE.Vector3(p0.x + Math.cos(p0.a) * rOff, p0.y, p0.z + Math.sin(p0.a) * rOff),
      new THREE.Vector3(p1.x + Math.cos(p1.a) * rOff, p1.y, p1.z + Math.sin(p1.a) * rOff),
      { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.iron, geos, postSpacing: 1.0 },
    );
  }

  // Ridge Stone Staircase (2 edge-anchored auto-planned flights + cliffside mid landing + lower mid terrace).
  // Descends from the Lighthouse shoulder (24.9,6.1) east to the cliffside mid landing (28.2,7.8), steps down
  // one riser onto a lower terrace at its SW corner, then runs dead-west along the cliff face to the Cottage
  // East Yard (21.8,8.7, terrain H≈9.10; round-4 B moved the foot 0.6m south and raised it 0.20m
  // so the lower treads clear the hillside bulge — dense-sampling burial 0.74m -> 0.19m).
  // Every flight meets every pad face exactly on its normal:
  //  - shoulder and mid landing share one yaw (the centre-to-centre line), so flight 1 is centred on the
  //    shoulder east face and the mid west face;
  //  - the lower terrace's west face is exactly perpendicular to the line down to the yard, so flight 2
  //    leaves it dead-normal. (A single rectangle cannot face both flights: shoulder and yard are only
  //    4.25m apart while the lower flight alone needs >= 5.8m of run, so the route doubles back.)
  const lhShoulderX = 24.9;
  const lhShoulderZ = 6.1;
  const lhShoulderPadW = 1.45;
  const lhShoulderPadD = 1.5; // east face must host the 1.28m flight + 2 x 0.05m end margins
  const lhMidX = 28.2;
  const lhMidZ = 7.8;
  const lhMidPadW = 1.85;
  const lhMidPadD = 2.1;
  const lhRidgeYaw = -Math.atan2(lhMidZ - lhShoulderZ, lhMidX - lhShoulderX);
  const lhShoulderH = getPadTopY(lhShoulderX, lhShoulderZ, lhShoulderPadW, lhShoulderPadD, lhRidgeYaw, 0.12);
  const lhMidY = getPadTopY(lhMidX, lhMidZ, lhMidPadW, lhMidPadD, lhRidgeYaw, 0.12);
  const lhBotX = FOOTPATH_POINTS[18].x;
  const lhBotZ = FOOTPATH_POINTS[18].z;
  // Round-4 B (T8): foot raised 0.20m above the terrain point (see the ridge comment above).
  const lhBotY = getIslandHeight(lhBotX, lhBotZ) + 0.2;

  const lhShoulderPad = {
    name: 'lighthouse-shoulder',
    x: lhShoulderX,
    z: lhShoulderZ,
    topY: lhShoulderH,
    width: lhShoulderPadW,
    depth: lhShoulderPadD,
    yaw: lhRidgeYaw,
  };
  const lhMidPad = {
    name: 'lighthouse-mid',
    x: lhMidX,
    z: lhMidZ,
    topY: lhMidY,
    width: lhMidPadW,
    depth: lhMidPadD,
    yaw: lhRidgeYaw,
  };
  // Lower mid terrace: its west face passes 0.097m west of the mid landing's SW corner (so the first tread and
  // its cheek wall clear the mid landing's base) and its footprint overlaps the mid landing's south-west
  // corner one riser below the mid top (hidden under the mid cap), which is what joins the two levels.
  const lhMidCos = Math.cos(lhRidgeYaw);
  const lhMidSin = Math.sin(lhRidgeYaw);
  const lhMidSWx = lhMidX - lhMidPadW * 0.5 * lhMidCos + lhMidPadD * 0.5 * lhMidSin;
  const lhMidSWz = lhMidZ + lhMidPadW * 0.5 * lhMidSin + lhMidPadD * 0.5 * lhMidCos;
  const lhLowerStartX = lhMidSWx - 0.097;
  const lhLowerStartZ = lhMidSWz + 0.64;
  const lhLowerW = 1.2;
  const lhLowerD = 1.5; // west face hosts the 1.28m flight + end margins
  const lhLowerPhi = Math.atan2(lhBotZ - lhLowerStartZ, lhBotX - lhLowerStartX);
  const lhMidLowerPad = {
    name: 'lighthouse-mid-lower',
    x: lhLowerStartX - lhLowerW * 0.5 * Math.cos(lhLowerPhi),
    z: lhLowerStartZ - lhLowerW * 0.5 * Math.sin(lhLowerPhi),
    topY: lhMidY - ARCH_METRICS.RISER,
    width: lhLowerW,
    depth: lhLowerD,
    yaw: Math.PI - lhLowerPhi,
  };
  createLandingPad(group, {
    ...lhShoulderPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
  });
  createLandingPad(group, {
    ...lhMidPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
    embed: 1.1,
  });
  createLandingPad(group, {
    ...lhMidLowerPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
    embed: 1.1,
  });
  const lhUpperAnchors = resolvePadAnchoredEndpoints(
    { pad: lhShoulderPad, side: 'east' },
    { pad: lhMidPad, side: 'west' },
    1.28,
    { name: 'lighthouse-upper' },
  );
  createStoneStairFlight(group, {
    name: 'lighthouse-upper',
    ...lhUpperAnchors,
    width: 1.28,
    mats,
    geos,
    railMat: mats.iron,
    sideWalls: true,
    railLeft: true,
    railRight: false,
    // The whole flight lies on the lighthouse plinth terrace: a short skirt is enough, and it keeps the
    // tread blocks from burrowing into the plinth masonry.
    embed: 0.15,
  });
  const lhLowerAnchors = resolvePadAnchoredEndpoints(
    { pad: lhMidLowerPad, side: 'west' },
    { x: lhBotX, z: lhBotZ, y: lhBotY },
    1.28,
    { name: 'lighthouse-lower' },
  );
  createStoneStairFlight(group, {
    name: 'lighthouse-lower',
    ...lhLowerAnchors,
    targetRiser: 0.185,
    width: 1.28,
    mats,
    geos,
    railMat: mats.iron,
    sideWalls: true,
    // Round-4 A3: right cheek wall omitted — after the lhBot nudge its wall grazed lighthouse-upper's
    // cheek wall at the mid-lower pad corner (0.012m).
    wallRight: false,
    railLeft: true,
    railRight: false,
  });

  // Main tapered masonry tower shaft (rBottom=2.45 -> rTop=1.55, y=2.65..13.85), 48 segments,
  // split into six alternating red/white material bands (F3).
  const shaftH = 11.2;
  const shaftBottomY = 2.65;
  const rBot = 2.45;
  const rTop = 1.55;
  const lhBandSpecs = [
    { t0: 0.0, t1: 0.16, tone: 'white' },
    { t0: 0.16, t1: 0.34, tone: 'red' },
    { t0: 0.34, t1: 0.52, tone: 'white' },
    { t0: 0.52, t1: 0.70, tone: 'red' },
    { t0: 0.70, t1: 0.85, tone: 'white' },
    { t0: 0.85, t1: 1.0, tone: 'red' },
  ];
  const lhBandRecords = [];
  const lhBandGeos = { white: [], red: [] };
  lhBandSpecs.forEach((band, i) => {
    const y0 = shaftBottomY + shaftH * band.t0;
    const y1 = shaftBottomY + shaftH * band.t1;
    const r0 = lerp(rBot, rTop, band.t0);
    const r1 = lerp(rBot, rTop, band.t1);
    const bandGeo = new THREE.CylinderGeometry(r1, r0, y1 - y0, SHAFT_SEGMENTS, 1, true);
    bandGeo.translate(0, (y0 + y1) * 0.5, 0);
    lhBandGeos[band.tone].push(bandGeo);
    lhBandRecords.push({ index: i, tone: band.tone, t0: band.t0, t1: band.t1 });
  });
  // One merged mesh per tone: the whole shaft stays at 2 draw calls while red and
  // white keep independent materials.
  for (const tone of ['white', 'red']) {
    const mergedGeo = ensureUv1(mergeIndexedGeometries(lhBandGeos[tone]));
    const bandMesh = new THREE.Mesh(mergedGeo, lhBandMaterials[tone]);
    bandMesh.name = tone === 'white' ? 'LighthouseShaftWhite' : 'LighthouseShaftRed';
    bandMesh.castShadow = true;
    bandMesh.receiveShadow = true;
    bandMesh.userData.bandTone = tone;
    towerGroup.add(bandMesh);
    disposables.push(mergedGeo);
    for (const g of lhBandGeos[tone]) g.dispose();
  }
  group.userData.lighthouse = {
    shaftSegments: SHAFT_SEGMENTS,
    bands: lhBandRecords,
    bandMaterialCount: 2,
  };

  // Decorative stone string-course belt rings around shaft (48 segments to match the shaft)
  for (const beltT of [0.34, 0.68]) {
    const by = shaftBottomY + shaftH * beltT;
    const br = lerp(rBot, rTop, beltT) + 0.04;
    const beltGeo = new THREE.TorusGeometry(br, 0.055, 6, SHAFT_SEGMENTS);
    beltGeo.rotateX(Math.PI / 2);
    const belt = new THREE.Mesh(beltGeo, mats.stoneTrim);
    belt.position.y = by;
    towerGroup.add(belt);
    disposables.push(beltGeo);
  }

  // Projecting stone cornice tucked under the gallery corbels (F3)
  const shaftCorniceGeo = ensureUv1(new THREE.CylinderGeometry(rTop + 0.17, rTop + 0.06, 0.22, SHAFT_SEGMENTS));
  const shaftCornice = new THREE.Mesh(shaftCorniceGeo, mats.stoneTrim);
  shaftCornice.name = 'LighthouseShaftCornice';
  shaftCornice.position.y = shaftBottomY + shaftH - 0.55;
  shaftCornice.castShadow = true;
  towerGroup.add(shaftCornice);
  disposables.push(shaftCorniceGeo);

  // 4 Recessed Arched Windows (flush inside tapered tower contour, never protruding!)
  const archWinSpecs = [
    { t: 0.22, a: 0.55 },
    { t: 0.48, a: 2.25 },
    { t: 0.72, a: -0.78 },
    { t: 0.86, a: 1.15 },
  ];
  const archHalfGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.26, 12, 1, false, 0, Math.PI);
  archHalfGeo.rotateZ(Math.PI / 2);
  archHalfGeo.rotateY(Math.PI / 2);
  disposables.push(archHalfGeo);

  for (const w of archWinSpecs) {
    const wy = shaftBottomY + shaftH * w.t;
    const wr = lerp(rBot, rTop, w.t);
    const wg = new THREE.Group();
    // Place center slightly inside the tapered wall so frame is flush and sill gently catches light
    wg.position.set(Math.cos(w.a) * (wr - 0.11), wy, Math.sin(w.a) * (wr - 0.11));
    wg.rotation.y = -w.a + Math.PI * 0.5;
    // Match tower slope angle
    wg.rotation.x = -Math.atan2(rBot - rTop, shaftH);

    const surround = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
    surround.scale.set(0.56, 0.78, 0.24);
    const archCap = new THREE.Mesh(archHalfGeo, mats.stoneTrim);
    archCap.position.set(0, 0.38, 0);
    archCap.scale.set(1.16, 1.0, 0.92);

    const glassPane = new THREE.Mesh(geos.paneBox, mats.windowGlow);
    glassPane.userData.nightSeed = nextNightWindowSeed();
    glassPane.scale.set(0.4, 0.66, 0.26);
    glassPane.position.z = 0.01;
    const archGlass = new THREE.Mesh(archHalfGeo, mats.windowGlow);
    archGlass.position.set(0, 0.32, 0.01);
    archGlass.scale.set(0.84, 0.84, 1.0);

    const muntin = new THREE.Mesh(geos.unitBox, mats.iron);
    muntin.scale.set(0.035, 0.82, 0.28);
    muntin.position.set(0, 0.08, 0.02);
    const sill = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
    sill.scale.set(0.66, 0.09, 0.22);
    sill.position.set(0, -0.42, 0.08);

    wg.add(surround, archCap, glassPane, archGlass, muntin, sill);
    towerGroup.add(wg);
  }

  // Vertical iron rainwater/conduit pipe + wall mounting rings running along NE flank
  const pipeA = -2.25;
  const pipeCurve = new THREE.LineCurve3(
    new THREE.Vector3(Math.cos(pipeA) * (rBot + 0.06), shaftBottomY + 0.1, Math.sin(pipeA) * (rBot + 0.06)),
    new THREE.Vector3(Math.cos(pipeA) * (rTop + 0.06), shaftBottomY + shaftH - 0.15, Math.sin(pipeA) * (rTop + 0.06)),
  );
  const pipeGeo = new THREE.TubeGeometry(pipeCurve, 8, 0.042, 6, false);
  const pipeMesh = new THREE.Mesh(pipeGeo, mats.iron);
  towerGroup.add(pipeMesh);
  disposables.push(pipeGeo);

  // Clinging coastal ivy / moss patches on lower lighthouse plinth masonry
  const rngLh = createRng(9091);
  for (let i = 0; i < 14; i += 1) {
    const a = rngLh() * Math.PI * 2;
    if (Math.abs(Math.atan2(Math.sin(a - entryAngle), Math.cos(a - entryAngle))) < 0.65) continue;
    const h = lerp(0.55, 2.55, rngLh());
    const rad = lerp(3.35, 2.68, h / 2.65);
    const leaf = new THREE.Mesh(geos.smallSphere, mats.ivy);
    leaf.scale.set(lerp(0.24, 0.45, rngLh()), lerp(0.18, 0.34, rngLh()), lerp(0.16, 0.28, rngLh()));
    leaf.position.set(Math.cos(a) * rad, h, Math.sin(a) * rad);
    towerGroup.add(leaf);
  }

  // Corbelled stone gallery brackets + deck
  const deckY = shaftBottomY + shaftH; // 13.85
  const corbelGeo = new THREE.CylinderGeometry(2.38, 1.56, 0.68, 24);
  const corbel = new THREE.Mesh(corbelGeo, mats.stoneTrim);
  corbel.position.y = deckY - 0.12;
  corbel.castShadow = true;
  const deckGeo = new THREE.CylinderGeometry(2.52, 2.46, 0.28, 24);
  const deck = new THREE.Mesh(deckGeo, mats.masonry);
  deck.position.y = deckY + 0.32;
  deck.castShadow = true;
  deck.receiveShadow = true;
  towerGroup.add(corbel, deck);
  disposables.push(corbelGeo, deckGeo);

  // 16 carved stone corbel brackets under gallery overhang
  for (let i = 0; i < 16; i += 1) {
    const a = (i / 16) * Math.PI * 2;
    const br = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
    br.scale.set(0.16, 0.56, 0.42);
    br.position.set(Math.cos(a) * 1.98, deckY - 0.08, Math.sin(a) * 1.98);
    br.rotation.y = -a + Math.PI * 0.5;
    br.rotation.x = 0.42;
    towerGroup.add(br);
  }

  // Wrought-iron compliant gallery balustrade (1.08m above deck top, 3 rings incl. kickboard + 32 balusters)
  for (const [ry, tubeR] of [[deckY + 0.52, 0.045], [deckY + 1.02, 0.032], [deckY + 1.54, 0.055]]) {
    const rGeo = new THREE.TorusGeometry(2.36, tubeR, 7, 32);
    rGeo.rotateX(Math.PI / 2);
    const ring = new THREE.Mesh(rGeo, mats.iron);
    ring.position.y = ry;
    towerGroup.add(ring);
    disposables.push(rGeo);
  }
  for (let i = 0; i < 32; i += 1) {
    const a = (i / 32) * Math.PI * 2;
    const post = new THREE.Mesh(geos.unitCyl, mats.iron);
    const isMajor = i % 2 === 0;
    post.scale.set(isMajor ? 0.036 : 0.022, 1.12, isMajor ? 0.036 : 0.022);
    post.position.set(Math.cos(a) * 2.36, deckY + 1.00, Math.sin(a) * 2.36);
    towerGroup.add(post);
  }

  // Lantern room iron drum, glass glazing, vertical & diagonal mullions
  const lanternBaseGeo = new THREE.CylinderGeometry(1.48, 1.54, 0.86, 16);
  const lanternBase = new THREE.Mesh(lanternBaseGeo, mats.iron);
  lanternBase.position.y = deckY + 0.82;
  lanternBase.castShadow = true;
  towerGroup.add(lanternBase);

  const glassGeo = new THREE.CylinderGeometry(1.4, 1.4, 1.98, 18, 1, true);
  const glass = new THREE.Mesh(glassGeo, mats.glass);
  glass.position.y = deckY + 2.22;
  glass.renderOrder = 2;
  towerGroup.add(glass);

  const upperRingGeo = new THREE.TorusGeometry(1.44, 0.06, 8, 24);
  upperRingGeo.rotateX(Math.PI / 2);
  const upperRing = new THREE.Mesh(upperRingGeo, mats.iron);
  upperRing.position.y = deckY + 3.2;
  towerGroup.add(upperRing);
  disposables.push(lanternBaseGeo, glassGeo, upperRingGeo);

  for (let i = 0; i < 10; i += 1) {
    const a = (i / 10) * Math.PI * 2;
    const m = new THREE.Mesh(geos.unitCyl, mats.iron);
    m.scale.set(0.04, 2.02, 0.04);
    m.position.set(Math.cos(a) * 1.42, deckY + 2.22, Math.sin(a) * 1.42);
    towerGroup.add(m);
  }

  // Rotating Fresnel Lens Assembly + Dual Volumetric Beams (marked dynamic so batcher skips it)
  const beamRig = new THREE.Group();
  beamRig.userData.dynamic = true;
  beamRig.position.y = deckY + 2.22;
  towerGroup.add(beamRig);

  const lensCoreGeo = new THREE.OctahedronGeometry(0.68, 2);
  const lensCore = new THREE.Mesh(lensCoreGeo, mats.lensGlow);
  beamRig.add(lensCore);

  // Stacked brass Fresnel prism rings & bullseye frames rotating with the beam
  const prismRingGeo = new THREE.TorusGeometry(0.78, 0.045, 7, 20);
  prismRingGeo.rotateX(Math.PI / 2);
  for (const py of [-0.42, -0.14, 0.14, 0.42]) {
    const pr = new THREE.Mesh(prismRingGeo, mats.brass);
    pr.position.y = py;
    pr.scale.setScalar(1.0 - Math.abs(py) * 0.32);
    beamRig.add(pr);
  }
  const bullseyeGeo = new THREE.TorusGeometry(0.42, 0.04, 6, 16);
  for (const bz of [-0.76, 0.76]) {
    const be = new THREE.Mesh(bullseyeGeo, mats.brass);
    be.position.z = bz;
    beamRig.add(be);
  }
  disposables.push(lensCoreGeo, prismRingGeo, bullseyeGeo);

  const beamGeo = new THREE.ConeGeometry(5.6, 54, 24, 1, true);
  beamGeo.translate(0, -27, 0);
  beamGeo.rotateX(-Math.PI / 2);
  disposables.push(beamGeo);

  // High: volumetric ray-march materials (one per beam so apex/axis stay independent).
  // Medium/Low: the original shared additive cone material.
  let beamMat = null;
  const volumetricBeams = [];
  if (volumetricBeamMode) {
    for (let i = 0; i < 2; i += 1) {
      const volMat = createVolumetricBeamMaterial(beamConfig);
      disposables.push(volMat);
      const beam = new THREE.Mesh(beamGeo, volMat);
      beam.name = `LighthouseBeam${i}`;
      beam.rotation.x = -0.08;
      beam.rotation.y = i === 0 ? 0 : Math.PI;
      beam.renderOrder = 3;
      beamRig.add(beam);
      volumetricBeams.push({ mesh: beam, material: volMat });
    }
  } else {
    beamMat = createBeamMaterial();
    disposables.push(beamMat);
    // Negative X rotation dips the -Z cone mouth gently downward toward the ocean surface
    const beam1 = new THREE.Mesh(beamGeo, beamMat);
    beam1.name = 'LighthouseBeam0';
    beam1.rotation.x = -0.08;
    beam1.renderOrder = 3;
    const beam2 = new THREE.Mesh(beamGeo, beamMat);
    beam2.name = 'LighthouseBeam1';
    beam2.rotation.y = Math.PI;
    beam2.rotation.x = -0.08;
    beam2.renderOrder = 3;
    beamRig.add(beam1, beam2);
  }

  // Ribbed Verdigris Copper Cupola Dome + Brass Vent Ball + Weathervane Finial
  const domeGeo = new THREE.SphereGeometry(1.52, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.56);
  const dome = new THREE.Mesh(domeGeo, mats.copper);
  dome.position.y = deckY + 3.16;
  dome.castShadow = true;
  towerGroup.add(dome);

  const ventBallGeo = new THREE.SphereGeometry(0.28, 12, 10);
  const ventBall = new THREE.Mesh(ventBallGeo, mats.brass);
  ventBall.position.y = deckY + 4.78;
  const spireGeo = new THREE.ConeGeometry(0.08, 1.15, 8);
  const spire = new THREE.Mesh(spireGeo, mats.iron);
  spire.position.y = deckY + 5.45;
  const vaneBar = new THREE.Mesh(geos.unitBox, mats.brass);
  vaneBar.scale.set(0.92, 0.05, 0.04);
  vaneBar.position.y = deckY + 5.38;
  towerGroup.add(ventBall, spire, vaneBar);
  disposables.push(domeGeo, ventBallGeo, spireGeo);

  // Low curved stone cliffside parapet wall framing the eastern seaward edge of the lighthouse plateau
  for (let i = 0; i < 8; i += 1) {
    const a = -1.15 + (i / 7) * 2.25;
    const wx = lhPos.x + Math.cos(a) * 4.5;
    const wz = lhPos.z + Math.sin(a) * 4.5;
    const wy = getIslandHeight(wx, wz);
    const seg = new THREE.Mesh(geos.unitBox, mats.masonry);
    seg.scale.set(0.55, 0.92, 1.48);
    seg.position.set(wx, wy + 0.18, wz);
    seg.rotation.y = -a;
    seg.castShadow = true;
    seg.receiveShadow = true;
    group.add(seg);
  }

  const beaconLight = new THREE.PointLight('#ffd27d', 0, 40, 1.5);
  beaconLight.position.y = deckY + 2.3;
  towerGroup.add(beaconLight);

  // ============================================================================
  // 2. HERO KEEPER'S COTTAGE (LANDMARKS.cottage)
  // ============================================================================
  const cotPos = LANDMARKS.cottage;
  const cotY = getIslandHeight(cotPos.x, cotPos.z);
  const cottage = new THREE.Group();
  cottage.name = 'KeepersCottage';
  cottage.position.set(cotPos.x, cotY - 0.12, cotPos.z);
  cottage.rotation.y = -0.42;
  group.add(cottage);

  // Deeply grounded stone foundation skirt (extends -1.0 below terrain -> zero slope gaps)
  const cotFound = new THREE.Mesh(geos.unitBox, mats.masonry);
  cotFound.scale.set(5.9, 1.95, 4.4);
  cotFound.position.y = -0.15;
  cotFound.castShadow = true;
  cotFound.receiveShadow = true;
  cottage.add(cotFound);

  // Main lime-plaster walls
  const cotWalls = new THREE.Mesh(geos.unitBox, mats.stuccoCream);
  cotWalls.scale.set(5.4, 2.75, 3.9);
  cotWalls.position.y = 2.15;
  cotWalls.castShadow = true;
  cotWalls.receiveShadow = true;
  cottage.add(cotWalls);

  // Exposed dark timber half-timbering corner posts, tie beams & eaves beams
  for (const sx of [-2.68, 0.0, 2.68]) {
    for (const sz of [-1.93, 1.93]) {
      if (sx === 0 && sz > 0) continue;
      const post = new THREE.Mesh(geos.unitBox, mats.darkWood);
      post.scale.set(0.18, 2.82, 0.18);
      post.position.set(sx, 2.15, sz);
      post.castShadow = true;
      cottage.add(post);
    }
  }
  for (const sz of [-1.94, 1.94]) {
    const beam = new THREE.Mesh(geos.unitBox, mats.darkWood);
    beam.scale.set(5.55, 0.16, 0.16);
    beam.position.set(0, 3.45, sz);
    cottage.add(beam);
  }
  for (const sx of [-2.71, 2.71]) {
    const sideBeam = new THREE.Mesh(geos.unitBox, mats.darkWood);
    sideBeam.scale.set(0.16, 0.16, 4.02);
    sideBeam.position.set(sx, 3.45, 0);
    cottage.add(sideBeam);
  }

  // Gable triangles
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-1.95, 0);
  gableShape.lineTo(1.95, 0);
  gableShape.lineTo(0, 1.62);
  gableShape.closePath();
  const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: 5.38, bevelEnabled: false });
  gableGeo.rotateY(Math.PI / 2);
  gableGeo.translate(-2.69, 3.5, 0);
  const gableMesh = new THREE.Mesh(gableGeo, mats.stuccoCream);
  gableMesh.castShadow = true;
  cottage.add(gableMesh);
  disposables.push(gableGeo);

  // Layered Terracotta Shingle Roof Slopes + Ridge Cap + Gable Bargeboards
  const roofSlopeGeo = new THREE.BoxGeometry(6.15, 0.24, 2.95);
  const roofL = new THREE.Mesh(roofSlopeGeo, mats.roofTerracotta);
  roofL.position.set(0, 4.3, -1.12);
  roofL.rotation.x = -0.66;
  roofL.castShadow = true;
  roofL.receiveShadow = true;
  const roofR = new THREE.Mesh(roofSlopeGeo, mats.roofTerracotta);
  roofR.position.set(0, 4.3, 1.12);
  roofR.rotation.x = 0.66;
  roofR.castShadow = true;
  roofR.receiveShadow = true;

  const ridgeCap = new THREE.Mesh(geos.unitCyl, mats.roofTerracotta);
  ridgeCap.rotation.z = Math.PI / 2;
  ridgeCap.scale.set(0.16, 6.24, 0.16);
  ridgeCap.position.set(0, 5.2, 0);
  cottage.add(roofL, roofR, ridgeCap);
  addTiledRoof(roofL, { building: 'keepers-cottage', roof: 'main-west', material: mats.roofTerracotta, materialKey: 'terracotta', tileWidth: 0.38, seed: 101 });
  addTiledRoof(roofR, { building: 'keepers-cottage', roof: 'main-east', material: mats.roofTerracotta, materialKey: 'terracotta', tileWidth: 0.38, seed: 102 });
  disposables.push(roofSlopeGeo);

  // Cute front Gable Dormer Window on the south roof slope
  const dormer = new THREE.Group();
  dormer.position.set(0.95, 4.28, 1.15);
  const dBody = new THREE.Mesh(geos.unitBox, mats.stuccoCream);
  dBody.scale.set(1.18, 0.92, 1.15);
  const dRoofL = new THREE.Mesh(geos.unitBox, mats.roofTerracotta);
  dRoofL.scale.set(0.86, 0.12, 1.38);
  dRoofL.position.set(-0.34, 0.62, 0.04);
  dRoofL.rotation.z = 0.58;
  const dRoofR = new THREE.Mesh(geos.unitBox, mats.roofTerracotta);
  dRoofR.scale.set(0.86, 0.12, 1.38);
  dRoofR.position.set(0.34, 0.62, 0.04);
  dRoofR.rotation.z = -0.58;
  dormer.add(dBody, dRoofL, dRoofR);
  addTiledRoof(dRoofL, { building: 'keepers-cottage', roof: 'dormer-west', material: mats.roofTerracotta, materialKey: 'terracotta', seed: 103, ridgeCaps: false });
  addTiledRoof(dRoofR, { building: 'keepers-cottage', roof: 'dormer-east', material: mats.roofTerracotta, materialKey: 'terracotta', seed: 104, ridgeCaps: false });
  addDetailedWindow(dormer, { x: 0, y: 0.02, z: 0.56, w: 0.56, h: 0.54, shutters: false }, mats, geos);
  cottage.add(dormer);

  // Stone Chimney + Stepped Cap + Terracotta Chimney Pot (smoking!)
  const chim = new THREE.Mesh(geos.unitBox, mats.masonry);
  chim.scale.set(0.84, 2.75, 0.84);
  chim.position.set(-1.55, 4.95, -0.85);
  chim.castShadow = true;
  const chimCap = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  chimCap.scale.set(1.02, 0.18, 1.02);
  chimCap.position.set(-1.55, 6.35, -0.85);
  const chimPot = new THREE.Mesh(geos.unitCyl, mats.roofTerracotta);
  chimPot.scale.set(0.18, 0.42, 0.18);
  chimPot.position.set(-1.55, 6.62, -0.85);
  cottage.add(chim, chimCap, chimPot);

  // Register cottage chimney world position for smoke plume
  cottage.updateMatrixWorld(true);
  const cotChimWorld = new THREE.Vector3(-1.55, 6.85, -0.85).applyMatrix4(cottage.matrixWorld);
  chimneyAnchors.push({ x: cotChimWorld.x, y: cotChimWorld.y, z: cotChimWorld.z, height: 5.8 });

  // Covered Timber Front Porch + Real 5-Step Stone Steps + Landing + Paneled 2.0m Door + Porch Lantern
  const porchDeck = new THREE.Mesh(geos.unitBox, mats.masonry);
  porchDeck.scale.set(2.35, 1.85, 1.48); // Deep grounded masonry skirt (top at local y=0.80 -> world 9.90)
  porchDeck.position.set(-1.15, -0.125, 2.48);
  porchDeck.receiveShadow = true;
  porchDeck.castShadow = true;
  const porchRoof = new THREE.Mesh(geos.unitBox, mats.roofTerracotta);
  porchRoof.scale.set(2.58, 0.16, 1.68);
  porchRoof.position.set(-1.15, 3.04, 2.55);
  porchRoof.rotation.x = 0.28;
  porchRoof.castShadow = true;
  cottage.add(porchDeck, porchRoof);
  addTiledRoof(porchRoof, { building: 'keepers-cottage', roof: 'porch', material: mats.roofTerracotta, materialKey: 'terracotta', seed: 105, ridgeCaps: false });

  for (const px of [-2.12, -0.18]) {
    const pPost = new THREE.Mesh(geos.unitBox, mats.darkWood);
    pPost.scale.set(0.14, 2.15, 0.14);
    pPost.position.set(px, 1.88, 3.08);
    pPost.castShadow = true;
    cottage.add(pPost);
    // Round-4 B (T1): porch posts registered from their real meshes so stair/structure
    // sweeps (T5) cover them.
    recordSceneStructureFromMesh(`cottage-porch-post-${px}`, pPost, { category: 'porch-post' });
  }
  const cotDoor = new THREE.Mesh(geos.unitBox, mats.wood);
  cotDoor.scale.set(0.96, 1.98, 0.16);
  cotDoor.position.set(-1.15, 1.80, 1.96);
  const cotDoorTrim = new THREE.Mesh(geos.unitBox, mats.darkWood);
  cotDoorTrim.scale.set(1.18, 2.10, 0.11);
  cotDoorTrim.position.set(-1.15, 1.83, 1.93);
  const cotDoorSill = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  cotDoorSill.scale.set(1.24, 0.10, 0.28);
  cotDoorSill.position.set(-1.15, 0.84, 2.02);
  cottage.add(cotDoor, cotDoorTrim, cotDoorSill);
  addDoorCasing(cottage, { x: -1.15, y: 1.80, z: 2.02, w: 0.96, h: 1.98 });
  addHangingLantern(cottage, -0.45, 2.82, 2.65, mats, geos);

  // Edge-anchored cottage stairs: porch 5-step flight from porch deck edge to 2.0x1.9m
  // landing pad north edge; landing turns east to dedicated yard pad at FOOTPATH_POINTS[11].
  cottage.updateMatrixWorld(true);
  const cotPorchW = new THREE.Vector3(-1.15, 0, 2.48).applyMatrix4(cottage.matrixWorld);
  recordSceneStructure('cottage-foundation', {
    shape: 'rect',
    category: 'building',
    x: cotPos.x,
    z: cotPos.z,
    width: 5.9,
    depth: 4.4,
    yaw: cottage.rotation.y,
  });
  recordSceneStructure('cottage-porch', {
    shape: 'rect',
    category: 'porch',
    x: cotPorchW.x,
    z: cotPorchW.z,
    width: 2.35,
    depth: 1.48,
    yaw: cottage.rotation.y,
  });
  const cotPorchStart = new THREE.Vector3(-1.15, 0.80, 3.22).applyMatrix4(cottage.matrixWorld);
  const cotLandingCenter = new THREE.Vector3(-1.15, 0, 5.72).applyMatrix4(cottage.matrixWorld);
  const cotLandingW = 2.0;
  const cotLandingD = 1.9;
  const cotLandingTopY = Math.max(
    9.024769604766282,
    getPadTopY(cotLandingCenter.x, cotLandingCenter.z, cotLandingW, cotLandingD, cottage.rotation.y, 0.08),
  );
  const cotLandingPad = {
    name: 'cottage-porch-landing',
    x: cotLandingCenter.x,
    z: cotLandingCenter.z,
    topY: cotLandingTopY,
    width: cotLandingW,
    depth: cotLandingD,
    yaw: cottage.rotation.y,
  };
  const cotPathNode = FOOTPATH_POINTS[16];
  // Round-4 A1 foldback (switchback) yard landing: 1.6 x 3.3m at the cottage yaw. The long west face
  // carries cottage-yard-transition-3 and path-seg-15 side by side (dead-normal, 1.320m centre distance),
  // the north face carries path-seg-16 dead-normal. Top stays at 8.0m; the along-slope corner terrain
  // drop across the 3.3m depth is ~3.54m (max corner 7.29m, min corner 3.75m at the final centre).
  const cotYardLandingW = 1.6;
  const cotYardLandingD = 3.3;
  const cotYardLandingYaw = -0.42;
  const cotYardPad = {
    name: 'cottage-yard-landing',
    x: cotPathNode.x,
    z: cotPathNode.z,
    // Floor at 8.0m: keeps the porch descent ergonomic and puts the ridge climb from the
    // mid-slope pad within a feasible run on this saddle ledge.
    topY: Math.max(getPadTopY(cotPathNode.x, cotPathNode.z, cotYardLandingW, cotYardLandingD, cotYardLandingYaw, 0.28), 8.0),
    width: cotYardLandingW,
    depth: cotYardLandingD,
    yaw: cotYardLandingYaw,
  };

  createLandingPad(group, {
    ...cotLandingPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
    embed: 0.9,
  });
  createLandingPad(group, {
    ...cotYardPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
    embed: 0.9,
  });
  const cotPorchAnchors = resolvePadAnchoredEndpoints(
    { x: cotPorchStart.x, z: cotPorchStart.z, y: cotPorchStart.y },
    { pad: cotLandingPad, side: 'north' },
    1.38,
    { name: 'cottage-porch-5' },
  );
  createStoneStairFlight(group, {
    name: 'cottage-porch-5',
    ...cotPorchAnchors,
    width: 1.38,
    mats,
    geos,
    sideWalls: true,
    railLeft: true,
    railRight: true,
  });
  // Round-4 A1: dead-normal at both ends. The flight runs along the shared -0.42 pad axis from the porch
  // landing east face (along -0.32, the widest position its 1.9m face hosts at this width) to the yard
  // landing west face (along -0.6824). Width is 1.16m (the pair is narrowed so the two yard-west flights
  // keep a 0.160m core gap on the 3.3m face); the cheek wall on the path-seg-15 side is omitted so the
  // two flights' walls cannot interpenetrate across that gap (the handrail stays).
  const cotYardAnchors = resolvePadAnchoredEndpoints(
    { pad: cotLandingPad, side: 'east', along: -0.32 },
    { pad: cotYardPad, side: 'west', along: -0.6824 },
    1.16,
    { name: 'cottage-yard-transition-3' },
  );
  createStoneStairFlight(group, {
    name: 'cottage-yard-transition-3',
    ...cotYardAnchors,
    width: 1.16,
    mats,
    geos,
    sideWalls: true,
    wallRight: false,
    railLeft: false,
    railRight: true,
  });

  // Uphill North/West L-shaped stone retaining wall shielding rear cottage wall from slope earth
  const cotRetainN = new THREE.Mesh(geos.unitBox, mats.masonry);
  cotRetainN.scale.set(6.8, 1.35, 0.38);
  cotRetainN.position.set(0.1, 0.85, -2.58);
  cotRetainN.castShadow = true;
  cotRetainN.receiveShadow = true;
  const cotRetainW = new THREE.Mesh(geos.unitBox, mats.masonry);
  cotRetainW.scale.set(0.38, 1.35, 4.9);
  cotRetainW.position.set(-3.35, 0.85, -0.3);
  cotRetainW.castShadow = true;
  cotRetainW.receiveShadow = true;
  cottage.add(cotRetainN, cotRetainW);
  // Round-4 B (T1): cottage retaining walls registered from their real meshes (were unregistered).
  recordSceneStructureFromMesh('cottage-retaining-north', cotRetainN, { category: 'retaining-wall' });
  recordSceneStructureFromMesh('cottage-retaining-west', cotRetainW, { category: 'retaining-wall' });

  // Shuttered windows with flower boxes on all facades
  addDetailedWindow(cottage, { x: 1.25, y: 2.18, z: 1.96, w: 0.88, h: 0.92, shutterMat: mats.shutterBlue, flowerBox: true }, mats, geos);
  addDetailedWindow(cottage, { x: -1.15, y: 2.18, z: -1.96, ry: Math.PI, w: 0.82, h: 0.86, shutterMat: mats.shutterBlue }, mats, geos);
  addDetailedWindow(cottage, { x: 1.25, y: 2.18, z: -1.96, ry: Math.PI, w: 0.82, h: 0.86, shutterMat: mats.shutterBlue }, mats, geos);
  addDetailedWindow(cottage, { x: 2.72, y: 2.18, z: 0.0, ry: Math.PI * 0.5, w: 0.86, h: 0.88, shutterMat: mats.shutterBlue, flowerBox: true }, mats, geos);
  addDetailedWindow(cottage, { x: -2.72, y: 2.18, z: 0.15, ry: -Math.PI * 0.5, w: 0.76, h: 0.82, shutterMat: mats.shutterBlue }, mats, geos);

  // Grounded SE stone yard apron & terrain-seated props (compacted pad; four corners above terrain)
  const cotYardCenter = new THREE.Vector3(0.6, 0, 2.4).applyMatrix4(cottage.matrixWorld);
  const cotYardW = 2.2;
  const cotYardD = 1.6;
  const cotYardTopY = getPadTopY(cotYardCenter.x, cotYardCenter.z, cotYardW, cotYardD, cottage.rotation.y, 0.05);
  createLandingPad(group, {
    name: 'cottage-yard',
    x: cotYardCenter.x,
    z: cotYardCenter.z,
    topY: cotYardTopY,
    width: cotYardW,
    depth: cotYardD,
    yaw: cottage.rotation.y,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
  });
  recordSceneProp('cottage-barrel-1', new THREE.Vector3(0.55, 0, 3.05).applyMatrix4(cottage.matrixWorld).x, new THREE.Vector3(0.55, 0, 3.05).applyMatrix4(cottage.matrixWorld).z, 0.28, { allowOnPad: true });
  recordSceneProp('cottage-barrel-2', new THREE.Vector3(1.45, 0, 2.7).applyMatrix4(cottage.matrixWorld).x, new THREE.Vector3(1.45, 0, 2.7).applyMatrix4(cottage.matrixWorld).z, 0.26, { allowOnPad: true });
  recordSceneProp('cottage-crate', new THREE.Vector3(-3.4, 0, 2.7).applyMatrix4(cottage.matrixWorld).x, new THREE.Vector3(-3.4, 0, 2.7).applyMatrix4(cottage.matrixWorld).z, 0.36);
  recordSceneProp('cottage-firewood', new THREE.Vector3(3.63, 0, -0.2).applyMatrix4(cottage.matrixWorld).x, new THREE.Vector3(3.63, 0, -0.2).applyMatrix4(cottage.matrixWorld).z, 0.45);

  // Firewood rack seated directly on terrain with timber sleepers & two grounded end frames
  const rackCenterW = new THREE.Vector3(3.63, 0, -0.2).applyMatrix4(cottage.matrixWorld);
  const rackBaseLocalY = getIslandHeight(rackCenterW.x, rackCenterW.z) - cottage.position.y;
  for (const rz of [-0.73, 0.33]) {
    const post = new THREE.Mesh(geos.unitBox, mats.darkWood);
    post.scale.set(0.10, 1.35, 0.54);
    post.position.set(3.60, rackBaseLocalY + 0.55, rz);
    post.castShadow = true;
    cottage.add(post);
  }
  const rackSleeper = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  rackSleeper.scale.set(0.62, 0.22, 1.24);
  rackSleeper.position.set(3.60, rackBaseLocalY + 0.02, -0.2);
  const rackRoof = new THREE.Mesh(geos.unitBox, mats.roofCedar);
  rackRoof.scale.set(0.82, 0.09, 1.55);
  rackRoof.position.set(3.63, rackBaseLocalY + 1.24, -0.2);
  rackRoof.rotation.z = -0.25;
  cottage.add(rackSleeper, rackRoof);
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      const log = new THREE.Mesh(geos.unitCyl, mats.wood);
      log.rotation.z = Math.PI / 2;
      log.scale.set(0.085, 0.55, 0.085);
      log.position.set(3.60, rackBaseLocalY + 0.21 + row * 0.165, -0.53 + col * 0.22);
      cottage.add(log);
    }
  }
  const yardLocalY = cotYardTopY - cottage.position.y;
  // Round-4 B (P2-8): the two yard barrels stood only 0.224m apart centre-to-centre (body radii
  // sum ~0.461m, so they interpenetrated). Separated to 0.97m centre distance (0.43m net surface
  // gap on the recorded radii), both still on the cottage-yard pad south of the foundation edge.
  addBarrel(cottage, 0.55, yardLocalY + 0.33, 3.05, 1.0, mats, geos);
  addBarrel(cottage, 1.45, yardLocalY + 0.30, 2.7, 0.92, mats, geos);
  const cotCrateW = new THREE.Vector3(-3.4, 0, 2.7).applyMatrix4(cottage.matrixWorld);
  const cotCrateLocalY = getIslandHeight(cotCrateW.x, cotCrateW.z) - cottage.position.y;
  addCrate(cottage, -3.4, cotCrateLocalY + 0.30, 2.7, 0.72, 0.6, 0.62, 0.22, mats, geos);

  // ============================================================================
  // 3. COASTAL FISHING VILLAGE (3 DISTINCT BUILDINGS + NET RACK + BRIDGE + LOOKOUT)
  // ============================================================================

  // Shared jetty frame & head landing pad (used by boathouse-jetty-connector & Section 4 Wooden Jetty)
  const jStart = LANDMARKS.jettyStart;
  const jEnd = LANDMARKS.jettyEnd;
  const jDx = jEnd.x - jStart.x;
  const jDz = jEnd.z - jStart.z;
  const jLen = Math.hypot(jDx, jDz);
  const jYaw = Math.atan2(jDx, jDz);
  const cosJ = Math.cos(jYaw);
  const sinJ = Math.sin(jYaw);
  const jDeckY = 1.35;
  const jDeckTopY = jDeckY + 0.05;
  // Round-4 A2: the jetty-head landing pad is re-seated in the plankless bay at the deck root,
  // yawed with the boathouse so the connector leaves the apron's south face dead-normal and
  // jetty-head-2 leaves its east face dead-normal onto the beach east of the deck. It is defined
  // next to the apron pad below (needs the boathouse world matrix).

  // ---- 3A. Boat Repair & Gear Shed (Plan B: compact workshop + outdoor 3m tender on sawhorses + 1.4m slipway) ----
  const bhPos = LANDMARKS.boathouse;
  const bhY = getIslandHeight(bhPos.x, bhPos.z);
  const boathouse = new THREE.Group();
  boathouse.name = 'BoatRepairShed';
  boathouse.position.set(bhPos.x, bhY - 0.05, bhPos.z);
  boathouse.rotation.y = 0.48; // Faces SSE straight toward the jetty & lagoon
  group.add(boathouse);

  // Deep timber pilings, under-deck girder frame, rear L-retaining wall & water-side K-bracing
  const bhDeckY = 0.56;
  const bhDeckTopWorldY = boathouse.position.y + bhDeckY + 0.12; // ~1.98
  const bhApron = new THREE.Mesh(geos.unitBox, mats.plankLight);
  bhApron.scale.set(4.85, 0.24, 3.55);
  bhApron.position.set(0, bhDeckY, -0.50);
  bhApron.castShadow = true;
  bhApron.receiveShadow = true;
  boathouse.add(bhApron);

  // Heavy under-deck cross-girders tying all pilings cleanly together
  for (const gz of [-1.9, -0.45, 1.0]) {
    const girder = new THREE.Mesh(geos.unitBox, mats.darkWood);
    girder.scale.set(4.6, 0.22, 0.22);
    girder.position.set(0, bhDeckY - 0.22, gz);
    girder.castShadow = true;
    boathouse.add(girder);
  }
  // Rear stone seawall footing + hillside L-shaped retaining wall preventing slope soil burial
  const bhCrib = new THREE.Mesh(geos.unitBox, mats.masonry);
  bhCrib.scale.set(4.7, 2.8, 2.6);
  bhCrib.position.set(-0.1, bhDeckY - 1.45, -1.0);
  bhCrib.castShadow = true;
  bhCrib.receiveShadow = true;
  const bhRetainRear = new THREE.Mesh(geos.unitBox, mats.masonry);
  bhRetainRear.scale.set(5.4, 2.4, 0.42);
  bhRetainRear.position.set(-0.1, bhDeckY + 0.65, -2.55);
  bhRetainRear.castShadow = true;
  bhRetainRear.receiveShadow = true;
  const bhRetainSide = new THREE.Mesh(geos.unitBox, mats.masonry);
  bhRetainSide.scale.set(0.42, 2.1, 3.8);
  bhRetainSide.position.set(2.55, bhDeckY + 0.45, -0.8);
  bhRetainSide.castShadow = true;
  bhRetainSide.receiveShadow = true;
  boathouse.add(bhCrib, bhRetainRear, bhRetainSide);

  // Water-side K-bracing & riprap stone footing under left-front seaward corner
  for (const sideAngle of [0.46, -0.46]) {
    const kBrace = new THREE.Mesh(geos.unitBox, mats.darkWood);
    kBrace.scale.set(0.12, 2.1, 0.12);
    kBrace.position.set(-1.46, bhDeckY - 1.15, 1.0);
    kBrace.rotation.z = sideAngle;
    boathouse.add(kBrace);
  }
  const waterRiprap = new THREE.Mesh(geos.unitBox, mats.darkStone);
  waterRiprap.scale.set(1.65, 1.4, 1.55);
  waterRiprap.position.set(-2.1, bhDeckY - 2.35, 1.0);
  waterRiprap.receiveShadow = true;
  boathouse.add(waterRiprap);

  for (const px of [-2.18, -0.75, 0.75, 2.18]) {
    for (const pz of [-1.9, -0.45, 1.0]) {
      const pile = new THREE.Mesh(geos.unitCyl, mats.darkWood);
      pile.scale.set(0.17, 5.8, 0.17);
      pile.position.set(px, bhDeckY - 2.8, pz);
      pile.castShadow = true;
      boathouse.add(pile);
    }
  }

  // Boathouse weathered blue-slate timber walls + gable
  const bhBody = new THREE.Mesh(geos.unitBox, mats.boathouseSiding);
  bhBody.scale.set(3.85, 2.35, 3.45);
  bhBody.position.set(-0.25, bhDeckY + 1.28, -0.45);
  bhBody.castShadow = true;
  bhBody.receiveShadow = true;
  boathouse.add(bhBody);

  // Exposed corner timbers
  for (const sx of [-2.16, 1.66]) {
    for (const sz of [-2.16, 1.26]) {
      const post = new THREE.Mesh(geos.unitBox, mats.darkWood);
      post.scale.set(0.16, 2.42, 0.16);
      post.position.set(sx, bhDeckY + 1.28, sz);
      boathouse.add(post);
    }
  }

  // Boathouse pitched cedar/slate roof + side shed veranda overhang
  const bhGableShape = new THREE.Shape();
  bhGableShape.moveTo(-1.92, 0);
  bhGableShape.lineTo(1.92, 0);
  bhGableShape.lineTo(0, 1.38);
  bhGableShape.closePath();
  const bhGableGeo = new THREE.ExtrudeGeometry(bhGableShape, { depth: 3.44, bevelEnabled: false });
  bhGableGeo.translate(-0.25, bhDeckY + 2.44, -2.17);
  const bhGable = new THREE.Mesh(bhGableGeo, mats.boathouseSiding);
  bhGable.castShadow = true;
  boathouse.add(bhGable);
  disposables.push(bhGableGeo);

  const bhRoofGeo = new THREE.BoxGeometry(2.65, 0.2, 4.25);
  const bhRoofL = new THREE.Mesh(bhRoofGeo, mats.roofSlate);
  bhRoofL.position.set(-1.26, bhDeckY + 3.06, -0.45);
  bhRoofL.rotation.z = 0.62;
  bhRoofL.castShadow = true;
  const bhRoofR = new THREE.Mesh(bhRoofGeo, mats.roofSlate);
  bhRoofR.position.set(0.76, bhDeckY + 3.06, -0.45);
  bhRoofR.rotation.z = -0.62;
  bhRoofR.castShadow = true;
  const bhRidge = new THREE.Mesh(geos.unitCyl, mats.roofSlate);
  bhRidge.rotation.x = Math.PI / 2;
  bhRidge.scale.set(0.13, 4.32, 0.13);
  bhRidge.position.set(-0.25, bhDeckY + 3.88, -0.45);
  boathouse.add(bhRoofL, bhRoofR, bhRidge);
  addTiledRoof(bhRoofL, { building: 'boat-repair-shed', roof: 'main-west', material: mats.roofSlate, materialKey: 'slate', seed: 201 });
  addTiledRoof(bhRoofR, { building: 'boat-repair-shed', roof: 'main-east', material: mats.roofSlate, materialKey: 'slate', seed: 202 });
  disposables.push(bhRoofGeo);

  // Projecting gable hoist beam + hanging tackle rope over boat door
  const hoistBeam = new THREE.Mesh(geos.unitBox, mats.darkWood);
  hoistBeam.scale.set(0.14, 0.14, 1.35);
  hoistBeam.position.set(-0.25, bhDeckY + 3.55, 1.65);
  const hoistRope = new THREE.Mesh(geos.unitCyl, mats.rope);
  hoistRope.scale.set(0.025, 1.15, 0.025);
  hoistRope.position.set(-0.25, bhDeckY + 2.92, 2.15);
  boathouse.add(hoistBeam, hoistRope);

  // Double timber barn/boathouse doors + glowing window + red-white lifebuoy
  const bhDoor = new THREE.Mesh(geos.unitBox, mats.wood);
  bhDoor.scale.set(1.55, 1.85, 0.14);
  bhDoor.position.set(-0.25, bhDeckY + 1.02, 1.28);
  const bhDoorSplit = new THREE.Mesh(geos.unitBox, mats.darkWood);
  bhDoorSplit.scale.set(0.06, 1.85, 0.16);
  bhDoorSplit.position.set(-0.25, bhDeckY + 1.02, 1.3);
  boathouse.add(bhDoor, bhDoorSplit);

  addDetailedWindow(boathouse, { x: 1.68, y: bhDeckY + 1.38, z: -0.35, ry: Math.PI * 0.5, w: 0.78, h: 0.76, shutterMat: mats.shutterTerracotta }, mats, geos);
  addDetailedWindow(boathouse, { x: -2.18, y: bhDeckY + 1.38, z: -0.45, ry: -Math.PI * 0.5, w: 0.74, h: 0.72, shutterMat: mats.shutterTerracotta }, mats, geos);
  addHangingLantern(boathouse, 0.85, bhDeckY + 2.15, 1.48, mats, geos);

  // Red/white lifebuoy mounted on boathouse front wall
  const buoyGeo = new THREE.TorusGeometry(0.28, 0.085, 8, 16);
  const buoyRing = new THREE.Mesh(buoyGeo, mats.lifebuoyWhite);
  buoyRing.position.set(-1.42, bhDeckY + 1.55, 1.36);
  boathouse.add(buoyRing);
  for (let b = 0; b < 4; b += 1) {
    const ba = (b / 4) * Math.PI * 2;
    const band = new THREE.Mesh(geos.unitBox, mats.lifebuoyRed);
    band.scale.set(0.14, 0.19, 0.19);
    band.position.set(-1.42 + Math.cos(ba) * 0.28, bhDeckY + 1.55 + Math.sin(ba) * 0.28, 1.36);
    band.rotation.z = ba;
    boathouse.add(band);
  }
  disposables.push(buoyGeo);

  // Wharf crates, barrel & colorful glass fishing floats seated on trimmed apron
  addCrate(boathouse, 1.72, bhDeckY + 0.42, 0.88, 0.76, 0.58, 0.64, 0.35, mats, geos);
  addCrate(boathouse, 1.58, bhDeckY + 0.92, 0.82, 0.52, 0.44, 0.52, -0.25, mats, geos);
  addBarrel(boathouse, -1.68, bhDeckY + 0.44, 0.96, 0.95, mats, geos);
  for (const [fx, fz, fm] of [[-1.12, 1.08, mats.floatTeal], [-0.82, 1.14, mats.floatAmber], [1.18, 1.05, mats.floatTeal]]) {
    const fl = new THREE.Mesh(geos.smallSphere, fm);
    fl.scale.setScalar(0.15);
    fl.position.set(fx, bhDeckY + 0.24, fz);
    boathouse.add(fl);
  }

  // Boat Repair Shed Plan B:
  // 1) Dedicated 1.4m-wide timber launching slipway descending from seaward apron edge into lagoon water
  boathouse.updateMatrixWorld(true);
  // Round-4 A2 (T5): register the real retaining-wall / body / apron meshes so stair-vs-structure
  // checks run against actual geometry, not hand-written rects.
  recordSceneStructureFromMesh('boathouse-retaining-east', bhRetainSide, { category: 'retaining-wall' });
  recordSceneStructureFromMesh('boathouse-retaining-rear', bhRetainRear, { category: 'retaining-wall' });
  recordSceneStructureFromMesh('boathouse-body-mesh', bhBody, { category: 'building' });
  recordSceneStructureFromMesh('boathouse-apron-mesh', bhApron, { category: 'deck' });
  const slipTopW = new THREE.Vector3(-1.35, bhDeckY + 0.08, 1.25).applyMatrix4(boathouse.matrixWorld);
  const slipBotW = new THREE.Vector3(-1.35, bhDeckY - 2.35, 9.25).applyMatrix4(boathouse.matrixWorld);
  const slipDx = slipBotW.x - slipTopW.x;
  const slipDy = slipBotW.y - slipTopW.y;
  const slipDz = slipBotW.z - slipTopW.z;
  const slipLen = Math.hypot(slipDx, slipDy, slipDz);
  const slipYaw = Math.atan2(slipDx, slipDz);
  const slipPitch = Math.atan2(-slipDy, Math.hypot(slipDx, slipDz));
  const slipGroup = new THREE.Group();
  slipGroup.position.set((slipTopW.x + slipBotW.x) * 0.5, (slipTopW.y + slipBotW.y) * 0.5, (slipTopW.z + slipBotW.z) * 0.5);
  slipGroup.rotation.order = 'YXZ';
  slipGroup.rotation.y = slipYaw;
  slipGroup.rotation.x = slipPitch;
  const slipMeshes = [];
  for (const sx of [-0.62, 0.62]) {
    const rail = new THREE.Mesh(geos.unitBox, mats.darkWood);
    rail.scale.set(0.16, 0.20, slipLen);
    rail.position.set(sx, 0, 0);
    rail.castShadow = true;
    slipGroup.add(rail);
    slipMeshes.push(rail);
  }
  const sleeperCount = 12;
  for (let s = 0; s < sleeperCount; s += 1) {
    const t = (s + 0.5) / sleeperCount - 0.5;
    const sleeper = new THREE.Mesh(geos.unitBox, mats.wood);
    sleeper.scale.set(1.42, 0.09, 0.22);
    sleeper.position.set(0, 0.06, t * slipLen);
    sleeper.receiveShadow = true;
    slipGroup.add(sleeper);
    slipMeshes.push(sleeper);
  }
  group.add(slipGroup);
  slipMeshes.forEach((m, i) => recordSceneStructureFromMesh(`boathouse-slipway-${i}`, m, { category: 'slipway' }));

  // 2) 3.0m small wooden repair tender resting on timber sawhorses beside shed apron
  const tenderSpotX = -15.35;
  const tenderSpotZ = 20.65;
  const tenderGroundY = getIslandHeight(tenderSpotX, tenderSpotZ);
  for (const szOff of [-0.75, 0.75]) {
    const hx = tenderSpotX + Math.sin(boathouse.rotation.y) * szOff;
    const hz = tenderSpotZ + Math.cos(boathouse.rotation.y) * szOff;
    const hy = getIslandHeight(hx, hz);
    const horseTop = Math.max(tenderGroundY, hy) + 0.42;
    const bar = new THREE.Mesh(geos.unitBox, mats.darkWood);
    bar.scale.set(0.95, 0.10, 0.12);
    bar.position.set(hx, horseTop, hz);
    bar.rotation.y = boathouse.rotation.y;
    bar.castShadow = true;
    group.add(bar);
    for (const lx of [-0.36, 0.36]) {
      const px = hx + Math.cos(boathouse.rotation.y) * lx;
      const pz = hz - Math.sin(boathouse.rotation.y) * lx;
      createGroundedPost(group, { x: px, z: pz, topY: horseTop, radius: 0.045, mat: mats.darkWood, geos, embed: 0.35 });
    }
  }
  const repairTender = createDetailedRowboat(mats, geos, disposables, {
    hullColor: '#5c4b3a',
    accentColor: '#dcd2be',
    scale: 0.64,
  });
  repairTender.name = 'RepairYardTender';
  repairTender.position.set(tenderSpotX, tenderGroundY + 0.50, tenderSpotZ);
  repairTender.rotation.y = boathouse.rotation.y;
  group.add(repairTender);
  recordSceneStructureFromMesh('boathouse-tender', repairTender, { category: 'boat' });

  const bhBodyW = new THREE.Vector3(-0.25, 0, -0.45).applyMatrix4(boathouse.matrixWorld);
  recordSceneStructure('boathouse-body', {
    shape: 'rect',
    category: 'building',
    x: bhBodyW.x,
    z: bhBodyW.z,
    width: 3.85,
    depth: 3.45,
    yaw: boathouse.rotation.y,
  });
  const bhApronW = new THREE.Vector3(0, 0, -0.50).applyMatrix4(boathouse.matrixWorld);
  const bhApronPad = {
    name: 'boathouse-apron',
    x: bhApronW.x,
    z: bhApronW.z,
    topY: bhDeckTopWorldY,
    width: 4.85,
    depth: 3.55,
    yaw: boathouse.rotation.y,
  };
  recordSceneStructure('boathouse-apron', {
    shape: 'rect',
    category: 'deck',
    x: bhApronPad.x,
    z: bhApronPad.z,
    width: bhApronPad.width,
    depth: bhApronPad.depth,
    yaw: bhApronPad.yaw,
  });
  // Round-4 A2 (P0-1/T2): the apron is a registered landing pad so both apron flights are
  // pad-anchored endpoints (on-face, closed joints) like every other flight.
  recordScenePad({ ...bhApronPad, bottomY: boathouse.position.y + bhDeckY - 0.12 });
  // Jetty-head landing: stone pad in the plankless bay at the deck root, yawed with the boathouse
  // (local centre (0.5, 3.015)) so the connector arrives dead-normal on its north face and
  // jetty-head-2 leaves dead-normal on its east face to the beach west of the bridge abutment.
  const jhPadW = new THREE.Vector3(0.5, 0, 3.015).applyMatrix4(boathouse.matrixWorld);
  const jettyHeadPad = {
    name: 'jetty-head-landing',
    x: jhPadW.x,
    z: jhPadW.z,
    // Top 0.06 above deck top: with the apron top fixed at 1.984 and the beach node at 1.15,
    // this is the level where both flights land in the ergonomic riser window (measured A2).
    topY: jDeckTopY + 0.06,
    width: 1.1,
    depth: 1.8,
    yaw: boathouse.rotation.y,
  };

  // 3) Landside stone staircase from the apron SOUTH face (east lane at local x=1.75, clear of the
  //    slipway at x=-1.35 and the tender at x=-2.33) dead-normal down to the beach flat south-east
  //    of the apron. The east face is unusable (retaining wall + rising hillside) and the west
  //    face buries treads >0.30m against the north-west slope (measured, round-4 A2), so the
  //    south-east lane is the only compliant route; it stays south of the retaining wall's south
  //    end (local z=1.1 < apron south face z=1.275) and west of the creek-bridge abutment.
  //    The foot sits one max riser (0.19m) above beach level: the lane's terrain falls ~0.75m/m,
  //    steeper than any ergonomic flight (max 0.19/0.28), so a flush foot cannot be planned.
  const bhLandFootW = new THREE.Vector3(1.75, 0, 2.12).applyMatrix4(boathouse.matrixWorld);
  const bhLandAnchors = resolvePadAnchoredEndpoints(
    { pad: bhApronPad, side: 'south', along: 1.75 },
    { x: bhLandFootW.x, z: bhLandFootW.z, y: getIslandHeight(bhLandFootW.x, bhLandFootW.z) + 0.19 },
    1.05,
    { name: 'boathouse-landside' },
  );
  createStoneStairFlight(group, {
    name: 'boathouse-landside',
    ...bhLandAnchors,
    width: 1.05,
    mats,
    geos,
    sideWalls: false,
  });

  // 4) Timber connector from apron south face (west lane at local x=0.5, 1.25m centre-to-centre
  //    from the landside lane) onto the jetty-head landing north face, dead-normal both ends.
  //    It descends across the plankless bay at the deck root (Section 4), never under deck planks.
  const bhJettyAnchors = resolvePadAnchoredEndpoints(
    { pad: bhApronPad, side: 'south', along: 0.5 },
    { pad: jettyHeadPad, side: 'north', along: 0 },
    1.15,
    { name: 'boathouse-jetty-connector' },
  );
  createStoneStairFlight(group, {
    name: 'boathouse-jetty-connector',
    ...bhJettyAnchors,
    width: 1.15,
    mats,
    geos,
    stepMat: mats.plankLight,
    baseMat: mats.darkWood,
    sideWalls: false,
    // Round-4 A2: no handrail — its start post sat on the apron face line against the boathouse
    // south wall (0.03m mesh penetration, T5). Short bay connector reads fine railless, like
    // jetty-head-2.
    railLeft: false,
    railRight: false,
  });

  // ---- 3B. Hillside Stone Fisherman's House (LANDMARKS.fisherHouse) ----
  const fhPos = LANDMARKS.fisherHouse;
  const fhY = getIslandHeight(fhPos.x, fhPos.z);
  const fisherHouse = new THREE.Group();
  fisherHouse.name = 'FishermanStoneHouse';
  fisherHouse.position.set(fhPos.x, fhY - 0.12, fhPos.z);
  fisherHouse.rotation.y = -0.52; // Angles gracefully toward the crescent bay & waterfall
  group.add(fisherHouse);

  // Deep stone retaining terrace skirt
  const fhBase = new THREE.Mesh(geos.unitBox, mats.masonry);
  fhBase.scale.set(6.2, 2.1, 4.8);
  fhBase.position.set(0.35, -0.25, 0);
  fhBase.castShadow = true;
  fhBase.receiveShadow = true;
  fisherHouse.add(fhBase);

  // Tall main whitewashed stone volume
  const fhMain = new THREE.Mesh(geos.unitBox, mats.stuccoWhite);
  fhMain.scale.set(4.1, 3.1, 3.6);
  fhMain.position.set(-0.55, 2.25, -0.15);
  fhMain.castShadow = true;
  fhMain.receiveShadow = true;
  fisherHouse.add(fhMain);

  // Lower stone annex wing creating an authentic L-shaped coastal silhouette
  const fhAnnex = new THREE.Mesh(geos.unitBox, mats.masonry);
  fhAnnex.scale.set(2.35, 2.05, 2.85);
  fhAnnex.position.set(2.15, 1.72, 0.12);
  fhAnnex.castShadow = true;
  fhAnnex.receiveShadow = true;
  fisherHouse.add(fhAnnex);

  // Slate-blue pitched roof over main house + mono-pitch roof over stone annex
  const fhGableShape = new THREE.Shape();
  fhGableShape.moveTo(-1.8, 0);
  fhGableShape.lineTo(1.8, 0);
  fhGableShape.lineTo(0, 1.55);
  fhGableShape.closePath();
  const fhGableGeo = new THREE.ExtrudeGeometry(fhGableShape, { depth: 4.08, bevelEnabled: false });
  fhGableGeo.rotateY(Math.PI / 2);
  fhGableGeo.translate(-2.59, 3.78, -0.15);
  const fhGable = new THREE.Mesh(fhGableGeo, mats.stuccoWhite);
  fhGable.castShadow = true;
  fisherHouse.add(fhGable);
  disposables.push(fhGableGeo);

  const fhRoofGeo = new THREE.BoxGeometry(4.75, 0.22, 2.8);
  const fhRoofL = new THREE.Mesh(fhRoofGeo, mats.roofSlate);
  fhRoofL.position.set(-0.55, 4.52, -1.2);
  fhRoofL.rotation.x = -0.68;
  fhRoofL.castShadow = true;
  const fhRoofR = new THREE.Mesh(fhRoofGeo, mats.roofSlate);
  fhRoofR.position.set(-0.55, 4.52, 0.9);
  fhRoofR.rotation.x = 0.68;
  fhRoofR.castShadow = true;
  const fhRidge = new THREE.Mesh(geos.unitCyl, mats.roofSlate);
  fhRidge.rotation.z = Math.PI / 2;
  fhRidge.scale.set(0.14, 4.82, 0.14);
  fhRidge.position.set(-0.55, 5.42, -0.15);

  const annexRoof = new THREE.Mesh(geos.unitBox, mats.roofSlate);
  annexRoof.scale.set(2.75, 0.18, 3.3);
  annexRoof.position.set(2.3, 2.95, 0.12);
  annexRoof.rotation.z = -0.32;
  annexRoof.castShadow = true;
  fisherHouse.add(fhRoofL, fhRoofR, fhRidge, annexRoof);
  addTiledRoof(fhRoofL, { building: 'fisherman-house', roof: 'main-west', material: mats.roofSlate, materialKey: 'slate', seed: 301 });
  addTiledRoof(fhRoofR, { building: 'fisherman-house', roof: 'main-east', material: mats.roofSlate, materialKey: 'slate', seed: 302 });
  addTiledRoof(annexRoof, { building: 'fisherman-house', roof: 'annex', material: mats.roofSlate, materialKey: 'slate', seed: 303, ridgeCaps: false });
  disposables.push(fhRoofGeo);

  // Stone chimney with animated rising smoke
  const fhChim = new THREE.Mesh(geos.unitBox, mats.masonry);
  fhChim.scale.set(0.76, 2.6, 0.76);
  fhChim.position.set(-1.65, 5.15, -0.82);
  fhChim.castShadow = true;
  const fhChimPot = new THREE.Mesh(geos.unitCyl, mats.roofTerracotta);
  fhChimPot.scale.set(0.15, 0.38, 0.15);
  fhChimPot.position.set(-1.65, 6.62, -0.82);
  fisherHouse.add(fhChim, fhChimPot);
  for (const [nx, nz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    addQuoins(fisherHouse, { cx: -0.55 + nx * 2.05, cz: -0.15 + nz * 1.8, nx, nz, y0: 0.95, count: 7, step: 0.30 });
  }

  fisherHouse.updateMatrixWorld(true);
  const fhChimWorld = new THREE.Vector3(-1.65, 6.82, -0.82).applyMatrix4(fisherHouse.matrixWorld);
  chimneyAnchors.push({ x: fhChimWorld.x, y: fhChimWorld.y, z: fhChimWorld.z, height: 5.2 });

  // Timber front veranda (with 4 grounded support posts, diagonal braces, 1.05m railing & 13-step stairs!)
  const fhVeranda = new THREE.Mesh(geos.unitBox, mats.plankLight);
  fhVeranda.scale.set(3.85, 0.18, 1.38);
  fhVeranda.position.set(-0.55, 0.92, 2.25);
  fhVeranda.receiveShadow = true;
  fhVeranda.castShadow = true;
  fisherHouse.add(fhVeranda);

  // Under-veranda masonry retaining skirt on downhill slope + 4 grounded timber support posts & braces
  const fhSlopeSkirt = new THREE.Mesh(geos.unitBox, mats.masonry);
  fhSlopeSkirt.scale.set(4.1, 1.65, 0.35);
  fhSlopeSkirt.position.set(-0.55, -0.05, 2.62);
  fhSlopeSkirt.castShadow = true;
  fhSlopeSkirt.receiveShadow = true;
  fisherHouse.add(fhSlopeSkirt);

  fisherHouse.updateMatrixWorld(true);
  const fhBaseW = new THREE.Vector3(0.35, 0, 0).applyMatrix4(fisherHouse.matrixWorld);
  const fhVerandaW = new THREE.Vector3(-0.55, 0, 2.25).applyMatrix4(fisherHouse.matrixWorld);
  recordSceneStructure('fisherhouse-foundation', {
    shape: 'rect',
    category: 'building',
    x: fhBaseW.x,
    z: fhBaseW.z,
    width: 6.2,
    depth: 4.8,
    yaw: fisherHouse.rotation.y,
  });
  recordSceneStructure('fisherhouse-veranda', {
    shape: 'rect',
    category: 'porch',
    x: fhVerandaW.x,
    z: fhVerandaW.z,
    width: 3.85,
    depth: 1.38,
    yaw: fisherHouse.rotation.y,
  });
  const fhDeckTopLocalY = 1.01;
  const fhDeckTopWorldY = fisherHouse.position.y + fhDeckTopLocalY;
  let fhPostIdx = 0;
  for (const vx of [-2.32, -1.15, 0.05, 1.24]) {
    const postWorld = new THREE.Vector3(vx, fhDeckTopLocalY - 0.12, 2.86).applyMatrix4(fisherHouse.matrixWorld);
    const fhPost = createGroundedPost(group, {
      x: postWorld.x,
      z: postWorld.z,
      topY: postWorld.y,
      radius: 0.065,
      mat: mats.darkWood,
      padMat: mats.stoneTrim,
      padSize: 0.24,
      padHeight: 0.22,
      geos,
    });
    // Round-4 B (T1): veranda support posts registered from their real meshes.
    recordSceneStructureFromMesh(`fisherhouse-veranda-post-${fhPostIdx}`, fhPost, { category: 'porch-post' });
    fhPostIdx += 1;
    // 45-degree timber knee brace supporting veranda cantilever
    const brace = new THREE.Mesh(geos.unitBox, mats.darkWood);
    brace.scale.set(0.08, 0.72, 0.08);
    brace.position.set(vx, 0.56, 2.62);
    brace.rotation.x = 0.65;
    fisherHouse.add(brace);
  }

  // Compliant 1.05m front & west-side veranda guardrails with mid-rail (leaves east opening for stairs)
  createRailingRun(
    fisherHouse,
    new THREE.Vector3(-2.38, fhDeckTopLocalY, 2.88),
    new THREE.Vector3(0.45, fhDeckTopLocalY, 2.88),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );
  createRailingRun(
    fisherHouse,
    new THREE.Vector3(-2.38, fhDeckTopLocalY, 1.68),
    new THREE.Vector3(-2.38, fhDeckTopLocalY, 2.88),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );

  // Auto-planned stone staircase from the veranda threshold down to the branch landing
  // (11.46, 18.35) — east-south-east thread clear of the square pad west wall and the Cove House corners,
  // the covehouse flights and every main-path slab (round-4 A3). The threshold is the veranda's deck
  // extension beside its east end, rotated about that spot so its east face is exactly perpendicular
  // to the flight line: the first tread meets the face dead-normal (no corner clip, no off-face slot).
  // It sits a little further south than before so the first treads clear the house foundation edge.
  const fhStairFootX = BRANCH_FOOTPATHS.fisherHouse[1].x;
  const fhStairFootZ = BRANCH_FOOTPATHS.fisherHouse[1].z;
  // Round-4 B (T8): foot raised 0.14m above the terrain point so the last tread sits on the local
  // high ground inside its footprint (dense sampling: max burial 0.178m/53% -> ~0.04m/28%).
  const fhStairFootY = getIslandHeight(fhStairFootX, fhStairFootZ) + 0.14;
  const fhThresholdW = new THREE.Vector3(1.97, 0, 2.72).applyMatrix4(fisherHouse.matrixWorld);
  const fhThresholdPad = {
    name: 'fisherhouse-stair-threshold',
    x: fhThresholdW.x,
    z: fhThresholdW.z,
    topY: fhDeckTopWorldY - 0.02,
    width: 1.0,
    depth: 1.3,
    // Pad +X (east face normal) points straight at the stair foot.
    yaw: -Math.atan2(fhStairFootZ - fhThresholdW.z, fhStairFootX - fhThresholdW.x),
  };
  createLandingPad(group, {
    ...fhThresholdPad,
    mat: mats.masonry,
    topMat: mats.plankLight,
    geos,
    embed: 0.9,
  });
  const fhStairAnchors = resolvePadAnchoredEndpoints(
    { pad: fhThresholdPad, side: 'east' },
    { x: fhStairFootX, z: fhStairFootZ, y: fhStairFootY },
    1.18,
    { name: 'fisherhouse-veranda' },
  );
  createStoneStairFlight(group, {
    name: 'fisherhouse-veranda',
    ...fhStairAnchors,
    width: 1.18,
    mats,
    geos,
    sideWalls: true,
    // Round-4 B (T5): the NE (house-side) cheek wall is omitted — its end segments grazed the
    // Fisher House foundation SE corner (0.220m) and the Cove House foundation SW corner
    // (0.212m) at both ends of the flight (measured). The NE handrail envelope likewise grazed
    // both foundation corners (0.100m) and the Cove deck corner (0.035m), so it is omitted too;
    // the SW cheek wall and rail remain. Same omission precedent as path-seg-15.
    wallLeft: false,
    railLeft: false,
    railRight: true,
  });

  const fhDoor = new THREE.Mesh(geos.unitBox, mats.wood);
  fhDoor.scale.set(0.94, 1.96, 0.14);
  fhDoor.position.set(-1.42, 1.98, 1.66);
  const fhDoorFrame = new THREE.Mesh(geos.unitBox, mats.darkWood);
  fhDoorFrame.scale.set(1.12, 2.06, 0.11);
  fhDoorFrame.position.set(-1.42, 2.00, 1.64);
  fisherHouse.add(fhDoor, fhDoorFrame);
  addDoorCasing(fisherHouse, { x: -1.42, y: 1.98, z: 1.72, w: 0.94, h: 1.96, mat: mats.wood });
  addHangingLantern(fisherHouse, -0.78, 2.74, 2.02, mats, geos);

  // Multi-pane shuttered windows (including upper attic gable window!)
  addDetailedWindow(fisherHouse, { x: 0.42, y: 2.15, z: 1.66, w: 0.86, h: 0.9, shutterMat: mats.shutterSage, flowerBox: true }, mats, geos);
  addDetailedWindow(fisherHouse, { x: 2.18, y: 1.85, z: 1.56, w: 0.7, h: 0.72, shutterMat: mats.shutterSage }, mats, geos);
  addDetailedWindow(fisherHouse, { x: -2.62, y: 2.35, z: -0.15, ry: -Math.PI * 0.5, w: 0.82, h: 0.88, shutterMat: mats.shutterSage, flowerBox: true }, mats, geos);
  addDetailedWindow(fisherHouse, { x: -2.62, y: 4.18, z: -0.15, ry: -Math.PI * 0.5, w: 0.54, h: 0.56, shutters: false }, mats, geos);
  addDetailedWindow(fisherHouse, { x: -0.55, y: 2.2, z: -1.96, ry: Math.PI, w: 0.84, h: 0.86, shutterMat: mats.shutterSage }, mats, geos);

  // Grounded coastal bench seated on a level 1.80x0.92m stone terrace plinth in front-left yard
  const fhBenchLocalX = -4.4;
  const fhBenchLocalZ = -0.6;
  const fhBenchW = new THREE.Vector3(fhBenchLocalX, 0, fhBenchLocalZ).applyMatrix4(fisherHouse.matrixWorld);
  const fhBenchTerraceW = 1.80;
  const fhBenchTerraceD = 0.92;
  const fhBenchTerraceTopY = getPadTopY(
    fhBenchW.x,
    fhBenchW.z,
    fhBenchTerraceW,
    fhBenchTerraceD,
    fisherHouse.rotation.y,
    0.05,
  );
  createLandingPad(group, {
    name: 'fisherhouse-bench-terrace',
    x: fhBenchW.x,
    z: fhBenchW.z,
    topY: fhBenchTerraceTopY,
    width: fhBenchTerraceW,
    depth: fhBenchTerraceD,
    yaw: fisherHouse.rotation.y,
    topThickness: 0.14,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
    embed: 1.55,
  });
  const fhBenchSeatLocalY = fhBenchTerraceTopY - fisherHouse.position.y + ARCH_METRICS.BENCH_SEAT_HEIGHT;
  const benchSeat = new THREE.Mesh(geos.unitBox, mats.plankLight);
  benchSeat.scale.set(1.35, 0.08, 0.42);
  benchSeat.position.set(fhBenchLocalX, fhBenchSeatLocalY, fhBenchLocalZ);
  benchSeat.castShadow = true;
  fisherHouse.add(benchSeat);
  for (const lx of [fhBenchLocalX - 0.53, fhBenchLocalX + 0.53]) {
    const legW = new THREE.Vector3(lx, 0, fhBenchLocalZ).applyMatrix4(fisherHouse.matrixWorld);
    createGroundedPost(group, {
      x: legW.x,
      z: legW.z,
      topY: fhBenchTerraceTopY + ARCH_METRICS.BENCH_SEAT_HEIGHT - 0.02,
      radius: 0.055,
      mat: mats.darkWood,
      geos,
      embed: 0.35,
    });
  }
  recordSceneProp('fisherhouse-bench', fhBenchW.x, fhBenchW.z, 0.72, {
    allowOnPad: true,
    benchTerracePad: 'fisherhouse-bench-terrace',
    benchSeatY: fhBenchTerraceTopY + ARCH_METRICS.BENCH_SEAT_HEIGHT,
    benchSurfaceY: fhBenchTerraceTopY,
    benchWidth: 1.35,
    benchDepth: 0.42,
    benchYaw: fisherHouse.rotation.y,
  });

  const fhBarrelW = new THREE.Vector3(1.1, 0, 4.3).applyMatrix4(fisherHouse.matrixWorld);
  const fhBarrelLocalY = getIslandHeight(fhBarrelW.x, fhBarrelW.z) - fisherHouse.position.y;
  addBarrel(fisherHouse, 1.1, fhBarrelLocalY + 0.31, 4.3, 0.95, mats, geos);
  recordSceneProp('fisherhouse-barrel', fhBarrelW.x, fhBarrelW.z, 0.28);

  const fhCrateW = new THREE.Vector3(-4.1, 0, 4.9).applyMatrix4(fisherHouse.matrixWorld);
  const fhCrateLocalY = getIslandHeight(fhCrateW.x, fhCrateW.z) - fisherHouse.position.y;
  addCrate(fisherHouse, -4.1, fhCrateLocalY + 0.275, 4.9, 0.68, 0.55, 0.6, 0.18, mats, geos);
  recordSceneProp('fisherhouse-crate', fhCrateW.x, fhCrateW.z, 0.36);

  // Subtle coastal laundry line between annex corner and grounded timber garden post (sways in breeze!)
  const laundryPostLocal = new THREE.Vector3(3.4, 2.58, -4.7);
  const laundryPostW = laundryPostLocal.clone().applyMatrix4(fisherHouse.matrixWorld);
  createGroundedPost(group, {
    x: laundryPostW.x,
    z: laundryPostW.z,
    topY: laundryPostW.y,
    radius: 0.068,
    isSquare: false,
    mat: mats.darkWood,
    geos,
    embed: 0.45,
  });
  recordSceneProp('fisherhouse-laundry-post', laundryPostW.x, laundryPostW.z, 0.15);
  const lineCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(3.32, 2.52, -0.85),
    new THREE.Vector3(3.9, 2.34, -1.42),
    laundryPostLocal.clone(),
  ]);
  const lineGeo = new THREE.TubeGeometry(lineCurve, 10, 0.015, 5, false);
  fisherHouse.add(new THREE.Mesh(lineGeo, mats.rope));
  disposables.push(lineGeo);

  const laundryCloths = [];
  const clothColors = ['#f2ece0', '#63899e', '#d68262'];
  for (let i = 0; i < 3; i += 1) {
    const cMat = new THREE.MeshStandardMaterial({ color: clothColors[i], roughness: 0.88, side: THREE.DoubleSide });
    disposables.push(cMat);
    const pivot = new THREE.Group();
    pivot.userData.dynamic = true;
    const pt = lineCurve.getPoint(0.24 + i * 0.26);
    pivot.position.copy(pt);
    const cloth = new THREE.Mesh(geos.unitBox, cMat);
    cloth.scale.set(0.32, 0.44 - (i % 2) * 0.08, 0.03);
    cloth.position.y = -0.22;
    pivot.add(cloth);
    fisherHouse.add(pivot);
    laundryCloths.push({ pivot, phase: i * 1.4 });
  }

  // ---- 3C. East Cove Sailor's Cottage & Striped Awning Veranda (LANDMARKS.coveHouse) ----
  const chPos = LANDMARKS.coveHouse;
  const chY = getIslandHeight(chPos.x, chPos.z);
  const coveHouse = new THREE.Group();
  coveHouse.name = 'CoveSailorCottage';
  coveHouse.position.set(chPos.x, chY - 0.12, chPos.z);
  coveHouse.rotation.y = 0.28; // Faces SSW toward the crescent lagoon, sand spit & campfire
  group.add(coveHouse);

  const chFound = new THREE.Mesh(geos.unitBox, mats.masonry);
  chFound.scale.set(5.4, 1.9, 4.3);
  chFound.position.y = -0.18;
  chFound.castShadow = true;
  chFound.receiveShadow = true;
  coveHouse.add(chFound);

  const chWalls = new THREE.Mesh(geos.unitBox, mats.stuccoOchre);
  chWalls.scale.set(4.85, 2.5, 3.65);
  chWalls.position.y = 1.95;
  chWalls.castShadow = true;
  chWalls.receiveShadow = true;
  coveHouse.add(chWalls);

  // Half-timber posts & diagonal braces
  for (const sx of [-2.4, 2.4]) {
    for (const sz of [-1.8, 1.8]) {
      const p = new THREE.Mesh(geos.unitBox, mats.darkWood);
      p.scale.set(0.16, 2.56, 0.16);
      p.position.set(sx, 1.95, sz);
      coveHouse.add(p);
    }
  }

  // Warm terracotta roof rotated 90 deg relative to cottage for varied village roofline silhouette
  const chGableShape = new THREE.Shape();
  chGableShape.moveTo(-2.42, 0);
  chGableShape.lineTo(2.42, 0);
  chGableShape.lineTo(0, 1.5);
  chGableShape.closePath();
  const chGableGeo = new THREE.ExtrudeGeometry(chGableShape, { depth: 3.63, bevelEnabled: false });
  chGableGeo.translate(0, 3.18, -1.815);
  const chGable = new THREE.Mesh(chGableGeo, mats.stuccoOchre);
  chGable.castShadow = true;
  coveHouse.add(chGable);
  disposables.push(chGableGeo);

  const chRoofGeo = new THREE.BoxGeometry(3.25, 0.22, 4.35);
  const chRoofL = new THREE.Mesh(chRoofGeo, mats.roofTerracotta);
  chRoofL.position.set(-1.35, 3.92, 0);
  chRoofL.rotation.z = 0.56;
  chRoofL.castShadow = true;
  const chRoofR = new THREE.Mesh(chRoofGeo, mats.roofTerracotta);
  chRoofR.position.set(1.35, 3.92, 0);
  chRoofR.rotation.z = -0.56;
  chRoofR.castShadow = true;
  const chRidge = new THREE.Mesh(geos.unitCyl, mats.roofTerracotta);
  chRidge.rotation.x = Math.PI / 2;
  chRidge.scale.set(0.14, 4.42, 0.14);
  chRidge.position.set(0, 4.76, 0);
  coveHouse.add(chRoofL, chRoofR, chRidge);
  addTiledRoof(chRoofL, { building: 'cove-cottage', roof: 'main-west', material: mats.roofTerracotta, materialKey: 'terracotta', seed: 401 });
  addTiledRoof(chRoofR, { building: 'cove-cottage', roof: 'main-east', material: mats.roofTerracotta, materialKey: 'terracotta', seed: 402 });
  disposables.push(chRoofGeo);

  // Stone chimney with animated rising smoke
  const chChim = new THREE.Mesh(geos.unitBox, mats.masonry);
  chChim.scale.set(0.72, 2.35, 0.72);
  chChim.position.set(1.15, 4.45, -0.95);
  chChim.castShadow = true;
  const chChimPot = new THREE.Mesh(geos.unitCyl, mats.roofTerracotta);
  chChimPot.scale.set(0.14, 0.34, 0.14);
  chChimPot.position.set(1.15, 5.76, -0.95);
  coveHouse.add(chChim, chChimPot);

  coveHouse.updateMatrixWorld(true);
  const chChimWorld = new THREE.Vector3(1.15, 5.95, -0.95).applyMatrix4(coveHouse.matrixWorld);
  chimneyAnchors.push({ x: chChimWorld.x, y: chChimWorld.y, z: chChimWorld.z, height: 4.8 });

  // Striped Coastal Linen Veranda Awning + Grounded Wooden Deck + 4 Grounded Stone-Pier Posts + 1.05m Railings + 2+10-Step Stairs
  const chDeck = new THREE.Mesh(geos.unitBox, mats.plankLight);
  chDeck.scale.set(4.95, 0.24, 1.85);
  chDeck.position.set(0, 0.78, 2.55);
  chDeck.receiveShadow = true;
  chDeck.castShadow = true;
  coveHouse.add(chDeck);

  // Longitudinal rim beam under deck front edge
  const chFrontBeam = new THREE.Mesh(geos.unitBox, mats.darkWood);
  chFrontBeam.scale.set(4.95, 0.20, 0.18);
  chFrontBeam.position.set(0, 0.58, 3.36);
  coveHouse.add(chFrontBeam);

  const awningMesh = new THREE.Mesh(geos.unitBox, mats.awning);
  awningMesh.scale.set(4.85, 0.08, 1.95);
  awningMesh.position.set(0, 2.78, 2.68);
  awningMesh.rotation.x = 0.26;
  awningMesh.castShadow = true;
  coveHouse.add(awningMesh);

  // 4 full-height veranda/awning posts extending straight down into grounded stone plinth piers (zero hover!)
  coveHouse.updateMatrixWorld(true);
  const chDeckW = new THREE.Vector3(0, 0, 2.55).applyMatrix4(coveHouse.matrixWorld);
  recordSceneStructure('covehouse-foundation', {
    shape: 'rect',
    category: 'building',
    x: chPos.x,
    z: chPos.z,
    width: 5.4,
    depth: 4.3,
    yaw: coveHouse.rotation.y,
  });
  recordSceneStructure('covehouse-deck', {
    shape: 'rect',
    category: 'porch',
    x: chDeckW.x,
    z: chDeckW.z,
    width: 4.95,
    depth: 1.85,
    yaw: coveHouse.rotation.y,
  });
  const chDeckTopLocalY = 0.90;
  const chDeckTopWorldY = coveHouse.position.y + chDeckTopLocalY;
  let chPostIdx = 0;
  for (const ax of [-2.25, -0.75, 0.75, 2.25]) {
    const postTopW = new THREE.Vector3(ax, 2.58, 3.38).applyMatrix4(coveHouse.matrixWorld);
    const chPost = createGroundedPost(group, {
      x: postTopW.x,
      z: postTopW.z,
      topY: postTopW.y,
      radius: 0.065,
      mat: mats.darkWood,
      padMat: mats.masonry,
      padSize: 0.30,
      padHeight: 0.28,
      geos,
    });
    // Round-4 B (T1): deck/awning posts registered from their real meshes.
    recordSceneStructureFromMesh(`covehouse-deck-post-${chPostIdx}`, chPost, { category: 'porch-post' });
    chPostIdx += 1;
  }
  // Extra diagonal knee braces beneath right-front cantilever corner (which sits 2.1m above downhill slope)
  for (const bx of [0.75, 2.25]) {
    const brace = new THREE.Mesh(geos.unitBox, mats.darkWood);
    brace.scale.set(0.09, 0.95, 0.09);
    brace.position.set(bx, 0.28, 3.05);
    brace.rotation.x = 0.72;
    coveHouse.add(brace);
  }

  // Compliant 1.05m railings around deck perimeter (leaving 1.3m west-front stair opening)
  createRailingRun(
    coveHouse,
    new THREE.Vector3(-0.75, chDeckTopLocalY, 3.38),
    new THREE.Vector3(2.38, chDeckTopLocalY, 3.38),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );
  createRailingRun(
    coveHouse,
    new THREE.Vector3(2.38, chDeckTopLocalY, 1.80),
    new THREE.Vector3(2.38, chDeckTopLocalY, 3.38),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );
  createRailingRun(
    coveHouse,
    new THREE.Vector3(-2.38, chDeckTopLocalY, 1.80),
    new THREE.Vector3(-2.38, chDeckTopLocalY, 2.65),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );

  // Cove House staircase: 2 perpendicular steps straight out through the real front railing
  // opening (local x -2.38..-0.75, clear of deck footprint), then a turn landing and 10 steps
  // west to the coveHouse branch foot (9.77, 20.16). Both flights anchor on distinct pad sides.
  const chStairA0 = new THREE.Vector3(-1.565, chDeckTopLocalY, 3.56).applyMatrix4(coveHouse.matrixWorld);
  const chLandingW = new THREE.Vector3(-1.565, 0, 4.85).applyMatrix4(coveHouse.matrixWorld);
  const chDeckTopY = chDeckTopWorldY;
  const chStairATopY = chDeckTopY - 0.34;
  const chLandingPad = {
    name: 'covehouse-turn-landing',
    x: chLandingW.x,
    z: chLandingW.z,
    topY: chStairATopY,
    width: 1.65,
    depth: 1.45,
    yaw: coveHouse.rotation.y,
  };
  createLandingPad(group, {
    ...chLandingPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
    embed: 1.1,
  });
  const chOutwardAnchors = resolvePadAnchoredEndpoints(
    { x: chStairA0.x, z: chStairA0.z, y: chDeckTopY },
    { pad: chLandingPad, side: 'north' },
    1.34,
    { name: 'covehouse-outward-2' },
  );
  createStoneStairFlight(group, {
    name: 'covehouse-outward-2',
    ...chOutwardAnchors,
    width: 1.34,
    mats,
    geos,
    stepMat: mats.plankLight,
    baseMat: mats.masonry,
    sideWalls: false,
    railLeft: true,
    railRight: true,
  });
  // Lower flight foot: dead on the normal of the landing's west face (same house-local Z as the
  // landing centre) so the flight leaves the face centred with zero corner clip.
  const chStairB1 = new THREE.Vector3(-5.25, 0, 4.85).applyMatrix4(coveHouse.matrixWorld);
  // Round-4 B (T8): foot raised 0.10m above the terrain point so the last tread sits on the local
  // high ground inside its own footprint (dense 13x7 sampling: max burial 0.113m/92% -> 0.013m/13%).
  // XY grid searches could not fix this — on the uniform slope the burial pattern just translates.
  const chStairB1Y = getIslandHeight(chStairB1.x, chStairB1.z) + 0.1;
  const chLowerAnchors = resolvePadAnchoredEndpoints(
    { pad: chLandingPad, side: 'west' },
    { x: chStairB1.x, z: chStairB1.z, y: chStairB1Y },
    1.2,
    { name: 'covehouse-lower-10' },
  );
  createStoneStairFlight(group, {
    name: 'covehouse-lower-10',
    ...chLowerAnchors,
    width: 1.2,
    mats,
    geos,
    stepMat: mats.plankLight,
    baseMat: mats.masonry,
    sideWalls: true,
    railLeft: true,
    railRight: true,
  });

  const chDoor = new THREE.Mesh(geos.unitBox, mats.wood);
  chDoor.scale.set(0.94, 1.96, 0.14);
  chDoor.position.set(-1.12, 1.88, 1.84);
  const chDoorFrame = new THREE.Mesh(geos.unitBox, mats.darkWood);
  chDoorFrame.scale.set(1.12, 2.06, 0.11);
  chDoorFrame.position.set(-1.12, 1.90, 1.82);
  coveHouse.add(chDoor, chDoorFrame);
  addDoorCasing(coveHouse, { x: -1.12, y: 1.88, z: 1.90, w: 0.94, h: 1.96, mat: mats.wood });
  for (const [nx, nz] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    addQuoins(coveHouse, { cx: nx * 2.425, cz: nz * 1.825, nx, nz, y0: 0.9, count: 7, step: 0.30 });
  }
  addHangingLantern(coveHouse, -1.12, 2.62, 2.48, mats, geos);
  addHangingLantern(coveHouse, 1.25, 2.62, 2.48, mats, geos);

  addDetailedWindow(coveHouse, { x: 1.05, y: 1.98, z: 1.84, w: 0.96, h: 0.88, shutterMat: mats.shutterBlue, flowerBox: true }, mats, geos);
  addDetailedWindow(coveHouse, { x: 2.44, y: 1.98, z: 0.0, ry: Math.PI * 0.5, w: 0.84, h: 0.84, shutterMat: mats.shutterBlue, flowerBox: true }, mats, geos);
  addDetailedWindow(coveHouse, { x: -2.44, y: 1.98, z: 0.0, ry: -Math.PI * 0.5, w: 0.84, h: 0.84, shutterMat: mats.shutterBlue }, mats, geos);
  addDetailedWindow(coveHouse, { x: 0.0, y: 3.72, z: 1.84, w: 0.56, h: 0.56, shutters: false }, mats, geos);

  // Props on Cove Cottage deck: barrels, crate, leaning oars, terracotta planter
  addBarrel(coveHouse, 2.02, 1.22, 2.65, 0.92, mats, geos);
  addCrate(coveHouse, -2.05, 1.15, 2.75, 0.65, 0.52, 0.55, -0.2, mats, geos);
  const leanOar = new THREE.Mesh(geos.unitCyl, mats.plankLight);
  leanOar.scale.set(0.032, 2.15, 0.032);
  leanOar.position.set(-2.35, 1.72, 2.05);
  leanOar.rotation.z = -0.18;
  coveHouse.add(leanOar);

  // Shared warm Village Glow PointLight illuminating Keeper's Cottage, Fisherman's House & Cove Cottage
  // (replaces 3 separate per-cottage lights to halve full-screen PBR point-light fragment overhead)
  const villageGlowLight = new THREE.PointLight('#ffac4e', 0, 34, 1.45);
  villageGlowLight.position.set(13.6, 9.6, 11.4);
  group.add(villageGlowLight);

  // Festoon string lights from Cove Cottage porch to a wooden trail lantern post (clear of fisherHouse footprint!)
  const trailPostX = 8.2;
  const trailPostZ = 23.8;
  const trailPostY = getIslandHeight(trailPostX, trailPostZ);
  const trailPost = new THREE.Mesh(geos.unitCyl, mats.darkWood);
  trailPost.scale.set(0.09, 2.85, 0.09);
  trailPost.position.set(trailPostX, trailPostY + 1.32, trailPostZ);
  trailPost.castShadow = true;
  group.add(trailPost);
  // Round-4 A3 T11: festoon post registered as a prop (moved SE clear of the fisherhouse-veranda
  // flight corridor and the Cove House foundation/deck footprints by >0.3m net).
  recordSceneProp('festoon-post', trailPostX, trailPostZ, 0.12);

  coveHouse.updateMatrixWorld(true);
  const chStringStart = new THREE.Vector3(-2.25, 2.58, 3.38).applyMatrix4(coveHouse.matrixWorld);
  const chStringEnd = new THREE.Vector3(trailPostX, trailPostY + 2.68, trailPostZ);
  addFestoonStringLights(group, chStringStart, chStringEnd, 0.55, 7, mats, geos, disposables);

  // ---- 3D. Covered Timber Net-Drying Rack on Leveled Working Platform (LANDMARKS.netRack) ----
  const nrPos = LANDMARKS.netRack;
  const nrYaw = 1.35;
  const nrPadW = 2.0;
  const nrPadD = 1.25;
  const nrDeckTopY = Math.max(getIslandHeight(nrPos.x, nrPos.z) + 0.42, getPadTopY(nrPos.x, nrPos.z, nrPadW, nrPadD, nrYaw, 0.05));
  const nrPlatformPad = {
    name: 'netrack-platform',
    x: nrPos.x,
    z: nrPos.z,
    topY: nrDeckTopY,
    width: nrPadW,
    depth: nrPadD,
    yaw: nrYaw,
  };
  // Leveled 2.0x1.25m working platform with deeply grounded masonry/timber base (four corners above terrain)
  createLandingPad(group, {
    ...nrPlatformPad,
    topThickness: 0.14,
    mat: mats.masonry,
    topMat: mats.plankLight,
    geos,
    embed: 0.75,
    // M2-0 (known limitation 2, formal disposition — platform purpose conversion): the platform is
    // registered as a decorative net-drying WORK PLATFORM, not a route node, and must never be
    // claimed reachable. Measured M2-0 four-side sampling from the pad centre (terrain below the
    // 1.017m top at 0.3/0.6/0.9/1.2m): depth- face (west, toward the jetty root) 0.38/0.25/0.15/0.06
    // — the slope rises back to flush within ~1.4m, so no compliant flight fits (at the usable
    // 0.56m two-tread run the total drop is 0.277m, under the 0.28m two-riser minimum; treads
    // spanning further are buried by the rising bank); width+ face (south-east bank) dips only
    // 0.45-0.55 then rises flush at 1.5m (same infeasibility); depth+ face (east creek) and
    // width- face (seaward) fall 1.2-1.5m into the lagoon. Confirms the round-4 B grid search: no
    // formal exit exists in any direction, and re-locating LANDMARKS.netRack is outside scope. The
    // west flat shelf (~1.2m at ±0.1, reaching the jetty-root sand) remains informal beach access.
    extra: { purpose: 'decorative-work-platform', reachable: false },
  });
  // Round-4 B (coordinator decision A): NO formal stair exit from this platform — the former
  // netrack-transition-2 flight is deleted. Grid searches (round-4 B probes) found no feasible
  // lane in any direction: east lane dense-sampling burial 0.953m on the lateral hillside;
  // north lane tread centred inside the creek-bridge west abutment footprint (block founded
  // ~0.7m into the abutment body — real interpenetration, not a sittable deck contact); west
  // and south lanes drop into the lagoon within ~1m; and platform relocations within ±3m found
  // no n>=1 clean exit either. Terrain-following stepping slabs at the north face also fail
  // (face-base dip gives 0.35m/0.22m drops > 0.19m; a raised slab would float ~0.12m). The
  // platform top (1.017) stands 0.49m above the beach at its north face base (terrain 0.527) —
  // a known dead-end limitation recorded for the round-4 re-review and the owner (moving
  // LANDMARKS.netRack is outside the coordinator's authority). See the round-4 B report.
  // M2-0: re-measured per-side profile above; the formal disposition (decorative purpose,
  // not-reachable) is locked by the netrack disposition test in sceneGeometry.test.mjs.

  const netRack = new THREE.Group();
  netRack.name = 'NetDryingRack';
  netRack.position.set(nrPos.x, nrDeckTopY, nrPos.z);
  netRack.rotation.y = nrYaw;
  group.add(netRack);

  for (const sx of [-0.85, 0.85]) {
    const legF = new THREE.Mesh(geos.unitCyl, mats.darkWood);
    legF.scale.set(0.065, 2.25, 0.065);
    legF.position.set(sx, 1.05, 0.34);
    legF.rotation.x = -0.26;
    legF.castShadow = true;
    const legB = new THREE.Mesh(geos.unitCyl, mats.darkWood);
    legB.scale.set(0.065, 2.25, 0.065);
    legB.position.set(sx, 1.05, -0.34);
    legB.rotation.x = 0.26;
    legB.castShadow = true;
    netRack.add(legF, legB);
  }
  const topPole = new THREE.Mesh(geos.unitCyl, mats.plankLight);
  topPole.rotation.z = Math.PI / 2;
  topPole.scale.set(0.065, 2.05, 0.065);
  topPole.position.y = 2.08;
  netRack.add(topPole);

  // Miniature shingle canopy protecting the top of the net rack
  const nrCanopyL = new THREE.Mesh(geos.unitBox, mats.roofCedar);
  nrCanopyL.scale.set(2.0, 0.09, 0.72);
  nrCanopyL.position.set(0, 2.26, -0.28);
  nrCanopyL.rotation.x = -0.42;
  nrCanopyL.castShadow = true;
  const nrCanopyR = new THREE.Mesh(geos.unitBox, mats.roofCedar);
  nrCanopyR.scale.set(2.0, 0.09, 0.72);
  nrCanopyR.position.set(0, 2.26, 0.28);
  nrCanopyR.rotation.x = 0.42;
  nrCanopyR.castShadow = true;
  netRack.add(nrCanopyL, nrCanopyR);
  addTiledRoof(nrCanopyL, { building: 'net-rack', roof: 'canopy-west', material: mats.roofCedar, materialKey: 'cedar', seed: 501, ridgeCaps: false, fascia: false });
  addTiledRoof(nrCanopyR, { building: 'net-rack', roof: 'canopy-east', material: mats.roofCedar, materialKey: 'cedar', seed: 502, ridgeCaps: false, fascia: false });

  // Draped translucent fishing net curtain + colorful cork/glass floats
  const netPlaneGeo = new THREE.PlaneGeometry(1.65, 1.56, 10, 8);
  const nPos = netPlaneGeo.attributes.position;
  for (let i = 0; i < nPos.count; i += 1) {
    const vx = nPos.getX(i);
    const vy = nPos.getY(i);
    const billow = Math.sin((vx + 0.82) * 2.8) * 0.12 + Math.cos(vy * 2.5) * 0.06;
    nPos.setZ(i, billow);
  }
  netPlaneGeo.computeVertexNormals();
  const netMesh = new THREE.Mesh(netPlaneGeo, mats.fishingNet);
  netMesh.position.set(0, 1.24, 0.08);
  netRack.add(netMesh);
  disposables.push(netPlaneGeo);

  for (let f = 0; f < 6; f += 1) {
    const fx = lerp(-0.7, 0.7, f / 5);
    const fl = new THREE.Mesh(geos.smallSphere, f % 2 === 0 ? mats.floatAmber : mats.floatTeal);
    fl.scale.setScalar(0.11);
    fl.position.set(fx, 0.44 + (f % 2) * 0.05, 0.20);
    netRack.add(fl);
  }
  // Wicker fish basket & wooden crate seated cleanly on the level working platform
  const basket = new THREE.Mesh(geos.unitCyl, mats.rope);
  basket.scale.set(0.32, 0.42, 0.32);
  // 0.20m inboard of the east edge so the basket no longer overhangs the transition stair's first tread.
  basket.position.set(0.65, 0.21, 0.35);
  netRack.add(basket);
  addCrate(netRack, -0.82, 0.20, 0.35, 0.44, 0.40, 0.42, 0.25, mats, geos);

  // ---- 3E. Relocated Creek-Mouth Low Timber Bridge (LANDMARKS.creekBridge at -7.3, 20.3) ----
  const brPos = LANDMARKS.creekBridge;
  const brGroup = new THREE.Group();
  brGroup.name = 'CreekFootbridge';
  // Spans low creek-mouth banks with actual deck ends at (-10.67, 19.86) and (-3.93, 20.74)
  // (terrain H≈0.84 / 0.87), yaw -0.13 rad, span 6.8m, deck end top 1.00m, crown 1.28m.
  const brBaseY = 0.86;
  const brYaw = -0.13;
  brGroup.position.set(brPos.x, brBaseY, brPos.z);
  brGroup.rotation.y = brYaw;
  group.add(brGroup);

  const brSpan = 6.8;
  const brArchH = 0.28; // Gentle low coastal arch: ends top = 0.86+0.14 = 1.00, crown = 1.28
  const brDeckEndTopY = brBaseY + 0.14;
  const brHalfW = 0.88; // Clear deck width ~1.62m (board width 1.96m)

  // Deep grounded stone masonry abutments seated solidly into west & east creek-mouth banks
  brGroup.updateMatrixWorld(true);
  recordSceneStructure('creek-bridge-deck', {
    shape: 'rect',
    category: 'bridge',
    x: brPos.x,
    z: brPos.z,
    width: brSpan,
    depth: 1.96,
    yaw: brYaw,
  });
  for (const bx of [-brSpan * 0.5, brSpan * 0.5]) {
    const abutW = new THREE.Vector3(bx, 0, 0).applyMatrix4(brGroup.matrixWorld);
    recordSceneStructure(bx < 0 ? 'creek-bridge-west-abut' : 'creek-bridge-east-abut', {
      shape: 'rect',
      category: 'bridge',
      x: abutW.x,
      z: abutW.z,
      width: 1.32,
      depth: 2.42,
      yaw: brYaw,
    });
    const abut = new THREE.Mesh(geos.unitBox, mats.masonry);
    abut.scale.set(1.25, 2.35, 2.35);
    abut.position.set(bx, -1.02, 0);
    abut.castShadow = true;
    abut.receiveShadow = true;
    const cap = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
    cap.scale.set(1.32, 0.14, 2.42);
    cap.position.set(bx, 0.08, 0);
    cap.receiveShadow = true;
    brGroup.add(abut, cap);
  }

  // Two arched timber stringer beams, compliant 1.05m guardrails + mid-rails + toe kickboards (shared geometries across both sides!)
  const archPtsCenter = [];
  for (let i = 0; i <= 14; i += 1) {
    const t = i / 14;
    const x = (t - 0.5) * brSpan;
    const y = 0.06 + Math.sin(t * Math.PI) * brArchH;
    archPtsCenter.push(new THREE.Vector3(x, y, 0));
  }
  const strGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(archPtsCenter), 18, 0.11, 6, false);
  const railTopGeo = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(archPtsCenter.map((p) => new THREE.Vector3(p.x, p.y + ARCH_METRICS.RAIL_HEIGHT + 0.04, 0))),
    18,
    0.052,
    6,
    false,
  );
  const railMidGeo = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(archPtsCenter.map((p) => new THREE.Vector3(p.x, p.y + ARCH_METRICS.MID_RAIL_HEIGHT + 0.04, 0))),
    18,
    0.032,
    6,
    false,
  );
  const kickGeo = new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(archPtsCenter.map((p) => new THREE.Vector3(p.x, p.y + 0.11, 0))),
    18,
    0.038,
    5,
    false,
  );
  disposables.push(strGeo, railTopGeo, railMidGeo, kickGeo);

  for (const bz of [-brHalfW, brHalfW]) {
    const str = new THREE.Mesh(strGeo, mats.darkWood);
    str.position.z = bz;
    str.castShadow = true;
    const railTop = new THREE.Mesh(railTopGeo, mats.darkWood);
    railTop.position.z = bz;
    const railMid = new THREE.Mesh(railMidGeo, mats.darkWood);
    railMid.position.z = bz;
    const kick = new THREE.Mesh(kickGeo, mats.wood);
    kick.position.z = bz;
    brGroup.add(str, railTop, railMid, kick);

    // 7 vertical railing posts along span
    for (let p = 0; p <= 6; p += 1) {
      const t = p / 6;
      const px = (t - 0.5) * (brSpan - 0.3);
      const py = 0.06 + Math.sin(t * Math.PI) * brArchH;
      const post = new THREE.Mesh(geos.unitBox, mats.darkWood);
      post.scale.set(0.10, ARCH_METRICS.RAIL_HEIGHT + 0.08, 0.10);
      post.position.set(px, py + ARCH_METRICS.RAIL_HEIGHT * 0.5 + 0.04, bz);
      post.castShadow = true;
      brGroup.add(post);
    }
  }

  const bridgePlanks = 20;
  for (let i = 0; i < bridgePlanks; i += 1) {
    const t = (i + 0.5) / bridgePlanks;
    const px = (t - 0.5) * brSpan;
    const py = 0.10 + Math.sin(t * Math.PI) * brArchH;
    const slopeAngle = Math.cos(t * Math.PI) * ((brArchH * Math.PI) / brSpan);
    const plank = new THREE.Mesh(geos.unitBox, i % 2 === 0 ? mats.plankLight : mats.wood);
    plank.scale.set(0.30, 0.08, 1.96);
    plank.position.set(px, py, 0);
    plank.rotation.z = Math.atan(slopeAngle);
    plank.castShadow = true;
    plank.receiveShadow = true;
    brGroup.add(plank);
  }

  // Bridge end platforms are the flush abutment caps at deck-end height (1.01m, deck 1.00m).
  // Approach stairs are generated once by the main footpath builder from the real bridge-end
  // path nodes (-10.67,19.86) / (-3.93,20.74) — no duplicate overlap stairs here.
  brGroup.updateMatrixWorld(true);
  const brWestEndW = new THREE.Vector3(-brSpan * 0.5, brBaseY + 0.14, 0).applyMatrix4(brGroup.matrixWorld);
  const brEastEndW = new THREE.Vector3(brSpan * 0.5, brBaseY + 0.14, 0).applyMatrix4(brGroup.matrixWorld);
  // Round-4 B (T8): path-seg-3 now starts on the east abutment cap's SE corner (cap top =
  // brBaseY + 0.15 = 1.01) instead of the deck-end centre. The old start buried steps 1-3 by up
  // to 0.62m in the north creek bank and drove the tread blocks through the abutment masonry
  // (reviewer q1 depth 0.94m); from the SE corner the flight crosses the low south bank
  // (dense-sampling max burial 0.117m, zero plan overlap with deck/abutment meshes, still 5 steps).
  const seg3StartW = new THREE.Vector3(brSpan * 0.5 + 0.66, 0.15, 1.21).applyMatrix4(brGroup.matrixWorld);
  const seg3Start = { x: seg3StartW.x, z: seg3StartW.z, y: brBaseY + 0.15 };

  // Grounded mossy river stepping stones upstream along creek (seated solidly into creek bed, top = waterY + 0.20)
  for (let s = 0; s < 5; s += 1) {
    const t = (s - 2) * 0.56;
    const sx = -3.9 + t * 0.92;
    const sz = 11.4 + t * 0.38;
    const bedH = getIslandHeight(sx, sz);
    const cr = getCreekProximity(sx, sz);
    const topY = Math.max(cr.waterY + 0.20, bedH + 0.14);
    const botY = bedH - 0.20;
    const stoneH = Math.max(0.26, topY - botY);
    const stone = new THREE.Mesh(geos.unitCyl, mats.darkStone);
    stone.scale.set(0.36 + (s % 2) * 0.07, stoneH, 0.31);
    stone.position.set(sx, botY + stoneH * 0.5, sz);
    stone.rotation.y = s * 0.9;
    stone.castShadow = true;
    stone.receiveShadow = true;
    group.add(stone);
  }

  // ---- 3F. West Bluff Lookout Terrace + 4-Flight Switchback Stairs (LANDMARKS.westLookout) ----
  const wlPos = LANDMARKS.westLookout;
  const wlY = getIslandHeight(wlPos.x, wlPos.z);
  const lookout = new THREE.Group();
  lookout.name = 'WestBluffLookout';
  // Raise deck top to wlY + 0.62 (~7.55m, cleanly above NE corner terrain 7.44m)
  lookout.position.set(wlPos.x, wlY - 0.1, wlPos.z);
  lookout.rotation.y = 0.62; // Overlooks crescent lagoon, boathouse, jetty & lighthouse
  group.add(lookout);

  const wlDeckTopLocalY = 0.72;
  const wlDeckTopWorldY = lookout.position.y + wlDeckTopLocalY;
  const wlFooting = new THREE.Mesh(geos.unitBox, mats.masonry);
  wlFooting.scale.set(3.45, 2.35, 2.85);
  wlFooting.position.y = -0.55;
  wlFooting.castShadow = true;
  wlFooting.receiveShadow = true;
  const wlDeck = new THREE.Mesh(geos.unitBox, mats.plankLight);
  wlDeck.scale.set(3.68, 0.18, 3.08);
  wlDeck.position.y = wlDeckTopLocalY - 0.09;
  wlDeck.castShadow = true;
  wlDeck.receiveShadow = true;
  // NE uphill low stone retaining curb so hillslope never spills onto timber deck
  const wlCurb = new THREE.Mesh(geos.unitBox, mats.masonry);
  wlCurb.scale.set(3.85, 0.65, 0.32);
  wlCurb.position.set(0, 0.62, -1.68);
  wlCurb.castShadow = true;
  lookout.add(wlFooting, wlDeck, wlCurb);
  // Round-4 B (T1/P2-5): rear curb and footing registered from their real meshes (were
  // unregistered; westlookout-04's last tread clears wlCurb by measurement — see T5).
  recordSceneStructureFromMesh('westlookout-footing', wlFooting, { category: 'footing' });
  recordSceneStructureFromMesh('westlookout-curb-rear', wlCurb, { category: 'curb' });
  recordSceneStructure('westlookout-deck', {
    shape: 'rect',
    category: 'deck',
    x: wlPos.x,
    z: wlPos.z,
    width: 3.68,
    depth: 3.08,
    yaw: lookout.rotation.y,
  });

  // Compliant 1.05m railings on front, east, west (partial) & rear edges (1.15m west-side entry opening)
  createRailingRun(
    lookout,
    new THREE.Vector3(-1.72, wlDeckTopLocalY, 1.44),
    new THREE.Vector3(1.72, wlDeckTopLocalY, 1.44),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );
  createRailingRun(
    lookout,
    new THREE.Vector3(1.72, wlDeckTopLocalY, -1.44),
    new THREE.Vector3(1.72, wlDeckTopLocalY, 1.44),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );
  createRailingRun(
    lookout,
    new THREE.Vector3(-1.72, wlDeckTopLocalY, -1.44),
    new THREE.Vector3(1.72, wlDeckTopLocalY, -1.44),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );
  createRailingRun(
    lookout,
    new THREE.Vector3(-1.72, wlDeckTopLocalY, 0.45),
    new THREE.Vector3(-1.72, wlDeckTopLocalY, 1.44),
    { height: ARCH_METRICS.RAIL_HEIGHT, mat: mats.darkWood, geos },
  );

  // Ergonomic lookout viewing bench (0.45m seat height + timber backrest)
  const benchY = wlDeckTopLocalY + ARCH_METRICS.BENCH_SEAT_HEIGHT;
  const wlBench = new THREE.Mesh(geos.unitBox, mats.wood);
  wlBench.scale.set(1.62, 0.08, 0.44);
  wlBench.position.set(-0.48, benchY, -0.52);
  wlBench.castShadow = true;
  const wlBenchBack = new THREE.Mesh(geos.unitBox, mats.wood);
  wlBenchBack.scale.set(1.62, 0.34, 0.07);
  wlBenchBack.position.set(-0.48, benchY + 0.28, -0.74);
  wlBenchBack.rotation.x = -0.14;
  wlBenchBack.castShadow = true;
  lookout.add(wlBench, wlBenchBack);
  for (const bx of [-1.08, 0.12]) {
    const leg = new THREE.Mesh(geos.unitBox, mats.darkWood);
    leg.scale.set(0.09, ARCH_METRICS.BENCH_SEAT_HEIGHT, 0.38);
    leg.position.set(bx, wlDeckTopLocalY + ARCH_METRICS.BENCH_SEAT_HEIGHT * 0.5, -0.52);
    const backPost = new THREE.Mesh(geos.unitBox, mats.darkWood);
    backPost.scale.set(0.07, 0.52, 0.07);
    backPost.position.set(bx, benchY + 0.18, -0.72);
    lookout.add(leg, backPost);
  }

  // Brass coastal spyglass on 3-legged iron tripod (optical axis at 1.50m above deck!)
  const scopeCenterY = wlDeckTopLocalY + ARCH_METRICS.SCOPE_EYE_HEIGHT;
  const scopeX = 0.96;
  const scopeZ = 0.84;
  const scopeHub = new THREE.Mesh(geos.unitCyl, mats.iron);
  scopeHub.scale.set(0.065, 0.14, 0.065);
  scopeHub.position.set(scopeX, scopeCenterY - 0.14, scopeZ);
  lookout.add(scopeHub);
  for (let t = 0; t < 3; t += 1) {
    const a = (t / 3) * Math.PI * 2 + 0.4;
    const footX = scopeX + Math.cos(a) * 0.36;
    const footZ = scopeZ + Math.sin(a) * 0.36;
    const legLen = Math.hypot(0.36, ARCH_METRICS.SCOPE_EYE_HEIGHT - 0.14);
    const leg = new THREE.Mesh(geos.unitCyl, mats.iron);
    leg.scale.set(0.028, legLen, 0.028);
    leg.position.set((scopeX + footX) * 0.5, wlDeckTopLocalY + (ARCH_METRICS.SCOPE_EYE_HEIGHT - 0.14) * 0.5, (scopeZ + footZ) * 0.5);
    leg.lookAt(scopeX, scopeCenterY - 0.14, scopeZ);
    leg.rotateX(Math.PI * 0.5);
    lookout.add(leg);
  }
  const scopeTube = new THREE.Mesh(geos.unitCyl, mats.brass);
  scopeTube.rotation.x = Math.PI / 2 - 0.12;
  scopeTube.scale.set(0.062, 0.72, 0.052);
  scopeTube.position.set(scopeX, scopeCenterY, scopeZ + 0.06);
  lookout.add(scopeTube);

  // Deck lamp post sits 0.30m inboard of the west edge so the deck-entry landing (wrapping the deck's SW
  // corner) never ends up under its base.
  const wlLampPostX = -1.38;
  const wlLampPost = new THREE.Mesh(geos.unitCyl, mats.darkWood);
  wlLampPost.scale.set(0.065, 2.35, 0.065);
  wlLampPost.position.set(wlLampPostX, wlDeckTopLocalY + 1.18, 1.40);
  lookout.add(wlLampPost);
  addHangingLantern(lookout, wlLampPostX, wlDeckTopLocalY + 2.22, 1.56, mats, geos);

  // Edge-anchored 4-flight switchback staircase to the West Bluff Lookout: 3 switchback landings + 1 deck-entry
  // landing. Every flight runs dead along world X and meets every pad face exactly on its normal (zero corner
  // clip, zero off-face slot). Flight bands are wlBandGap apart centre-to-centre, so both flights of a same-face
  // pair sit fully on the face (0.075m end margins) and their cheek walls / railings never touch.
  // P0 (-16.8,19.3) -> L1 (west crest) -> L2 (east bench) -> L3 (west crest) -> L4 (deck west entry).
  lookout.updateMatrixWorld(true);
  const wlP0 = {
    x: BRANCH_FOOTPATHS.westLookout[0].x,
    z: BRANCH_FOOTPATHS.westLookout[0].z,
    y: getIslandHeight(BRANCH_FOOTPATHS.westLookout[0].x, BRANCH_FOOTPATHS.westLookout[0].z),
    isPad: false,
  };
  const wlFlightW = 1.18;
  const wlBandGap = 1.67;
  const wlLandingD = wlBandGap + wlFlightW + 0.15;
  const wlBandZ = [wlP0.z, wlP0.z - wlBandGap, wlP0.z - 2 * wlBandGap, wlP0.z - 3 * wlBandGap];
  const wlHalfGap = wlBandGap * 0.5;
  const wlL1 = { x: -23.0, z: (wlBandZ[0] + wlBandZ[1]) * 0.5 };
  const wlL2 = { x: -18.5, z: (wlBandZ[1] + wlBandZ[2]) * 0.5 };
  const wlL3 = { x: -23.4, z: (wlBandZ[2] + wlBandZ[3]) * 0.5 };
  // L2 takes the lowest terrain-legal top (0.05 above its highest corner) so the east-bench pair stays
  // ergonomic; L3 sits exactly three risers above L2.
  const wlL2Top = getPadTopY(wlL2.x, wlL2.z, 1.4, wlLandingD, 0, 0.05);
  const wlLandingSpecs = [
    {
      name: 'westlookout-landing-1',
      x: wlL1.x,
      z: wlL1.z,
      w: 1.5,
      d: wlLandingD,
      topY: getPadTopY(wlL1.x, wlL1.z, 1.5, wlLandingD, 0, 0.12),
      yaw: 0,
      arriveSide: 'east',
      arriveAlong: wlHalfGap,
      departSide: 'east',
      departAlong: -wlHalfGap,
    },
    {
      name: 'westlookout-landing-2',
      x: wlL2.x,
      z: wlL2.z,
      w: 1.4,
      d: wlLandingD,
      topY: wlL2Top,
      yaw: 0,
      arriveSide: 'west',
      arriveAlong: wlHalfGap,
      departSide: 'west',
      departAlong: -wlHalfGap,
    },
    {
      name: 'westlookout-landing-3',
      x: wlL3.x,
      z: wlL3.z,
      w: 1.5,
      d: wlLandingD,
      topY: wlL2Top + 3 * ARCH_METRICS.RISER,
      yaw: 0,
      arriveSide: 'east',
      arriveAlong: wlHalfGap,
      departSide: 'east',
      departAlong: -wlHalfGap,
    },
  ];
  // L4: deck-entry landing on the flight-04 band. It butts against L2's south end and its east half runs
  // under the deck boards (top 0.02 below the deck) so the oblique deck edge is crossed on masonry, never
  // across an open wedge.
  const wlL4WestX = -19.55;
  const wlL4EastX = -18.1;
  wlLandingSpecs.push({
    name: 'westlookout-landing-4',
    x: (wlL4WestX + wlL4EastX) * 0.5,
    z: wlBandZ[3],
    w: wlL4EastX - wlL4WestX,
    d: 2 * (wlL2.z - wlLandingD * 0.5 - wlBandZ[3]),
    topY: wlDeckTopWorldY - 0.02,
    yaw: 0,
    arriveSide: 'west',
    arriveAlong: 0,
  });
  const wlLandings = wlLandingSpecs.map((p) => ({
    name: p.name,
    x: p.x,
    z: p.z,
    topY: p.topY,
    width: p.w,
    depth: p.d,
    yaw: p.yaw,
    isPad: true,
    arriveSide: p.arriveSide,
    arriveAlong: p.arriveAlong ?? 0,
    departSide: p.departSide,
    departAlong: p.departAlong ?? 0,
  }));
  for (const pad of wlLandings) {
    createLandingPad(group, {
      name: pad.name,
      x: pad.x,
      z: pad.z,
      topY: pad.topY,
      width: pad.width,
      depth: pad.depth,
      yaw: pad.yaw,
      mat: mats.masonry,
      topMat: mats.stoneTrim,
      geos,
      embed: 1.0,
    });
  }
  const wlNodes = [wlP0, ...wlLandings];
  const wlFlightNames = ['westlookout-01', 'westlookout-02', 'westlookout-03', 'westlookout-04'];
  for (let f = 0; f < 4; f += 1) {
    const a = wlNodes[f];
    const b = wlNodes[f + 1];
    const anchors = resolvePadAnchoredEndpoints(
      a.isPad ? { pad: a, side: a.departSide, along: a.departAlong } : { x: a.x, z: a.z, y: a.y },
      b.isPad ? { pad: b, side: b.arriveSide, along: b.arriveAlong } : { x: b.x, z: b.z, y: b.y },
      wlFlightW,
      { name: wlFlightNames[f] },
    );
    createStoneStairFlight(group, {
      name: wlFlightNames[f],
      ...anchors,
      width: wlFlightW,
      mats,
      geos,
      sideWalls: true,
      railLeft: true,
    });
  }

  // ---- 3G. Explicit Coastal Footpath: Steep-Segment Stone Stairs + Tangent-Aligned Slabs + 2.5m Lamps + Signposts ----
  const rngPath = createRng(3312);
  // Village square stone paved hub at path node 8 — round-4 A3: enlarged 1.20x3.10m terrace whose
  // west face carries path-seg-7 (south slot, along +0.80) and path-seg-8 (north slot, along -0.80)
  // side by side, both dead-normal; the pad mesh centre sits 2.2m south of node 8 so the northward
  // extension and the seg-8 corridor stay clear of the fisherhouse-veranda flight corridor.
  // The heading (yaw -0.1796, the original node-7 -> square line) is now explicit because the slotted
  // anchors make the old centreline derivation inconsistent; node 7 sits on the south-slot normal.
  const sqCenter = FOOTPATH_POINTS[8];
  const sqW = 1.2;
  const sqD = 3.1;
  const sqYaw = -0.1796;
  const sqPad = {
    name: 'village-square',
    x: sqCenter.x,
    z: sqCenter.z + 2.2,
    topY: getPadTopY(sqCenter.x, sqCenter.z + 2.2, sqW, sqD, sqYaw, 0.05),
    width: sqW,
    depth: sqD,
    yaw: sqYaw,
  };
  createLandingPad(group, {
    ...sqPad,
    topThickness: 0.14,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
    embed: 0.55,
  });
  const pathNodePads = new Map([[8, sqPad], [16, cotYardPad]]);

  // East-bank turn landing at path node 4 (-1.25, 22.75): 1.45x1.45m pad whose west face is
  // exactly perpendicular to the bridge-east flight (path-seg-3) centreline, so the flight
  // anchors centred on the face with zero corner clip and no off-face slot.
  const p4Center = FOOTPATH_POINTS[4];
  // Round-4 B: yaw is now derived from the seg3Start abutment-corner point (see bridge section),
  // so path-seg-3 stays dead-normal on this pad's west face from its new start.
  const p4Yaw = -Math.atan2(p4Center.z - seg3Start.z, p4Center.x - seg3Start.x);
  const pathLandingPad = {
    name: 'path-landing-4',
    x: p4Center.x,
    z: p4Center.z,
    topY: getPadTopY(p4Center.x, p4Center.z, 1.45, 1.45, p4Yaw, 0.05),
    width: 1.45,
    depth: 1.45,
    yaw: p4Yaw,
  };
  createLandingPad(group, {
    ...pathLandingPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
  });
  pathNodePads.set(4, pathLandingPad);

  // Mid-slope turn landing at path node 10 separating path-seg-14 and path-seg-15. Round-4 A1 moved the
  // node to (15.961, 11.113) at yaw -0.42 (shared with the yard landing): its footprint clears the Cove
  // House foundation by ~0.48m and the Fisherman's House by ~2.2m, and path-seg-15 now leaves its east
  // face dead-normal toward the yard landing. Depth is narrowed to 1.15m so the pad's south edge stays
  // clear of cottage-yard-transition-3's first treads, which pass just north of it.
  const p10Center = FOOTPATH_POINTS[15];
  const p10Pad = {
    name: 'path-node-10',
    x: p10Center.x,
    z: p10Center.z,
    topY: getPadTopY(p10Center.x, p10Center.z, 1.45, 1.15, -0.42, 0.05),
    width: 1.45,
    depth: 1.15,
    yaw: -0.42,
  };
  createLandingPad(group, {
    ...p10Pad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
  });
  pathNodePads.set(15, p10Pad);

  // Round-4 A3: west-slope turn landings. Landing 1 (node 9) takes path-seg-8 on its east face
  // (along -0.128, dead-normal from the square) and sends path-seg-9 out of its north face; landing 2
  // (node 10) takes path-seg-9 on its south face and sends the west contour slabs (path-seg-10) out of
  // its west face. Both share the village heading yaw so every anchored flight is dead-normal.
  const wsPadYaw = -0.1796;
  const ws1Center = FOOTPATH_POINTS[9];
  const wsLanding1 = {
    name: 'west-slope-landing-1',
    x: ws1Center.x,
    z: ws1Center.z,
    topY: getPadTopY(ws1Center.x, ws1Center.z, 1.4, 1.4, wsPadYaw, 0.05),
    width: 1.4,
    depth: 1.4,
    yaw: wsPadYaw,
  };
  createLandingPad(group, {
    ...wsLanding1,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
  });
  pathNodePads.set(9, wsLanding1);
  const ws2Center = FOOTPATH_POINTS[10];
  const wsLanding2 = {
    name: 'west-slope-landing-2',
    x: ws2Center.x,
    z: ws2Center.z,
    topY: getPadTopY(ws2Center.x, ws2Center.z, 1.4, 1.4, wsPadYaw, 0.05),
    width: 1.4,
    depth: 1.4,
    yaw: wsPadYaw,
  };
  createLandingPad(group, {
    ...wsLanding2,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
  });
  pathNodePads.set(10, wsLanding2);

  // Round-4 A3: yard-to-lighthouse turn landing (node 17). Path-seg-16 leaves the yard landing's
  // north face dead-normal and arrives on this pad's south face at yaw -0.419; path-seg-17 leaves
  // its east face dead-normal toward the lighthouse stair foot, so no tread rides a slab at the turn.
  const lhTurnCenter = FOOTPATH_POINTS[17];
  const lhTurnPad = {
    name: 'path-landing-17',
    x: lhTurnCenter.x,
    z: lhTurnCenter.z,
    topY: getPadTopY(lhTurnCenter.x, lhTurnCenter.z, 1.3, 1.3, -0.419, 0.05),
    width: 1.3,
    depth: 1.3,
    yaw: -0.419,
  };
  createLandingPad(group, {
    ...lhTurnPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
  });
  pathNodePads.set(17, lhTurnPad);

  // Round-4 A1: path-seg-15 (old seg-10) leaves path-node-10's east face at its centre (the narrowed
  // 1.15m-deep pad hosts the 1.16m flight at along 0) and meets the yard landing's west face at
  // along +0.6376 dead-normal (centre distance to cottage-yard-transition-3 is 1.320m); its facing
  // cheek wall is omitted. Path-seg-16 leaves the yard landing's north face dead-normal.
  // Round-4 A3: the village re-route leaves the square's west face north slot (path-seg-8, along -0.80)
  // and arrives at its south slot (path-seg-7 end, along +0.80, dead-normal from node 7); path-seg-14
  // hops onto path-node-10's west face at along -0.55 dead-normal from node 14 on that face's normal
  // ray. No relaxed anchors remain — OFF_FACE_EXEMPTIONS is empty.
  const pathAnchorOverrides = new Map([
    [3, { end: { side: 'west' } }],
    [7, { end: { side: 'west', along: 0.8 } }],
    [8, { start: { side: 'west', along: -0.8 }, end: { side: 'east', along: -0.128 } }],
    [9, { start: { side: 'north' }, end: { side: 'south' } }],
    [10, { start: { side: 'west' } }],
    [13, { end: { side: 'west', along: -0.55 } }],
    [15, { start: { side: 'east' }, end: { side: 'west', along: 0.6376 } }],
    [16, { start: { side: 'north', along: -0.0003 }, end: { side: 'south' } }],
    [17, { start: { side: 'east' } }],
  ]);

  function isOnBridgeDeckZone(x, z) {
    const dx = x - brPos.x;
    const dz = z - brPos.z;
    const lx = dx * Math.cos(brYaw) - dz * Math.sin(brYaw);
    const lz = dx * Math.sin(brYaw) + dz * Math.cos(brYaw);
    return Math.abs(lx) <= brSpan * 0.5 + 0.25 && Math.abs(lz) <= 1.35;
  }

  // Round-4 B (T10): a placed slab must never ride on an already-built flight's tread core.
  // SAT-depth check of the candidate slab rect against every tread recorded so far; overlapping
  // candidates are skipped (keeps path-seg-17's last slab hop off lighthouse-lower's final tread
  // after the round-4 B lhBot move, and guards every other slab-vs-stair joint the same way).
  const slabHitsBuiltTread = (sx, sz, w, d, yaw) => {
    const rectOf = (cx, cz, hw, hd, ry) => {
      const c = Math.cos(ry);
      const s = Math.sin(ry);
      return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [cx + i * hw * c + j * hd * s, cz - i * hw * s + j * hd * c]);
    };
    const cand = rectOf(sx, sz, w * 0.5, d * 0.5, yaw);
    for (const flight of getSceneGeometryLog().stairs) {
      for (const st of flight.steps) {
        if (Math.hypot(st.centerX - sx, st.centerZ - sz) > 3) continue;
        const tread = rectOf(st.centerX, st.centerZ, st.width * 0.5, st.stepRun * 0.5, st.yaw);
        let depth = Infinity;
        let separated = false;
        for (const P of [cand, tread]) {
          for (let e = 0; e < 4 && !separated; e += 1) {
            const [x1, z1] = P[e];
            const [x2, z2] = P[(e + 1) % 4];
            const ex = x2 - x1;
            const ez = z2 - z1;
            const l = Math.hypot(ex, ez);
            if (l < 1e-9) continue;
            const ax = -ez / l;
            const az = ex / l;
            let mnA = Infinity, mxA = -Infinity, mnB = Infinity, mxB = -Infinity;
            for (const [x, z] of cand) { const p = x * ax + z * az; if (p < mnA) mnA = p; if (p > mxA) mxA = p; }
            for (const [x, z] of tread) { const p = x * ax + z * az; if (p < mnB) mnB = p; if (p > mxB) mxB = p; }
            const ov = Math.min(mxA, mxB) - Math.max(mnA, mnB);
            if (ov <= 0.005) { separated = true; break; }
            if (ov < depth) depth = ov;
          }
          if (separated) break;
        }
        if (!separated) return true;
      }
    }
    return false;
  };

  for (let i = 0; i < FOOTPATH_POINTS.length - 1; i += 1) {
    const a = FOOTPATH_POINTS[i];
    const b = FOOTPATH_POINTS[i + 1];
    // Skip only the two segments that lie on the actual bridge deck (west landing -> centre -> east landing)
    // and the final three segments covered by the dedicated Lighthouse ridge staircase
    // (yard foot -> lower mid terrace -> mid landing -> shoulder).
    if (i === 1 || i === 2) continue;
    if (i >= FOOTPATH_POINTS.length - 4) continue;

    const padA = pathNodePads.get(i) || null;
    const padB = pathNodePads.get(i + 1) || null;
    const hA = i === 3 ? brDeckEndTopY : padA ? padA.topY : getIslandHeight(a.x, a.z);
    const hB = padB ? padB.topY : getIslandHeight(b.x, b.z);
    const override = pathAnchorOverrides.get(i) || {};
    const segSpecs = [
      // Round-4 B: seg-3 starts on the east abutment cap SE corner (seg3Start), not the deck-end node.
      padA ? { pad: padA, ...override.start } : i === 3 ? { ...seg3Start } : { x: a.x, z: a.z, y: hA },
      padB ? { pad: padB, ...override.end } : { x: b.x, z: b.z, y: hB },
    ];
    // Path-seg-15 is narrowed to 1.16m so the two yard-landing west-face flights (it and
    // cottage-yard-transition-3) keep their core gap; every other path flight stays 1.28m.
    const segWidth = i === 15 ? 1.16 : 1.28;
    // Slab segments only need the face point; flights are re-resolved strictly so a clipping pad anchor
    // fails the build instead of leaving an open slot.
    let anchors = resolvePadAnchoredEndpoints(segSpecs[0], segSpecs[1], segWidth, { name: `path-seg-${i}`, strict: false });
    let horizDist = Math.hypot(anchors.endX - anchors.startX, anchors.endZ - anchors.startZ);
    let dh = anchors.endY - anchors.startY;
    let segClass = classifyPathSlope(horizDist, dh, ARCH_METRICS.STEEP_PATH_DEG);
    // Short steep segments cannot host an ergonomic flight (rise below 2x minimum riser) — render slabs instead.
    let stairFeasible = planStairFlight(anchors.startY, anchors.endY, horizDist).feasible;
    if (segClass.mode === 'stairs' && Math.abs(dh) >= 0.2 && stairFeasible) {
      anchors = resolvePadAnchoredEndpoints(segSpecs[0], segSpecs[1], segWidth, { name: `path-seg-${i}` });
      horizDist = Math.hypot(anchors.endX - anchors.startX, anchors.endZ - anchors.startZ);
      dh = anchors.endY - anchors.startY;
      segClass = classifyPathSlope(horizDist, dh, ARCH_METRICS.STEEP_PATH_DEG);
      stairFeasible = planStairFlight(anchors.startY, anchors.endY, horizDist).feasible;
    }
    if (segClass.mode === 'stairs' && Math.abs(dh) >= 0.2 && stairFeasible) {
      // Steep segment (>16 deg): explicit auto-planned grounded stone staircase between effective nodes
      createStoneStairFlight(group, {
        name: `path-seg-${i}`,
        ...anchors,
        width: segWidth,
        mats,
        geos,
        sideWalls: true,
        // Path-seg-15 omits the cheek wall facing cottage-yard-transition-3 (same 0.160m core gap).
        // Facing cheek walls omitted where two flights share a pad face side by side (seg-7/seg-8 on the
        // square west face, seg-15 on the yard landing west face): wall outer faces sit 0.85m off each
        // flight centreline, inside the neighbouring flight's tread band at the 1.46m slot spacing.
        wallLeft: i !== 15 && i !== 7 && i !== 8,
        railRight: Math.abs(dh) > 1.2,
      });
    } else {
      // Gentle/flat segment: continuous tangent-aligned stone slabs following terrain slope
      const segYaw = Math.atan2(anchors.endX - anchors.startX, anchors.endZ - anchors.startZ);
      const slabSteps = Math.max(2, Math.round(horizDist / 0.72));
      for (let s = 0; s < slabSteps; s += 1) {
        const t = (s + 0.5) / slabSteps;
        const sx = lerp(anchors.startX, anchors.endX, t);
        const sz = lerp(anchors.startZ, anchors.endZ, t);
        if (isOnBridgeDeckZone(sx, sz)) continue;
        if (padA && Math.hypot(sx - padA.x, sz - padA.z) < 0.9) continue;
        if (padB && Math.hypot(sx - padB.x, sz - padB.z) < 0.9) continue;
        const sy = getIslandHeight(sx, sz);
        const n = getIslandNormal(sx, sz, 0.5);
        const w = lerp(0.95, 1.18, rngPath());
        const d = lerp(0.46, 0.58, rngPath());
        const slabYaw = segYaw + (rngPath() - 0.5) * 0.08;
        if (slabHitsBuiltTread(sx, sz, w, d, slabYaw)) continue; // round-4 B (T10): never ride a tread
        const slab = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
        slab.scale.set(w, 0.18, d);
        slab.position.set(sx, sy - 0.05, sz);
        slab.rotation.order = 'YXZ';
        slab.rotation.y = slabYaw;
        // YXZ rotation.x negative raises the local +Z (forward a->b) tip on uphill slopes
        const slopePitch = Math.atan2(-(n[0] * Math.sin(segYaw) + n[2] * Math.cos(segYaw)), Math.max(n[1], 0.25));
        slab.rotation.x = clamp(-slopePitch, -0.32, 0.32);
        slab.receiveShadow = true;
        group.add(slab);
        recordSceneSlab(`path-seg-${i}`, sx, sz, w, d, slab.rotation.y);
      }
    }
  }

  // Campfire beaten-earth branch stepping stones (main path (2.8, 18.6) -> campfire (4.0, 19.8))
  const campBranch = BRANCH_FOOTPATHS.campfire;
  for (let s = 1; s <= 3; s += 1) {
    const t = s / 4;
    const sx = lerp(campBranch[0].x, campBranch[1].x, t);
    const sz = lerp(campBranch[0].z, campBranch[1].z, t);
    const sy = getIslandHeight(sx, sz);
    const st = new THREE.Mesh(geos.unitCyl, mats.stoneTrim);
    st.scale.set(0.38, 0.10, 0.32);
    st.position.set(sx, sy - 0.01, sz);
    st.rotation.y = s * 0.8;
    st.receiveShadow = true;
    group.add(st);
    recordSceneSlab('campfire-branch', sx, sz, 0.76, 0.64, st.rotation.y);
  }


  // 2.5m grounded timber trail lamp posts placed safely >=0.8m off path centerline and clear of all architecture
  const trailLampSpecs = [
    { x: 0.1, z: 21.8, yaw: 0.6 },   // East bank / bridge approach
    { x: -10.6, z: 17.7, yaw: 0.4 }, // Boathouse / jetty junction (round-4 B: moved SE clear of the netrack north-lane tread)
    { x: -10.63, z: 17.3, yaw: 2.8 }, // Boathouse beach approach (round-4 A2: moved east clear of the new landside lane)
    { x: -0.4, z: 23.6, yaw: 3.1 },  // East-bank stair landing
    { x: 2.5, z: 17.5, yaw: 0.2 },   // Campfire trail junction
    { x: 5.9, z: 21.7, yaw: 0.8 },   // Fisher House / village branch (F4: moved west clear of the spit boardwalk)
    { x: 16.6, z: 13.4, yaw: 0.6 },  // Mid-slope footpath approach
    { x: 18.44, z: 14.22, yaw: 2.9 },  // Keeper's cottage yard overlook (round-4 A1: nudged south so post and lamp head clear the enlarged yard landing pad)
    { x: 23.0, z: 11.5, yaw: -2.4 }, // Cottage yard east, outside lighthouse plinth skirt
  ];
  for (const spec of trailLampSpecs) {
    createTrailLampPost(group, { ...spec, mats, geos });
  }

  // Wooden directional trail signposts at the 3 major junctions
  createWoodenSignpost(group, {
    // Round-4 B (P2-4): moved to the mudflat south of the bridge west landing, at the junction
    // of the bridge, the main path west end and the west-branch slab link (P2-7). The old spot
    // (-17.5,17.9) sat 0.30m from westlookout-landing-2's high stone base with one board piercing
    // it by 0.020m and was pinched between the base and the boathouse roof; every dry alternative
    // on the west beach is inside the apron/tender/slipway/jetty-deck rects (grid-measured
    // round-4 B), so the post stands here on the creek-mouth flat (terrain 0.25) clear of the
    // west abutment (0.62m out on its south face axis) and the jetty deck band (0.65m out on its
    // east axis), ~8m from landing-2 across the beach.
    x: -11.05,
    z: 21.65,
    boards: [
      { yaw: 0.5, label: 'Jetty', arrow: '>' },
      { yaw: -2.2, label: 'West Lookout', arrow: '<' },
    ],
    mats,
    geos,
    disposables,
  });
  createWoodenSignpost(group, {
    // West of its old spot so its boards clear the A3 veranda stair threshold, first treads and the seg-10 diagonal.
    x: 4.3,
    z: 16.6,
    boards: [
      { yaw: -0.6, label: 'Lighthouse', arrow: '^' },
      { yaw: 1.1, label: 'Cove', arrow: '>' },
      { yaw: 2.8, label: 'Campfire', arrow: 'v' },
    ],
    mats,
    geos,
    disposables,
  });
  createWoodenSignpost(group, {
    x: 22.3,
    z: 10.6,
    boards: [
      { yaw: 0.8, label: 'Lighthouse', arrow: '^' },
      { yaw: -2.6, label: 'Cottage', arrow: '<' },
    ],
    mats,
    geos,
    disposables,
  });

  // ============================================================================
  // 4. UPGRADED WOODEN JETTY + HANDCRAFTED CLINKER BOATS + DYNAMIC DUAL MOORING
  // ============================================================================
  const jetty = new THREE.Group();
  jetty.name = 'UpgradedWoodenJetty';
  jetty.position.set(jStart.x, 0, jStart.z);
  jetty.rotation.y = jYaw;
  group.add(jetty);
  // Round-4 A2 (P1-5/P2-2): plankless bay at the deck root (jetty-local z < bayEndZ). The stone
  // jetty-head landing and both descending flights (connector from the apron, jetty-head-2 east
  // side-exit to the beach) sit grounded in this bay on the beach, so no tread is ever under a
  // plank, stringer, curb or piling. Planked deck begins at bayEndZ; tests read it from here.
  const bayEndZ = 1.6;
  recordSceneStructure('jetty-deck', {
    shape: 'rect',
    category: 'deck',
    x: jStart.x + (jLen * 0.5) * sinJ,
    z: jStart.z + (jLen * 0.5) * cosJ,
    width: 2.58,
    depth: jLen,
    yaw: jYaw,
    bayEndZ,
  });

  // Jetty-head transition landing in the bay + stone steps east face (along -0.2) down to the
  // beach flat west of the creek-bridge abutment (boathouse-local (1.67, 2.82), terrain H≈1.06;
  // ~0.7m from the FOOTPATH_POINTS[0] slab line, never under planks).
  // Round-4 B (T8): foot on the face-normal line (perpendicular run 0.62m) onto flatter sand and
  // raised 0.08m above the terrain point (dense sampling: last-tread burial 0.107m/56% -> hard
  // pass, still 2 steps; last tread founded against the abutment west face — T5 whitelist).
  // FOOTPATH_POINTS[0] itself stays put: moving it east/north enough to meet this foot would
  // reclassify path-seg-0 as a stair flight overlapping these treads (measured round-4 A2).
  createLandingPad(group, {
    ...jettyHeadPad,
    mat: mats.masonry,
    topMat: mats.stoneTrim,
    geos,
  });
  const jettyFootW = new THREE.Vector3(1.67, 0, 2.82).applyMatrix4(boathouse.matrixWorld);
  const jettyStepAnchors = resolvePadAnchoredEndpoints(
    { pad: jettyHeadPad, side: 'east', along: -0.2 },
    { x: jettyFootW.x, z: jettyFootW.z, y: getIslandHeight(jettyFootW.x, jettyFootW.z) + 0.08 },
    0.85,
    { name: 'jetty-head-2' },
  );
  createStoneStairFlight(group, {
    name: 'jetty-head-2',
    ...jettyStepAnchors,
    width: 0.85,
    mats,
    geos,
    sideWalls: false,
  });

  // Round-4 B (P2-7) + M2-0 (P2-1'): stone slab link across the unpaved west beach, now running the
  // FULL route from the main-path west end (FOOTPATH_POINTS[0] (-10.82,19.31)) past the jetty-head-2
  // flight foot (-11.417,19.530) to the westlookout-01 first tread east face (-16.80,19.30) — the
  // round-4 strip stopped ~2.3m short of the flight foot (3 of 7 candidates skipped by the tread
  // guard) and 0.6m short of westlookout-01. This block runs AFTER the jetty build, so the guard
  // sees every flight (including jetty-head-2) and a pad-overlap veto keeps slabs out of the stone
  // pads; the creek-bridge deck zone still keeps seg-0 slabs off the bridge approach (measured
  // round-4 A2), so the beach chain terminates on the west abutment cap (top ~1.01) that carries
  // the deck end. Measured (M2-0): the paved chain — beach slabs + abutment cap + jetty-head-2
  // treads + bay connector treads + jetty-head pad + westlookout-01 treads — connects main path to
  // lookout trail with worst route gap <= 0.20m (asserted in sceneGeometry.test.mjs).
  {
    // Explicit candidates (measured M2-0, east -> west). Sizes/yaws are tuned so each rect clears
    // the flight bands it must abut; the guard below still vetoes any tread/pad overlap.
    const westLinkCandidates = [
      { x: -10.85, z: 19.35, w: 1.05, d: 0.55, yaw: -1.50 }, // bridge west-abutment cap junction
      { x: -11.06, z: 19.40, w: 0.80, d: 0.45, yaw: -1.49 }, // east beach, ~0.05m off jetty-head-2's east tread face
      { x: -13.75, z: 19.85, w: 1.00, d: 0.50, yaw: -1.60 }, // bay-mouth slot west of the bay connector's west end face
      { x: -14.300, z: 19.375, w: 1.13, d: 0.53, yaw: -1.637 }, // round-4 B placed slab 1 (kept verbatim)
      { x: -14.857, z: 19.354, w: 1.17, d: 0.47, yaw: -1.607 }, // round-4 B placed slab 2
      { x: -15.414, z: 19.332, w: 1.09, d: 0.49, yaw: -1.614 }, // round-4 B placed slab 3
      { x: -15.971, z: 19.311, w: 1.03, d: 0.46, yaw: -1.615 }, // round-4 B placed slab 4
      { x: -16.50, z: 19.30, w: 1.00, d: 0.50, yaw: -1.571 }, // west extension abutting westlookout-01's first tread east face
    ];
    // Minimal SAT penetration depth between two convex quads (0 when separated).
    const quadDepth2D = (a, b) => {
      let depth = Infinity;
      for (const P of [a, b]) {
        for (let e = 0; e < 4; e += 1) {
          const [x1, z1] = P[e];
          const [x2, z2] = P[(e + 1) % 4];
          const ex = x2 - x1;
          const ez = z2 - z1;
          const l = Math.hypot(ex, ez);
          if (l < 1e-9) continue;
          const ax = -ez / l;
          const az = ex / l;
          let mnA = Infinity, mxA = -Infinity, mnB = Infinity, mxB = -Infinity;
          for (const [x, z] of a) { const p = x * ax + z * az; if (p < mnA) mnA = p; if (p > mxA) mxA = p; }
          for (const [x, z] of b) { const p = x * ax + z * az; if (p < mnB) mnB = p; if (p > mxB) mxB = p; }
          const ov = Math.min(mxA, mxB) - Math.max(mnA, mnB);
          if (ov <= 0.005) return 0;
          if (ov < depth) depth = ov;
        }
      }
      return depth;
    };
    const slabHitsBuiltPad = (sx, sz, w, d, yaw) => {
      const rectOf = (cx, cz, hw, hd, ry) => {
        const c = Math.cos(ry);
        const s = Math.sin(ry);
        return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [cx + i * hw * c + j * hd * s, cz - i * hw * s + j * hd * c]);
      };
      const cand = rectOf(sx, sz, w * 0.5, d * 0.5, yaw);
      const slabTop = getIslandHeight(sx, sz) + 0.04;
      for (const pad of getSceneGeometryLog().pads) {
        if (Math.hypot(pad.x - sx, pad.z - sz) > 3) continue;
        // Only veto when the pad solid actually stands at the slab's own level (a slab can sink
        // into and be hidden by such a cap). Anchoring-envelope pads whose tops sit far above the
        // beach (e.g. boathouse-apron top 1.98 vs slab ~1.3) never see the slab, and the round-4
        // beach slabs under their north fringe stay placeable (measured M2-0).
        if (Math.abs(pad.topY - slabTop) > 0.6) continue;
        const padRect = rectOf(pad.x, pad.z, pad.width * 0.5, pad.depth * 0.5, pad.yaw);
        const depth = quadDepth2D(cand, padRect);
        if (depth > 0.005) return true;
      }
      return false;
    };

    for (const c of westLinkCandidates) {
      const sy = getIslandHeight(c.x, c.z);
      if (slabHitsBuiltTread(c.x, c.z, c.w, c.d, c.yaw)) continue;
      if (slabHitsBuiltPad(c.x, c.z, c.w, c.d, c.yaw)) continue;
      const nrm = getIslandNormal(c.x, c.z, 0.5);
      const slab = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
      slab.scale.set(c.w, 0.18, c.d);
      slab.position.set(c.x, sy - 0.05, c.z);
      slab.rotation.order = 'YXZ';
      slab.rotation.y = c.yaw;
      const slopePitch = Math.atan2(-(nrm[0] * Math.sin(c.yaw) + nrm[2] * Math.cos(c.yaw)), Math.max(nrm[1], 0.25));
      slab.rotation.x = clamp(-slopePitch, -0.32, 0.32);
      slab.receiveShadow = true;
      group.add(slab);
      recordSceneSlab('west-branch-link', c.x, c.z, c.w, c.d, c.yaw);
    }
  }

  // M2-0 (known limitation 1): the two steep slab trains (path-seg-9 mean chord 35.6deg, max hop
  // 56deg; path-seg-16 mean chord 49.2deg) are formally exempted from the stair-grade envelope —
  // compliant flights would need 0.28m / 0.253m risers, above the 0.19m limit at the >=0.28m tread
  // within each train's run (measured; see STEEP_SLAB_EXEMPTIONS in sceneGeometry.test.mjs). The
  // disposition per M1 convention: every hop gets a grounded 1.05m handrail run on the drop side
  // (west) and a "Steep!" warning bollard stands at the south base of each climb.
  for (const segName of ['path-seg-9', 'path-seg-16']) {
    const train = getSceneGeometryLog().slabs.filter((s) => s.name === segName);
    if (train.length < 2) continue;
    const trainXs = train.map((s) => s.x);
    const trainZs = train.map((s) => s.z);
    const alongZ = Math.max(...trainZs) - Math.min(...trainZs) >= Math.max(...trainXs) - Math.min(...trainXs);
    train.sort((a, b) => (alongZ ? a.z - b.z : a.x - b.x));
    const railOffset = { x: Math.cos(train[0].yaw) * 0.78, z: -Math.sin(train[0].yaw) * 0.78 };
    for (let i = 0; i < train.length - 1; i += 1) {
      const A = train[i];
      const B = train[i + 1];
      createRailingRun(group,
        { x: A.x + railOffset.x, y: getIslandHeight(A.x + railOffset.x, A.z + railOffset.z), z: A.z + railOffset.z },
        { x: B.x + railOffset.x, y: getIslandHeight(B.x + railOffset.x, B.z + railOffset.z), z: B.z + railOffset.z },
        { mat: mats.darkWood, geos, postSpacing: 1.2 },
      );
    }
    createSteepPathWarning(group, {
      x: segName === 'path-seg-9' ? 4.85 : 19.6,
      z: segName === 'path-seg-9' ? 17.45 : 9.7,
      mats,
      geos,
    });
  }

  // Longitudinal stringers (start at the bay end so they never cross the landing/bay steps)
  const jBeamGeo = ensureUv1(new THREE.BoxGeometry(0.18, 0.24, jLen - bayEndZ));
  for (const bx of [-0.98, 0, 0.98]) {
    const bm = new THREE.Mesh(jBeamGeo, mats.darkWood);
    bm.position.set(bx, jDeckY - 0.15, bayEndZ + (jLen - bayEndZ) * 0.5);
    jetty.add(bm);
    recordSceneStructureFromMesh(`jetty-stringer-${bx}`, bm, { category: 'jetty-timber' });
  }
  disposables.push(jBeamGeo);

  // Per-piling custom length computed from exact seabed depth (eliminates all 5/12 floating deep-water pilings!)
  // Round-4 A2: first pair starts past the bay (z >= bayEndZ + 0.2) so no piling top pierces the bay steps.
  const rngJet = createRng(5128);
  const shallowPilingDecals = [];
  const pilingPairs = 6;
  for (let i = 0; i < pilingPairs; i += 1) {
    const zLocal = bayEndZ + 0.2 + (i / (pilingPairs - 1)) * (jLen - 0.6 - bayEndZ - 0.2);
    for (const side of [-1.14, 1.14]) {
      const wx = jStart.x + side * cosJ + zLocal * sinJ;
      const wz = jStart.z - side * sinJ + zLocal * cosJ;
      const seabedY = getIslandHeight(wx, wz);
      const pileTopY = jDeckTopY + 0.42 + (rngJet() - 0.5) * 0.06;
      const pm = computePilingMetrics(pileTopY, seabedY, ARCH_METRICS.PILING_EMBED_DEPTH);

      const piling = new THREE.Mesh(geos.unitCyl, mats.darkWood);
      piling.scale.set(0.165, pm.length, 0.165);
      piling.position.set(side, pm.centerY, zLocal);
      piling.castShadow = true;
      piling.receiveShadow = true;
      jetty.add(piling);
      recordSceneStructureFromMesh(`jetty-piling-${i}-${side}`, piling, { category: 'jetty-timber' });

      if (seabedY > -0.1) {
        shallowPilingDecals.push({ x: wx, z: wz, rx: 0.48, rz: 0.48, yOffset: 0.035 });
      }
    }
    // Diagonal timber cross-brace between each pair
    if (i > 0) {
      const brace = new THREE.Mesh(geos.unitBox, mats.darkWood);
      brace.scale.set(2.35, 0.1, 0.1);
      brace.position.set(0, jDeckY - 0.82, zLocal);
      brace.rotation.z = i % 2 === 0 ? 0.26 : -0.26;
      jetty.add(brace);
    }
  }

  // Individual varied weathered deck planks
  const jPlankGeo = ensureUv1(new THREE.BoxGeometry(2.58, 0.1, 0.38));
  disposables.push(jPlankGeo);
  const plankCount = Math.floor(jLen / 0.45);
  for (let i = 0; i < plankCount; i += 1) {
    const pz = i * 0.45 + 0.22;
    if (pz < bayEndZ) continue; // plankless bay at the root (round-4 A2)
    const p = new THREE.Mesh(jPlankGeo, i % 3 === 0 ? mats.wood : mats.plankLight);
    p.position.set((rngJet() - 0.5) * 0.05, jDeckY + (rngJet() - 0.5) * 0.024, pz);
    p.rotation.y = (rngJet() - 0.5) * 0.025;
    p.castShadow = true;
    p.receiveShadow = true;
    jetty.add(p);
    recordSceneStructureFromMesh(`jetty-plank-${i}`, p, { category: 'jetty-timber' });
  }

  // M2-0 (P2-3'): threshold board closing the jetty-head-landing pad <-> first deck plank seam.
  // Measured at the walk line (jet-lx ~0.43): the pad cap's north edge sits at jet-local z ~1.59
  // while the first plank's south edge is at z ~1.83 — a 0.24m wide, 0.09-0.14m deep notch with the
  // stringer top (1.32) at its bottom. A rigid pad move is impossible (the pad is yawed ~54 deg to
  // the deck: any slide either rotates the connector flight out of the T6 deck-width rule or pierces
  // the planks), so the seam is closed with one deck-aligned timber board: south edge under the pad
  // cap lip (top 1.41 < cap top 1.46, embed hidden inside the stone), north edge 0.025m short of and
  // parallel to plank-4's south edge (same jitter yaw), top flush with the plank top, bottom resting
  // on stringers 0 / +0.98. Registered as a structure so T1 reconciles the record with the mesh.
  {
    const plank4Rec = getSceneGeometryLog().structures.find((st) => st.name === 'jetty-plank-4');
    const boardLocalYaw = plank4Rec ? plank4Rec.yaw - jYaw : 0;
    const board = new THREE.Mesh(geos.unitBox, mats.plankLight);
    board.scale.set(1.15, 0.1, 0.46);
    board.position.set(0.475, 1.36, 1.58);
    board.rotation.y = boardLocalYaw;
    board.castShadow = true;
    board.receiveShadow = true;
    jetty.add(board);
    recordSceneStructureFromMesh('jetty-head-threshold-board', board, { category: 'jetty-timber' });
  }

  // West-side 0.12m timber toe curb along mooring edge (leaves clear gap at boarding ladder z = jLen - 3.2);
  // the long run starts at the bay end (round-4 A2) so it never crosses the bay steps.
  const westCurbALen = jLen - 4.4 - (bayEndZ - 0.15);
  const westCurbA = new THREE.Mesh(geos.unitBox, mats.darkWood);
  westCurbA.scale.set(0.11, 0.12, westCurbALen);
  westCurbA.position.set(-1.22, jDeckTopY + 0.06, bayEndZ + westCurbALen * 0.5);
  const westCurbB = new THREE.Mesh(geos.unitBox, mats.darkWood);
  westCurbB.scale.set(0.11, 0.12, 2.1);
  westCurbB.position.set(-1.22, jDeckTopY + 0.06, jLen - 1.15);
  jetty.add(westCurbA, westCurbB);
  recordSceneStructureFromMesh('jetty-curb-west-a', westCurbA, { category: 'jetty-timber' });
  recordSceneStructureFromMesh('jetty-curb-west-b', westCurbB, { category: 'jetty-timber' });

  // Compliant 1.05m east-side rope railing starting past jetty-head-landing (z>=2.65) so walkway stays clear
  const ropeTopPts = [];
  const ropeMidPts = [];
  const railPostCount = 5;
  const railStartZ = 2.65;
  const railEndZ = jLen - 0.30;
  const railPostH = ARCH_METRICS.RAIL_HEIGHT + 0.04;
  const toJettyWorldXZ = (lx, lz) => ({
    x: jStart.x + lx * cosJ + lz * sinJ,
    z: jStart.z - lx * sinJ + lz * cosJ,
  });
  for (let i = 0; i < railPostCount; i += 1) {
    const zPos = railStartZ + i * ((railEndZ - railStartZ) / (railPostCount - 1));
    const rPost = new THREE.Mesh(geos.unitCyl, mats.darkWood);
    rPost.scale.set(0.08, railPostH, 0.08);
    rPost.position.set(1.14, jDeckTopY + railPostH * 0.5, zPos);
    rPost.castShadow = true;
    jetty.add(rPost);
    ropeTopPts.push(new THREE.Vector3(1.14, jDeckTopY + ARCH_METRICS.RAIL_HEIGHT, zPos));
    ropeMidPts.push(new THREE.Vector3(1.14, jDeckTopY + ARCH_METRICS.MID_RAIL_HEIGHT, zPos));
    if (i < railPostCount - 1) {
      const nextZ = railStartZ + (i + 1) * ((railEndZ - railStartZ) / (railPostCount - 1));
      ropeTopPts.push(new THREE.Vector3(1.14, jDeckTopY + ARCH_METRICS.RAIL_HEIGHT - 0.055, (zPos + nextZ) * 0.5));
      ropeMidPts.push(new THREE.Vector3(1.14, jDeckTopY + ARCH_METRICS.MID_RAIL_HEIGHT - 0.055, (zPos + nextZ) * 0.5));
      const p0 = toJettyWorldXZ(1.14, zPos);
      const p1 = toJettyWorldXZ(1.14, nextZ);
      recordSceneRailing(`jetty-east-rail-${i}`, {
        x1: p0.x,
        z1: p0.z,
        x2: p1.x,
        z2: p1.z,
        postRadius: 0.08,
      });
    }
  }
  // Close end rail across pier head from east corner (+1.14) to west corner (-1.14)
  const endWestPost = new THREE.Mesh(geos.unitCyl, mats.darkWood);
  endWestPost.scale.set(0.08, railPostH, 0.08);
  endWestPost.position.set(-1.14, jDeckTopY + railPostH * 0.5, railEndZ);
  endWestPost.castShadow = true;
  jetty.add(endWestPost);
  const endE = toJettyWorldXZ(1.14, railEndZ);
  const endW = toJettyWorldXZ(-1.14, railEndZ);
  recordSceneRailing('jetty-end-rail', {
    x1: endE.x,
    z1: endE.z,
    x2: endW.x,
    z2: endW.z,
    postRadius: 0.08,
  });
  ropeTopPts.push(new THREE.Vector3(0.0, jDeckTopY + ARCH_METRICS.RAIL_HEIGHT - 0.05, railEndZ));
  ropeTopPts.push(new THREE.Vector3(-1.14, jDeckTopY + ARCH_METRICS.RAIL_HEIGHT, railEndZ));
  ropeMidPts.push(new THREE.Vector3(0.0, jDeckTopY + ARCH_METRICS.MID_RAIL_HEIGHT - 0.05, railEndZ));
  ropeMidPts.push(new THREE.Vector3(-1.14, jDeckTopY + ARCH_METRICS.MID_RAIL_HEIGHT, railEndZ));

  const jRopeTopGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ropeTopPts), 32, 0.032, 6, false);
  const jRopeMidGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ropeMidPts), 32, 0.024, 6, false);
  jetty.add(new THREE.Mesh(jRopeTopGeo, mats.rope), new THREE.Mesh(jRopeMidGeo, mats.rope));
  disposables.push(jRopeTopGeo, jRopeMidGeo);

  // Extended wooden boarding ladder (8 rungs down to y=-1.25 below low tide) aligned directly with moored boat!
  const ladderZ = jLen - 3.2;
  for (const lz of [ladderZ - 0.34, ladderZ + 0.34]) {
    const rail = new THREE.Mesh(geos.unitCyl, mats.darkWood);
    rail.scale.set(0.042, 3.15, 0.042);
    rail.position.set(-1.32, jDeckTopY - 1.10, lz);
    const bracket = new THREE.Mesh(geos.unitBox, mats.iron);
    bracket.scale.set(0.18, 0.06, 0.08);
    bracket.position.set(-1.24, jDeckTopY - 0.05, lz);
    jetty.add(rail, bracket);
  }
  for (let r = 0; r < 8; r += 1) {
    const rung = new THREE.Mesh(geos.unitBox, mats.plankLight);
    rung.scale.set(0.08, 0.05, 0.72);
    rung.position.set(-1.32, jDeckTopY - 0.16 - r * 0.34, ladderZ);
    jetty.add(rung);
  }

  // 3 dark rubber/rope docking fenders protecting boat hull alongside west mooring berth
  for (const fz of [jLen - 1.75, jLen - 3.2, jLen - 4.75]) {
    const fender = new THREE.Mesh(geos.unitCyl, mats.iron);
    fender.scale.set(0.11, 0.56, 0.11);
    fender.position.set(-1.35, jDeckTopY - 0.65, fz);
    jetty.add(fender);
  }

  // Mooring bollards with coiled ropes aligned with bow & stern of moored boat
  const ropeCoilGeo = new THREE.TorusGeometry(0.2, 0.048, 6, 14);
  ropeCoilGeo.rotateX(Math.PI / 2);
  disposables.push(ropeCoilGeo);
  const bowBollardLocal = new THREE.Vector3(-1.02, jDeckTopY + 0.32, jLen - 1.15);
  const sternBollardLocal = new THREE.Vector3(-1.02, jDeckTopY + 0.32, jLen - 5.25);
  for (const [bx, bz] of [[-1.02, jLen - 1.15], [-1.02, jLen - 5.25], [1.0, jLen - 3.6]]) {
    const b = new THREE.Mesh(geos.unitCyl, mats.darkWood);
    b.scale.set(0.12, 0.58, 0.12);
    b.position.set(bx, jDeckY + 0.28, bz);
    b.castShadow = true;
    const cap = new THREE.Mesh(geos.unitCyl, mats.iron);
    cap.scale.set(0.14, 0.05, 0.14);
    cap.position.set(bx, jDeckY + 0.58, bz);
    const rc = new THREE.Mesh(ropeCoilGeo, mats.rope);
    rc.position.set(bx, jDeckY + 0.11, bz);
    jetty.add(b, cap, rc);
  }
  addCrate(jetty, 0.76, jDeckY + 0.28, jLen - 2.1, 0.62, 0.45, 0.5, 0.25, mats, geos);

  // Pier-head Harbor Lantern Post
  const jLampPost = new THREE.Mesh(geos.unitCyl, mats.darkWood);
  jLampPost.scale.set(0.09, 3.05, 0.09);
  jLampPost.position.set(1.06, jDeckY + 1.48, jLen - 0.45);
  jLampPost.castShadow = true;
  const jArm = new THREE.Mesh(geos.unitBox, mats.iron);
  jArm.scale.set(0.07, 0.07, 0.75);
  jArm.position.set(1.06, jDeckY + 2.95, jLen - 0.14);
  jetty.add(jLampPost, jArm);
  addHangingLantern(jetty, 1.06, jDeckY + 2.84, jLen + 0.16, mats, geos);

  // Shared Harbor & Wharf PointLight illuminating Boathouse, Net Rack, Jetty & Rowboat
  const wharfLight = new THREE.PointLight('#ffb14f', 0, 30, 1.45);
  wharfLight.position.set(0.4, jDeckY + 2.85, jLen * 0.62);
  jetty.add(wharfLight);

  // Festoon String Lights draping from Boathouse eaves to Jetty Harbor Post!
  boathouse.updateMatrixWorld(true);
  jetty.updateMatrixWorld(true);
  const bhStringAnchor = new THREE.Vector3(1.58, bhDeckY + 2.75, 1.45).applyMatrix4(boathouse.matrixWorld);
  const jetStringAnchor = new THREE.Vector3(1.06, jDeckY + 2.88, jLen - 0.45).applyMatrix4(jetty.matrixWorld);
  addFestoonStringLights(group, bhStringAnchor, jetStringAnchor, 0.92, 9, mats, geos, disposables);

  // ---- Primary Bobbing Clinker Fishing Boat moored parallel alongside Jetty Boarding Berth ----
  const boatBerthWorld = new THREE.Vector3(-2.55, 0.05, jLen - 3.2).applyMatrix4(jetty.matrixWorld);
  const boatPos = { x: boatBerthWorld.x, z: boatBerthWorld.z };
  const boat = createDetailedRowboat(mats, geos, disposables, {
    hullColor: '#8d452e',
    accentColor: '#ebe0cc',
    scale: 1.04,
  });
  boat.name = 'ClinkerFishingBoat';
  boat.userData.dynamic = true;
  boat.position.set(boatPos.x, 0.05, boatPos.z);
  boat.rotation.y = jYaw;
  group.add(boat);

  // Dual dynamic bow & stern mooring lines updated every frame as the boat bobs on ocean waves
  const bowBollardWorld = bowBollardLocal.clone().applyMatrix4(jetty.matrixWorld);
  const sternBollardWorld = sternBollardLocal.clone().applyMatrix4(jetty.matrixWorld);
  const bowLineMesh = new THREE.Mesh(geos.unitCyl, mats.rope);
  bowLineMesh.userData.dynamic = true;
  const sternLineMesh = new THREE.Mesh(geos.unitCyl, mats.rope);
  sternLineMesh.userData.dynamic = true;
  group.add(bowLineMesh, sternLineMesh);

  const tmpCleatBow = new THREE.Vector3();
  const tmpCleatStern = new THREE.Vector3();
  const tmpLineDir = new THREE.Vector3();
  const tmpLineMid = new THREE.Vector3();
  const upAxisY = new THREE.Vector3(0, 1, 0);
  const tmpQuat = new THREE.Quaternion();

  function syncMooringLine(mesh, worldA, worldB) {
    tmpLineMid.addVectors(worldA, worldB).multiplyScalar(0.5);
    tmpLineDir.subVectors(worldB, worldA);
    const len = Math.max(tmpLineDir.length(), 0.05);
    tmpLineDir.divideScalar(len);
    tmpQuat.setFromUnitVectors(upAxisY, tmpLineDir);
    mesh.position.copy(tmpLineMid);
    mesh.quaternion.copy(tmpQuat);
    mesh.scale.set(0.026, len, 0.026);
  }

  // ---- Second Smaller Coastal Skiff moved close to waterline on sand spit with wooden rollers & anchor stake ----
  const skiffX = 21.3;
  const skiffZ = 23.1;
  const skiffY = getIslandHeight(skiffX, skiffZ);
  const skiffNorm = getIslandNormal(skiffX, skiffZ, 0.7);
  const skiffYaw = 0.78;
  const beachedSkiff = createDetailedRowboat(mats, geos, disposables, {
    hullColor: '#3c6e78',
    accentColor: '#efe6d5',
    scale: 0.80,
  });
  beachedSkiff.name = 'BeachedCoastalSkiff';
  beachedSkiff.position.set(skiffX, skiffY - 0.02, skiffZ);
  beachedSkiff.rotation.set(
    clamp(skiffNorm[2] * 0.45, -0.18, 0.18),
    skiffYaw,
    clamp(-skiffNorm[0] * 0.45, -0.20, 0.20),
  );
  group.add(beachedSkiff);

  // Two weathered wooden haul-out roller logs beneath skiff + grounded bow tie-off stake & mooring line
  for (const rOff of [-0.65, 0.55]) {
    const rx = skiffX + Math.sin(skiffYaw) * rOff;
    const rz = skiffZ + Math.cos(skiffYaw) * rOff;
    const ry = getIslandHeight(rx, rz);
    const roller = new THREE.Mesh(geos.unitCyl, mats.darkWood);
    roller.scale.set(0.075, 1.55, 0.075);
    roller.position.set(rx, ry + 0.03, rz);
    roller.rotation.order = 'YXZ';
    roller.rotation.y = skiffYaw;
    roller.rotation.z = Math.PI * 0.5;
    roller.receiveShadow = true;
    group.add(roller);
  }
  const stakeX = 22.8;
  const stakeZ = 24.4;
  const stakeY = getIslandHeight(stakeX, stakeZ);
  createGroundedPost(group, {
    x: stakeX,
    z: stakeZ,
    topY: stakeY + 0.58,
    radius: 0.055,
    isSquare: false,
    mat: mats.darkWood,
    geos,
    embed: 0.4,
  });
  const skiffRopePts = [
    new THREE.Vector3(skiffX + Math.sin(skiffYaw) * 1.75, skiffY + 0.48, skiffZ + Math.cos(skiffYaw) * 1.75),
    new THREE.Vector3(lerp(skiffX + 1.2, stakeX, 0.5), lerp(skiffY, stakeY, 0.5) + 0.24, lerp(skiffZ + 1.2, stakeZ, 0.5)),
    new THREE.Vector3(stakeX, stakeY + 0.42, stakeZ),
  ];
  const skiffRopeGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(skiffRopePts), 10, 0.024, 5, false);
  group.add(new THREE.Mesh(skiffRopeGeo, mats.rope));
  disposables.push(skiffRopeGeo);

  const boatTerrainH = getIslandHeight(boatPos.x, boatPos.z);

  // ============================================================================
  // 5. UPGRADED BEACH CAMPFIRE CAMP (LANDMARKS.campfire)
  // ============================================================================
  const campPos = LANDMARKS.campfire;
  const campY = getIslandHeight(campPos.x, campPos.z);
  const campGroup = new THREE.Group();
  campGroup.name = 'UpgradedCampfire';
  campGroup.position.set(campPos.x, campY - 0.05, campPos.z);
  group.add(campGroup);

  const charWoodMat = new THREE.MeshStandardMaterial({ color: '#382418', roughness: 0.94 });
  const driftwoodMat = new THREE.MeshStandardMaterial({
    color: '#917a62',
    map: woodWeathMap,
    normalMap: woodWeathNorm,
    roughnessMap: woodWeathRough,
    roughness: 0.9,
  });
  const emberMat = new THREE.MeshStandardMaterial({
    color: '#3a1408',
    emissive: new THREE.Color('#ff5412'),
    emissiveIntensity: 1.5,
    roughness: 0.85,
  });
  disposables.push(charWoodMat, driftwoodMat, emberMat);

  // Layered flat coastal hearth stone circle
  const stoneGeo = new THREE.DodecahedronGeometry(0.25, 0);
  disposables.push(stoneGeo);
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2;
    const s = new THREE.Mesh(stoneGeo, mats.darkStone);
    s.position.set(Math.cos(a) * 0.92, 0.11, Math.sin(a) * 0.92);
    s.scale.set(1.15 + (i % 3) * 0.14, 0.56, 0.96);
    s.rotation.set(i * 0.4, a, i * 0.25);
    s.castShadow = true;
    s.receiveShadow = true;
    campGroup.add(s);
  }

  // Ember mound + crossed charred firewood logs
  const emberGeo = new THREE.CylinderGeometry(0.62, 0.74, 0.16, 12);
  const emberBed = new THREE.Mesh(emberGeo, emberMat);
  emberBed.position.y = 0.08;
  campGroup.add(emberBed);
  disposables.push(emberGeo);

  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2 + 0.2;
    const log = new THREE.Mesh(geos.unitCyl, charWoodMat);
    log.scale.set(0.11, 1.38, 0.11);
    log.position.set(Math.cos(a) * 0.28, 0.26, Math.sin(a) * 0.28);
    log.rotation.set(Math.PI * 0.38, a, 0);
    log.castShadow = true;
    campGroup.add(log);
  }

  // Realistic Wooden 3-Pole Cooking Tripod (anchored with base stones & iron apex ring) + 0.38m Stew Pot!
  for (let i = 0; i < 3; i += 1) {
    const a = (i / 3) * Math.PI * 2 + 0.45;
    const pole = new THREE.Mesh(geos.unitCyl, mats.darkWood);
    pole.scale.set(0.044, 2.38, 0.044);
    pole.position.set(Math.cos(a) * 0.54, 1.06, Math.sin(a) * 0.54);
    pole.lookAt(0, 2.13, 0);
    pole.rotateX(Math.PI * 0.5);
    pole.castShadow = true;
    campGroup.add(pole);

    // Anchor stone securing each tripod foot into beach sand
    const anchorStone = new THREE.Mesh(stoneGeo, mats.darkStone);
    anchorStone.position.set(Math.cos(a) * 1.06, 0.08, Math.sin(a) * 1.06);
    anchorStone.scale.set(0.95, 0.55, 0.85);
    anchorStone.receiveShadow = true;
    campGroup.add(anchorStone);
  }
  // Iron apex binding ring connecting tripod poles directly to hanging pot chain (eliminates 0.11m gap!)
  const apexRingGeo = new THREE.TorusGeometry(0.085, 0.018, 6, 12);
  apexRingGeo.rotateX(Math.PI / 2);
  const apexRing = new THREE.Mesh(apexRingGeo, mats.iron);
  apexRing.position.y = 2.12;
  const potChain = new THREE.Mesh(geos.unitCyl, mats.iron);
  potChain.scale.set(0.018, 1.24, 0.018);
  potChain.position.y = 1.50; // Connects y=2.12 apex ring directly to pot bail at y=0.88!
  // Realistic 0.38m diameter x 0.30m tall cast-iron stew pot (~12L, bottom 0.42m above ember bed)
  const stewPot = new THREE.Mesh(geos.smallSphere, mats.iron);
  stewPot.scale.set(0.19, 0.15, 0.19);
  stewPot.position.y = 0.72;
  stewPot.castShadow = true;
  const potRimGeo = new THREE.TorusGeometry(0.175, 0.02, 6, 14);
  potRimGeo.rotateX(Math.PI / 2);
  const potRim = new THREE.Mesh(potRimGeo, mats.iron);
  potRim.position.y = 0.83;
  campGroup.add(apexRing, potChain, stewPot, potRim);
  disposables.push(apexRingGeo, potRimGeo);

  // Two slope-matched grounded driftwood log benches + thin contoured draped coastal blanket
  const benchGeo = ensureUv1(new THREE.CylinderGeometry(0.23, 0.27, 2.55, 10));
  benchGeo.rotateZ(Math.PI / 2);
  disposables.push(benchGeo);

  const b1Yaw = 0.52;
  const b1x = -2.15;
  const b1z = 1.35;
  const b1EndL = getIslandHeight(campPos.x + b1x - Math.cos(b1Yaw) * 1.1, campPos.z + b1z + Math.sin(b1Yaw) * 1.1);
  const b1EndR = getIslandHeight(campPos.x + b1x + Math.cos(b1Yaw) * 1.1, campPos.z + b1z - Math.sin(b1Yaw) * 1.1);
  const b1MidY = (b1EndL + b1EndR) * 0.5;
  const b1Tilt = Math.atan2(b1EndR - b1EndL, 2.2);
  const bench1 = new THREE.Mesh(benchGeo, driftwoodMat);
  bench1.position.set(b1x, b1MidY - campY + 0.22, b1z);
  bench1.rotation.order = 'YXZ';
  bench1.rotation.y = b1Yaw;
  bench1.rotation.z = b1Tilt;
  bench1.castShadow = true;
  bench1.receiveShadow = true;
  campGroup.add(bench1);

  // Thin woven coastal blanket contoured smoothly over driftwood bench 1 (replaces 0.34m thick box!)
  const blanketGeo = new THREE.PlaneGeometry(0.86, 0.82, 10, 12);
  const blPos = blanketGeo.attributes.position;
  for (let i = 0; i < blPos.count; i += 1) {
    const u = blPos.getX(i); // along log length
    const v = blPos.getY(i); // wraps over cylinder circumference
    const wrapAngle = (v / 0.41) * 1.55; // drapes down both sides of log
    const r = 0.265 + Math.sin(u * 14.0) * 0.008;
    const lx = u;
    const ly = Math.cos(wrapAngle) * r;
    const lz = Math.sin(wrapAngle) * r;
    blPos.setXYZ(i, lx, ly, lz);
  }
  blanketGeo.computeVertexNormals();
  const blanket = new THREE.Mesh(blanketGeo, mats.awning);
  blanket.position.set(b1x + 0.1, b1MidY - campY + 0.23, b1z - 0.06);
  blanket.rotation.order = 'YXZ';
  blanket.rotation.y = b1Yaw;
  blanket.rotation.z = b1Tilt;
  blanket.castShadow = true;
  campGroup.add(blanket);
  disposables.push(blanketGeo);

  const b2Yaw = -0.60;
  const b2x = 2.05;
  const b2z = 1.42;
  const b2EndL = getIslandHeight(campPos.x + b2x - Math.cos(b2Yaw) * 1.1, campPos.z + b2z + Math.sin(b2Yaw) * 1.1);
  const b2EndR = getIslandHeight(campPos.x + b2x + Math.cos(b2Yaw) * 1.1, campPos.z + b2z - Math.sin(b2Yaw) * 1.1);
  const b2MidY = (b2EndL + b2EndR) * 0.5;
  const b2Tilt = Math.atan2(b2EndR - b2EndL, 2.2);
  const bench2 = new THREE.Mesh(benchGeo, driftwoodMat);
  bench2.position.set(b2x, b2MidY - campY + 0.22, b2z);
  bench2.rotation.order = 'YXZ';
  bench2.rotation.y = b2Yaw;
  bench2.rotation.z = b2Tilt;
  bench2.castShadow = true;
  bench2.receiveShadow = true;
  campGroup.add(bench2);

  // Camp side crate with enamel mug & small storm lantern (round-4 A3: nudged SW clear of the
  // path-seg-8 flight's last tread, which now passes east of the campfire ring)
  const crY = getIslandHeight(campPos.x + 1.35, campPos.z - 1.55) - campY;
  addCrate(campGroup, 1.35, crY + 0.26, -1.55, 0.62, 0.48, 0.52, 0.4, mats, geos);
  const campLamp = new THREE.Mesh(geos.unitCyl, mats.lanternGlow);
  campLamp.scale.set(0.08, 0.18, 0.08);
  campLamp.position.set(1.28, crY + 0.6, -1.52);
  const campLampCap = new THREE.Mesh(geos.smallCone, mats.iron);
  campLampCap.scale.set(0.13, 0.08, 0.13);
  campLampCap.position.set(1.28, crY + 0.72, -1.52);
  const mug = new THREE.Mesh(geos.unitCyl, mats.lifebuoyWhite);
  mug.scale.set(0.06, 0.11, 0.06);
  mug.position.set(1.52, crY + 0.56, -1.62);
  campGroup.add(campLamp, campLampCap, mug);

  // Animated GLSL volumetric campfire flames
  const flameUniforms = { uTime: { value: 0 }, uPower: { value: 1.0 } };
  const flameMat = new THREE.ShaderMaterial({
    uniforms: flameUniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 p = position;
        float h = clamp(uv.y, 0.0, 1.0);
        p.x += sin(uTime * 6.5 + h * 4.8) * 0.13 * h;
        p.z += cos(uTime * 5.3 + h * 4.1) * 0.11 * h;
        p.y *= 0.92 + 0.14 * sin(uTime * 8.2);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uPower;
      varying vec2 vUv;
      void main() {
        float h = vUv.y;
        float flick = sin(vUv.x * 12.0 + uTime * 9.0) * 0.5 + 0.5;
        float taper = 1.0 - smoothstep(0.05, 0.98, h + flick * 0.12);
        vec3 colCore = vec3(1.0, 0.95, 0.65);
        vec3 colMid = vec3(1.0, 0.52, 0.12);
        vec3 colTip = vec3(0.85, 0.16, 0.04);
        vec3 col = mix(colCore, colMid, smoothstep(0.1, 0.55, h));
        col = mix(col, colTip, smoothstep(0.5, 0.95, h));
        float alpha = taper * smoothstep(0.0, 0.14, h) * uPower * 0.92;
        if (alpha < 0.02) discard;
        gl_FragColor = vec4(col * 1.4, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  });

  const flameOuterGeo = new THREE.ConeGeometry(0.42, 1.05, 12, 8, true);
  const flameOuter = new THREE.Mesh(flameOuterGeo, flameMat);
  flameOuter.userData.dynamic = true;
  flameOuter.position.y = 0.58;
  flameOuter.renderOrder = 3;
  const flameInnerGeo = new THREE.ConeGeometry(0.24, 0.72, 10, 6, true);
  const flameInner = new THREE.Mesh(flameInnerGeo, flameMat);
  flameInner.userData.dynamic = true;
  flameInner.position.y = 0.44;
  flameInner.rotation.y = 1.1;
  flameInner.renderOrder = 3;
  campGroup.add(flameOuter, flameInner);
  disposables.push(flameMat, flameOuterGeo, flameInnerGeo);

  // Circular radial glowing spark sprite texture
  const sparkCanvas = document.createElement('canvas');
  sparkCanvas.width = 64;
  sparkCanvas.height = 64;
  const sCtx = sparkCanvas.getContext('2d');
  const sGrad = sCtx.createRadialGradient(32, 32, 2, 32, 32, 30);
  sGrad.addColorStop(0, 'rgba(255, 250, 210, 1)');
  sGrad.addColorStop(0.35, 'rgba(255, 178, 66, 0.9)');
  sGrad.addColorStop(1, 'rgba(255, 110, 20, 0)');
  sCtx.fillStyle = sGrad;
  sCtx.fillRect(0, 0, 64, 64);
  const sparkTex = new THREE.CanvasTexture(sparkCanvas);
  sparkTex.colorSpace = THREE.SRGBColorSpace;

  const sparkCount = 26;
  const sparkPos = new Float32Array(sparkCount * 3);
  const sparkPhase = new Float32Array(sparkCount);
  const sparkAngle = new Float32Array(sparkCount);
  const sparkRadius = new Float32Array(sparkCount);
  const rngSpk = createRng(8812);
  for (let i = 0; i < sparkCount; i += 1) {
    sparkPhase[i] = rngSpk();
    sparkAngle[i] = rngSpk() * Math.PI * 2;
    sparkRadius[i] = lerp(0.18, 0.68, rngSpk());
  }
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  const sparkMat = new THREE.PointsMaterial({
    color: '#ffbe58',
    map: sparkTex,
    size: 0.34,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const sparks = new THREE.Points(sparkGeo, sparkMat);
  sparks.renderOrder = 3;
  campGroup.add(sparks);
  disposables.push(sparkGeo, sparkMat, sparkTex);

  // Single warm campfire PointLight (merged from dual campfire lights to minimize PBR fragment cost)
  const fireLight = new THREE.PointLight('#ff8c38', 4, 38, 1.35);
  fireLight.position.set(0, 1.5, 0.35);
  campGroup.add(fireLight);

  // ============================================================================
  // 6. TIDE POOL & COVE SHORELINE MICRO-DETAILS (STARFISH & SEASHELLS)
  // ============================================================================
  // M2-4 负分修复: starfish no longer sit on dry sand — every one lives INSIDE a tide pool,
  // below the waterline on the wet pool bed, with darker wet-rock coloration.
  const starMat = new THREE.MeshStandardMaterial({ color: '#9c4638', roughness: 0.8 });
  const shellCreamMat = new THREE.MeshStandardMaterial({ color: '#efe3cf', roughness: 0.62 });
  const shellCoralMat = new THREE.MeshStandardMaterial({ color: '#d9b294', roughness: 0.66 });
  disposables.push(starMat, shellCreamMat, shellCoralMat);

  const starShape = new THREE.Shape();
  for (let i = 0; i < 10; i += 1) {
    const a = (i / 10) * Math.PI * 2;
    const r = i % 2 === 0 ? 0.26 : 0.095;
    if (i === 0) starShape.moveTo(Math.cos(a) * r, Math.sin(a) * r);
    else starShape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  starShape.closePath();
  const starGeo = new THREE.ExtrudeGeometry(starShape, { depth: 0.045, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.015, bevelSegments: 1 });
  starGeo.rotateX(-Math.PI / 2);
  disposables.push(starGeo);

  const rngShore = createRng(6623);
  const starPlacements = [
    { pool: TIDE_POOLS[0], fx: 0.42, fz: 0.38 },
    { pool: TIDE_POOLS[0], fx: -0.5, fz: -0.3 },
    { pool: TIDE_POOLS[0], fx: 0.1, fz: -0.55 },
    { pool: TIDE_POOLS[1], fx: 0.35, fz: 0.3 },
    { pool: TIDE_POOLS[1], fx: -0.45, fz: 0.12 },
    { pool: TIDE_POOLS[1], fx: 0.05, fz: -0.42 },
  ];
  const starInst = new THREE.InstancedMesh(starGeo, starMat, starPlacements.length);
  starInst.name = 'TidePoolStarfish';
  {
    const starM = new THREE.Matrix4();
    const starQ = new THREE.Quaternion();
    const starE = new THREE.Euler();
    const starP = new THREE.Vector3();
    const starS = new THREE.Vector3();
    for (let i = 0; i < starPlacements.length; i += 1) {
      const sp = starPlacements[i];
      starE.set(0, rngShore() * Math.PI * 2, 0);
      starQ.setFromEuler(starE);
      starP.set(sp.pool.x + sp.fx * sp.pool.rx, sp.pool.waterY - sp.pool.bedDepth + 0.04, sp.pool.z + sp.fz * sp.pool.rz);
      const s = lerp(0.85, 1.25, rngShore());
      starS.set(s, s, s);
      starM.compose(starP, starQ, starS);
      starInst.setMatrixAt(i, starM);
    }
    starInst.instanceMatrix.needsUpdate = true;
  }
  group.add(starInst);

  // Wrack-line seashells: 3 shell forms (limpet cones / clam discs / tilted whelks) across
  // 2 colourways — 3 explicit InstancedMeshes instead of 18 loose meshes (M2-4 batch).
  const shellBandSpecs = [];
  for (let i = 0; i < 21; i += 1) {
    const sx = i < 12 ? lerp(8.0, 20.5, rngShore()) : lerp(-26.5, -10.5, rngShore());
    const sz = i < 12 ? lerp(20.5, 26.2, rngShore()) : lerp(17.5, 22.2, rngShore());
    const sy = getIslandHeight(sx, sz);
    if (sy < 0.08 || sy > 1.8) continue;
    shellBandSpecs.push({ sx, sy, sz, yaw: rngShore() * Math.PI * 2, s: lerp(0.8, 1.3, rngShore()) });
  }
  const limpetGeo = geos.smallCone;
  const clamGeo = geos.smallSphere;
  const whelkGeo = geos.smallCone;
  const shellBandCounts = [0, 0, 0];
  for (let i = 0; i < shellBandSpecs.length; i += 1) shellBandCounts[i % 3] += 1;
  const shellLimpetInst = new THREE.InstancedMesh(limpetGeo, shellCreamMat, Math.max(1, shellBandCounts[0]));
  const shellClamInst = new THREE.InstancedMesh(clamGeo, shellCoralMat, Math.max(1, shellBandCounts[1]));
  const shellWhelkInst = new THREE.InstancedMesh(whelkGeo, shellCreamMat, Math.max(1, shellBandCounts[2]));
  shellLimpetInst.name = 'ShellLimpets';
  shellClamInst.name = 'ShellClams';
  shellWhelkInst.name = 'ShellWhelks';
  {
    const shellM = new THREE.Matrix4();
    const shellQ = new THREE.Quaternion();
    const shellE = new THREE.Euler();
    const shellP = new THREE.Vector3();
    const shellScl = new THREE.Vector3();
    const cursor = [0, 0, 0];
    for (let i = 0; i < shellBandSpecs.length; i += 1) {
      const sp = shellBandSpecs[i];
      const kind = i % 3;
      shellE.set(Math.PI * 0.42, sp.yaw, 0);
      shellQ.setFromEuler(shellE);
      shellP.set(sp.sx, sp.sy + 0.03, sp.sz);
      let scl;
      if (kind === 0) scl = [0.12 * sp.s, 0.22 * sp.s, 0.1 * sp.s];
      else if (kind === 1) scl = [0.15 * sp.s, 0.05 * sp.s, 0.13 * sp.s];
      else scl = [0.09 * sp.s, 0.26 * sp.s, 0.09 * sp.s];
      shellScl.set(scl[0], scl[1], scl[2]);
      shellM.compose(shellP, shellQ, shellScl);
      const target = kind === 0 ? shellLimpetInst : kind === 1 ? shellClamInst : shellWhelkInst;
      target.setMatrixAt(cursor[kind], shellM);
      cursor[kind] += 1;
    }
    for (const inst of [shellLimpetInst, shellClamInst, shellWhelkInst]) inst.instanceMatrix.needsUpdate = true;
  }
  group.add(shellLimpetInst, shellClamInst, shellWhelkInst);

  // ============================================================================
  // 7. F4 LIVING DETAILS: fishing work yard, sand-spit camp, creek stepping stones,
  //    low spit boardwalk spur and the hidden waterfall-listening perch.
  // ============================================================================
  const f4Group = new THREE.Group();
  f4Group.name = 'F4LivingDetails';
  group.add(f4Group);
  const rngF4 = createRng(9404);
  // Dried fish swing as one InstancedMesh (single draw call) about their hanging beam.
  const fishSway = {
    inst: null,
    items: [],
    tmpM: new THREE.Matrix4(),
    tmpQ: new THREE.Quaternion(),
    tmpE: new THREE.Euler(),
    tmpP: new THREE.Vector3(),
    tmpS: new THREE.Vector3(),
  };

  const addRopeSegment = (parent, ax, ay, az, bx, by, bz, radius = 0.022) => {
    const len = Math.hypot(bx - ax, by - ay, bz - az);
    if (len < 0.01) return;
    const rope = new THREE.Mesh(geos.unitCyl, mats.rope);
    rope.scale.set(radius, len, radius);
    rope.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    rope.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(bx - ax, by - ay, bz - az).normalize(),
    );
    parent.add(rope);
  };
  // ---- 7A. Fishing-village work yard: drying rack, net-repair table, baskets & rope ----
  {
    const yard = VILLAGE_WORK_YARD;

    // Scattered stone paving of the little work square (terrain-following, no big buried box).
    for (let i = 0; i < 7; i += 1) {
      const a = (i / 7) * Math.PI * 2 + 0.4;
      const px = yard.lanePatch.x + Math.cos(a) * (0.7 + (i % 3) * 0.55);
      const pz = yard.lanePatch.z + Math.sin(a) * (0.45 + (i % 2) * 0.5);
      const py = getIslandHeight(px, pz);
      const slab = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
      slab.scale.set(0.62 + (i % 3) * 0.12, 0.09, 0.44 + (i % 2) * 0.1);
      slab.position.set(px, py + 0.01, pz);
      slab.rotation.y = a * 1.7;
      slab.receiveShadow = true;
      f4Group.add(slab);
      recordSceneSlab('life-yard-paving', px, pz, slab.scale.x, slab.scale.z, slab.rotation.y);
    }

    // Fish-drying rack: A-frame posts, two hanging beams and 18 instanced dried fish.
    const fr = yard.fishRack;
    const frBase = getIslandHeight(fr.x, fr.z);
    const rack = new THREE.Group();
    rack.position.set(fr.x, frBase, fr.z);
    rack.rotation.y = fr.yaw;
    f4Group.add(rack);
    const rackH = LIFE_METRICS.fishRackPostHeight;
    for (const sx of [-0.82, 0.82]) {
      for (const sz of [-0.26, 0.26]) {
        const post = new THREE.Mesh(geos.unitCyl, mats.darkWood);
        post.scale.set(0.05, rackH, 0.05);
        post.position.set(sx, rackH * 0.5, sz);
        post.rotation.x = sz > 0 ? 0.2 : -0.2;
        post.castShadow = true;
        rack.add(post);
      }
    }
    for (const by of [rackH - 0.12, rackH - 0.62]) {
      const beam = new THREE.Mesh(geos.unitCyl, mats.darkWood);
      beam.rotation.z = Math.PI / 2;
      beam.scale.set(0.042, LIFE_METRICS.fishRackLength, 0.042);
      beam.position.set(0, by, 0);
      beam.castShadow = true;
      rack.add(beam);
    }

    const fishBody = new THREE.SphereGeometry(0.5, 6, 4);
    fishBody.scale(0.05, 0.2, 0.075);
    fishBody.translate(0, -0.2, 0);
    const fishTail = new THREE.ConeGeometry(0.06, 0.1, 4);
    fishTail.rotateX(Math.PI);
    fishTail.translate(0, 0.02, 0);
    const fishGeo = mergeIndexedGeometries([fishBody, fishTail]);
    fishBody.dispose();
    fishTail.dispose();
    const fishMat = new THREE.MeshStandardMaterial({
      color: '#c9d2cf',
      metalness: 0.28,
      roughness: 0.5,
    });
    disposables.push(fishGeo, fishMat);
    const fishInst = new THREE.InstancedMesh(fishGeo, fishMat, LIFE_METRICS.fishCount);
    fishInst.name = 'DryingFish';
    fishInst.castShadow = true;
    const fishColor = new THREE.Color();
    for (let i = 0; i < LIFE_METRICS.fishCount; i += 1) {
      const row = i < 9 ? 0 : 1;
      const col = i % 9;
      const lx = -0.76 + col * 0.19;
      const beamY = rackH - 0.12 - row * 0.5;
      fishSway.items.push({
        x: fr.x + Math.cos(fr.yaw) * lx,
        y: frBase + beamY - 0.02,
        z: fr.z - Math.sin(fr.yaw) * lx,
        yaw: fr.yaw + (rngF4() - 0.5) * 0.5,
        phase: rngF4() * Math.PI * 2,
        scale: 0.85 + rngF4() * 0.35,
      });
      fishColor.setHSL(0.45, 0.08, 0.62 + rngF4() * 0.12);
      fishInst.setColorAt(i, fishColor);
    }
    if (fishInst.instanceColor) fishInst.instanceColor.needsUpdate = true;
    fishSway.inst = fishInst;
    f4Group.add(fishInst);
    recordSceneProp('fish-drying-rack', fr.x, fr.z, 0.95);

    // Net-repair table: wooden bench-table, half-laid net, spools, float jar and a stool.
    const nt = yard.netTable;
    const ntBase = getIslandHeight(nt.x, nt.z);
    const table = new THREE.Group();
    table.position.set(nt.x, ntBase, nt.z);
    table.rotation.y = nt.yaw;
    f4Group.add(table);
    const tableTop = new THREE.Mesh(geos.unitBox, mats.plankLight);
    tableTop.scale.set(LIFE_METRICS.netTableWidth, 0.07, LIFE_METRICS.netTableDepth);
    tableTop.position.y = LIFE_METRICS.netTableTop;
    tableTop.castShadow = true;
    tableTop.receiveShadow = true;
    table.add(tableTop);
    for (const lx of [-0.58, 0.58]) {
      for (const lz of [-0.26, 0.26]) {
        const leg = new THREE.Mesh(geos.unitBox, mats.darkWood);
        leg.scale.set(0.07, LIFE_METRICS.netTableTop, 0.07);
        leg.position.set(lx, LIFE_METRICS.netTableTop * 0.5, lz);
        table.add(leg);
      }
    }
    const shelf = new THREE.Mesh(geos.unitBox, mats.plankLight);
    shelf.scale.set(1.15, 0.05, 0.5);
    shelf.position.y = 0.28;
    shelf.castShadow = true;
    shelf.receiveShadow = true;
    table.add(shelf);

    // Half-laid fishing net draped over the table top with a billowing free edge.
    const repairNetGeo = new THREE.PlaneGeometry(1.12, 0.62, 12, 8);
    const rnPos = repairNetGeo.attributes.position;
    for (let i = 0; i < rnPos.count; i += 1) {
      const vx = rnPos.getX(i);
      const vy = rnPos.getY(i);
      rnPos.setZ(i, Math.sin(vx * 7.5) * 0.05 + Math.cos(vy * 6.0) * 0.03);
    }
    repairNetGeo.computeVertexNormals();
    const repairNet = new THREE.Mesh(repairNetGeo, mats.fishingNet);
    repairNet.rotation.x = -Math.PI * 0.5;
    repairNet.rotation.z = 0.16;
    repairNet.position.set(-0.05, LIFE_METRICS.netTableTop + 0.055, 0.02);
    table.add(repairNet);
    disposables.push(repairNetGeo);
    for (let i = 0; i < 3; i += 1) {
      const spool = new THREE.Mesh(geos.unitCyl, mats.wood);
      spool.scale.set(0.055, 0.08, 0.055);
      spool.position.set(0.45 - i * 0.12, LIFE_METRICS.netTableTop + 0.09, -0.22 + (i % 2) * 0.1);
      table.add(spool);
    }
    const floatJar = new THREE.Mesh(geos.unitCyl, mats.lanternGlow);
    floatJar.scale.set(0.085, 0.15, 0.085);
    floatJar.position.set(-0.52, LIFE_METRICS.netTableTop + 0.12, 0.2);
    const floatJarCap = new THREE.Mesh(geos.unitCyl, mats.iron);
    floatJarCap.scale.set(0.09, 0.025, 0.09);
    floatJarCap.position.set(-0.52, LIFE_METRICS.netTableTop + 0.2, 0.2);
    table.add(floatJar, floatJarCap);
    recordSceneProp('net-repair-table', nt.x, nt.z, 0.78);

    // Repair stool beside the table.
    const bn = yard.bench;
    const bnBase = getIslandHeight(bn.x, bn.z);
    const stool = new THREE.Group();
    stool.position.set(bn.x, bnBase, bn.z);
    stool.rotation.y = bn.yaw;
    f4Group.add(stool);
    const seat = new THREE.Mesh(geos.unitBox, mats.plankLight);
    seat.scale.set(0.95, 0.06, 0.28);
    seat.position.y = 0.42;
    seat.castShadow = true;
    seat.receiveShadow = true;
    stool.add(seat);
    for (const lx of [-0.38, 0.38]) {
      const leg = new THREE.Mesh(geos.unitBox, mats.darkWood);
      leg.scale.set(0.06, 0.42, 0.24);
      leg.position.set(lx, 0.21, 0);
      stool.add(leg);
    }

    // Fish crate, wicker basket and coiled mooring rope around the yard.
    const cr = yard.crate;
    addCrate(f4Group, cr.x, getIslandHeight(cr.x, cr.z) + 0.21, cr.z, 0.58, 0.4, 0.42, 0.3, mats, geos);
    recordSceneProp('yard-crate', cr.x, cr.z, 0.32);
    const bk = yard.basket;
    const basketBody = new THREE.Mesh(geos.unitCyl, mats.rope);
    basketBody.scale.set(0.21, 0.3, 0.21);
    basketBody.position.set(bk.x, getIslandHeight(bk.x, bk.z) + 0.15, bk.z);
    const basketRim = new THREE.Mesh(geos.unitCyl, mats.rope);
    basketRim.scale.setScalar(0.85);
    basketRim.position.set(bk.x, getIslandHeight(bk.x, bk.z) + 0.3, bk.z);
    f4Group.add(basketBody, basketRim);
    recordSceneProp('yard-basket', bk.x, bk.z, 0.28);
    const rc = yard.ropeCoil;
    const rcBase = getIslandHeight(rc.x, rc.z);
    for (let i = 0; i < 3; i += 1) {
      const coil = new THREE.Mesh(geos.unitCyl, mats.rope);
      coil.scale.set(0.2 - i * 0.03, 0.035, 0.2 - i * 0.03);
      coil.position.set(rc.x, rcBase + 0.02 + i * 0.04, rc.z);
      coil.rotation.y = i * 0.5;
      f4Group.add(coil);
    }
    recordSceneProp('yard-rope', rc.x, rc.z, 0.3);
  }
  // Small fish basket stowed on the netRack work platform (registered as an on-pad prop).
  {
    const nb = { x: -9.2, z: 18.55 };
    const nbY = nrDeckTopY;
    const nbBasket = new THREE.Mesh(geos.unitCyl, mats.rope);
    nbBasket.scale.set(0.17, 0.24, 0.17);
    nbBasket.position.set(nb.x, nbY + 0.12, nb.z);
    const nbRim = new THREE.Mesh(geos.unitCyl, mats.rope);
    nbRim.scale.setScalar(0.72);
    nbRim.position.set(nb.x, nbY + 0.24, nb.z);
    f4Group.add(nbBasket, nbRim);
    recordSceneProp('netrack-fish-basket', nb.x, nb.z, 0.22, { allowOnPad: true });
  }

  // ---- 7B. Sand-spit camp: canvas ridge tent, two deck chairs and a buoy string ----
  {
    const camp = SPIT_CAMP;
    // Plain weathered canvas for tent and chair fabric (one shared material = one batch).
    const canvasMat = new THREE.MeshStandardMaterial({
      color: '#d9c8a4',
      roughness: 0.93,
      side: THREE.DoubleSide,
    });
    disposables.push(canvasMat);
    // Canvas ridge tent (A-frame prism, ridge pole, end poles, guy ropes and pegs).
    const tp = camp.tent;
    const tentBase = getIslandHeight(tp.x, tp.z);
    const tent = new THREE.Group();
    tent.position.set(tp.x, tentBase, tp.z);
    tent.rotation.y = tp.yaw;
    f4Group.add(tent);
    const halfW = LIFE_METRICS.tentWidth * 0.5;
    const halfL = LIFE_METRICS.tentLength * 0.5;
    const peak = LIFE_METRICS.tentPeakHeight;
    const slopeLen = Math.hypot(halfW, peak);
    for (const side of [-1, 1]) {
      const canvasPanel = new THREE.Mesh(geos.unitBox, canvasMat);
      canvasPanel.scale.set(0.035, slopeLen, LIFE_METRICS.tentLength);
      canvasPanel.position.set(side * halfW * 0.5, peak * 0.5, 0);
      canvasPanel.rotation.z = side * Math.atan2(halfW, peak);
      canvasPanel.castShadow = true;
      canvasPanel.receiveShadow = true;
      tent.add(canvasPanel);
    }
    for (const side of [-1, 1]) {
      const backEave = new THREE.Mesh(geos.unitBox, canvasMat);
      backEave.scale.set(0.035, slopeLen, 0.05);
      backEave.position.set(side * halfW * 0.5, peak * 0.5, -halfL);
      backEave.rotation.z = side * Math.atan2(halfW, peak);
      tent.add(backEave);
    }
    // Stepped canvas strips close the back triangle (same box+canvas batch, no extra draw).
    const backStrips = 4;
    for (let i = 0; i < backStrips; i += 1) {
      const t = (i + 0.5) / backStrips;
      const stripW = LIFE_METRICS.tentWidth * (1 - t) + 0.08;
      const strip = new THREE.Mesh(geos.unitBox, canvasMat);
      strip.scale.set(stripW, peak / backStrips + 0.02, 0.03);
      strip.position.set(0, (i + 0.5) * (peak / backStrips), -halfL);
      tent.add(strip);
    }
    const ridge = new THREE.Mesh(geos.unitCyl, mats.darkWood);
    ridge.rotation.x = Math.PI * 0.5;
    ridge.scale.set(0.035, LIFE_METRICS.tentLength + 0.3, 0.035);
    ridge.position.set(0, peak, 0);
    tent.add(ridge);
    for (const ez of [-halfL, halfL]) {
      for (const side of [-1, 1]) {
        const pole = new THREE.Mesh(geos.unitCyl, mats.darkWood);
        pole.scale.set(0.028, peak * 1.02, 0.028);
        pole.position.set(side * halfW * 0.5, peak * 0.5, ez);
        pole.rotation.z = side * Math.atan2(halfW, peak);
        tent.add(pole);
      }
    }
    for (const ez of [-halfL - 0.55, halfL + 0.55]) {
      addRopeSegment(tent, 0, peak, ez > 0 ? halfL : -halfL, 0, 0.02, ez, 0.015);
      const peg = new THREE.Mesh(geos.unitBox, mats.darkWood);
      peg.scale.set(0.05, 0.16, 0.05);
      peg.position.set(0, 0.02, ez);
      tent.add(peg);
    }
    const groundCloth = new THREE.Mesh(geos.unitBox, canvasMat);
    groundCloth.scale.set(LIFE_METRICS.tentWidth - 0.25, 0.02, LIFE_METRICS.tentLength - 0.3);
    groundCloth.position.y = 0.02;
    tent.add(groundCloth);
    recordSceneProp('camp-tent', tp.x, tp.z, 1.25);

    // Two low canvas-and-timber deck chairs facing the south-east sea.
    for (const [idx, chair] of [camp.chairA, camp.chairB].entries()) {
      const cb = getIslandHeight(chair.x, chair.z);
      const chairGroup = new THREE.Group();
      chairGroup.position.set(chair.x, cb, chair.z);
      chairGroup.rotation.y = chair.yaw;
      f4Group.add(chairGroup);
      // Two tilted side rails carry a canvas sling of cross slats (recliner profile).
      for (const side of [-1, 1]) {
        const rail = new THREE.Mesh(geos.unitBox, mats.darkWood);
        rail.scale.set(0.05, 0.05, 1.15);
        rail.position.set(side * 0.27, 0.34, 0);
        rail.rotation.x = -0.32;
        chairGroup.add(rail);
        for (const [lz, ly] of [
          [0.4, 0.18],
          [-0.35, 0.5],
        ]) {
          const leg = new THREE.Mesh(geos.unitBox, mats.darkWood);
          leg.scale.set(0.05, 0.36, 0.05);
          leg.position.set(side * 0.27, ly, lz);
          chairGroup.add(leg);
        }
      }
      for (let s = 0; s < 6; s += 1) {
        const t = s / 5;
        const slat = new THREE.Mesh(geos.unitBox, canvasMat);
        slat.scale.set(0.54, 0.03, 0.13);
        slat.position.set(0, lerp(0.25, 0.72, t), lerp(0.48, -0.52, t));
        slat.rotation.x = -0.32;
        chairGroup.add(slat);
      }
      recordSceneProp(idx === 0 ? 'camp-chair-a' : 'camp-chair-b', chair.x, chair.z, 0.42);
    }
    // One shadow-flag pattern for every canvas mesh so the whole fabric set batches once.
    for (const rootObj of [tent, ...f4Group.children.filter((o) => o.isGroup && o !== tent)]) {
      rootObj.traverse((o) => {
        if (o.isMesh && o.material === canvasMat) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
    }

    // Buoy string: two stakes and a sagging rope hung with cork/glass floats.
    const bs = camp.buoyString;
    const stakeH = 0.85;
    for (const p of [bs.from, bs.to]) {
      createGroundedPost(f4Group, {
        x: p.x,
        z: p.z,
        topY: getIslandHeight(p.x, p.z) + stakeH,
        radius: 0.045,
        isSquare: false,
        mat: mats.darkWood,
        geos,
      });
    }
    const bsSegs = 10;
    for (let i = 0; i < bsSegs; i += 1) {
      const t0 = i / bsSegs;
      const t1 = (i + 1) / bsSegs;
      const sag = (t) => -Math.sin(t * Math.PI) * 0.28;
      const p0 = {
        x: lerp(bs.from.x, bs.to.x, t0),
        y: getIslandHeight(lerp(bs.from.x, bs.to.x, t0), lerp(bs.from.z, bs.to.z, t0)) + stakeH - 0.05 + sag(t0),
        z: lerp(bs.from.z, bs.to.z, t0),
      };
      const p1 = {
        x: lerp(bs.from.x, bs.to.x, t1),
        y: getIslandHeight(lerp(bs.from.x, bs.to.x, t1), lerp(bs.from.z, bs.to.z, t1)) + stakeH - 0.05 + sag(t1),
        z: lerp(bs.from.z, bs.to.z, t1),
      };
      addRopeSegment(f4Group, p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, 0.014);
    }
    for (let i = 0; i < bs.floats; i += 1) {
      const t = (i + 0.5) / bs.floats;
      const fx = lerp(bs.from.x, bs.to.x, t);
      const fz = lerp(bs.from.z, bs.to.z, t);
      const fy = getIslandHeight(fx, fz) + stakeH - 0.05 - Math.sin(t * Math.PI) * 0.28;
      const float = new THREE.Mesh(geos.smallSphere, i % 2 === 0 ? mats.floatAmber : mats.floatTeal);
      float.scale.setScalar(0.085);
      float.position.set(fx, fy - 0.1, fz);
      f4Group.add(float);
    }
    recordSceneProp(
      'camp-buoy-string',
      (bs.from.x + bs.to.x) * 0.5,
      (bs.from.z + bs.to.z) * 0.5,
      1.55,
    );
  }

  // ---- 7C. Creek stepping stones: seven flat wet-top stones seated on the creek bed ----
  {
    const wetStoneMat = new THREE.MeshStandardMaterial({
      color: '#5f6a66',
      roughness: 0.3,
      metalness: 0.04,
    });
    const capGeo = new THREE.CylinderGeometry(1, 1.15, 1, 12);
    disposables.push(wetStoneMat, capGeo);
    const caps = new THREE.InstancedMesh(capGeo, wetStoneMat, CREEK_STEPPING_STONES.length);
    caps.name = 'CreekSteppingStoneCaps';
    caps.castShadow = true;
    caps.receiveShadow = true;
    const capM = new THREE.Matrix4();
    const capQ = new THREE.Quaternion();
    const capE = new THREE.Euler();
    const capP = new THREE.Vector3();
    const capS = new THREE.Vector3();
    for (let i = 0; i < CREEK_STEPPING_STONES.length; i += 1) {
      const st = CREEK_STEPPING_STONES[i];
      const topY = st.topY;
      const botY = st.bedY - st.embed;
      const stoneH = Math.max(0.2, topY - botY);
      capE.set(0, i * 0.7, 0);
      capQ.setFromEuler(capE);
      capP.set(st.x, botY + stoneH * 0.5, st.z);
      capS.set(st.radius, stoneH, st.radius * 0.88);
      capM.compose(capP, capQ, capS);
      caps.setMatrixAt(i, capM);
      recordSceneSlab('creek-stepping-stone', st.x, st.z, st.radius * 2, st.radius * 1.76, i * 0.7);
    }
    caps.instanceMatrix.needsUpdate = true;
    f4Group.add(caps);
  }

  // ---- 7D. Low sand-spit boardwalk: short piles, low rope rails and stone steps at both ends ----
  {
    const bw = SPIT_BOARDWALK;
    const flights = computeBoardwalkFlights();
    const halfW = bw.width * 0.5;
    for (let i = 0; i < bw.route.length - 1; i += 1) {
      const a = bw.route[i];
      const b = bw.route[i + 1];
      const ya = bw.deckY[i];
      const yb = bw.deckY[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      const yaw = Math.atan2(dx, dz);
      const pitch = -Math.atan2(yb - ya, len);
      const ux = dx / len;
      const uz = dz / len;
      // cross planks
      const planks = Math.max(2, Math.round(len / 0.28));
      for (let p = 0; p < planks; p += 1) {
        const t = (p + 0.5) / planks;
        const plank = new THREE.Mesh(geos.unitBox, mats.plankLight);
        plank.scale.set(bw.width + 0.06, 0.06, 0.24);
        plank.position.set(lerp(a.x, b.x, t), lerp(ya, yb, t) - 0.03, lerp(a.z, b.z, t));
        plank.rotation.order = 'YXZ';
        plank.rotation.y = yaw;
        plank.rotation.x = pitch;
        plank.castShadow = true;
        plank.receiveShadow = true;
        f4Group.add(plank);
      }
      // two stringers under the planks
      for (const side of [-1, 1]) {
        const stringer = new THREE.Mesh(geos.unitBox, mats.darkWood);
        stringer.scale.set(0.08, 0.14, len);
        stringer.position.set(
          (a.x + b.x) * 0.5 + side * (halfW - 0.07) * uz,
          (ya + yb) * 0.5 - 0.13,
          (a.z + b.z) * 0.5 - side * (halfW - 0.07) * ux,
        );
        stringer.rotation.order = 'YXZ';
        stringer.rotation.y = yaw;
        stringer.rotation.x = pitch;
        f4Group.add(stringer);
      }
      recordSceneSlab('spit-boardwalk', (a.x + b.x) * 0.5, (a.z + b.z) * 0.5, bw.width, len, yaw);
    }
    // short piles + low rope rail posts at every node
    for (let i = 0; i < bw.route.length; i += 1) {
      const p = bw.route[i];
      const yaw = Math.atan2(
        (bw.route[Math.min(i + 1, bw.route.length - 1)].x - bw.route[Math.max(i - 1, 0)].x),
        (bw.route[Math.min(i + 1, bw.route.length - 1)].z - bw.route[Math.max(i - 1, 0)].z),
      );
      const ux = Math.sin(yaw);
      const uz = Math.cos(yaw);
      for (const side of [-1, 1]) {
        const px = p.x + side * (halfW - 0.06) * uz;
        const pz = p.z - side * (halfW - 0.06) * ux;
        createGroundedPost(f4Group, {
          x: px,
          z: pz,
          topY: bw.deckY[i] + LIFE_METRICS.boardwalkRopeHeight,
          radius: 0.038,
          isSquare: false,
          mat: mats.darkWood,
          geos,
          embed: LIFE_METRICS.boardwalkPileEmbed,
        });
        if (i < bw.route.length - 1) {
          const pn = bw.route[i + 1];
          const yawN = Math.atan2(pn.x - p.x, pn.z - p.z);
          const uxN = Math.sin(yawN);
          const uzN = Math.cos(yawN);
          const nx = pn.x + side * (halfW - 0.06) * uzN;
          const nz = pn.z - side * (halfW - 0.06) * uxN;
          addRopeSegment(
            f4Group,
            px, bw.deckY[i] + LIFE_METRICS.boardwalkRopeHeight - 0.04, pz,
            nx, bw.deckY[i + 1] + LIFE_METRICS.boardwalkRopeHeight - 0.04, nz,
            0.016,
          );
        }
      }
    }
    // Stone end flights (registered flights so the shared stair module validates riser,
    // tread, landing apron and clearance; the beach itself is the landing).
    for (const [flightName, spec] of [
      ['spit-boardwalk-start', flights.start],
      ['spit-boardwalk-end', flights.end],
    ]) {
      createStoneStairFlight(f4Group, {
        name: flightName,
        startX: spec.startX,
        startZ: spec.startZ,
        startY: spec.startY,
        endX: spec.endX,
        endZ: spec.endZ,
        endY: spec.endY,
        width: 1.0,
        mats,
        geos,
        sideWalls: true,
        wallLeft: false,
        wallRight: false,
      });
    }
  }

  // ---- 7E. Hidden waterfall-listening perch (2 steps up the east wall, bench, rope, lantern) ----
  {
    const wp = WATERFALL_LISTEN_PERCH;
    createStoneStairFlight(f4Group, {
      name: wp.stepFlight.name,
      startX: wp.stepFlight.startX,
      startZ: wp.stepFlight.startZ,
      startY: wp.stepFlight.startY,
      endX: wp.stepFlight.endX,
      endZ: wp.stepFlight.endZ,
      endY: wp.stepFlight.endY,
      width: wp.stepFlight.width,
      mats,
      geos,
      sideWalls: true,
      wallLeft: false,
      wallRight: false,
    });
    // Small masonry ledge seat platform tucked against the wall.
    const ledge = new THREE.Mesh(geos.unitBox, mats.masonry);
    ledge.scale.set(wp.ledge.width, 0.62, wp.ledge.depth);
    ledge.position.set(wp.ledge.x, wp.ledge.topY - 0.31, wp.ledge.z);
    ledge.castShadow = true;
    ledge.receiveShadow = true;
    f4Group.add(ledge);
    const ledgeCap = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
    ledgeCap.scale.set(wp.ledge.width + 0.06, 0.06, wp.ledge.depth + 0.06);
    ledgeCap.position.set(wp.ledge.x, wp.ledge.topY - 0.03, wp.ledge.z);
    f4Group.add(ledgeCap);
    // Log bench on the ledge facing the waterfall.
    const benchLog = new THREE.Mesh(geos.unitBox, mats.plankLight);
    benchLog.rotation.x = Math.PI * 0.5;
    benchLog.scale.set(0.1, wp.bench.length, 0.1);
    benchLog.position.set(wp.bench.x, wp.bench.seatY - 0.1, wp.bench.z);
    benchLog.castShadow = true;
    f4Group.add(benchLog);
    for (const lz of [-0.3, 0.3]) {
      const leg = new THREE.Mesh(geos.unitCyl, mats.darkWood);
      leg.scale.set(0.035, wp.bench.seatY - wp.ledge.topY - 0.1, 0.035);
      leg.position.set(wp.bench.x, wp.ledge.topY + (wp.bench.seatY - wp.ledge.topY - 0.1) * 0.5, wp.bench.z + lz);
      f4Group.add(leg);
    }
    // Rope handrail on the outer side of the steps.
    const railA = wp.rail.from;
    const railB = wp.rail.to;
    for (const rp of [railA, railB]) {
      createGroundedPost(f4Group, {
        x: rp.x,
        z: rp.z,
        topY: rp.topY,
        radius: 0.04,
        isSquare: false,
        mat: mats.darkWood,
        geos,
      });
    }
    addRopeSegment(
      f4Group,
      railA.x, railA.topY - 0.04, railA.z,
      railB.x, railB.topY - 0.04, railB.z,
      0.018,
    );
    // Low stone lantern: stacked stones, warm glass box and iron cap.
    const ln = wp.lantern;
    const lnBase = ln.baseY;
    const lanternSpecs = [
      { y: 0.08, sx: 0.2, sy: 0.16, sz: 0.2, mat: mats.masonry },
      { y: 0.24, sx: 0.13, sy: 0.16, sz: 0.13, mat: mats.masonry },
    ];
    for (const ls of lanternSpecs) {
      const s = new THREE.Mesh(geos.unitBox, ls.mat);
      s.scale.set(ls.sx, ls.sy, ls.sz);
      s.position.set(ln.x, lnBase + ls.y, ln.z);
      f4Group.add(s);
    }
    const lnGlow = new THREE.Mesh(geos.unitCyl, mats.lanternGlow);
    lnGlow.scale.set(0.13, 0.14, 0.13);
    lnGlow.position.set(ln.x, lnBase + 0.4, ln.z);
    const lnCap = new THREE.Mesh(geos.unitCyl, mats.iron);
    lnCap.scale.set(0.2, 0.1, 0.2);
    lnCap.position.set(ln.x, lnBase + 0.52, ln.z);
    f4Group.add(lnGlow, lnCap);
    recordSceneProp('listen-lantern', ln.x, ln.z, 0.2);
  }

  // ---- Shared Animated Chimney Smoke Plumes ----
  // M2-4: campfire joins the shared smoke system (营火余烬与烟) — a low, lazy fire column.
  chimneyAnchors.push({ x: campPos.x + 0.15, y: campY + 1.05, z: campPos.z + 0.3, height: 2.6 });
  const chimneySmoke = createChimneySmokeSystem(chimneyAnchors, textures, disposables);
  group.add(chimneySmoke.points);

  // ---- Single-Draw-Call Radial Contact Shadow Decals grounding Architecture, Boats & Pilings ----
  const archDecalSpecs = [
    { x: lhPos.x, z: lhPos.z, rx: 5.4, rz: 5.4, yOffset: 0.06 },
    { x: cotPos.x, z: cotPos.z, rx: 4.5, rz: 3.6, yaw: cottage.rotation.y, yOffset: 0.055 },
    { x: bhPos.x, z: bhPos.z, rx: 3.9, rz: 4.2, yaw: boathouse.rotation.y, yOffset: 0.055 },
    { x: fhPos.x, z: fhPos.z, rx: 4.6, rz: 3.8, yaw: fisherHouse.rotation.y, yOffset: 0.055 },
    { x: chPos.x, z: chPos.z, rx: 4.2, rz: 3.6, yaw: coveHouse.rotation.y, yOffset: 0.055 },
    { x: wlPos.x, z: wlPos.z, rx: 2.9, rz: 2.5, yaw: lookout.rotation.y, yOffset: 0.055 },
    { x: nrPos.x, z: nrPos.z, rx: 2.6, rz: 1.9, yaw: nrYaw, yOffset: 0.05 },
    { x: campPos.x, z: campPos.z, rx: 2.1, rz: 2.1, yOffset: 0.045 },
    { x: skiffX, z: skiffZ, rx: 2.2, rz: 1.1, yaw: skiffYaw, yOffset: 0.04 },
    ...shallowPilingDecals,
  ];
  const archContactShadows = createContactShadowDecals(archDecalSpecs, textures?.contactShadow, disposables, {
    opacity: 0.42,
    name: 'ArchitectureContactShadows',
  });
  if (archContactShadows) group.add(archContactShadows);

  // ---- M2-4 Warm Night Light Pools (additive decals, 1 draw call, 0 real lights) ----
  // Ground glow under lit window walls, porches, the campfire and jetty/bridge lanterns.
  const localToWorldXZ = (base, yaw, lx, lz) => ({
    x: base.x + lx * Math.cos(yaw) + lz * Math.sin(yaw),
    z: base.z - lx * Math.sin(yaw) + lz * Math.cos(yaw),
  });
  const warmTint = [1.0, 0.62, 0.3];
  const warmDecalSpecs = [];
  const pushWarmDecal = (base, yaw, lx, lz, rx, rz, boost = 1, tint = warmTint) => {
    const w = localToWorldXZ(base, yaw, lx, lz);
    warmDecalSpecs.push({ x: w.x, z: w.z, rx, rz, yaw, boost, tint, yOffset: 0.05 });
  };
  pushWarmDecal(cotPos, cottage.rotation.y, 1.3, 2.7, 2.4, 2.0);
  pushWarmDecal(cotPos, cottage.rotation.y, -1.3, -2.7, 2.1, 1.9);
  pushWarmDecal(fhPos, fisherHouse.rotation.y, 0.5, 2.2, 2.1, 1.9);
  pushWarmDecal(fhPos, fisherHouse.rotation.y, -0.6, -2.3, 1.9, 1.7);
  pushWarmDecal(chPos, coveHouse.rotation.y, 1.0, 2.4, 2.1, 1.9);
  pushWarmDecal(bhPos, boathouse.rotation.y, 0.0, 2.2, 2.0, 1.8);
  pushWarmDecal(wlPos, lookout.rotation.y, 0.0, 1.6, 1.6, 1.5);
  pushWarmDecal(campPos, 0, 0.2, 0.4, 3.4, 3.0, 1.5, [1.0, 0.5, 0.22]);
  pushWarmDecal(LANDMARKS.jettyStart, 0.4, 0.9, 1.4, 2.2, 1.9, 1.1, [1.0, 0.68, 0.36]);
  pushWarmDecal(LANDMARKS.creekBridge, 0, 0.0, 0.2, 1.9, 1.7, 1.0, [1.0, 0.66, 0.34]);
  const warmGlowDecals = createWarmGlowDecals(warmDecalSpecs, disposables, { name: 'WarmNightGlowPools' });
  if (warmGlowDecals) group.add(warmGlowDecals.inst);

  // ============================================================================
  // 9. F6 STORY DETAILS: lighthouse interior, hidden easter eggs and the
  //    default-off festival lanterns. Everything static joins the existing
  //    material batches; only four animated meshes add draws (seal, cat, sign,
  //    tide plaque) and the festival lanterns add one instanced draw when on.
  // ============================================================================
  const storyModes = options.storyModes || null;
  const storyState = createStoryStateBuffer();
  const storyAnimUniforms = { uStoryTime: { value: 0 } };
  let elapsedStoryTime = 0;
  let lanternBoostUntil = -1;
  let campfireBoostUntil = -1;

  // Scratch objects (build-time only; the update loop reuses its own).
  const storyUp = new THREE.Vector3(0, 1, 0);
  const storyDir = new THREE.Vector3();
  const storyMid = new THREE.Vector3();
  const storyQuat = new THREE.Quaternion();
  const storyM4 = new THREE.Matrix4();
  const storyV = new THREE.Vector3();
  const storyS = new THREE.Vector3();
  const storyQ = new THREE.Quaternion();
  const storyE = new THREE.Euler();

  function addStoryRailSegment(parent, ax, ay, az, bx, by, bz, radius) {
    storyMid.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
    storyDir.set(bx - ax, by - ay, bz - az);
    const len = storyDir.length() || 0.001;
    storyDir.divideScalar(len);
    storyQuat.setFromUnitVectors(storyUp, storyDir);
    const rail = new THREE.Mesh(geos.unitCyl, mats.iron);
    rail.position.copy(storyMid);
    rail.quaternion.copy(storyQuat);
    rail.scale.set(radius, len, radius);
    parent.add(rail);
  }

  // ---- 9A. Lighthouse doorway: half-open door, warm alcove, spiral treads ----
  // The original solid door-housing block becomes a real opening (jambs +
  // header). The plinth behind it is structural solid masonry, so the spiral
  // stair is staged as a shallow diorama inside the 1 m doorway recess: warm
  // backlit alcove, seven wedge treads curling upward and an iron handrail.
  doorHousing.parent?.remove(doorHousing);
  for (const jx of [-0.64, 0.64]) {
    const jamb = new THREE.Mesh(geos.unitBox, mats.masonry);
    jamb.scale.set(0.34, 2.55, 0.98);
    jamb.position.set(jx, 1.92, 2.85);
    jamb.castShadow = true;
    jamb.receiveShadow = true;
    entryGroup.add(jamb);
  }
  const doorHeader = new THREE.Mesh(geos.unitBox, mats.masonry);
  doorHeader.scale.set(1.62, 0.52, 0.98);
  doorHeader.position.set(0, 2.92, 2.85);
  doorHeader.castShadow = true;
  entryGroup.add(doorHeader);

  const doorPivot = new THREE.Group();
  doorPivot.position.set(-0.475, 0, 3.32);
  doorPivot.rotation.y = 0.61; // ~35° half-open, swinging inward
  entryGroup.add(doorPivot);
  entryGroup.remove(doorPanel);
  doorPanel.position.set(0.475, 1.8, 0);
  doorPivot.add(doorPanel);
  entryGroup.remove(doorHandle);
  doorHandle.position.set(0.815, 1.72, 0.09);
  doorPivot.add(doorHandle);

  // Warm recess just inside the doorway (reuses the lighthouse lens emissive).
  const nicheFloor = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  nicheFloor.scale.set(1.2, 0.12, 0.98);
  nicheFloor.position.set(0, 0.7, 2.85);
  entryGroup.add(nicheFloor);
  const nicheBack = new THREE.Mesh(geos.unitBox, mats.lanternGlow);
  nicheBack.scale.set(1.12, 1.92, 0.08);
  nicheBack.position.set(0, 1.72, 2.4);
  entryGroup.add(nicheBack);
  const nicheStepGlow = new THREE.Mesh(geos.unitBox, mats.lanternGlow);
  nicheStepGlow.scale.set(0.05, 1.3, 0.05);
  nicheStepGlow.position.set(0.42, 1.45, 2.72);
  entryGroup.add(nicheStepGlow);
  const nicheLintel = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  nicheLintel.scale.set(1.32, 0.16, 1.0);
  nicheLintel.position.set(0, 2.68, 2.82);
  entryGroup.add(nicheLintel);

  // Shallow spiral of wedge treads curling up inside the doorway recess.
  const treadCount = 7;
  let prevRailX = 0;
  let prevRailY = 0;
  let prevRailZ = 0;
  for (let i = 0; i < treadCount; i += 1) {
    const treadY = 0.8 + i * 0.16;
    const treadZ = 3.12 - i * 0.1;
    const treadX = 0.06 + Math.sin(i * 0.62) * 0.27;
    const yaw = -i * 0.4;
    const tread = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
    tread.scale.set(0.62, 0.12, 0.3);
    tread.position.set(treadX, treadY, treadZ);
    tread.rotation.y = yaw;
    entryGroup.add(tread);

    const riser = new THREE.Mesh(geos.unitBox, mats.masonry);
    riser.scale.set(0.62, 0.16, 0.08);
    riser.position.set(treadX, treadY - 0.14, treadZ - 0.14);
    riser.rotation.y = yaw;
    entryGroup.add(riser);

    const railX = treadX + 0.32;
    const railZ = treadZ - 0.02;
    const railY = treadY + 0.62;
    const post = new THREE.Mesh(geos.unitCyl, mats.iron);
    post.scale.set(0.024, 0.64, 0.024);
    post.position.set(railX, treadY + 0.32, railZ);
    entryGroup.add(post);
    if (i > 0) addStoryRailSegment(entryGroup, prevRailX, prevRailY, prevRailZ, railX, railY, railZ, 0.026);
    prevRailX = railX;
    prevRailY = railY;
    prevRailZ = railZ;
  }

  // ---- 9B. Keeper's rules board beside the entrance ----
  const keeperPanel = createStoryPanelTexture(512, 384, (ctx, canvas) => {
    ctx.fillStyle = '#3b2a1b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#d9b36a';
    ctx.lineWidth = 10;
    ctx.strokeRect(16, 16, canvas.width - 32, canvas.height - 32);
    ctx.fillStyle = '#f2e2bd';
    ctx.font = 'bold 52px Georgia';
    ctx.fillText('灯塔守则', 122, 92);
    ctx.font = '24px Georgia';
    ctx.fillText('KEEPER’S RULES', 158, 128);
    ctx.font = '26px Georgia';
    ctx.fillText('1. 日落点灯 · 日出熄灯', 62, 190);
    ctx.fillText('2. 每夜擦拭透镜一次', 62, 232);
    ctx.fillText('3. 潮位牌每日校准', 62, 274);
    ctx.fillText('4. 陌生来客请留步门外', 62, 316);
  });
  const keeperMat = new THREE.MeshStandardMaterial({ map: keeperPanel.texture, roughness: 0.86 });
  const keeperGeo = new THREE.PlaneGeometry(1.0, 0.75);
  const keeperBoard = new THREE.Mesh(keeperGeo, keeperMat);
  keeperBoard.position.set(1.62, 1.62, 3.44);
  keeperBoard.rotation.y = -0.22;
  entryGroup.add(keeperBoard);
  for (const px of [1.28, 1.96]) {
    const post = new THREE.Mesh(geos.unitBox, mats.darkWood);
    post.scale.set(0.08, 1.55, 0.08);
    post.position.set(px, 0.78, 3.48);
    entryGroup.add(post);
  }
  disposables.push(keeperMat, keeperGeo);

  // ---- 9C. Tree-hollow mailbox (15.4, 8.6) ----
  const mbX = 15.4;
  const mbZ = 8.6;
  const mbY = getIslandHeight(mbX, mbZ);
  const mailbox = new THREE.Group();
  mailbox.name = 'TreeHollowMailbox';
  mailbox.position.set(mbX, mbY, mbZ);
  mailbox.rotation.y = -0.9;
  group.add(mailbox);
  const mbTrunk = new THREE.Mesh(geos.unitCyl, mats.darkWood);
  mbTrunk.scale.set(0.30, 2.1, 0.30);
  mbTrunk.position.y = 1.05;
  const mbHollow = new THREE.Mesh(geos.smallSphere, mats.iron);
  mbHollow.scale.set(0.17, 0.2, 0.12);
  mbHollow.position.set(0, 1.28, 0.27);
  const mbBox = new THREE.Mesh(geos.unitBox, mats.wood);
  mbBox.scale.set(0.42, 0.26, 0.3);
  mbBox.position.set(0, 1.3, 0.44);
  const mbRoof = new THREE.Mesh(geos.unitCyl, mats.copper);
  mbRoof.scale.set(0.24, 0.3, 0.18);
  mbRoof.rotation.z = Math.PI * 0.5;
  mbRoof.position.set(0, 1.46, 0.44);
  const mbSlot = new THREE.Mesh(geos.unitBox, mats.iron);
  mbSlot.scale.set(0.26, 0.035, 0.02);
  mbSlot.position.set(0, 1.34, 0.6);
  const mbFlag = new THREE.Mesh(geos.unitBox, mats.lifebuoyRed);
  mbFlag.scale.set(0.04, 0.16, 0.02);
  mbFlag.position.set(0.24, 1.44, 0.44);
  mailbox.add(mbTrunk, mbHollow, mbBox, mbRoof, mbSlot, mbFlag);

  // ---- 9D. Brass tide gauge at the lower tide pool ----
  const plaquePool = TIDE_POOLS[0];
  const plaqueX = plaquePool.x + 2.0;
  const plaqueZ = plaquePool.z + 1.35;
  const plaqueGroundY = Math.max(getIslandHeight(plaqueX, plaqueZ), plaquePool.waterY - 0.1);
  const tidePlaquePanel = createStoryPanelTexture(512, 256, (ctx, canvas, payload) => {
    ctx.fillStyle = '#6d5326';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#e8c97c';
    ctx.lineWidth = 12;
    ctx.strokeRect(14, 14, canvas.width - 28, canvas.height - 28);
    ctx.fillStyle = '#f7e6b5';
    ctx.font = 'bold 40px Georgia';
    ctx.fillText('潮位 · TIDE', 158, 88);
    ctx.font = 'bold 46px Georgia';
    ctx.fillText(payload ? payload.levelText : '+0.00 m', 172, 168);
    ctx.font = '22px Georgia';
    ctx.fillText(payload ? payload.stateText : '涨潮 · RISING', 186, 212);
  });
  const tidePlaqueMat = new THREE.MeshStandardMaterial({ map: tidePlaquePanel.texture, roughness: 0.42, metalness: 0.35 });
  const tidePlaqueGeo = new THREE.PlaneGeometry(0.56, 0.28);
  const tidePlaqueBoard = new THREE.Mesh(tidePlaqueGeo, tidePlaqueMat);
  tidePlaqueBoard.position.set(plaqueX, plaqueGroundY + 1.02, plaqueZ + 0.09);
  tidePlaqueBoard.rotation.y = 0.5;
  group.add(tidePlaqueBoard);
  const tidePlaquePost = new THREE.Mesh(geos.unitCyl, mats.darkWood);
  tidePlaquePost.scale.set(0.06, 1.15, 0.06);
  tidePlaquePost.position.set(plaqueX, plaqueGroundY + 0.55, plaqueZ);
  const tidePlaqueFrame = new THREE.Mesh(geos.unitBox, mats.brass);
  tidePlaqueFrame.scale.set(0.64, 0.36, 0.06);
  tidePlaqueFrame.position.set(plaqueX, plaqueGroundY + 1.02, plaqueZ);
  tidePlaqueFrame.rotation.y = 0.5;
  group.add(tidePlaquePost, tidePlaqueFrame);
  disposables.push(tidePlaqueMat, tidePlaqueGeo);
  let lastPlaqueLevel = NaN;
  let lastPlaqueTime = -10;

  // ---- 9E. Reef seal (one merged mesh, idle motion in the vertex shader) ----
  const sealX = -28.8;
  const sealZ = 22.2;
  const sealGroundY = Math.max(getIslandHeight(sealX, sealZ), 0.22);
  const sealRock = new THREE.Mesh(geos.smallSphere, mats.darkStone);
  sealRock.scale.set(0.95, 0.26, 0.82);
  sealRock.position.set(sealX, sealGroundY + 0.06, sealZ);
  group.add(sealRock);
  const sealGroup = new THREE.Group();
  sealGroup.name = 'ReefSeal';
  sealGroup.position.set(sealX, sealGroundY + 0.52, sealZ);
  sealGroup.rotation.y = 1.15;
  group.add(sealGroup);
  const sealGeo = createSealGeometry();
  const sealMat = attachStoryVertexAnimation(
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.04 }),
    storyAnimUniforms,
    'story-seal',
    'uniform float uStoryTime;',
    /* glsl */ `
      float headMask = step(0.5, aStoryPart) * (1.0 - step(1.5, aStoryPart));
      float tailMask = step(1.5, aStoryPart);
      float look = smoothstep(0.35, 0.92, sin(uStoryTime * 0.42));
      transformed.y += headMask * look * 0.06;
      transformed.z += headMask * look * 0.02;
      float slap = max(0.0, sin(uStoryTime * 0.9 + 1.0));
      float tailW = clamp((-position.z - 0.1) / 0.5, 0.0, 1.0);
      transformed.y += tailMask * slap * tailW * 0.16;
      transformed.x += tailMask * slap * tailW * 0.07;
    `,
  );
  const sealMesh = new THREE.Mesh(sealGeo, sealMat);
  sealMesh.name = 'ReefSealBody';
  sealMesh.userData.dynamic = true;
  sealMesh.castShadow = true;
  sealGroup.add(sealMesh);
  disposables.push(sealGeo, sealMat);
  const sealBaseY = sealGroup.position.y;
  const sealBaseZ = sealGroup.position.z;

  // ---- 9F. Porch cat on the keeper's cottage (tail tip sways slowly) ----
  const catGroup = new THREE.Group();
  catGroup.name = 'PorchCat';
  catGroup.position.set(-1.92, 0.8, 2.58);
  catGroup.rotation.y = 1.1;
  cottage.add(catGroup);
  const catGeo = createCatGeometry();
  const catMat = attachStoryVertexAnimation(
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86 }),
    storyAnimUniforms,
    'story-cat',
    'uniform float uStoryTime;',
    /* glsl */ `
      float tailMask = step(1.5, aStoryPart);
      float tailW = clamp((-position.z - 0.14) / 0.3, 0.0, 1.0);
      float wag = sin(uStoryTime * 0.9) * 0.65 + sin(uStoryTime * 1.7 + 0.8) * 0.25;
      transformed.x += tailMask * tailW * wag * 0.05;
      transformed.y += tailMask * tailW * abs(wag) * 0.014;
      float breathe = sin(uStoryTime * 1.6) * 0.006;
      transformed.y += breathe * (1.0 - tailMask);
    `,
  );
  const catMesh = new THREE.Mesh(catGeo, catMat);
  catMesh.name = 'PorchCatBody';
  catMesh.userData.dynamic = true;
  catMesh.castShadow = true;
  catGroup.add(catMesh);
  disposables.push(catGeo, catMat);

  // ---- 9G. Festival paper lanterns (default OFF, one instanced draw when on) ----
  const festivalCount = FESTIVAL_CONFIG.bayLanternCount;
  const festivalGeo = new THREE.SphereGeometry(0.17, 8, 6);
  festivalGeo.scale(1.0, 1.3, 1.0);
  const festivalInst = new THREE.InstancedMesh(festivalGeo, mats.festoonGlow, festivalCount);
  festivalInst.name = 'BayFestivalLanterns';
  festivalInst.frustumCulled = false;
  festivalInst.visible = Boolean(storyModes && storyModes.festival);
  festivalInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(festivalInst);
  disposables.push(festivalGeo);
  const festivalBases = [];
  for (let i = 0; i < festivalCount; i += 1) {
    const a = (i / festivalCount) * Math.PI * 2;
    const rad = 8.5 + (i % 3) * 1.7;
    festivalBases.push({
      x: -6 + Math.cos(a) * rad,
      z: 26.5 + Math.sin(a) * rad * 0.72,
      phase: i * 1.37,
      yaw: a * 1.7,
    });
  }

  // ---- 9H. Hotspot registry (world-space anchors; picking is screen-space) ----
  cottage.updateMatrixWorld(true);
  lookout.updateMatrixWorld(true);
  towerGroup.updateMatrixWorld(true);
  campGroup.updateMatrixWorld(true);
  boat.updateMatrixWorld(true);

  const lighthouseHotspotCenter = new THREE.Vector3(0, deckY + 2.22, 0).applyMatrix4(towerGroup.matrixWorld);
  const scopeHotspotCenter = new THREE.Vector3(scopeX, scopeCenterY, scopeZ).applyMatrix4(lookout.matrixWorld);
  const scopeEyeWorld = scopeHotspotCenter.clone();
  scopeEyeWorld.y += 0.02;
  const scopeDirWorld = new THREE.Vector3(0.7, -0.04, 0.7).normalize().applyQuaternion(lookout.quaternion);
  const scopeTargetWorld = scopeEyeWorld.clone().addScaledVector(scopeDirWorld, 40);
  const scopeView = {
    eye: [scopeEyeWorld.x, scopeEyeWorld.y, scopeEyeWorld.z],
    target: [scopeTargetWorld.x, scopeTargetWorld.y, scopeTargetWorld.z],
  };
  const porchLampHotspotCenter = new THREE.Vector3(-0.45, 2.68, 2.65).applyMatrix4(cottage.matrixWorld);
  const campfireHotspotCenter = new THREE.Vector3(0, 0.8, 0).applyMatrix4(campGroup.matrixWorld);
  let boatBowLampMesh = null;
  boat.traverse((obj) => {
    if (!boatBowLampMesh && obj.isMesh && obj.material === mats.lanternGlow) boatBowLampMesh = obj;
  });
  const bowLampHotspotCenter = new THREE.Vector3();
  if (boatBowLampMesh) boatBowLampMesh.getWorldPosition(bowLampHotspotCenter);

  const storyHotspots = [
    { id: STORY_HOTSPOT_IDS.LIGHTHOUSE_LAMP, label: '灯室 · 点灯 / 熄灯', kind: 'lamp', center: lighthouseHotspotCenter, radius: 2.0, priority: 3 },
    { id: STORY_HOTSPOT_IDS.WEST_SCOPE, label: '望远镜 · 镜筒视角', kind: 'telescope', center: scopeHotspotCenter, radius: 1.05, priority: 3, view: scopeView },
    { id: STORY_HOTSPOT_IDS.COTTAGE_PORCH_LAMP, label: '门廊灯 · 拨亮', kind: 'lantern', center: porchLampHotspotCenter, radius: 0.62, priority: 1 },
    { id: STORY_HOTSPOT_IDS.BOAT_BOW_LAMP, label: '船头灯 · 拨亮', kind: 'lantern', center: bowLampHotspotCenter, radius: 0.62, priority: 1 },
    { id: STORY_HOTSPOT_IDS.CAMPFIRE, label: '营火 · 拨旺', kind: 'campfire', center: campfireHotspotCenter, radius: 0.95, priority: 2 },
  ];

  function activateStoryHotspot(id) {
    if (id === STORY_HOTSPOT_IDS.LIGHTHOUSE_LAMP) {
      const lit = toggleLampState(storyState);
      return { id, kind: 'lamp', lampLit: lit };
    }
    if (id === STORY_HOTSPOT_IDS.COTTAGE_PORCH_LAMP || id === STORY_HOTSPOT_IDS.BOAT_BOW_LAMP) {
      lanternBoostUntil = elapsedStoryTime + 1.4;
      return { id, kind: 'lantern' };
    }
    if (id === STORY_HOTSPOT_IDS.CAMPFIRE) {
      campfireBoostUntil = elapsedStoryTime + 1.4;
      return { id, kind: 'campfire' };
    }
    if (id === STORY_HOTSPOT_IDS.WEST_SCOPE) {
      return { id, kind: 'telescope' };
    }
    return null;
  }

  // Batch repeated static architectural meshes into InstancedMeshes for low draw-call count
  group.userData.roofTileStats = roofTileStats;
  batchStaticArchitectureMeshes(group, disposables);

  // ---- Per-Frame Update ----
  function update(elapsedTime, celestial, tideLevel = 0) {
    const nightAmt = celestial.nightLightsIntensity;
    const tide = Number.isFinite(tideLevel) ? tideLevel : 0;
    elapsedStoryTime = elapsedTime;

    // F6 story coefficients: lamp on/off only scales existing materials; boost
    // pulses are time-windowed so the update stays allocation-free.
    const lampScales = getLampMaterialScales(storyState.lampLit);
    const lanternBoost = elapsedTime < lanternBoostUntil ? 1 + 1.1 * Math.max(0, (lanternBoostUntil - elapsedTime) / 1.4) : 1;
    const campfireBoost = elapsedTime < campfireBoostUntil ? 1 + 0.9 * Math.max(0, (campfireBoostUntil - elapsedTime) / 1.4) : 1;
    storyAnimUniforms.uStoryTime.value = elapsedTime;

    // 1. Lighthouse rotating Fresnel lens & dual volumetric beams + 4 consolidated PointLights
    beamRig.rotation.y = elapsedTime * 0.56;
    const beamIntensity = computeBeamIntensity(nightAmt, elapsedTime) * lampScales.beam;
    if (volumetricBeams.length) {
      const dayFade = computeBeamDayFade(celestial.dayFactor, beamConfig.dayMaxOpacity);
      for (const b of volumetricBeams) {
        b.mesh.updateWorldMatrix(true, false);
        const u = b.material.uniforms;
        b.mesh.getWorldPosition(u.uApex.value);
        u.uAxis.value.set(0, 0, 1).transformDirection(b.mesh.matrixWorld);
        u.uTime.value = elapsedTime;
        u.uIntensity.value = beamIntensity;
        u.uDayFade.value = dayFade;
      }
    } else if (beamMat) {
      beamMat.uniforms.uIntensity.value = beamIntensity;
    }
    mats.lensGlow.emissiveIntensity = lerp(0.6, 5.4, nightAmt) * lampScales.lens;
    mats.windowGlow.emissiveIntensity = lerp(0.08, 3.1, nightAmt);
    // M2-4: lantern breathing (3-6 Hz, ±5%) & per-window/per-bulb shader curves.
    mats.lanternGlow.emissiveIntensity = lerp(0.45, 4.4, nightAmt) * computeLanternBreath(elapsedTime) * lanternBoost;
    mats.festoonGlow.emissiveIntensity = lerp(0.35, 4.2, nightAmt);
    const winUniforms = mats.windowGlow.userData.nightUniforms;
    winUniforms.uHours.value = celestial.hours;
    winUniforms.uTime.value = elapsedTime;
    mats.festoonGlow.userData.nightUniforms.uTime.value = elapsedTime;
    if (warmGlowDecals) {
      warmGlowDecals.mat.opacity = 0.55 * nightAmt * (0.92 + 0.08 * Math.sin(elapsedTime * 8.3));
    }

    beaconLight.intensity = nightAmt * 22;
    villageGlowLight.intensity = nightAmt * 14.5;
    wharfLight.intensity = nightAmt * 13.5;

    // 2. Buoyant bobbing clinker fishing boat matching ocean Gerstner waves + tide level + dynamic dual mooring ropes
    const hCenter = getWaveHeight(boatPos.x, boatPos.z, elapsedTime, boatTerrainH, tide);
    const hFore = getWaveHeight(boatPos.x, boatPos.z + 1.5, elapsedTime, boatTerrainH, tide);
    const hSide = getWaveHeight(boatPos.x + 1.1, boatPos.z, elapsedTime, boatTerrainH, tide);
    boat.position.y = hCenter + 0.04;
    boat.rotation.x = (hCenter - hFore) * 0.28;
    boat.rotation.z = (hSide - hCenter) * 0.25;
    boat.rotation.y = jYaw + Math.sin(elapsedTime * 0.35) * 0.045;
    boat.updateMatrixWorld(true);

    // Sync bow & stern mooring lines dynamically to the bobbing hull cleats
    tmpCleatBow.set(0.32, 0.56, 2.05).applyMatrix4(boat.matrixWorld);
    tmpCleatStern.set(0.32, 0.54, -1.95).applyMatrix4(boat.matrixWorld);
    syncMooringLine(bowLineMesh, tmpCleatBow, bowBollardWorld);
    syncMooringLine(sternLineMesh, tmpCleatStern, sternBollardWorld);

    // 3. Gentle coastal breeze swaying the village laundry line
    for (let i = 0; i < laundryCloths.length; i += 1) {
      const lc = laundryCloths[i];
      lc.pivot.rotation.z = Math.sin(elapsedTime * 2.1 + lc.phase) * 0.16;
      lc.pivot.rotation.x = Math.cos(elapsedTime * 1.6 + lc.phase) * 0.12;
    }

    // 4. Campfire flames, flicker & rising sparks
    const power = lerp(0.48, 1.32, nightAmt) * campfireBoost;
    flameUniforms.uTime.value = elapsedTime;
    flameUniforms.uPower.value = power;

    const flicker = 0.88 + 0.12 * Math.sin(elapsedTime * 11.3) * Math.cos(elapsedTime * 7.1);
    emberMat.emissiveIntensity = lerp(0.85, 3.6, nightAmt) * flicker * campfireBoost;
    fireLight.intensity = lerp(2.8, 30.0, nightAmt) * flicker * campfireBoost;

    const attr = sparkGeo.attributes.position;
    for (let i = 0; i < sparkCount; i += 1) {
      const cycle = (elapsedTime * (0.36 + (i % 5) * 0.05) + sparkPhase[i]) % 1.0;
      const angle = sparkAngle[i] + Math.sin(elapsedTime * 1.8 + sparkPhase[i] * 6.28) * 0.7;
      const radius = 0.1 + cycle * sparkRadius[i];
      attr.setXYZ(i, Math.cos(angle) * radius, 0.35 + cycle * 3.0, Math.sin(angle) * radius);
    }
    attr.needsUpdate = true;
    sparkMat.opacity = lerp(0.35, 0.95, nightAmt);

    // 5. Chimney smoke plumes
    chimneySmoke.update(elapsedTime, celestial);

    // 6. F4 dried fish swinging gently from the drying-rack beams (one InstancedMesh).
    if (fishSway.inst) {
      const { tmpM, tmpQ, tmpE, tmpP, tmpS } = fishSway;
      for (let i = 0; i < fishSway.items.length; i += 1) {
        const it = fishSway.items[i];
        tmpE.set(
          Math.cos(elapsedTime * 0.9 + it.phase * 1.7) * 0.05,
          it.yaw,
          Math.sin(elapsedTime * 1.15 + it.phase) * 0.075,
        );
        tmpQ.setFromEuler(tmpE);
        tmpP.set(it.x, it.y, it.z);
        tmpS.setScalar(it.scale);
        tmpM.compose(tmpP, tmpQ, tmpS);
        fishSway.inst.setMatrixAt(i, tmpM);
      }
      fishSway.inst.instanceMatrix.needsUpdate = true;
    }

    // 7. F6 story life: seal slide, moving bow-lamp anchor, festival lanterns
    //    and the live tide gauge. All branches reuse module/closure scratch.
    const sealCycle = (elapsedTime % 26) / 26;
    const sealSlide = sealCycle > 0.9 ? Math.sin(((sealCycle - 0.9) / 0.1) * Math.PI) : 0;
    sealGroup.position.y = sealBaseY - sealSlide * 0.5;
    sealGroup.position.z = sealBaseZ - sealSlide * 0.75;

    if (boatBowLampMesh) boatBowLampMesh.getWorldPosition(bowLampHotspotCenter);

    if (festivalInst.visible) {
      const waterY = tide + 0.32;
      for (let i = 0; i < festivalCount; i += 1) {
        const b = festivalBases[i];
        storyE.set(0, b.yaw + Math.sin(elapsedTime * 0.25 + b.phase) * 0.12, Math.sin(elapsedTime * 0.5 + b.phase) * 0.05);
        storyQ.setFromEuler(storyE);
        storyV.set(
          b.x + Math.sin(elapsedTime * 0.3 + b.phase) * 0.25,
          waterY + Math.sin(elapsedTime * 0.8 + b.phase) * 0.12,
          b.z + Math.cos(elapsedTime * 0.24 + b.phase) * 0.2,
        );
        storyS.setScalar(1);
        storyM4.compose(storyV, storyQ, storyS);
        festivalInst.setMatrixAt(i, storyM4);
      }
      festivalInst.instanceMatrix.needsUpdate = true;
    }

    if (Math.abs(tide - lastPlaqueLevel) > 0.004 || elapsedTime - lastPlaqueTime > 2) {
      const rising = !(tide < lastPlaqueLevel - 0.0005);
      tidePlaquePanel.redraw({
        levelText: `${tide >= 0 ? '+' : ''}${tide.toFixed(2)} m`,
        stateText: rising ? '涨潮 · RISING' : '退潮 · FALLING',
      });
      lastPlaqueLevel = tide;
      lastPlaqueTime = elapsedTime;
    }
  }

  // ---- M2-4 real-light budget guard (whole-scene PointLights <= 6; currently 4) ----
  let scenePointLightCount = 0;
  group.traverse((obj) => {
    if (obj.isPointLight) scenePointLightCount += 1;
  });
  if (scenePointLightCount > MAX_SCENE_POINT_LIGHTS) {
    console.warn(
      `[TideIsle] PointLight budget exceeded: ${scenePointLightCount} > ${MAX_SCENE_POINT_LIGHTS}`,
    );
  }

  return {
    group,
    update,
    // F6 story layer: world anchors for hotspot picking plus the lamp / prop
    // toggles. The scene layer only mutates existing material coefficients.
    story: {
      hotspots: storyHotspots,
      activateHotspot: activateStoryHotspot,
      isLampLit: () => storyState.lampLit,
      setLampLit: (lit) => {
        storyState.lampLit = Boolean(lit);
      },
      setFestivalEnabled: (on) => {
        festivalInst.visible = Boolean(on);
        return festivalInst.visible;
      },
      getState: () => ({
        lampLit: storyState.lampLit,
        lampToggleCount: storyState.lampToggleCount,
        modes: {
          season: storyModes?.season || 'none',
          festival: Boolean(storyModes?.festival),
          rain: Boolean(storyModes?.rain),
        },
        festivalVisible: festivalInst.visible,
        plaqueLevel: Number.isFinite(lastPlaqueLevel) ? Number(lastPlaqueLevel.toFixed(3)) : null,
      }),
    },
    nightLife: {
      windowSeeds: nightWindowRegistry,
      festoonSeeds: nightFestoonRegistry,
      warmDecalCount: warmDecalSpecs.length,
      pointLightCount: scenePointLightCount,
    },
  };
}
