import * as THREE from 'three';
import { ISLAND_WORLD_SPAN, bakeIslandHeightField } from '../data/islandMath.js';

const OCEAN_VERTEX_SHADER = /* glsl */ `
  uniform float uTime;
  uniform sampler2D uHeightMap;
  uniform float uIslandSpan;
  uniform float uMinH;
  uniform float uMaxH;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaterDepth;
  varying float vWaveCrest;

  float sampleTerrainHeight(vec2 xz) {
    vec2 uv = xz / uIslandSpan + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return uMinH;
    }
    float raw = texture2D(uHeightMap, uv).r;
    return mix(uMinH, uMaxH, raw);
  }

  void addWave(
    vec2 pos,
    vec2 dir,
    float amp,
    float freq,
    float speed,
    float steepness,
    float damp,
    inout vec3 disp,
    inout vec3 tangent,
    inout vec3 bitangent
  ) {
    float a = amp * damp;
    float phase = dot(pos, dir) * freq + uTime * speed;
    float s = sin(phase);
    float c = cos(phase);

    disp.x += dir.x * (steepness * a) * c;
    disp.y += a * s;
    disp.z += dir.y * (steepness * a) * c;

    float wa = freq * a;
    tangent += vec3(
      -dir.x * dir.x * (steepness * wa * s),
      dir.x * (wa * c),
      -dir.x * dir.y * (steepness * wa * s)
    );
    bitangent += vec3(
      -dir.x * dir.y * (steepness * wa * s),
      dir.y * (wa * c),
      -dir.y * dir.y * (steepness * wa * s)
    );
  }

  void main() {
    vec4 baseWorld = modelMatrix * vec4(position, 1.0);
    float terrainH = sampleTerrainHeight(baseWorld.xz);
    float depth = max(0.0, -terrainH);
    float shallowDamp = smoothstep(0.0, 4.2, depth);
    float waveMask = 0.22 + 0.78 * shallowDamp;

    vec3 disp = vec3(0.0);
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 bitangent = vec3(0.0, 0.0, 1.0);

    addWave(baseWorld.xz, vec2(0.86, 0.51), 0.26, 0.085, 1.05, 0.36, waveMask, disp, tangent, bitangent);
    addWave(baseWorld.xz, vec2(-0.45, 0.89), 0.17, 0.135, 1.38, 0.32, waveMask, disp, tangent, bitangent);
    addWave(baseWorld.xz, vec2(0.28, -0.96), 0.11, 0.21, 1.75, 0.28, waveMask, disp, tangent, bitangent);
    addWave(baseWorld.xz, vec2(-0.91, -0.41), 0.07, 0.31, 2.2, 0.24, waveMask, disp, tangent, bitangent);

    vec3 worldPos = baseWorld.xyz + disp;
    vWorldPos = worldPos;
    vNormal = normalize(cross(bitangent, tangent));
    vWaterDepth = depth;
    vWaveCrest = clamp(disp.y * 1.85, 0.0, 1.0);

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const OCEAN_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;
  uniform sampler2D uHeightMap;
  uniform float uIslandSpan;
  uniform float uMinH;
  uniform float uMaxH;

  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform vec3 uSunColor;
  uniform vec3 uMoonColor;
  uniform float uSunIntensity;
  uniform float uMoonIntensity;

  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uFoamColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vWaterDepth;
  varying float vWaveCrest;

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float sampleTerrainHeight(vec2 xz) {
    vec2 uv = xz / uIslandSpan + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return uMinH;
    }
    float raw = texture2D(uHeightMap, uv).r;
    return mix(uMinH, uMaxH, raw);
  }

  void main() {
    // Re-sample exact height per fragment for crisp, artifact-free shoreline foam & feathering
    float terrainH = sampleTerrainHeight(vWorldPos.xz);
    float depth = -terrainH + vWorldPos.y;
    if (depth < -0.05) {
      discard;
    }

    vec3 viewVec = cameraPosition - vWorldPos;
    float camDist = length(viewVec);
    vec3 V = viewVec / max(camDist, 0.0001);

    // High-frequency liquid ripple normal perturbation (fades gracefully with distance to avoid aliasing)
    float detailFade = 1.0 - smoothstep(45.0, 260.0, camDist);
    vec2 p1 = vWorldPos.xz * 0.55 + vec2(uTime * 0.42, uTime * 0.28);
    vec2 p2 = vWorldPos.xz * 1.15 - vec2(uTime * 0.31, -uTime * 0.48);
    float r1 = vnoise(p1) - 0.5;
    float r2 = vnoise(p2) - 0.5;
    float r3 = vnoise(p1 * 2.1 + vec2(-uTime * 0.6, uTime * 0.4)) - 0.5;

    vec3 N = normalize(vNormal + vec3(
      (r1 * 0.12 + r2 * 0.09 + r3 * 0.05) * detailFade,
      0.0,
      (r2 * 0.12 - r1 * 0.09 + r3 * 0.05) * detailFade
    ));

    // Depth-based water absorption gradient: crystal turquoise shallows -> deep oceanic sapphire
    float depthT = 1.0 - exp(-max(depth, 0.0) * 0.29);
    vec3 waterBody = mix(uShallowColor, uDeepColor, clamp(depthT, 0.0, 1.0));

    // Subtle subsurface scattering turquoise glow through backlit wave crests
    float sss = pow(clamp(dot(V, -uSunDir + N * 0.45), 0.0, 1.0), 3.0) * (0.28 + 0.55 * vWaveCrest);
    waterBody += uShallowColor * uSunColor * sss * uSunIntensity * 0.35;

    // Schlick Fresnel sky reflection
    float NdotV = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.03 + 0.97 * pow(1.0 - NdotV, 4.2);

    vec3 R = reflect(-V, N);
    float skyGrad = smoothstep(-0.04, 0.52, max(R.y, 0.0));
    vec3 skyReflect = mix(uSkyHorizon, uSkyZenith, skyGrad);

    vec3 color = mix(waterBody, skyReflect, clamp(fresnel * 0.84, 0.0, 0.88));

    // Dual-lobe solar specular sparkles (crisp diamond glint + soft sheen)
    if (uSunIntensity > 0.01) {
      vec3 Hsun = normalize(uSunDir + V);
      float NdotH = max(dot(N, Hsun), 0.0);
      float glintSharp = pow(NdotH, 340.0) * 2.6;
      float glintBroad = pow(NdotH, 32.0) * 0.28;
      color += uSunColor * (glintSharp + glintBroad) * uSunIntensity;
    }

    // Lunar silver shimmer across moonlit night waves
    if (uMoonIntensity > 0.01) {
      vec3 Hmoon = normalize(uMoonDir + V);
      float NdotHm = max(dot(N, Hmoon), 0.0);
      float moonGlint = pow(NdotHm, 140.0) * 1.9 + pow(NdotHm, 20.0) * 0.30;
      color += uMoonColor * moonGlint * uMoonIntensity;
    }

    // Organic animated shoreline foam & wave break bands
    float foamNoise = vnoise(vWorldPos.xz * 0.65 + vec2(uTime * 0.24, -uTime * 0.18)) * 0.65
                    + vnoise(vWorldPos.xz * 1.65 - vec2(uTime * 0.38, uTime * 0.25)) * 0.35;

    float waveWash = sin(depth * 4.4 - uTime * 2.1 + foamNoise * 3.2) * 0.5 + 0.5;
    float shoreBand = (1.0 - smoothstep(0.0, 1.95, depth)) * smoothstep(0.32, 0.72, foamNoise + (1.0 - depth * 0.55) * 0.35);
    float surfLine = (1.0 - smoothstep(0.25, 2.35, depth)) * smoothstep(0.66, 0.92, waveWash * foamNoise + 0.18);
    float edgeHug = 1.0 - smoothstep(0.0, 0.42, depth);

    // Subtle open-ocean whitecap foam on highest crests
    float crestFoam = smoothstep(0.68, 0.98, vWaveCrest * 0.75 + foamNoise * 0.42) * smoothstep(2.5, 8.0, depth) * 0.32;

    float totalFoam = clamp(max(max(shoreBand, surfLine * 0.85), edgeHug * 0.92) + crestFoam, 0.0, 1.0);
    color = mix(color, uFoamColor, totalFoam * 0.86);

    // Seamless shoreline feathering & natural shallow transparency
    float edgeAlpha = smoothstep(0.0, 0.24, depth);
    float bodyAlpha = mix(0.76, 0.97, clamp(depthT + fresnel * 0.35 + totalFoam * 0.4, 0.0, 1.0));
    float alpha = edgeAlpha * bodyAlpha;

    // Distance exponential fog matching scene horizon
    float fogFactor = 1.0 - exp(-pow(camDist * uFogDensity, 2.0));
    color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));
    alpha = mix(alpha, 1.0, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(color, alpha);
  }
`;

/**
 * Builds a radially-warped plane geometry with crisp triangle density around the island
 * and sweeping extension to the distant horizon in one draw call.
 */
function createWarpedOceanGeometry(extent = 460, segments = 210) {
  const geo = new THREE.PlaneGeometry(2, 2, segments, segments);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const ux = pos.getX(i); // [-1, 1]
    const uz = pos.getZ(i); // [-1, 1]

    // Non-linear radial expansion: high density near island ([-75, 75]), wide horizon out to +-460
    const wx = Math.sign(ux) * (0.28 * Math.abs(ux) + 0.72 * Math.pow(Math.abs(ux), 2.35)) * extent;
    const wz = Math.sign(uz) * (0.28 * Math.abs(uz) + 0.72 * Math.pow(Math.abs(uz), 2.35)) * extent;

    pos.setX(i, wx);
    pos.setZ(i, wz);
  }
  geo.computeBoundingSphere();
  return geo;
}

export function createOcean() {
  const baked = bakeIslandHeightField(256, ISLAND_WORLD_SPAN);
  const heightTex = new THREE.DataTexture(baked.data, baked.size, baked.size, THREE.RGBAFormat);
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.wrapS = THREE.ClampToEdgeWrapping;
  heightTex.wrapT = THREE.ClampToEdgeWrapping;
  heightTex.needsUpdate = true;

  const geo = createWarpedOceanGeometry(480, 200);

  const uniforms = {
    uTime: { value: 0 },
    uHeightMap: { value: heightTex },
    uIslandSpan: { value: baked.worldSpan },
    uMinH: { value: baked.minH },
    uMaxH: { value: baked.maxH },

    uSunDir: { value: new THREE.Vector3(0.5, 0.3, 0.5) },
    uMoonDir: { value: new THREE.Vector3(-0.5, 0.3, -0.5) },
    uSunColor: { value: new THREE.Color(1, 0.85, 0.65) },
    uMoonColor: { value: new THREE.Color(0.6, 0.75, 1.0) },
    uSunIntensity: { value: 1.0 },
    uMoonIntensity: { value: 0.0 },

    uDeepColor: { value: new THREE.Color(0.03, 0.18, 0.35) },
    uShallowColor: { value: new THREE.Color(0.1, 0.55, 0.58) },
    uFoamColor: { value: new THREE.Color(0.98, 0.96, 0.92) },
    uSkyZenith: { value: new THREE.Color(0.12, 0.36, 0.72) },
    uSkyHorizon: { value: new THREE.Color(0.95, 0.65, 0.45) },
    uFogColor: { value: new THREE.Color(0.75, 0.6, 0.5) },
    uFogDensity: { value: 0.0017 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: OCEAN_VERTEX_SHADER,
    fragmentShader: OCEAN_FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: true,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'DynamicOcean';
  mesh.renderOrder = 2;

  function update(elapsedTime, celestial) {
    uniforms.uTime.value = elapsedTime;
    uniforms.uSunDir.value.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]);
    uniforms.uMoonDir.value.set(celestial.moonDir[0], celestial.moonDir[1], celestial.moonDir[2]);

    const p = celestial.palette;
    uniforms.uSunColor.value.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
    uniforms.uMoonColor.value.setRGB(p.moonLight[0], p.moonLight[1], p.moonLight[2], THREE.SRGBColorSpace);
    uniforms.uSunIntensity.value = celestial.sunLightIntensity;
    uniforms.uMoonIntensity.value = celestial.moonLightIntensity;

    uniforms.uDeepColor.value.setRGB(p.oceanDeep[0], p.oceanDeep[1], p.oceanDeep[2], THREE.SRGBColorSpace);
    uniforms.uShallowColor.value.setRGB(p.oceanShallow[0], p.oceanShallow[1], p.oceanShallow[2], THREE.SRGBColorSpace);
    uniforms.uFoamColor.value.setRGB(p.oceanFoam[0], p.oceanFoam[1], p.oceanFoam[2], THREE.SRGBColorSpace);
    uniforms.uSkyZenith.value.setRGB(p.skyZenith[0], p.skyZenith[1], p.skyZenith[2], THREE.SRGBColorSpace);
    uniforms.uSkyHorizon.value.setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2], THREE.SRGBColorSpace);
    uniforms.uFogColor.value.setRGB(p.fog[0], p.fog[1], p.fog[2], THREE.SRGBColorSpace);
    uniforms.uFogDensity.value = celestial.fogDensity;
  }

  return {
    mesh,
    update,
    dispose: () => {
      geo.dispose();
      mat.dispose();
      heightTex.dispose();
    },
  };
}
