import * as THREE from 'three';
import {
  ISLAND_WORLD_SPAN,
  clamp,
  fbm2D,
  getCreekProximity,
  getFootpathMask,
  getIslandHeight,
  getTidePoolInfo,
  isInsideClearZone,
  lerp,
  smoothstep,
} from '../data/islandMath.js';

/**
 * Smooth radial-concentrating coordinate warp in [-1, 1] -> [-halfSpan, +halfSpan].
 * Doubles mesh vertex density across the island core (|x|,|z| < 48) for crisp cliffs,
 * creek banks, and tide pools without increasing total triangle count.
 */
function warpGridCoord(u, halfSpan) {
  return (0.58 * u + 0.42 * u * u * u) * halfSpan;
}

/**
 * Computes multi-scale horizon-based vertex AO (8 directions x 3 radii) directly over
 * the sampled terrain height grid so startup stays ~12ms with zero extra getIslandHeight calls.
 */
function bakeMultiScaleHorizonAO(xs, ys, zs, gridW) {
  const count = gridW * gridW;
  const ao = new Float32Array(count);
  const dirs = [
    [1, 0],
    [1, 1],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
  ];
  // 3 scales corresponding to ~0.5m, ~2.2m, and ~7.2m in the island core
  const stepRadii = [1, 4, 12];
  const radiusWeights = [0.42, 0.36, 0.22];

  for (let iz = 0; iz < gridW; iz += 1) {
    const rowOff = iz * gridW;
    for (let ix = 0; ix < gridW; ix += 1) {
      const idx = rowOff + ix;
      const cx = xs[idx];
      const cy = ys[idx];
      const cz = zs[idx];

      let occSum = 0;
      for (let d = 0; d < 8; d += 1) {
        const dxStep = dirs[d][0];
        const dzStep = dirs[d][1];
        let dirOcc = 0;
        let maxSinH = 0;
        for (let r = 0; r < 3; r += 1) {
          const step = stepRadii[r];
          const nx = clamp(ix + dxStep * step, 0, gridW - 1);
          const nz = clamp(iz + dzStep * step, 0, gridW - 1);
          const nIdx = nz * gridW + nx;
          const dy = ys[nIdx] - cy;
          if (dy > 0) {
            const distXZ = Math.hypot(xs[nIdx] - cx, zs[nIdx] - cz);
            if (distXZ > 1e-4) {
              const sinH = dy / Math.hypot(distXZ, dy);
              if (sinH > maxSinH) maxSinH = sinH;
              dirOcc += sinH * radiusWeights[r];
            }
          }
        }
        occSum += dirOcc * 0.65 + maxSinH * 0.35;
      }

      const avgOcc = occSum / 8;
      ao[idx] = clamp(1.0 - avgOcc * 1.12, 0.22, 1.0);
    }
  }
  return ao;
}

/**
 * Builds an adaptive center-dense island terrain geometry with precomputed surface metadata:
 * - aSurfaceData = vec4(horizonAO, footpathMask, creekWetness, tidePoolMask)
 * - aAO = multi-scale horizon vertex AO (8 directions x 3 radii)
 * Visual-only backshore dune micro-undulation is kept strictly away from buildings/paths/camps
 * and leaves islandMath.getIslandHeight() completely untouched.
 */
function createAdaptiveTerrainGeometry(segments) {
  const geo = new THREE.PlaneGeometry(2, 2, segments, segments);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const vertexCount = pos.count;
  const gridW = segments + 1;
  const halfSpan = ISLAND_WORLD_SPAN * 0.5;
  const xs = new Float32Array(vertexCount);
  const ys = new Float32Array(vertexCount);
  const zs = new Float32Array(vertexCount);
  const surfaceData = new Float32Array(vertexCount * 4);

  for (let i = 0; i < vertexCount; i += 1) {
    const ux = pos.getX(i);
    const uz = pos.getZ(i);
    const x = warpGridCoord(ux, halfSpan);
    const z = warpGridCoord(uz, halfSpan);
    const baseY = getIslandHeight(x, z);
    const pathMask = getFootpathMask(x, z);
    const creek = getCreekProximity(x, z);
    const tp = getTidePoolInfo(x, z);

    // Subtle visual-only backshore sand dune micro-undulation on open dry beach away from landmarks
    let visualY = baseY;
    if (baseY > 1.05 && baseY < 2.65 && pathMask < 0.08 && creek.wetness < 0.12 && !isInsideClearZone(x, z, 0.6)) {
      const duneBand = smoothstep(1.05, 1.55, baseY) * (1 - smoothstep(2.15, 2.65, baseY));
      const dWave = Math.sin(x * 0.42 + z * 0.31 + fbm2D(x * 0.14, z * 0.14, 2) * 2.2);
      const asym = Math.max(0, dWave + 0.3 * Math.sin(dWave * 2.0));
      // Keep micro-dune subtle (≤0.07m) so surface props sampled via getIslandHeight never visibly hover/bury
      visualY += asym * 0.07 * duneBand;
    }

    xs[i] = x;
    ys[i] = visualY;
    zs[i] = z;
    pos.setXYZ(i, x, visualY, z);

    const idx = i * 4;
    surfaceData[idx] = 1.0; // Filled below by multi-scale horizon AO
    surfaceData[idx + 1] = pathMask;
    surfaceData[idx + 2] = clamp(creek.wetness, 0, 1);
    surfaceData[idx + 3] = clamp(tp.mask + tp.rimMask * 0.55, 0, 1);
  }

  const horizonAO = bakeMultiScaleHorizonAO(xs, ys, zs, gridW);
  for (let i = 0; i < vertexCount; i += 1) {
    surfaceData[i * 4] = horizonAO[i];
  }

  geo.setAttribute('aSurfaceData', new THREE.BufferAttribute(surfaceData, 4));
  geo.setAttribute('aAO', new THREE.BufferAttribute(horizonAO, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

const TERRAIN_NOISE_GLSL = /* glsl */ `
  uniform float uTime;
  uniform float uSunIntensity;
  uniform vec3 uSunColor;
  uniform float uTideLevel;
  uniform sampler2D uRockMap;
  uniform sampler2D uRockNormalMap;
  uniform sampler2D uSandMap;
  uniform sampler2D uSandNormalMap;
  uniform float uHasForgeMaps;

  varying vec3 vTerrainWorldPos;
  varying vec3 vTerrainWorldNormal;
  varying vec4 vSurfaceData;

  float tHash(vec2 p) {
    p = fract(p * vec2(127.1, 311.7));
    p += dot(p, p + 34.53);
    return fract(p.x * p.y);
  }

  float tNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(tHash(i + vec2(0.0, 0.0)), tHash(i + vec2(1.0, 0.0)), u.x),
      mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float tFbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 4; i++) {
      v += a * tNoise(p);
      p = rot * p * 2.06 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  // Animated underwater caustic network projected on shallow submerged sand
  float seabedCaustic(vec2 xz, float time) {
    vec2 p1 = xz * 0.62 + vec2(time * 0.28, -time * 0.19);
    vec2 p2 = xz * 0.86 + vec2(-time * 0.22, time * 0.26);
    float c1 = abs(sin(p1.x + sin(p1.y * 1.4 + time * 0.7)) * cos(p1.y + cos(p1.x * 1.2 - time * 0.6)));
    float c2 = abs(sin(p2.x * 1.15 - cos(p2.y + time * 0.5)) * cos(p2.y * 1.1 + sin(p2.x - time * 0.55)));
    float net = 1.0 - min(c1, c2);
    return pow(clamp(net, 1e-4, 1.0), 5.0);
  }

  vec3 sampleTriplanarColor(sampler2D tex, vec3 wp, vec3 wWeights, float scale) {
    vec3 cx = texture2D(tex, wp.zy * scale).rgb;
    vec3 cy = texture2D(tex, wp.xz * scale).rgb;
    vec3 cz = texture2D(tex, wp.xy * scale).rgb;
    return cx * wWeights.x + cy * wWeights.y + cz * wWeights.z;
  }

  vec3 sampleTriplanarWorldNormalDelta(sampler2D normTex, vec3 wp, vec3 wNorm, vec3 wWeights, float scale) {
    vec3 nx = texture2D(normTex, wp.zy * scale).xyz * 2.0 - 1.0;
    vec3 ny = texture2D(normTex, wp.xz * scale).xyz * 2.0 - 1.0;
    vec3 nz = texture2D(normTex, wp.xy * scale).xyz * 2.0 - 1.0;
    vec3 worldDx = vec3(0.0, nx.y, nx.x * sign(wNorm.x));
    vec3 worldDy = vec3(ny.x, 0.0, ny.y * sign(wNorm.y));
    vec3 worldDz = vec3(nz.x * sign(wNorm.z), nz.y, 0.0);
    return worldDx * wWeights.x + worldDy * wWeights.y + worldDz * wWeights.z;
  }
`;

/**
 * Creates the photographic procedural PBR island terrain mesh (P0-04 MVP + P0-02 horizon AO).
 * Uses MeshStandardMaterial.onBeforeCompile so Three.js PBR lighting, PMREM IBL,
 * PCFSoftShadowMap, fog, and ACES tonemapping work natively.
 */
export function createTerrain({ segments = 248, textures = null } = {}) {
  const geo = createAdaptiveTerrainGeometry(segments);

  // Fallback 1x1 neutral textures if terrain is constructed standalone without textureForge
  const fallbackColor = new THREE.DataTexture(new Uint8Array([168, 162, 152, 255]), 1, 1, THREE.RGBAFormat);
  fallbackColor.colorSpace = THREE.SRGBColorSpace;
  fallbackColor.needsUpdate = true;
  const fallbackNorm = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, THREE.RGBAFormat);
  fallbackNorm.needsUpdate = true;

  const hasForge = Boolean(textures?.rock?.map && textures?.sand?.map);
  const uniforms = {
    uTime: { value: 0 },
    uSunIntensity: { value: 1.0 },
    uSunColor: { value: new THREE.Color('#fff2e0') },
    uTideLevel: { value: 0.0 },
    uRockMap: { value: textures?.rock?.map || fallbackColor },
    uRockNormalMap: { value: textures?.rock?.normalMap || fallbackNorm },
    uSandMap: { value: textures?.sand?.map || fallbackColor },
    uSandNormalMap: { value: textures?.sand?.normalMap || fallbackNorm },
    uHasForgeMaps: { value: hasForge ? 1.0 : 0.0 },
  };

  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.90,
    metalness: 0.02,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uSunIntensity = uniforms.uSunIntensity;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uTideLevel = uniforms.uTideLevel;
    shader.uniforms.uRockMap = uniforms.uRockMap;
    shader.uniforms.uRockNormalMap = uniforms.uRockNormalMap;
    shader.uniforms.uSandMap = uniforms.uSandMap;
    shader.uniforms.uSandNormalMap = uniforms.uSandNormalMap;
    shader.uniforms.uHasForgeMaps = uniforms.uHasForgeMaps;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aSurfaceData;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;
        varying vec4 vSurfaceData;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        vSurfaceData = aSurfaceData;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TERRAIN_NOISE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 wPos = vTerrainWorldPos;
        vec3 wNorm = normalize(vTerrainWorldNormal);
        float y = wPos.y;
        float slope = 1.0 - clamp(wNorm.y, 0.0, 1.0);

        float horizonAO = vSurfaceData.x;
        float pathMask = vSurfaceData.y;
        float creekWet = vSurfaceData.z;
        float tideMask = vSurfaceData.w;

        // Multi-scale world-space procedural patterns
        float nMacro = tFbm(wPos.xz * 0.075 + vec2(4.2, -3.1));
        float nMid = tFbm(wPos.xz * 0.28 + vec2(-8.3, 6.4));
        float nFine = tNoise(wPos.xz * 1.75 + vec2(11.2, -5.8));
        float nMicro = tNoise(wPos.xz * 5.2 - vec2(3.7, 9.1));

        // Natural photographic coastal palette (desaturated, de-pinked sand & olive-toned meadow)
        vec3 colAbyss = vec3(0.015, 0.048, 0.082);
        vec3 colShallowSand = vec3(0.38, 0.36, 0.26);
        vec3 colWetSand = vec3(0.24, 0.19, 0.13);
        vec3 colDrySand = vec3(0.56, 0.46, 0.32);
        vec3 colWarmSandHi = vec3(0.66, 0.56, 0.41);

        vec3 colSunGrass = vec3(0.155, 0.220, 0.068);
        vec3 colDeepMeadow = vec3(0.052, 0.098, 0.035);
        vec3 colVelvetMoss = vec3(0.088, 0.152, 0.046);
        vec3 colDryGrass = vec3(0.245, 0.228, 0.115);
        vec3 colPathEarth = vec3(0.36, 0.28, 0.19);
        vec3 colPathStone = vec3(0.45, 0.43, 0.38);

        vec3 colBasaltDark = vec3(0.082, 0.088, 0.098);
        vec3 colSlateMid = vec3(0.168, 0.172, 0.178);
        vec3 colWarmOchreRock = vec3(0.265, 0.215, 0.158);
        vec3 colPeakGranite = vec3(0.285, 0.280, 0.260);
        vec3 colWetBasalt = vec3(0.042, 0.048, 0.054);

        // Unified wet-sand mask driven by tide level + organic swash boundary
        // (drives wet albedo, low roughness, and damped sand normal from one source)
        float swashNoise = (nMacro - 0.5) * 0.28 + (nMid - 0.5) * 0.16;
        float swashPulse = sin(uTime * 0.95 + wPos.x * 0.18 - wPos.z * 0.14 + nMid * 2.6) * 0.09;
        float swashFront = uTideLevel + 0.62 + swashNoise + swashPulse;
        float wet = (1.0 - smoothstep(uTideLevel - 0.12, swashFront, y)) * smoothstep(-2.4, -0.1, y);

        // Two non-orthogonal sand domains (p and rot37deg * 0.61 + offset) eliminating tiling
        vec2 sandUvA = wPos.xz * 0.34;
        mat2 rot37 = mat2(0.7986, -0.6018, 0.6018, 0.7986);
        vec2 sandUvB = (rot37 * wPos.xz) * 0.207 + vec2(3.17, -1.93);
        vec3 sandTexSample = mix(
          vec3(0.72, 0.66, 0.56),
          mix(texture2D(uSandMap, sandUvA).rgb, texture2D(uSandMap, sandUvB).rgb, 0.45),
          uHasForgeMaps
        );
        // Asymmetric fine wind ripples (wavelength ~0.38m, no global regular stripes)
        float windPhi = dot(wPos.xz, normalize(vec2(0.82, 0.57))) * 15.0 + nMid * 2.8 + nMacro * 3.4;
        float asymRipple = sin(windPhi + 0.38 * sin(windPhi)) * 0.5 + 0.5;
        // Backshore dune crest shading modulation
        float duneShade = smoothstep(1.15, 2.35, y) * (0.94 + 0.12 * sin(wPos.x * 0.42 + wPos.z * 0.31 + nMacro * 2.2));

        vec3 baseCol;
        float terrainRough = 0.89;
        float sandMask = 0.0;

        if (y < uTideLevel - 0.14) {
          float depthT = smoothstep(-7.5, uTideLevel - 0.14, y);
          baseCol = mix(colAbyss, colShallowSand, depthT);
          float causticMask = smoothstep(-4.8, -0.18, y) * (1.0 - smoothstep(-0.25, 0.05, y));
          float caust = seabedCaustic(wPos.xz, uTime) * causticMask * clamp(uSunIntensity * 0.55, 0.0, 1.0);
          baseCol += uSunColor * vec3(0.55, 0.88, 0.84) * caust * 0.52;
          terrainRough = 0.76;
        } else {
          // Dry natural sand with dual-domain texture, asymmetric ripples, dark minerals & crushed shell flecks
          vec3 drySandCol = mix(colDrySand, colWarmSandHi, asymRipple * 0.24 + nMid * 0.42 + (nMicro - 0.5) * 0.10);
          drySandCol *= mix(vec3(1.0), sandTexSample * 1.38, uHasForgeMaps * 0.65) * max(duneShade, 0.88);
          float shellSpeck = smoothstep(0.955, 0.99, nMicro);
          float darkMineral = smoothstep(0.06, 0.015, nMicro);
          drySandCol = mix(drySandCol, vec3(0.76, 0.72, 0.64), shellSpeck * 0.35);
          drySandCol *= (1.0 - darkMineral * 0.22);

          // Single unified wet mask drives darkened wet sand color
          vec3 sandCol = mix(drySandCol, colWetSand * (0.88 + 0.22 * nFine), wet);

          // Patchy sand-tongue transition from beach to grass (depends on elevation, slope, dune noise, aspect)
          float sandTongue = y + slope * 3.1 + (nMacro - 0.5) * 2.15 + (nMid - 0.5) * 0.85 + dot(wNorm.xz, vec2(0.35, 0.55)) * 0.55;
          float sandToGrass = smoothstep(2.05, 3.85, sandTongue);
          sandMask = 1.0 - sandToGrass;

          vec3 grassCol = mix(colDeepMeadow, colSunGrass, clamp(nMacro * 0.68 + nMid * 0.42, 0.0, 1.0));
          // Sun-baked dry coastal grass patches on exposed ridges
          float dryPatch = smoothstep(0.58, 0.86, nMacro) * smoothstep(0.10, 0.24, slope);
          grassCol = mix(grassCol, colDryGrass, dryPatch * 0.38);
          // Damp lush moss near waterfall spray, creek banks, and cool upper slopes
          float mossAmt = clamp(smoothstep(8.0, 14.5, y) * 0.45 + creekWet * 0.68, 0.0, 0.82);
          grassCol = mix(grassCol, colVelvetMoss, mossAmt);

          // Restrained natural wildflower flecks
          float flowerDot = smoothstep(0.945, 0.985, nMicro) * smoothstep(0.50, 0.82, nMacro) * (1.0 - smoothstep(0.15, 0.24, slope));
          vec3 flowerTint = mix(vec3(0.76, 0.69, 0.36), vec3(0.84, 0.82, 0.74), nFine);
          grassCol = mix(grassCol, flowerTint, flowerDot * 0.42);

          baseCol = mix(sandCol, grassCol, sandToGrass);

          // Packed earth & stone footpath
          float activePath = pathMask * smoothstep(0.45, 1.25, y) * (1.0 - smoothstep(0.28, 0.42, slope));
          float pebble = smoothstep(0.66, 0.84, nFine) * smoothstep(0.42, 0.72, nMicro);
          vec3 pathCol = mix(colPathEarth, colPathStone, pebble * 0.52) * (0.88 + 0.20 * nMid);
          baseCol = mix(baseCol, pathCol, activePath * 0.82);

          // High-altitude windswept granite peak tone
          float peakMix = smoothstep(16.8, 24.2, y + (nMacro - 0.5) * 3.0);
          baseCol = mix(baseCol, colPeakGranite * (0.86 + 0.28 * nMid), peakMix * 0.68);

          terrainRough = mix(0.89, 0.86, sandToGrass);
          // Same unified wet mask drives glossy wet sand mirror sheen
          terrainRough = mix(terrainRough, 0.15, clamp(wet * 1.05, 0.0, 1.0));
        }

        // 2. Decoupled Tilted Geological Strata + World-Space Triplanar Cliff Rock (no annual rings!)
        // Noise-modulated rock slope threshold + talus foot blend
        float rockThreshold = 0.21 + (nMid - 0.5) * 0.09 + (nMacro - 0.5) * 0.05;
        float rockSlopeMask = smoothstep(rockThreshold, rockThreshold + 0.16, slope) * smoothstep(-1.4, 1.1, y);
        float tideRockMask = tideMask * smoothstep(-0.8, 1.6, y);
        float totalRockMask = clamp(max(rockSlopeMask, tideRockMask * 0.88), 0.0, 1.0);

        vec3 triW = pow(abs(wNorm), vec3(4.0));
        triW /= max(triW.x + triW.y + triW.z, 1e-4);

        // Tilted, fault-offset strata with non-integer-multiple frequencies (decoupled from 3.2m geometric terrace)
        vec2 dipDir = normalize(vec2(0.76, -0.65));
        float faultOffset = smoothstep(-0.08, 0.08, sin(wPos.x * 0.11 + wPos.z * 0.08 + nMacro * 2.6)) * 0.68;
        float strataCoord = y + dot(wPos.xz, dipDir) * 0.115 + nMacro * 1.9 + nMid * 0.65 + faultOffset;
        float strataA = sin(strataCoord * 1.43) * 0.5 + 0.5;
        float strataB = sin(strataCoord * 3.71 + nFine * 1.3) * 0.5 + 0.5;
        float fracture = pow(clamp(1.0 - abs(tNoise(vec2(wPos.x * 0.55 - wPos.z * 0.42, strataCoord * 0.85)) * 2.0 - 1.0), 1e-4, 1.0), 5.5);

        vec3 cliffCol = mix(colBasaltDark, colSlateMid, strataA * 0.55 + nMid * 0.45);
        // Selective ochre mineral bands (~6-10% coverage, never uniform pudding stripes)
        float ochreBand = smoothstep(0.82, 0.96, strataA) * smoothstep(0.58, 0.88, strataB) * smoothstep(0.42, 0.78, nMacro);
        cliffCol = mix(cliffCol, colWarmOchreRock, ochreBand * 0.52);

        // World-space triplanar textureForge rock sampling on steep cliffs (2 scales: 3.1m & 8.6m)
        if (totalRockMask > 0.01 && uHasForgeMaps > 0.5) {
          vec3 rockTexNear = sampleTriplanarColor(uRockMap, wPos, triW, 1.0 / 3.1);
          vec3 rockTexFar = sampleTriplanarColor(uRockMap, wPos, triW, 1.0 / 8.6);
          vec3 rockTex = mix(rockTexNear, rockTexFar, 0.42);
          cliffCol = mix(cliffCol, cliffCol * rockTex * 1.65, 0.78);
        }

        // Vertical seepage dark streaks & fracture crevices
        float seepage = smoothstep(0.58, 0.88, tNoise(vec2(wPos.x * 0.95 + wPos.z * 0.85, y * 0.16))) * smoothstep(0.18, 0.48, slope);
        cliffCol *= (1.0 - fracture * 0.42 - seepage * 0.24);

        // Pale coastal lichen (6-10%) & clinging ledge moss on upward/shaded cliff faces
        float lichenMask = smoothstep(0.76, 0.92, nMid) * smoothstep(0.48, 0.78, nFine) * smoothstep(2.5, 14.0, y) * (1.0 - wet);
        cliffCol = mix(cliffCol, vec3(0.38, 0.40, 0.33), lichenMask * 0.34);
        float ledgeMoss = smoothstep(0.54, 0.82, wNorm.y) * smoothstep(3.5, 16.0, y) * smoothstep(0.36, 0.74, nMacro);
        cliffCol = mix(cliffCol, colVelvetMoss * 0.88, ledgeMoss * 0.52);

        // Talus scree darkening transition at cliff foot
        float talusBlend = smoothstep(0.12, 0.24, slope) * (1.0 - totalRockMask) * smoothstep(1.8, 4.5, y) * nMid;
        baseCol = mix(baseCol, mix(colSlateMid, colPathStone, 0.45), talusBlend * 0.35);

        baseCol = mix(baseCol, cliffCol, totalRockMask);
        terrainRough = mix(terrainRough, 0.86 - strataA * 0.06, totalRockMask);

        // 3. Wet darkened basalt & cobbles along creek, plunge pool, tide pools & rocky waterline
        float wetRock = clamp(creekWet * 0.95 + tideMask * 0.85 + wet * totalRockMask, 0.0, 1.0);
        baseCol = mix(baseCol, colWetBasalt * (0.82 + 0.42 * nFine), wetRock * 0.64);
        terrainRough = mix(terrainRough, 0.18, wetRock * 0.82);

        // 4. Micro organic grain & baked multi-scale horizon vertex AO (8-dir x 3-radius)
        float microGrain = 0.94 + (nFine * 0.10 + nMicro * 0.05);
        float aoShade = mix(0.48, 1.04, clamp(horizonAO, 0.0, 1.0));
        diffuseColor.rgb = baseCol * microGrain * aoShade;
        float customRoughness = clamp(terrainRough, 0.14, 0.96);
        `,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = customRoughness;`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // World-space procedural & texture-driven normal perturbation entering PBR lighting
          float hC = tNoise(wPos.xz * 2.6 + vec2(wPos.y * 0.7, -wPos.y * 0.5));
          float hX = tNoise((wPos.xz + vec2(0.16, 0.0)) * 2.6 + vec2(wPos.y * 0.7, -wPos.y * 0.5));
          float hZ = tNoise((wPos.xz + vec2(0.0, 0.16)) * 2.6 + vec2(wPos.y * 0.7, -wPos.y * 0.5));

          vec3 worldBump = vec3((hC - hX) * 0.15, 0.0, (hC - hZ) * 0.15);

          // Sand asymmetric wind-ripple + dual-domain sand normal map (damped by unified wet mask)
          float drySandWeight = (1.0 - totalRockMask) * sandMask * (1.0 - clamp(wet * 0.78, 0.0, 0.78));
          if (drySandWeight > 0.01) {
            vec2 sandN1 = texture2D(uSandNormalMap, sandUvA).xy * 2.0 - 1.0;
            vec2 sandN2 = texture2D(uSandNormalMap, sandUvB).xy * 2.0 - 1.0;
            vec2 sandN = mix(vec2(0.0), (sandN1 * 0.65 + sandN2 * 0.45), uHasForgeMaps);
            float rippleDeriv = cos(windPhi + 0.38 * sin(windPhi)) * (1.0 + 0.38 * cos(windPhi));
            worldBump.x += (sandN.x * 0.34 + rippleDeriv * 0.09) * drySandWeight;
            worldBump.z += (sandN.y * 0.34 + rippleDeriv * 0.06) * drySandWeight;
          }

          // Steep-slope triplanar rock normals entering lighting (2 world scales)
          if (totalRockMask > 0.01) {
            vec3 rockNormDelta = vec3(0.0);
            if (uHasForgeMaps > 0.5) {
              vec3 nNear = sampleTriplanarWorldNormalDelta(uRockNormalMap, wPos, wNorm, triW, 1.0 / 3.1);
              vec3 nFar = sampleTriplanarWorldNormalDelta(uRockNormalMap, wPos, wNorm, triW, 1.0 / 8.6);
              rockNormDelta = (nNear * 0.68 + nFar * 0.48) * 0.52;
            }
            float tiltedStrataGrad = cos(strataCoord * 1.43) * 0.22;
            worldBump += (rockNormDelta + vec3(0.0, tiltedStrataGrad, 0.0)) * totalRockMask * (1.0 - wetRock * 0.45);
          }

          vec3 viewBump = mat3(viewMatrix) * worldBump;
          normal = normalize(normal + viewBump);
        }`,
      );
  };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'IslandTerrain';
  mesh.receiveShadow = true;
  mesh.castShadow = true;

  function update(elapsedTime, celestial, tideLevel = 0.0) {
    uniforms.uTime.value = elapsedTime;
    uniforms.uSunIntensity.value = celestial.sunLightIntensity;
    uniforms.uTideLevel.value = tideLevel;
    const p = celestial.palette;
    uniforms.uSunColor.value.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
  }

  return {
    mesh,
    uniforms,
    update,
    dispose: () => {
      geo.dispose();
      mat.dispose();
      fallbackColor.dispose();
      fallbackNorm.dispose();
    },
  };
}
