import * as THREE from 'three';
import { ISLAND_WORLD_SPAN, WAVE_COMPONENTS, bakeIslandHeightField } from '../data/islandMath.js';
import {
  REFLECTION_RAY_GROWTH,
  REFLECTION_RAY_MARCH_STEPS,
  REFLECTION_RAY_START,
} from '../data/reflection.js';
import { ATMOSPHERE_SKY_GLSL, CLOUD_LAYER_GLSL } from './atmosphereSky.js';
import { getSharedCloudNoiseTexture } from './createProceduralTextures.js';
import { getWindState, createWindStateBuffer } from '../data/wind.js';
import { CLOUD_CONFIG, advanceCloudOffset, createCloudOffsetState } from './cloudDrift.js';
import { createWaterNormalTextures, createFoamBubbleTexture } from './createProceduralTextures.js';

const WAVE_COUNT = WAVE_COMPONENTS.length;

/**
 * Size-derived defines required by three's `cube_uv_reflection_fragment` chunk.
 * ShaderMaterial does not receive them automatically like built-in env-map materials.
 */
function cubeUvSizeDefines(imageHeight) {
  const maxMip = Math.log2(imageHeight) - 2;
  return {
    CUBEUV_MAX_MIP: `${maxMip}.0`,
    CUBEUV_TEXEL_HEIGHT: `${1 / imageHeight}`,
    CUBEUV_TEXEL_WIDTH: `${1 / (3 * Math.max(Math.pow(2, maxMip), 7 * 16))}`,
  };
}

/** Default PMREM height (PMREMGenerator.fromScene(256) → 4×256 rows). */
const DEFAULT_PMREM_HEIGHT = 1024;

export const OCEAN_VERTEX_SHADER = /* glsl */ `
  #include <common>
  #include <shadowmap_pars_vertex>

  uniform float uTime;
  uniform sampler2D uHeightMap;
  uniform float uIslandSpan;
  uniform float uMinH;
  uniform float uMaxH;
  uniform float uTideLevel;              // M2-5 tidal base level added below the Gerstner fleet
  uniform vec4 uWavesA[${WAVE_COUNT}];   // xy = normalized dir, z = amp, w = wavenumber k
  uniform vec2 uWavesB[${WAVE_COUNT}];   // x = angular frequency ω, y = Gerstner steepness Q

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaterDepth;
  varying float vWaveCrest;
  varying float vFolding;
  varying float vViewDepth;

  float sampleTerrainHeight(vec2 xz) {
    vec2 uv = xz / uIslandSpan + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return uMinH;
    }
    float raw = texture2D(uHeightMap, uv).r;
    return mix(uMinH, uMaxH, raw);
  }

  void main() {
    vec4 baseWorld = modelMatrix * vec4(position, 1.0);
    float terrainH = sampleTerrainHeight(baseWorld.xz);
    float depth = max(0.0, uTideLevel - terrainH);

    // M2-2 ① wave mask: calm waterline (no beach/pier clipping) + far-field rim damp
    float radialDist = length(baseWorld.xz);
    float farDamp = 1.0 - smoothstep(255.0, 445.0, radialDist);
    float waveMask = pow(smoothstep(0.05, 3.2, depth), 0.8) * farDamp;

    vec3 disp = vec3(0.0);
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 bitangent = vec3(0.0, 0.0, 1.0);
    float folding = 0.0;

    // M2-2 ①: dispersive Gerstner fleet from the shared WAVE_COMPONENTS uniform wiring
    for (int i = 0; i < ${WAVE_COUNT}; i += 1) {
      vec2 dir = uWavesA[i].xy;
      float amp = uWavesA[i].z;
      float freq = uWavesA[i].w;
      float speed = uWavesB[i].x;
      float steep = uWavesB[i].y;

      float a = amp * waveMask;
      float phase = dot(baseWorld.xz, dir) * freq + uTime * speed;
      float s = sin(phase);
      float c = cos(phase);

      disp.x += dir.x * (steep * a) * c;
      disp.y += a * s;
      disp.z += dir.y * (steep * a) * c;

      float wa = freq * a;
      tangent += vec3(
        -dir.x * dir.x * (steep * wa * s),
        dir.x * (wa * c),
        -dir.x * dir.y * (steep * wa * s)
      );
      bitangent += vec3(
        -dir.x * dir.y * (steep * wa * s),
        dir.y * (wa * c),
        -dir.y * dir.y * (steep * wa * s)
      );

      // horizontal compression (Jacobian folding) drives sparse whitecap caps
      folding += steep * wa * s;
    }

    vec3 worldPos = baseWorld.xyz + disp;
    worldPos.y += uTideLevel;
    vec3 objectNormal = normalize(cross(bitangent, tangent));

    vWorldPos = worldPos;
    vNormal = objectNormal;
    vWaterDepth = depth;
    vWaveCrest = clamp(disp.y * 1.95, 0.0, 1.0);
    vFolding = folding;

    // M2-2 ⑧ receiveShadow wiring for ShaderMaterial
    vec3 transformedNormal = normalMatrix * objectNormal;
    vec4 worldPosition = vec4(worldPos, 1.0);
    vViewDepth = -( viewMatrix * worldPosition ).z;
    #include <shadowmap_vertex>

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

export const OCEAN_FRAGMENT_SHADER = /* glsl */ `
  #include <common>
  #include <packing>
  #include <shadowmap_pars_fragment>

  uniform float uTime;
  uniform sampler2D uHeightMap;
  uniform float uIslandSpan;
  uniform float uMinH;
  uniform float uMaxH;

  uniform sampler2D uNormalTex;   // M2-2 ② tileable water tangent normals
  uniform sampler2D uBubbleTex;   // M2-2 ⑤ Voronoi bubble-cell foam mask
  uniform vec2 uWindDir;          // normalized swell bearing (world XZ)

  // ---- 海面 B 批 / P1-02 reflections ----
  uniform samplerCube uReflectCube;      // low-res realtime (High) or pre-baked cube
  uniform float uHasCubeReflection;      // 0 = fall back to analytic/cube-uv sky
  uniform float uCubeMipBias;            // roughness-driven blur into the cube mip chain
  uniform float uCubeBlend;              // analytic sky -> cube mix
  uniform float uUsePmrem;               // 0 = off
  uniform float uPmremBlend;
  uniform float uPmremRoughness;
  uniform float uPmremLevels;            // 6 on Medium, 3 on Low
  uniform float uIslandShadowStrength;   // height-field ray-march island shadow
  uniform vec2 uCascadeBreaks;            // CSM cascade edges normalized by uShadowFar
  uniform float uShadowFar;              // CSM shadow distance (matches createShadowSystem)
  uniform float uDebugCube;             // QA: show the raw cube probe

  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform vec3 uSunColor;
  uniform vec3 uMoonColor;
  uniform vec3 uSunGlowColor;
  uniform float uSunIntensity;
  uniform float uMoonIntensity;
  uniform float uSunsetFactor;
  uniform float uNightFactor;
  uniform float uMoonPhase;

  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uFoamColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyMid;
  uniform vec3 uSkyHorizon;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  // M2-3 ② shared 2D cloud sheet (same module + offsets as the sky dome)
  uniform sampler2D uCloudTex;
  uniform vec2 uCloudOffset;
  uniform vec2 uCirrusOffset;
  uniform float uCloudCoverage;
  uniform vec3 uCloudLit;
  uniform vec3 uCloudShadow;
  uniform float uDayFactor;

  uniform bool receiveShadow;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaterDepth;
  varying float vWaveCrest;
  varying float vFolding;
  varying float vViewDepth;

  ${ATMOSPHERE_SKY_GLSL}

  ${CLOUD_LAYER_GLSL}

  // Pre-baked PMREM environment (Medium/Low tier): CubeUV reflection lookup.
  #include <envmap_common_pars_fragment>
  #include <cube_uv_reflection_fragment>

  float hash12(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  vec2 hash22(vec2 p) {
    float n = hash12(p);
    return vec2(n, hash12(p + vec2(17.13, 9.71)));
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  // M2-2 ④ Voronoi-edge caustic network replacing the old analytic sin/cos web
  float voronoiCaustics(vec2 p, float t) {
    vec2 ip = floor(p);
    vec2 fp = fract(p);
    float f1 = 8.0;
    float f2 = 8.0;
    for (int oy = -1; oy <= 1; oy += 1) {
      for (int ox = -1; ox <= 1; ox += 1) {
        vec2 g = vec2(float(ox), float(oy));
        vec2 o = hash22(ip + g);
        o = 0.5 + 0.42 * sin(t * 0.62 + 6.2831 * o);
        vec2 d = g + o - fp;
        float dd = dot(d, d);
        if (dd < f1) {
          f2 = f1;
          f1 = dd;
        } else if (dd < f2) {
          f2 = dd;
        }
      }
    }
    float edge = sqrt(f2) - sqrt(f1);
    return 1.0 - smoothstep(0.02, 0.30, edge);
  }

  vec4 sampleBathymetry(vec2 xz) {
    vec2 uv = xz / uIslandSpan + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return vec4(0.0, 0.0, 0.0, 1.0);
    }
    return texture2D(uHeightMap, uv);
  }

  float sampleTerrainHeightForRay(vec2 xz) {
    vec2 uv = xz / uIslandSpan + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return uMinH;
    }
    return mix(uMinH, uMaxH, texture2D(uHeightMap, uv).r);
  }

  // Height-field ray-march along the reflection ray: 5 exponentially spaced
  // probes catch the island silhouette so its reflection is not sky-bright.
  float islandReflectionShadow(vec3 origin, vec3 dir) {
    float t = ${REFLECTION_RAY_START.toFixed(1)};
    for (int i = 0; i < ${REFLECTION_RAY_MARCH_STEPS}; i += 1) {
      vec3 p = origin + dir * t;
      if (p.y < sampleTerrainHeightForRay(p.xz) + 0.2) return 1.0;
      t *= ${REFLECTION_RAY_GROWTH.toFixed(2)};
    }
    return 0.0;
  }

  void main() {
    // Re-sample high-resolution baked bathymetry + creek plume + rockiness per fragment
    vec4 bathy = sampleBathymetry(vWorldPos.xz);
    float terrainH = mix(uMinH, uMaxH, bathy.r);
    float creekPlume = bathy.g;
    float shoreRockiness = bathy.b;

    float depth = -terrainH + vWorldPos.y + 0.04;
    if (depth < -0.025) {
      discard;
    }
    float safeDepth = max(depth, 0.0);

    vec3 viewVec = cameraPosition - vWorldPos;
    float camDist = length(viewVec);
    vec3 V = viewVec / max(camDist, 0.0001);
    float radialDist = length(vWorldPos.xz);
    float horizonFade = smoothstep(280.0, 470.0, radialDist);

    // ---- M2-2 ② multi-scale water normal texture detail ----
    // 3 tile scales (4.5 / 1.8 / 0.67 units) x dual-phase scroll, rotations 17deg/41deg;
    // fwidth-based layer fade keeps ~18% of the low-frequency band out to the horizon.
    float r17 = radians(17.0);
    float r41 = radians(41.0);
    mat2 rot17 = mat2(cos(r17), -sin(r17), sin(r17), cos(r17));
    mat2 rot41 = mat2(cos(r41), -sin(r41), sin(r41), cos(r41));

    vec2 baseUv1 = rot17 * (vWorldPos.xz / 4.5);
    vec2 baseUv2 = rot41 * (vWorldPos.xz / 1.8);
    vec2 baseUv3 = vWorldPos.xz / 0.67;

    float fw1 = fwidth(baseUv1.x + baseUv1.y);
    float fw2 = fwidth(baseUv2.x + baseUv2.y);
    float fw3 = fwidth(baseUv3.x + baseUv3.y);
    float fade1 = max(1.0 - smoothstep(0.22, 0.85, fw1), 0.18);
    float fade2 = 1.0 - smoothstep(0.20, 0.60, fw2);
    float fade3 = 1.0 - smoothstep(0.18, 0.52, fw3);

    vec2 n1 = (texture2D(uNormalTex, baseUv1 + uTime * vec2(0.0116, 0.0178)).rg
             + texture2D(uNormalTex, baseUv1 * 1.37 - uTime * vec2(0.0151, 0.0071)).rg) * 0.5;
    vec2 n2 = (texture2D(uNormalTex, baseUv2 + uTime * vec2(0.0205, -0.0134)).rg
             + texture2D(uNormalTex, baseUv2 * 1.29 - uTime * vec2(-0.0092, 0.0173)).rg) * 0.5;
    vec2 n3 = texture2D(uNormalTex, baseUv3 + uTime * vec2(0.0287, 0.0214)).rg;

    vec2 slope = (n1 * 2.0 - 1.0) * fade1
               + (n2 * 2.0 - 1.0) * fade2 * 0.82
               + (n3 * 2.0 - 1.0) * fade3 * 0.62;

    // coastal wind streaks: anisotropic low-amplitude rows aligned to the swell bearing
    vec2 windDir = normalize(uWindDir);
    vec2 wPerp = vec2(-windDir.y, windDir.x);
    vec2 streakUv = vec2(dot(vWorldPos.xz, wPerp) * 0.32, dot(vWorldPos.xz, windDir) * 1.55) + uTime * vec2(0.013, 0.0);
    float streakFade = smoothstep(1.6, 4.5, safeDepth)
                     * (1.0 - smoothstep(16.0, 48.0, safeDepth))
                     * (1.0 - smoothstep(45.0, 130.0, camDist));
    if (streakFade > 0.01) {
      slope += (texture2D(uNormalTex, streakUv).rg * 2.0 - 1.0) * streakFade * 0.38;
    }

    vec3 N = normalize(vNormal + vec3(slope.x, 0.0, slope.y) * 0.42);

    // ---- M2-2 ④ depth-based optical absorption & true transparency ----
    float depthT = 1.0 - exp(-safeDepth * 0.45);
    // wavelength-dependent absorption: red dies first, blue/green persist
    vec3 absorb = exp(-safeDepth * vec3(0.40, 0.13, 0.10));
    vec3 waterBody = mix(uShallowColor, uDeepColor, depthT) * mix(vec3(1.0), absorb, 0.62);

    // Weakened fake-bed tint (kept subtle: real seabed shows through the true alpha)
    float shallowClarity = exp(-safeDepth * 0.85)
                         * (1.0 - smoothstep(2.2, 4.4, safeDepth))
                         * (1.0 - shoreRockiness * 0.5);
    vec2 refractedXZ = vWorldPos.xz + N.xz * clamp(safeDepth * 0.30, 0.0, 1.0);
    float caust = 0.0;
    if (shallowClarity > 0.004) {
      caust = voronoiCaustics(refractedXZ * 1.28, uTime);
    }
    vec3 causticLight = uSunColor * vec3(0.75, 0.98, 0.94) * caust * clamp(uSunIntensity * 0.55, 0.0, 1.0);
    vec3 bedTint = mix(vec3(0.52, 0.47, 0.31), uShallowColor * 1.12, 0.35);
    waterBody = mix(waterBody, bedTint * (0.62 + caust * 0.55), shallowClarity * 0.14);
    waterBody += causticLight * shallowClarity * 0.24;

    // SSS: backlit jade glow restricted to wave crests (plan cap 0.25–0.35)
    vec3 Lsun = normalize(uSunDir);
    vec3 Lmoon = normalize(uMoonDir);
    float sssBack = max(dot(V, -Lsun + N * 0.42), 1e-4);
    float sss = pow(clamp(sssBack, 1e-4, 1.0), 3.0) * (0.22 + 0.72 * vWaveCrest);
    waterBody += mix(uShallowColor, vec3(0.14, 0.78, 0.74), 0.45) * uSunColor * sss * clamp(uSunIntensity, 0.0, 1.0) * 0.30;

    // ---- M2-2 ③ Schlick Fresnel with the shared atmosphere reflection ----
    float NdotV = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.02 + 0.98 * pow(max(1.0 - NdotV, 1e-4), 5.0);

    vec3 R = reflect(-V, N);
    vec3 skyReflect = atmosphereSky(
      R,
      Lsun,
      Lmoon,
      uSkyZenith,
      uSkyMid,
      uSkyHorizon,
      uSunGlowColor,
      uSunsetFactor,
      uNightFactor,
      uMoonPhase
    );

    // M2-3 ② mirror the same 2D cloud sheet the sky dome draws (one shared GLSL,
    // cheaper 2-tap reflection variant)
    vec4 cloudReflect = atmosphereCloudLayerCheap(
      R,
      uCloudTex,
      uCloudOffset,
      uCirrusOffset,
      uCloudCoverage,
      Lsun,
      Lmoon,
      uCloudLit,
      uCloudShadow,
      uSunGlowColor,
      vec3(0.16, 0.21, 0.34),
      uDayFactor,
      uSunsetFactor,
      uNightFactor
    );
    skyReflect = mix(skyReflect, cloudReflect.rgb, cloudReflect.a);

    // ---- 海面 B 批: pre-baked PMREM (Medium/Low) or realtime cube (High) ----
    #ifdef CUBEUV_MAX_MIP
    if (uUsePmrem > 0.5) {
      float roughQ = uPmremLevels > 1.0
        ? floor(clamp(uPmremRoughness, 0.0, 1.0) * uPmremLevels) / (uPmremLevels - 1.0)
        : uPmremRoughness;
      vec4 pmrem = textureCubeUV(envMap, envMapRotation * R, roughQ);
      skyReflect = mix(skyReflect, pmrem.rgb, uPmremBlend);
    }
    #endif
    if (uHasCubeReflection > 0.5) {
      vec3 cubeReflect = textureCube(uReflectCube, R, uCubeMipBias).rgb;
      skyReflect = mix(skyReflect, cubeReflect, uCubeBlend);
    }

    // Island silhouette darkens its own reflection instead of reading as sky.
    float islandShade = islandReflectionShadow(vWorldPos, R) * uIslandShadowStrength;
    skyReflect = mix(skyReflect, skyReflect * vec3(0.42, 0.48, 0.40), islandShade);

    vec3 color = mix(waterBody, skyReflect, clamp(fresnel, 0.0, 1.0));

    // ---- M2-2 ③ roughness dual/tri-lobe sun & moon sparkle pathway ----
    float sunShadow = 1.0;
    #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
      if (receiveShadow) {
        // CSM (F2a): pick the cascade that contains this fragment so the glint
        // occlusion matches the main shadow pass. Literal indices keep the
        // sampler array valid on every GLSL ES version.
        float oceanLinearDepth = vViewDepth / max( uShadowFar, 1.0 );
        #if NUM_DIR_LIGHT_SHADOWS > 2
          if (oceanLinearDepth >= uCascadeBreaks.y) {
            sunShadow = getShadow(
              directionalShadowMap[2],
              directionalLightShadows[2].shadowMapSize,
              directionalLightShadows[2].shadowIntensity,
              directionalLightShadows[2].shadowBias,
              directionalLightShadows[2].shadowRadius,
              vDirectionalShadowCoord[2]
            );
          } else
        #endif
        #if NUM_DIR_LIGHT_SHADOWS > 1
          if (oceanLinearDepth >= uCascadeBreaks.x) {
            sunShadow = getShadow(
              directionalShadowMap[1],
              directionalLightShadows[1].shadowMapSize,
              directionalLightShadows[1].shadowIntensity,
              directionalLightShadows[1].shadowBias,
              directionalLightShadows[1].shadowRadius,
              vDirectionalShadowCoord[1]
            );
          } else
        #endif
        {
          sunShadow = getShadow(
            directionalShadowMap[0],
            directionalLightShadows[0].shadowMapSize,
            directionalLightShadows[0].shadowIntensity,
            directionalLightShadows[0].shadowBias,
            directionalLightShadows[0].shadowRadius,
            vDirectionalShadowCoord[0]
          );
        }
      }
    #endif
    float sunUpGate = smoothstep(0.02, 0.16, Lsun.y) * clamp(uSunIntensity, 0.0, 1.0);

    if (uSunIntensity > 0.01) {
      vec3 Hsun = normalize(Lsun + V);
      float NdotH = max(dot(N, Hsun), 1e-4);
      float glintPinpoint = pow(NdotH, 700.0) * 2.4;   // sharp sparkle flash
      float glintBand = pow(NdotH, 80.0) * 0.45;       // broad glitter path
      float ambientScatter = pow(NdotH, 12.0) * 0.10;  // wide environment lobe
      color += uSunColor * (glintPinpoint + glintBand + ambientScatter)
             * clamp(uSunIntensity, 0.0, 1.35) * mix(1.0, sunShadow, 0.85 * sunUpGate);
    }

    if (uMoonIntensity > 0.01) {
      vec3 Hmoon = normalize(Lmoon + V);
      float NdotHm = max(dot(N, Hmoon), 1e-4);
      float moonPinpoint = pow(NdotHm, 500.0) * 1.6;
      float moonPath = pow(NdotHm, 60.0) * 0.38;
      float moonSheen = pow(NdotHm, 10.0) * 0.09;
      color += uMoonColor * (moonPinpoint + moonPath + moonSheen) * clamp(uMoonIntensity, 0.0, 1.3);
    }

    // ---- M2-2 ⑤ four-layer foam ----
    // Pre-generated Voronoi bubble cells (two fine scales, gentle shoreward advection)
    vec2 foamUv1 = vWorldPos.xz * 0.46 + windDir * uTime * 0.022;
    vec2 foamUv2 = vWorldPos.xz * 0.95 - windDir * uTime * 0.031 + vec2(7.7, 3.1);
    float bubbleMask = texture2D(uBubbleTex, foamUv1).a * 0.62
                     + texture2D(uBubbleTex, foamUv2).a * 0.38;

    float runNoise = vnoise(vWorldPos.xz * 0.11);

    // (a) swash front: 2-3 superposed thin bright run-up lines (width 0.04-0.12 units,
    //     phase advancing with uTime * 0.55 + noise wobble)
    float swashFront = 0.0;
    float frontMain = 0.0;
    for (int k = 0; k < 3; k += 1) {
      float fk = float(k);
      float offsetK = runNoise * 2.1 + fk * 2.05;
      float front = 0.52 + 0.46 * sin(uTime * (0.55 + 0.085 * fk) + offsetK);
      float bandCenter = safeDepth - front;
      float lineWidth = 0.04 + 0.08 * (0.5 + 0.5 * sin(uTime * 0.8 + offsetK * 1.7));
      float line = smoothstep(lineWidth, 0.0, abs(bandCenter));
      swashFront = max(swashFront, line);
      if (k == 0) frontMain = front;
    }
    float sandSwashGate = (1.0 - shoreRockiness * 0.4) * smoothstep(0.03, 0.16, safeDepth);
    swashFront *= sandSwashGate;

    // (b) bubble-cell foam sheet trailing 0.3-0.8 units behind the swash front (alpha 0.16-0.5)
    float foamSheet = smoothstep(frontMain - 0.04, frontMain + 0.03, safeDepth)
                    * (1.0 - smoothstep(frontMain + 0.30, frontMain + 0.80, safeDepth));
    float bubbleFoam = foamSheet * sandSwashGate * clamp(0.14 + bubbleMask * 0.42, 0.14, 0.48);

    // (c) rock / sea-arch-pier / reef collar: narrow 0.5-1.2 units, bursting with wave phase
    float collarWidth = 0.5 + 0.7 * (0.5 + 0.5 * sin(uTime * 0.9 + vWorldPos.x * 0.35 - vWorldPos.z * 0.3));
    float burst = 0.62 + 0.38 * sin(uTime * 2.2 + runNoise * 5.1);
    float rockCollar = shoreRockiness
                     * (1.0 - smoothstep(0.0, collarWidth, safeDepth))
                     * smoothstep(0.30, 0.72, bubbleMask * burst + shoreRockiness * 0.42);

    // (d) whitecaps: Jacobian folding threshold (sparse caps, deep water only;
    //     breakup reuses the already-sampled bubble mask to save a noise fetch)
    float whitecap = smoothstep(0.27, 0.44, vFolding + bubbleMask * 0.10)
                   * smoothstep(4.0, 6.5, safeDepth)
                   * smoothstep(0.22, 0.5, bubbleMask)
                   * (1.0 - horizonFade) * 0.72;

    // creek outflow plume rides the bubble cells (kept from bathymetry G channel)
    float creekFoam = creekPlume * smoothstep(0.30, 0.72, bubbleMask + creekPlume * 0.35) * 0.55;

    float foam = clamp(max(max(swashFront * 0.96, bubbleFoam), max(rockCollar * 0.92, whitecap)) + creekFoam, 0.0, 1.0);

    // M2-2 ⑤ foamColor cooled toward grey-blue, mix capped at 0.8
    float foamLuma = dot(uFoamColor, vec3(0.299, 0.587, 0.114));
    vec3 foamTint = mix(uFoamColor, foamLuma * vec3(0.86, 0.93, 1.04), 0.42);
    color = mix(color, foamTint, foam * 0.8);

    // ---- M2-2 ④ true transparency: shallow water reveals the real seabed ----
    float edgeAlpha = smoothstep(0.0, 0.10, safeDepth);
    float bodyAlpha = mix(0.32, 0.94, depthT);
    float alpha = edgeAlpha * clamp(bodyAlpha + fresnel * (1.0 - bodyAlpha) * 0.65, 0.0, 0.985);
    alpha = max(alpha, edgeAlpha * foam * 0.92);

    // ---- M2-2 ⑦ fog + shared-sky horizon target with sun-azimuth warmth ----
    float fogFactor = 1.0 - exp(-pow(max(camDist * uFogDensity, 1e-4), 2.0));
    float blendHorizon = clamp(max(fogFactor, horizonFade), 0.0, 1.0);
    vec3 horizonDir = normalize(vec3(-V.x, 0.02, -V.z));
    vec3 skyHorizonView = atmosphereSky(
      horizonDir,
      Lsun,
      Lmoon,
      uSkyZenith,
      uSkyMid,
      uSkyHorizon,
      uSunGlowColor,
      uSunsetFactor,
      uNightFactor,
      uMoonPhase
    );
    vec3 horizonTarget = mix(uFogColor, skyHorizonView, 0.72);
    color = mix(color, horizonTarget, blendHorizon);
    alpha = mix(alpha, 1.0, blendHorizon);

    if (uDebugCube > 0.5) {
      color = textureCube(uReflectCube, R, 0.0).rgb;
      alpha = 1.0;
    }

    gl_FragColor = vec4(color, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Builds a radial circular disc ocean geometry with dense vertex resolution around the island
 * and smooth quadratic expansion out to radius 485 (strictly inside the 500-radius SkyDome).
 */
function createCircularOceanGeometry(maxRadius = 485, radialRings = 118, angularSegs = 176) {
  const positions = [];
  const indices = [];

  positions.push(0, 0, 0);

  for (let r = 1; r <= radialRings; r += 1) {
    const t = r / radialRings;
    const radius = (0.24 * t + 0.76 * Math.pow(t, 2.3)) * maxRadius;
    for (let a = 0; a < angularSegs; a += 1) {
      const theta = (a / angularSegs) * Math.PI * 2;
      positions.push(Math.cos(theta) * radius, 0, Math.sin(theta) * radius);
    }
  }

  for (let a = 0; a < angularSegs; a += 1) {
    const next = (a + 1) % angularSegs;
    indices.push(0, 1 + next, 1 + a);
  }

  for (let r = 1; r < radialRings; r += 1) {
    const ringStart = 1 + (r - 1) * angularSegs;
    const nextRingStart = 1 + r * angularSegs;
    for (let a = 0; a < angularSegs; a += 1) {
      const next = (a + 1) % angularSegs;
      const i0 = ringStart + a;
      const i1 = ringStart + next;
      const i2 = nextRingStart + a;
      const i3 = nextRingStart + next;
      indices.push(i0, i1, i2);
      indices.push(i1, i3, i2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

export function createOcean({ radialRings = 118, angularSegs = 176, heightMapSize = 512, cascadeBreaks = null, shadowFar = 150 } = {}) {
  const baked = bakeIslandHeightField(heightMapSize, ISLAND_WORLD_SPAN);
  const heightTex = new THREE.DataTexture(baked.data, baked.size, baked.size, THREE.RGBAFormat);
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.wrapS = THREE.ClampToEdgeWrapping;
  heightTex.wrapT = THREE.ClampToEdgeWrapping;
  heightTex.needsUpdate = true;

  const normalTex = createWaterNormalTextures(256, 22, 90210);
  const bubbleTex = createFoamBubbleTexture(256, 14, 70707);

  const geo = createCircularOceanGeometry(485, radialRings, angularSegs);

  const uniforms = {
    ...THREE.UniformsLib.lights,

    uTime: { value: 0 },
    uHeightMap: { value: heightTex },
    uIslandSpan: { value: baked.worldSpan },
    uMinH: { value: baked.minH },
    uMaxH: { value: baked.maxH },
    uTideLevel: { value: 0 },

    uNormalTex: { value: normalTex },
    uBubbleTex: { value: bubbleTex },
    uWindDir: { value: new THREE.Vector2(0.55, -0.83).normalize() },

    // ---- 海面 B 批 reflection wiring (filled by setReflection) ----
    uReflectCube: { value: null },
    uHasCubeReflection: { value: 0 },
    uCubeMipBias: { value: 0.2 },
    uCubeBlend: { value: 0.9 },
    uUsePmrem: { value: 0 },
    uPmremBlend: { value: 0.55 },
    uPmremRoughness: { value: 0.22 },
    uPmremLevels: { value: 6 },
    uIslandShadowStrength: { value: 1.0 },
    uDebugCube: { value: 0.0 },
    // CSM cascade selection for the glint shadow lookup (F2a)
    uCascadeBreaks: { value: new THREE.Vector2(...(cascadeBreaks || [25 / 150, 65 / 150])) },
    uShadowFar: { value: shadowFar },
    // envmap_common_pars_fragment uniforms (PMREM CubeUV sampling)
    envMap: { value: null },
    envMapIntensity: { value: 1.0 },
    flipEnvMap: { value: 1.0 },
    envMapRotation: { value: new THREE.Matrix3() },

    uWavesA: { value: WAVE_COMPONENTS.map((w) => new THREE.Vector4(w.dirX, w.dirZ, w.amp, w.freq)) },
    uWavesB: { value: WAVE_COMPONENTS.map((w) => new THREE.Vector2(w.speed, w.steepness)) },

    uSunDir: { value: new THREE.Vector3(0.5, 0.3, 0.5) },
    uMoonDir: { value: new THREE.Vector3(-0.5, 0.3, -0.5) },
    uSunColor: { value: new THREE.Color(1, 0.85, 0.65) },
    uMoonColor: { value: new THREE.Color(0.6, 0.75, 1.0) },
    uSunGlowColor: { value: new THREE.Color(1.0, 0.82, 0.5) },
    uSunIntensity: { value: 1.0 },
    uMoonIntensity: { value: 0.0 },
    uSunsetFactor: { value: 0.5 },
    uNightFactor: { value: 0.0 },
    uMoonPhase: { value: 0.62 },

    uDeepColor: { value: new THREE.Color(0.03, 0.18, 0.35) },
    uShallowColor: { value: new THREE.Color(0.1, 0.55, 0.58) },
    uFoamColor: { value: new THREE.Color(0.98, 0.96, 0.92) },
    uSkyZenith: { value: new THREE.Color(0.12, 0.36, 0.72) },
    uSkyMid: { value: new THREE.Color(0.58, 0.41, 0.56) },
    uSkyHorizon: { value: new THREE.Color(0.95, 0.65, 0.45) },
    uFogColor: { value: new THREE.Color(0.75, 0.6, 0.5) },
    uFogDensity: { value: 0.0017 },
    uCloudTex: { value: getSharedCloudNoiseTexture() },
    uCloudOffset: { value: new THREE.Vector2(0, 0) },
    uCirrusOffset: { value: new THREE.Vector2(0, 0) },
    uCloudCoverage: { value: CLOUD_CONFIG.coverage },
    uCloudLit: { value: new THREE.Color(0.98, 0.84, 0.68) },
    uCloudShadow: { value: new THREE.Color(0.42, 0.48, 0.58) },
    uDayFactor: { value: 1.0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: OCEAN_VERTEX_SHADER,
    fragmentShader: OCEAN_FRAGMENT_SHADER,
    uniforms,
    defines: {
      USE_ENVMAP: '',
      ENVMAP_TYPE_CUBE_UV: '',
      ...cubeUvSizeDefines(DEFAULT_PMREM_HEIGHT),
    },
    transparent: true,
    depthWrite: true,
    lights: true,
    side: THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'DynamicOcean';
  // Render ocean (1) strictly before transparent water overlays like creek mouth, waterfall & tide pools (2)
  mesh.renderOrder = 1;
  mesh.receiveShadow = true;

  // M2-3 ② cloud-sheet drift for the reflection — same wind field & config as
  // the sky dome so both layers ride the same wind.
  const cloudWindState = createWindStateBuffer();
  const cloudOffsetState = createCloudOffsetState();
  const cirrusOffsetState = createCloudOffsetState();
  const cirrusSpeedScale = CLOUD_CONFIG.cirrusSpeed / CLOUD_CONFIG.driftSpeed;
  let lastCloudTime = -1;

  function update(elapsedTime, celestial, tideLevel = 0) {
    uniforms.uTime.value = elapsedTime;
    uniforms.uTideLevel.value = Number.isFinite(tideLevel) ? tideLevel : 0;
    uniforms.uSunDir.value.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]);
    uniforms.uMoonDir.value.set(celestial.moonDir[0], celestial.moonDir[1], celestial.moonDir[2]);

    const dt = lastCloudTime >= 0 ? Math.min(Math.max(elapsedTime - lastCloudTime, 0), 0.1) : 0;
    lastCloudTime = elapsedTime;
    getWindState(elapsedTime, celestial.dayFactor, cloudWindState);
    advanceCloudOffset(cloudOffsetState, cloudWindState, dt, cloudOffsetState);
    advanceCloudOffset(cirrusOffsetState, cloudWindState, dt, cirrusOffsetState, cirrusSpeedScale);
    uniforms.uCloudOffset.value.set(cloudOffsetState.x, cloudOffsetState.y);
    uniforms.uCirrusOffset.value.set(cirrusOffsetState.x, cirrusOffsetState.y);
    uniforms.uDayFactor.value = celestial.dayFactor;

    const p = celestial.palette;
    uniforms.uSunColor.value.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
    uniforms.uMoonColor.value.setRGB(p.moonLight[0], p.moonLight[1], p.moonLight[2], THREE.SRGBColorSpace);
    uniforms.uSunGlowColor.value.setRGB(p.sunGlow[0], p.sunGlow[1], p.sunGlow[2], THREE.SRGBColorSpace);
    uniforms.uSunIntensity.value = celestial.sunLightIntensity;
    uniforms.uMoonIntensity.value = celestial.moonLightIntensity;
    uniforms.uSunsetFactor.value = celestial.sunsetFactor;
    uniforms.uNightFactor.value = celestial.nightFactor;
    uniforms.uMoonPhase.value = celestial.moonPhase ?? 0.62;

    uniforms.uDeepColor.value.setRGB(p.oceanDeep[0], p.oceanDeep[1], p.oceanDeep[2], THREE.SRGBColorSpace);
    uniforms.uShallowColor.value.setRGB(p.oceanShallow[0], p.oceanShallow[1], p.oceanShallow[2], THREE.SRGBColorSpace);
    uniforms.uFoamColor.value.setRGB(p.oceanFoam[0], p.oceanFoam[1], p.oceanFoam[2], THREE.SRGBColorSpace);
    uniforms.uSkyZenith.value.setRGB(p.skyZenith[0], p.skyZenith[1], p.skyZenith[2], THREE.SRGBColorSpace);
    uniforms.uSkyMid.value.setRGB(p.skyMid[0], p.skyMid[1], p.skyMid[2], THREE.SRGBColorSpace);
    uniforms.uSkyHorizon.value.setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2], THREE.SRGBColorSpace);
    uniforms.uFogColor.value.setRGB(p.fog[0], p.fog[1], p.fog[2], THREE.SRGBColorSpace);
    uniforms.uFogDensity.value = celestial.fogDensity;
    uniforms.uCloudLit.value.setRGB(p.cloudTop[0], p.cloudTop[1], p.cloudTop[2], THREE.SRGBColorSpace);
    uniforms.uCloudShadow.value.setRGB(p.cloudBottom[0], p.cloudBottom[1], p.cloudBottom[2], THREE.SRGBColorSpace);
  }

  return {
    mesh,
    uniforms,
    update,
    /**
     * Reflection wiring (海面 B 批): realtime cube on High, pre-baked PMREM on
     * Medium/Low. Kept as plain uniform updates so the material compiles once.
     */
    setReflection(state = {}) {
      if ('cubeTexture' in state) uniforms.uReflectCube.value = state.cubeTexture || null;
      if ('hasCube' in state) uniforms.uHasCubeReflection.value = state.hasCube ? 1 : 0;
      if ('cubeMipBias' in state) uniforms.uCubeMipBias.value = Number(state.cubeMipBias) || 0;
      if ('cubeBlend' in state) uniforms.uCubeBlend.value = Number(state.cubeBlend) || 0;
      if ('pmremTexture' in state) {
        uniforms.envMap.value = state.pmremTexture || null;
        // CubeUV PMREM sampling needs the same size-derived defines the built-in
        // env-map path generates; ShaderMaterial does not get them automatically.
        const imageHeight = state.pmremTexture && state.pmremTexture.image
          ? state.pmremTexture.image.height
          : 0;
        if (imageHeight > 0) {
          const nextDefines = cubeUvSizeDefines(imageHeight);
          let changed = false;
          for (const [key, value] of Object.entries(nextDefines)) {
            if (mat.defines[key] !== value) {
              mat.defines[key] = value;
              changed = true;
            }
          }
          if (changed) mat.needsUpdate = true;
        }
      }
      if ('usePmrem' in state) uniforms.uUsePmrem.value = state.usePmrem ? 1 : 0;
      if ('pmremBlend' in state) uniforms.uPmremBlend.value = Number(state.pmremBlend) || 0;
      if ('pmremRoughness' in state) uniforms.uPmremRoughness.value = Number(state.pmremRoughness) || 0;
      if ('pmremLevels' in state) uniforms.uPmremLevels.value = Number(state.pmremLevels) || 0;
      if ('islandShadowStrength' in state) uniforms.uIslandShadowStrength.value = Number(state.islandShadowStrength) || 0;
      if ('debugCube' in state) uniforms.uDebugCube.value = state.debugCube ? 1 : 0;
    },
    dispose: () => {
      geo.dispose();
      mat.dispose();
      heightTex.dispose();
      normalTex.dispose();
      bubbleTex.dispose();
    },
  };
}
