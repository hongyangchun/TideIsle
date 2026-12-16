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
    float farDamp = 1.0 - smoothstep(255.0, 445.0, radialDist);
    float waveMask = (0.22 + 0.78 * shallowDamp) * farDamp;

    vec3 disp = vec3(0.0);
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 bitangent = vec3(0.0, 0.0, 1.0);

    addWave(baseWorld.xz, vec2(0.86, 0.51), 0.24, 0.088, 1.05, 0.36, waveMask, disp, tangent, bitangent);
    addWave(baseWorld.xz, vec2(-0.45, 0.89), 0.16, 0.14, 1.38, 0.32, waveMask, disp, tangent, bitangent);
    addWave(baseWorld.xz, vec2(0.28, -0.96), 0.10, 0.215, 1.75, 0.28, waveMask, disp, tangent, bitangent);
    addWave(baseWorld.xz, vec2(-0.91, -0.41), 0.065, 0.32, 2.2, 0.24, waveMask, disp, tangent, bitangent);

    vec3 worldPos = baseWorld.xyz + disp;
    vWorldPos = worldPos;
    vNormal = normalize(cross(bitangent, tangent));
    vWaterDepth = depth;
    vWaveCrest = clamp(disp.y * 1.95, 0.0, 1.0);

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
  uniform vec3 uSunGlowColor;
  uniform float uSunIntensity;
  uniform float uMoonIntensity;
  uniform float uSunsetFactor;

  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uFoamColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyMid;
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

  // Crisp lacy foam cell web (avoids blurry cloud-like shoreline foam)
  float lacyFoam(vec2 p) {
    float n1 = vnoise(p);
    float n2 = vnoise(p * 2.15 + vec2(4.7, -3.2));
    float web = 1.0 - abs(n1 * 2.0 - 1.0);
    return clamp(web * 0.65 + n2 * 0.45, 0.0, 1.0);
  }

  // Dual-layer animated underwater sunlight caustics visible strictly through shallow lagoon water
  float shallowCaustics(vec2 xz, float t) {
    vec2 p1 = xz * 1.12 + vec2(t * 0.38, -t * 0.25);
    vec2 p2 = xz * 1.54 + vec2(-t * 0.28, t * 0.34);
    float c1 = abs(sin(p1.x + sin(p1.y * 1.35 + t * 0.8)) * cos(p1.y + cos(p1.x * 1.25 - t * 0.65)));
    float c2 = abs(sin(p2.x * 1.1 - cos(p2.y + t * 0.6)) * cos(p2.y * 1.15 + sin(p2.x - t * 0.72)));
    float net = 1.0 - min(c1, c2);
    return pow(clamp(net, 1e-4, 1.0), 5.2);
  }

  vec4 sampleBathymetry(vec2 xz) {
    vec2 uv = xz / uIslandSpan + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
      return vec4(0.0, 0.0, 0.0, 1.0);
    }
    return texture2D(uHeightMap, uv);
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

    vec3 viewVec = cameraPosition - vWorldPos;
    float camDist = length(viewVec);
    vec3 V = viewVec / max(camDist, 0.0001);

    // Multi-scale crisp capillary wave normal perturbation (smoothly antialiased over distance)
    float detailFade = 1.0 - smoothstep(42.0, 240.0, camDist);
    float fineFade = 1.0 - smoothstep(18.0, 110.0, camDist);

    vec2 p1 = vWorldPos.xz * 0.62 + vec2(uTime * 0.45, uTime * 0.29);
    vec2 p2 = vWorldPos.xz * 1.38 - vec2(uTime * 0.34, -uTime * 0.52);
    vec2 p3 = vWorldPos.xz * 2.85 + vec2(-uTime * 0.62, uTime * 0.46);

    // Compute clean finite-difference ripple slope for sparkling crisp water micro-facets
    float h0 = vnoise(p1) * 0.52 + vnoise(p2) * 0.32 + vnoise(p3) * 0.16 * fineFade;
    float hx = vnoise(p1 + vec2(0.14, 0.0)) * 0.52 + vnoise(p2 + vec2(0.24, 0.0)) * 0.32 + vnoise(p3 + vec2(0.35, 0.0)) * 0.16 * fineFade;
    float hz = vnoise(p1 + vec2(0.0, 0.14)) * 0.52 + vnoise(p2 + vec2(0.0, 0.24)) * 0.32 + vnoise(p3 + vec2(0.0, 0.35)) * 0.16 * fineFade;

    vec3 rippleSlope = vec3((h0 - hx) * 0.44, 0.0, (h0 - hz) * 0.44) * detailFade;
    vec3 N = normalize(vNormal + rippleSlope);

    // 1. Rich depth-based optical absorption + shallow turquoise clarity & underwater caustics
    float safeDepth = max(depth, 0.0);
    float depthT = 1.0 - exp(-safeDepth * 0.34);
    vec3 waterBody = mix(uShallowColor, uDeepColor, clamp(depthT, 0.0, 1.0));

    // Refracted shallow sandy seabed glow & delicate animated underwater caustics strictly in shallows (depth < 3.6)
    float shallowClarity = exp(-safeDepth * 0.92) * (1.0 - smoothstep(1.8, 3.8, safeDepth)) * (1.0 - shoreRockiness * 0.45);
    vec2 refractedXZ = vWorldPos.xz + N.xz * clamp(safeDepth * 0.32, 0.0, 1.0);
    float caust = shallowCaustics(refractedXZ, uTime);
    vec3 shallowBedColor = mix(vec3(0.50, 0.45, 0.28), uShallowColor * 1.18, 0.48);
    vec3 causticLight = uSunColor * vec3(0.75, 0.98, 0.94) * caust * clamp(uSunIntensity * 0.52, 0.0, 0.95);
    waterBody = mix(waterBody, shallowBedColor + causticLight * 0.55, shallowClarity * 0.36);
    waterBody += causticLight * shallowClarity * 0.26;

    // 2. Subsurface scattering (SSS): translucent jade/cyan light piercing backlit wave crests
    vec3 Lsun = normalize(uSunDir);
    vec3 Lmoon = normalize(uMoonDir);
    float sssBack = max(dot(V, -Lsun + N * 0.42), 1e-4);
    float sss = pow(clamp(sssBack, 1e-4, 1.0), 3.0) * (0.28 + 0.65 * vWaveCrest + shallowClarity * 0.35);
    waterBody += mix(uShallowColor, vec3(0.14, 0.78, 0.74), 0.45) * uSunColor * sss * uSunIntensity * 0.38;

    // 3. Schlick Fresnel reflection of full 3-stop sky dome + solar/lunar atmospheric glow
    float NdotV = clamp(dot(N, V), 0.0, 1.0);
    float fresnel = 0.025 + 0.975 * pow(max(1.0 - NdotV, 1e-4), 4.4);

    vec3 R = reflect(-V, N);
    float upR = clamp(R.y, 0.0, 1.0);
    vec3 skyReflect = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.28, upR));
    skyReflect = mix(skyReflect, uSkyZenith, smoothstep(0.22, 0.78, upR));

    // Add reflected sun/moon horizon glow right into sky reflection for realistic golden water path
    float sunReflCos = max(dot(R, Lsun), 1e-4);
    skyReflect += uSunGlowColor * pow(sunReflCos, 10.0) * (0.24 + 0.42 * uSunsetFactor) * clamp(uSunIntensity, 0.0, 1.2);
    float moonReflCos = max(dot(R, Lmoon), 1e-4);
    skyReflect += uMoonColor * pow(moonReflCos, 14.0) * 0.25 * clamp(uMoonIntensity, 0.0, 1.2);

    vec3 color = mix(waterBody, skyReflect, clamp(fresnel * 0.84, 0.0, 0.88));

    // 4. Dual-lobe solar & lunar specular sparkle pathways (HDR peak triggers subtle bloom glints)
    if (uSunIntensity > 0.01) {
      vec3 Hsun = normalize(Lsun + V);
      float NdotH = max(dot(N, Hsun), 1e-4);
      float glintPinpoint = pow(NdotH, 420.0) * 2.6;
      float glintPath = pow(NdotH, 46.0) * 0.32;
      color += uSunColor * (glintPinpoint + glintPath) * clamp(uSunIntensity, 0.0, 1.35);
    }

    if (uMoonIntensity > 0.01) {
      vec3 Hmoon = normalize(Lmoon + V);
      float NdotHm = max(dot(N, Hmoon), 1e-4);
      float moonPinpoint = pow(NdotHm, 190.0) * 1.9;
      float moonPath = pow(NdotHm, 24.0) * 0.3;
      color += uMoonColor * (moonPinpoint + moonPath) * clamp(uMoonIntensity, 0.0, 1.3);
    }

    // 5. Crisp lacy shoreline foam, cliff/sea-arch surf collars, creek outflow plume & whitecaps
    float foamWeb1 = lacyFoam(vWorldPos.xz * 0.58 + vec2(uTime * 0.22, -uTime * 0.16));
    float foamWeb2 = lacyFoam(vWorldPos.xz * 1.42 - vec2(uTime * 0.34, uTime * 0.24));
    float foamPattern = foamWeb1 * 0.62 + foamWeb2 * 0.38;

    // Rhythmic advancing/receding sandy beach wave swash rings
    float swashPhase = sin(safeDepth * 5.2 - uTime * 2.25 + foamWeb1 * 3.4) * 0.5 + 0.5;
    float beachSwash = (1.0 - smoothstep(0.18, 2.25, safeDepth))
                     * smoothstep(0.62, 0.92, swashPhase * (0.65 + 0.45 * foamPattern))
                     * (1.0 - shoreRockiness * 0.4);

    // Thin crisp shoreline hug (narrower & tighter than v1 so it reads like real lacy surf)
    float edgeHug = (1.0 - smoothstep(0.0, 0.48 + shoreRockiness * 0.45, safeDepth))
                  * smoothstep(0.24, 0.72, foamPattern + (1.0 - safeDepth * 1.2) * 0.45);

    // Energetic white surf collar around rocky cliffs, sea stacks & both Sea Arch piers
    float rockSurfPulse = 0.75 + 0.25 * sin(uTime * 2.6 + vWorldPos.x * 0.4 - vWorldPos.z * 0.35);
    float cliffSurf = shoreRockiness
                    * (1.0 - smoothstep(0.0, 2.35, safeDepth))
                    * smoothstep(0.36, 0.78, foamPattern * rockSurfPulse + (1.0 - safeDepth * 0.45) * 0.32);

    // Freshwater creek mouth outflow foam plume entering the crescent lagoon
    float creekFlow = lacyFoam(vWorldPos.xz * 1.25 - vec2(0.0, uTime * 1.35));
    float creekFoam = creekPlume * smoothstep(0.32, 0.78, creekFlow + creekPlume * 0.35) * 0.78;

    // Subtle open-ocean whitecap foam on highest wave crests (fading smoothly toward horizon)
    float radialDist = length(vWorldPos.xz);
    float horizonFade = smoothstep(280.0, 470.0, radialDist);
    float crestFoam = smoothstep(0.70, 0.98, vWaveCrest * 0.78 + foamPattern * 0.38)
                    * smoothstep(2.8, 8.5, safeDepth)
                    * (1.0 - horizonFade) * 0.26;

    float totalFoam = clamp(
      max(max(edgeHug * 0.95, beachSwash * 0.85), max(cliffSurf * 0.92, creekFoam)) + crestFoam,
      0.0,
      1.0
    );
    color = mix(color, uFoamColor, totalFoam * 0.86);

    // 6. Seamless shoreline feathering & optical shallow translucency
    float edgeAlpha = smoothstep(0.0, 0.22, safeDepth);
    float bodyAlpha = mix(0.66, 0.97, clamp(depthT * 0.92 + fresnel * 0.38 + totalFoam * 0.45, 0.0, 1.0));
    float alpha = edgeAlpha * bodyAlpha;

    // 7. Distance fog + radial horizon blend into sky horizon color (zero hard sea edge)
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

export function createOcean({ radialRings = 118, angularSegs = 176, heightMapSize = 512 } = {}) {
  const baked = bakeIslandHeightField(heightMapSize, ISLAND_WORLD_SPAN);
  const heightTex = new THREE.DataTexture(baked.data, baked.size, baked.size, THREE.RGBAFormat);
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.wrapS = THREE.ClampToEdgeWrapping;
  heightTex.wrapT = THREE.ClampToEdgeWrapping;
  heightTex.needsUpdate = true;

  const geo = createCircularOceanGeometry(485, radialRings, angularSegs);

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
    uSunGlowColor: { value: new THREE.Color(1.0, 0.82, 0.5) },
    uSunIntensity: { value: 1.0 },
    uMoonIntensity: { value: 0.0 },
    uSunsetFactor: { value: 0.5 },

    uDeepColor: { value: new THREE.Color(0.03, 0.18, 0.35) },
    uShallowColor: { value: new THREE.Color(0.1, 0.55, 0.58) },
    uFoamColor: { value: new THREE.Color(0.98, 0.96, 0.92) },
    uSkyZenith: { value: new THREE.Color(0.12, 0.36, 0.72) },
    uSkyMid: { value: new THREE.Color(0.58, 0.41, 0.56) },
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
  // Render ocean (1) strictly before transparent water overlays like creek mouth, waterfall & tide pools (2)
  mesh.renderOrder = 1;

  function update(elapsedTime, celestial) {
    uniforms.uTime.value = elapsedTime;
    uniforms.uSunDir.value.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]);
    uniforms.uMoonDir.value.set(celestial.moonDir[0], celestial.moonDir[1], celestial.moonDir[2]);

    const p = celestial.palette;
    uniforms.uSunColor.value.setRGB(p.sunLight[0], p.sunLight[1], p.sunLight[2], THREE.SRGBColorSpace);
    uniforms.uMoonColor.value.setRGB(p.moonLight[0], p.moonLight[1], p.moonLight[2], THREE.SRGBColorSpace);
    uniforms.uSunGlowColor.value.setRGB(p.sunGlow[0], p.sunGlow[1], p.sunGlow[2], THREE.SRGBColorSpace);
    uniforms.uSunIntensity.value = celestial.sunLightIntensity;
    uniforms.uMoonIntensity.value = celestial.moonLightIntensity;
    uniforms.uSunsetFactor.value = celestial.sunsetFactor;

    uniforms.uDeepColor.value.setRGB(p.oceanDeep[0], p.oceanDeep[1], p.oceanDeep[2], THREE.SRGBColorSpace);
    uniforms.uShallowColor.value.setRGB(p.oceanShallow[0], p.oceanShallow[1], p.oceanShallow[2], THREE.SRGBColorSpace);
    uniforms.uFoamColor.value.setRGB(p.oceanFoam[0], p.oceanFoam[1], p.oceanFoam[2], THREE.SRGBColorSpace);
    uniforms.uSkyZenith.value.setRGB(p.skyZenith[0], p.skyZenith[1], p.skyZenith[2], THREE.SRGBColorSpace);
    uniforms.uSkyMid.value.setRGB(p.skyMid[0], p.skyMid[1], p.skyMid[2], THREE.SRGBColorSpace);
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
