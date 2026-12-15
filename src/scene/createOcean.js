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
    // Damp waves cleanly toward the outer horizon rim so sea meets sky without oscillation
    float radialDist = length(baseWorld.xz);
    float farDamp = 1.0 - smoothstep(260.0, 450.0, radialDist);
    float waveMask = (0.22 + 0.78 * shallowDamp) * farDamp;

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
    // Re-sample high-resolution baked height per fragment for crisp shoreline foam & feathering
    float terrainH = sampleTerrainHeight(vWorldPos.xz);
    float depth = -terrainH + vWorldPos.y + 0.04;
    if (depth < -0.02) {
      discard;
    }

    vec3 viewVec = cameraPosition - vWorldPos;
    float camDist = length(viewVec);
    vec3 V = viewVec / max(camDist, 0.0001);

    // High-frequency liquid ripple normal perturbation (fades gracefully with distance to avoid aliasing)
    float detailFade = 1.0 - smoothstep(45.0, 250.0, camDist);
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
    float depthT = 1.0 - exp(-max(depth, 0.0) * 0.31);
    vec3 waterBody = mix(uShallowColor, uDeepColor, clamp(depthT, 0.0, 1.0));

    // Subtle subsurface scattering turquoise glow through backlit wave crests
    float sssDot = max(dot(V, -uSunDir + N * 0.45), 1e-4);
    float sss = pow(clamp(sssDot, 1e-4, 1.0), 3.0) * (0.28 + 0.55 * vWaveCrest);
    waterBody += uShallowColor * uSunColor * sss * uSunIntensity * 0.32;

    // Schlick Fresnel sky reflection (protected against pow(0.0, ...))
    float NdotV = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.03 + 0.97 * pow(max(1.0 - NdotV, 1e-4), 4.2);

    vec3 R = reflect(-V, N);
    float skyGrad = smoothstep(-0.04, 0.52, max(R.y, 0.0));
    vec3 skyReflect = mix(uSkyHorizon, uSkyZenith, skyGrad);

    vec3 color = mix(waterBody, skyReflect, clamp(fresnel * 0.82, 0.0, 0.86));

    // Dual-lobe solar specular sparkles (safe base >= 1e-4 for mobile GPUs)
    if (uSunIntensity > 0.01) {
      vec3 Hsun = normalize(uSunDir + V);
      float NdotH = max(dot(N, Hsun), 1e-4);
      float glintSharp = pow(NdotH, 320.0) * 2.4;
      float glintBroad = pow(NdotH, 32.0) * 0.26;
      color += uSunColor * (glintSharp + glintBroad) * uSunIntensity;
    }

    // Lunar silver shimmer across moonlit night waves
    if (uMoonIntensity > 0.01) {
      vec3 Hmoon = normalize(uMoonDir + V);
      float NdotHm = max(dot(N, Hmoon), 1e-4);
      float moonGlint = pow(NdotHm, 140.0) * 1.75 + pow(NdotHm, 20.0) * 0.26;
      color += uMoonColor * moonGlint * uMoonIntensity;
    }

    // Organic animated shoreline foam & wave break bands
    float foamNoise = vnoise(vWorldPos.xz * 0.65 + vec2(uTime * 0.24, -uTime * 0.18)) * 0.65
                    + vnoise(vWorldPos.xz * 1.65 - vec2(uTime * 0.38, uTime * 0.25)) * 0.35;

    float waveWash = sin(depth * 4.4 - uTime * 2.1 + foamNoise * 3.2) * 0.5 + 0.5;
    float shoreBand = (1.0 - smoothstep(0.0, 1.95, depth)) * smoothstep(0.32, 0.72, foamNoise + (1.0 - depth * 0.55) * 0.35);
    float surfLine = (1.0 - smoothstep(0.25, 2.35, depth)) * smoothstep(0.66, 0.92, waveWash * foamNoise + 0.18);
    float edgeHug = 1.0 - smoothstep(0.0, 0.42, depth);

    // Subtle open-ocean whitecap foam on highest crests (fades out toward distant horizon)
    float radialDist = length(vWorldPos.xz);
    float horizonFade = smoothstep(230.0, 455.0, radialDist);
    float crestFoam = smoothstep(0.68, 0.98, vWaveCrest * 0.75 + foamNoise * 0.42)
                    * smoothstep(2.5, 8.0, depth)
                    * (1.0 - horizonFade) * 0.3;

    float totalFoam = clamp(max(max(shoreBand, surfLine * 0.85), edgeHug * 0.92) + crestFoam, 0.0, 1.0);
    color = mix(color, uFoamColor, totalFoam * 0.84);

    // Seamless shoreline feathering & natural shallow transparency
    float edgeAlpha = smoothstep(0.0, 0.26, depth);
    float bodyAlpha = mix(0.76, 0.97, clamp(depthT + fresnel * 0.35 + totalFoam * 0.4, 0.0, 1.0));
    float alpha = edgeAlpha * bodyAlpha;

    // Distance fog + radial horizon blend into sky horizon color (eliminates any hard sea edge)
    float fogFactor = 1.0 - exp(-pow(max(camDist * uFogDensity, 1e-4), 2.0));
    float blendHorizon = clamp(max(fogFactor, horizonFade), 0.0, 1.0);
    vec3 horizonTarget = mix(uFogColor, uSkyHorizon, horizonFade);
    color = mix(color, horizonTarget, blendHorizon);
    alpha = mix(alpha, 1.0, blendHorizon);

    gl_FragColor = vec4(color, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Builds a radial circular disc ocean geometry with dense vertex resolution around the island
 * and smooth quadratic expansion out to radius 485 (strictly inside the 500-radius SkyDome).
 */
function createCircularOceanGeometry(maxRadius = 485, radialRings = 116, angularSegs = 176) {
  const positions = [];
  const indices = [];

  // Center vertex at (0, 0, 0)
  positions.push(0, 0, 0);

  for (let r = 1; r <= radialRings; r += 1) {
    const t = r / radialRings;
    // Dense near island (t <= 0.45 covers ~90 units), sweeping smoothly out to horizon rim
    const radius = (0.24 * t + 0.76 * Math.pow(t, 2.3)) * maxRadius;
    for (let a = 0; a < angularSegs; a += 1) {
      const theta = (a / angularSegs) * Math.PI * 2;
      positions.push(Math.cos(theta) * radius, 0, Math.sin(theta) * radius);
    }
  }

  // Center fan triangles (counter-clockwise facing +Y)
  for (let a = 0; a < angularSegs; a += 1) {
    const next = (a + 1) % angularSegs;
    indices.push(0, 1 + next, 1 + a);
  }

  // Concentric quad rings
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

export function createOcean() {
  // 512x512 baked heightmap ensures tight shoreline alignment with zero coastal jagged notches
  const baked = bakeIslandHeightField(512, ISLAND_WORLD_SPAN);
  const heightTex = new THREE.DataTexture(baked.data, baked.size, baked.size, THREE.RGBAFormat);
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.wrapS = THREE.ClampToEdgeWrapping;
  heightTex.wrapT = THREE.ClampToEdgeWrapping;
  heightTex.needsUpdate = true;

  const geo = createCircularOceanGeometry(485, 116, 176);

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
