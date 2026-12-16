import * as THREE from 'three';
import {
  ISLAND_WORLD_SPAN,
  clamp,
  getCreekProximity,
  getFootpathMask,
  getIslandHeight,
  getTerrainCavity,
  getTidePoolInfo,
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
 * Builds an adaptive center-dense island terrain geometry with precomputed surface metadata:
 * aSurfaceData = vec4(cavityAO, footpathMask, creekWetness, tidePoolMask)
 */
function createAdaptiveTerrainGeometry(segments) {
  const geo = new THREE.PlaneGeometry(2, 2, segments, segments);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const vertexCount = pos.count;
  const halfSpan = ISLAND_WORLD_SPAN * 0.5;
  const surfaceData = new Float32Array(vertexCount * 4);

  for (let i = 0; i < vertexCount; i += 1) {
    // Original PlaneGeometry in [-1, 1] x [-1, 1]
    const ux = pos.getX(i);
    const uz = pos.getZ(i);
    const x = warpGridCoord(ux, halfSpan);
    const z = warpGridCoord(uz, halfSpan);
    const y = getIslandHeight(x, z);

    pos.setXYZ(i, x, y, z);

    const cavity = getTerrainCavity(x, z, 1.5);
    const pathMask = getFootpathMask(x, z);
    const creek = getCreekProximity(x, z);
    const tp = getTidePoolInfo(x, z);

    const idx = i * 4;
    surfaceData[idx] = cavity;
    surfaceData[idx + 1] = pathMask;
    surfaceData[idx + 2] = clamp(creek.wetness, 0, 1);
    surfaceData[idx + 3] = clamp(tp.mask + tp.rimMask * 0.55, 0, 1);
  }

  geo.setAttribute('aSurfaceData', new THREE.BufferAttribute(surfaceData, 4));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

const TERRAIN_NOISE_GLSL = /* glsl */ `
  uniform float uTime;
  uniform float uSunIntensity;
  uniform vec3 uSunColor;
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
`;

/**
 * Creates the sculpted, per-pixel procedural PBR island terrain mesh.
 * Uses MeshStandardMaterial.onBeforeCompile so all Three.js PBR lighting, PMREM IBL,
 * PCFSoftShadowMap, fog, and HDR/ACES tonemapping work natively.
 */
export function createTerrain({ segments = 248 } = {}) {
  const geo = createAdaptiveTerrainGeometry(segments);

  const uniforms = {
    uTime: { value: 0 },
    uSunIntensity: { value: 1.0 },
    uSunColor: { value: new THREE.Color('#ffdfb0') },
  };

  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    roughness: 0.88,
    metalness: 0.02,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uSunIntensity = uniforms.uSunIntensity;
    shader.uniforms.uSunColor = uniforms.uSunColor;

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

        float cavityAO = vSurfaceData.x;
        float pathMask = vSurfaceData.y;
        float creekWet = vSurfaceData.z;
        float tideMask = vSurfaceData.w;

        // Multi-scale world-space procedural patterns (crisp at any camera zoom)
        float nMacro = tFbm(wPos.xz * 0.075 + vec2(4.2, -3.1));
        float nMid = tFbm(wPos.xz * 0.28 + vec2(-8.3, 6.4));
        float nFine = tNoise(wPos.xz * 1.75 + vec2(11.2, -5.8));
        float nMicro = tNoise(wPos.xz * 5.2 - vec2(3.7, 9.1));

        // Linear-space curated miniature-diorama biome palette (calibrated for ACES + IBL)
        vec3 colAbyss = vec3(0.015, 0.055, 0.095);
        vec3 colShallowSand = vec3(0.46, 0.44, 0.28);
        vec3 colWetSand = vec3(0.28, 0.195, 0.115);
        vec3 colDrySand = vec3(0.74, 0.56, 0.30);
        vec3 colWarmSandHi = vec3(0.86, 0.69, 0.40);

        vec3 colSunGrass = vec3(0.155, 0.295, 0.058);
        vec3 colDeepMeadow = vec3(0.044, 0.125, 0.032);
        vec3 colVelvetMoss = vec3(0.105, 0.225, 0.046);
        vec3 colPathEarth = vec3(0.44, 0.31, 0.175);
        vec3 colPathStone = vec3(0.50, 0.46, 0.39);

        vec3 colBasaltDark = vec3(0.088, 0.094, 0.106);
        vec3 colSlateMid = vec3(0.175, 0.175, 0.180);
        vec3 colWarmOchreRock = vec3(0.295, 0.232, 0.162);
        vec3 colPeakGranite = vec3(0.32, 0.305, 0.275);
        vec3 colWetBasalt = vec3(0.048, 0.054, 0.060);

        // Animated gentle tidal wash wetness pulse near waterline
        float washWave = sin(uTime * 1.35 + wPos.x * 0.22 - wPos.z * 0.18 + nMid * 3.0) * 0.14;
        float wetBandTop = 0.68 + washWave;
        float shorelineWet = (1.0 - smoothstep(-0.15, wetBandTop, y)) * smoothstep(-2.4, -0.1, y);

        // 1. Base elevation layering: seabed -> wet sand -> dry coral sand -> meadow/moss -> alpine peak
        vec3 baseCol;
        float terrainRough = 0.88;
        if (y < -0.12) {
          float depthT = smoothstep(-7.5, -0.12, y);
          baseCol = mix(colAbyss, colShallowSand, depthT);
          // Projected solar caustics dancing across shallow submerged bay sand
          float causticMask = smoothstep(-4.8, -0.18, y) * (1.0 - smoothstep(-0.25, 0.05, y));
          float caust = seabedCaustic(wPos.xz, uTime) * causticMask * clamp(uSunIntensity * 0.65, 0.0, 1.2);
          baseCol += uSunColor * vec3(0.55, 0.92, 0.88) * caust * 0.65;
          terrainRough = 0.72;
        } else {
          // Wind-rippled dry golden sand with quartz grain sparkle
          float sandRipple = sin(wPos.x * 2.4 + wPos.z * 1.9 + nMid * 4.5) * 0.5 + 0.5;
          vec3 drySandCol = mix(colDrySand, colWarmSandHi, sandRipple * 0.35 + nMid * 0.45 + (nMicro - 0.5) * 0.12);

          // Wet sand dark band right along waterline
          float wetTransition = smoothstep(-0.08, wetBandTop + 0.35, y);
          vec3 sandCol = mix(colWetSand, drySandCol, wetTransition);

          // Lush dappled meadow grass & moss transition above beach
          float grassNoiseOffset = (nMacro - 0.5) * 1.35 + (nMid - 0.5) * 0.55;
          float sandToGrass = smoothstep(1.65, 3.35 + grassNoiseOffset, y);
          vec3 grassCol = mix(colDeepMeadow, colSunGrass, clamp(nMacro * 0.72 + nMid * 0.42, 0.0, 1.0));
          // Lush mossy green near waterfall spray & upper cool terraces
          float mossAmt = clamp(smoothstep(7.5, 14.0, y) * 0.55 + creekWet * 0.65, 0.0, 0.85);
          grassCol = mix(grassCol, colVelvetMoss, mossAmt);

          // Subtle tiny sunlit meadow wildflower flecks (restraint keeps it refined, not noisy)
          float flowerDot = smoothstep(0.925, 0.975, nMicro) * smoothstep(0.45, 0.78, nMacro) * (1.0 - smoothstep(0.16, 0.25, slope));
          vec3 flowerTint = mix(vec3(0.88, 0.78, 0.38), vec3(0.95, 0.92, 0.82), nFine);
          grassCol = mix(grassCol, flowerTint, flowerDot * 0.55);

          baseCol = mix(sandCol, grassCol, sandToGrass);

          // Winding packed-earth coastal footpath with subtle embedded stone flecks
          float activePath = pathMask * smoothstep(0.65, 1.5, y) * (1.0 - smoothstep(0.24, 0.36, slope));
          float pebble = smoothstep(0.66, 0.84, nFine) * smoothstep(0.42, 0.72, nMicro);
          vec3 pathCol = mix(colPathEarth, colPathStone, pebble * 0.55) * (0.88 + 0.22 * nMid);
          baseCol = mix(baseCol, pathCol, activePath * 0.84);

          // High-altitude windswept granite peak tone
          float peakMix = smoothstep(16.2, 23.8, y + (nMacro - 0.5) * 3.0);
          baseCol = mix(baseCol, colPeakGranite * (0.85 + 0.3 * nMid), peakMix * 0.72);

          terrainRough = mix(0.89, 0.84, sandToGrass);
          terrainRough = mix(terrainRough, 0.16, clamp(shorelineWet * 1.15, 0.0, 1.0));
        }

        // 2. Triplanar-style Stratified Cliff Rock & Sedimentary Ledges on steep slopes
        float rockWarp = nMacro * 2.4 + nMid * 0.95;
        float strataPrimary = sin(y * 1.95 + rockWarp * 1.65) * 0.5 + 0.5;
        float strataFine = sin(y * 5.8 + rockWarp * 2.6 + nFine * 1.4) * 0.5 + 0.5;
        float fracture = pow(clamp(1.0 - abs(tNoise(vec2(wPos.x * 0.55 + wPos.z * 0.55, y * 0.9 + nMid)) * 2.0 - 1.0), 1e-4, 1.0), 5.0);

        vec3 cliffCol = mix(colBasaltDark, colSlateMid, strataPrimary * 0.65 + nMid * 0.35);
        // Warm ochre / coastal sandstone mineral bands along horizontal strata
        float ochreBand = smoothstep(0.55, 0.92, strataPrimary) * smoothstep(0.25, 0.78, strataFine);
        cliffCol = mix(cliffCol, colWarmOchreRock, ochreBand * 0.68);
        // Darken narrow horizontal sedimentary fracture crevices
        cliffCol *= (1.0 - fracture * 0.45);
        // Clinging cliff-top moss on upper faces of stepped rock ledges
        float ledgeMoss = smoothstep(0.55, 0.82, wNorm.y) * smoothstep(3.5, 16.0, y) * smoothstep(0.35, 0.72, nMacro);
        cliffCol = mix(cliffCol, colVelvetMoss * 0.85, ledgeMoss * 0.55);

        float rockSlopeMask = smoothstep(0.18, 0.36, slope) * smoothstep(-1.4, 1.2, y);
        float tideRockMask = tideMask * smoothstep(-0.8, 1.6, y);
        float totalRockMask = clamp(max(rockSlopeMask, tideRockMask * 0.88), 0.0, 1.0);

        baseCol = mix(baseCol, cliffCol, totalRockMask);
        terrainRough = mix(terrainRough, 0.82 - strataPrimary * 0.08, totalRockMask);

        // 3. Wet darkened basalt & river cobbles along creek, plunge pool, tide pools & cliff waterline
        float wetRock = clamp(creekWet * 0.95 + tideMask * 0.85 + shorelineWet * totalRockMask, 0.0, 1.0);
        baseCol = mix(baseCol, colWetBasalt * (0.8 + 0.5 * nFine), wetRock * 0.62);
        terrainRough = mix(terrainRough, 0.18, wetRock * 0.82);

        // 4. Micro organic variation & baked cavity ambient occlusion for crisp diorama depth
        float microGrain = 0.92 + (nFine * 0.12 + nMicro * 0.06);
        float aoShade = mix(0.66, 1.04, clamp(cavityAO, 0.0, 1.0));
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
          // World-space procedural micro-normal perturbation (sand ripples, grass blades, stratified rock ledges)
          float hC = tNoise(wPos.xz * 2.4 + vec2(wPos.y * 0.9, -wPos.y * 0.7));
          float hX = tNoise((wPos.xz + vec2(0.18, 0.0)) * 2.4 + vec2(wPos.y * 0.9, -wPos.y * 0.7));
          float hZ = tNoise((wPos.xz + vec2(0.0, 0.18)) * 2.4 + vec2(wPos.y * 0.9, -wPos.y * 0.7));

          // Horizontal cliff strata ledge step normal boost
          float strataGrad = cos(wPos.y * 1.95 + (nMacro * 2.4 + nMid * 0.95) * 1.65) * 0.42 * totalRockMask;
          // Subtle wind-blown beach sand ripple normal boost
          float sandMask = (1.0 - totalRockMask) * smoothstep(0.1, 0.9, y) * (1.0 - smoothstep(1.8, 3.0, y));
          float rippleGrad = cos(wPos.x * 2.4 + wPos.z * 1.9 + nMid * 4.5) * 0.16 * sandMask;

          float bumpAmp = mix(0.16, 0.52, totalRockMask) * (1.0 - clamp(shorelineWet * 0.65, 0.0, 0.65));
          vec3 worldBump = vec3(
            (hC - hX) * bumpAmp + rippleGrad * 0.6,
            strataGrad,
            (hC - hZ) * bumpAmp + rippleGrad * 0.45
          );
          vec3 viewBump = mat3(viewMatrix) * worldBump;
          normal = normalize(normal + viewBump);
        }`,
      );
  };

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'IslandTerrain';
  mesh.receiveShadow = true;
  mesh.castShadow = true;

  function update(elapsedTime, celestial) {
    uniforms.uTime.value = elapsedTime;
    uniforms.uSunIntensity.value = celestial.sunLightIntensity;
    const p = celestial.palette;
    uniforms.uSunColor.value.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
  }

  return {
    mesh,
    update,
    dispose: () => {
      geo.dispose();
      mat.dispose();
    },
  };
}
