import * as THREE from 'three';
import { createRng, lerp } from '../data/islandMath.js';
import { createMeteorStateBuffer, getMeteorState } from '../data/lifeAmbience.js';
import { getWindState, createWindStateBuffer } from '../data/wind.js';
import { ATMOSPHERE_SKY_GLSL, CLOUD_LAYER_GLSL } from './atmosphereSky.js';
import { CLOUD_CONFIG, advanceCloudOffset, createCloudOffsetState } from './cloudDrift.js';
import { getSharedCloudNoiseTexture } from './createProceduralTextures.js';

// Re-exported for tests & consumers: cloud drift semantics live in cloudDrift.js.
export { CLOUD_CONFIG, advanceCloudOffset };

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

export const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uZenithColor;
  uniform vec3 uMidColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunGlowColor;
  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform float uSunsetFactor;
  uniform float uDayFactor;
  uniform float uNightFactor;
  uniform float uMoonPhase;

  // F5 meteor streak: head/tail unit directions on the sky sphere + fade.
  uniform vec3 uMeteorHead;
  uniform vec3 uMeteorTail;
  uniform float uMeteorFade;

  uniform sampler2D uCloudTex;
  uniform vec2 uCloudOffset;
  uniform vec2 uCirrusOffset;
  uniform float uCloudCoverage;
  uniform vec3 uCloudLit;
  uniform vec3 uCloudShadow;

  varying vec3 vWorldDir;

  ${ATMOSPHERE_SKY_GLSL}

  ${CLOUD_LAYER_GLSL}

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sky = atmosphereSky(
      dir,
      normalize(uSunDir),
      normalize(uMoonDir),
      uZenithColor,
      uMidColor,
      uHorizonColor,
      uSunGlowColor,
      uSunsetFactor,
      uNightFactor,
      uMoonPhase
    );

    // M2-3 ② shared 2D procedural cloud sheet — same module & offsets as the
    // ocean reflection, driven by the unified wind field (cloudDrift.js).
    vec4 clouds = atmosphereCloudLayer(
      dir,
      uCloudTex,
      uCloudOffset,
      uCirrusOffset,
      uCloudCoverage,
      normalize(uSunDir),
      normalize(uMoonDir),
      uCloudLit,
      uCloudShadow,
      uSunGlowColor,
      vec3(0.16, 0.21, 0.34),
      uDayFactor,
      uSunsetFactor,
      uNightFactor
    );

    gl_FragColor = vec4(mix(sky, clouds.rgb, clouds.a), 1.0);

    // F5 meteor: thin tapered streak along the head->tail great-circle segment
    // (fade 0 outside the 0.7 s event, so the cost is a handful of ALU ops).
    if (uMeteorFade > 0.001) {
      vec3 seg = uMeteorTail - uMeteorHead;
      float segLen2 = max(dot(seg, seg), 1e-6);
      float tSeg = clamp(dot(dir - uMeteorHead, seg) / segLen2, 0.0, 1.0);
      float dSeg = length(dir - (uMeteorHead + seg * tSeg));
      float streak = exp(-dSeg * dSeg * 42000.0) * (1.0 - tSeg) * (1.0 - tSeg);
      gl_FragColor.rgb += vec3(0.85, 0.93, 1.0) * streak * uMeteorFade * 2.2;
    }
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const STAR_VERTEX_SHADER = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  uniform float uTime;
  uniform float uOpacity;
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vColor = color;
    float twinkle = 0.68 + 0.32 * sin(uTime * 2.1 + aPhase);
    vAlpha = uOpacity * twinkle;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * (440.0 / max(-mvPos.z, 1.0)), 1.6, 7.5);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const STAR_FRAGMENT_SHADER = /* glsl */ `
  varying float vAlpha;
  varying vec3 vColor;

  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float core = smoothstep(0.5, 0.04, d);
    float glow = exp(-d * d * 14.0);
    gl_FragColor = vec4(vColor * (0.95 + 0.55 * glow), core * vAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function createStarfield() {
  const rng = createRng(90421);
  const count = 2100;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);

  const radius = 440;
  const palette = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#dceaff'),
    new THREE.Color('#fff2d6'),
    new THREE.Color('#b6d4ff'),
    new THREE.Color('#ffe8f2'),
  ];

  for (let i = 0; i < count; i += 1) {
    const theta = rng() * Math.PI * 2;
    const u = rng();
    const y = 0.03 + Math.pow(u, 0.78) * 0.97;
    const r = Math.sqrt(Math.max(0, 1 - y * y));

    positions[i * 3] = Math.cos(theta) * r * radius;
    positions[i * 3 + 1] = y * radius;
    positions[i * 3 + 2] = Math.sin(theta) * r * radius;

    const c = palette[Math.floor(rng() * palette.length)];
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;

    sizes[i] = lerp(2.2, 6.4, Math.pow(rng(), 2.1));
    phases[i] = rng() * Math.PI * 2;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

  const uniforms = {
    uTime: { value: 0 },
    uOpacity: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: STAR_VERTEX_SHADER,
    fragmentShader: STAR_FRAGMENT_SHADER,
    uniforms,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'Starfield';
  points.renderOrder = 0;
  points.frustumCulled = false;

  return { points, uniforms, dispose: () => { geo.dispose(); mat.dispose(); } };
}

export function createSky() {
  const group = new THREE.Group();
  group.name = 'SkySystem';

  const domeGeo = new THREE.SphereGeometry(500, 48, 32);
  const uniforms = {
    uZenithColor: { value: new THREE.Color(0.11, 0.21, 0.47) },
    uMidColor: { value: new THREE.Color(0.58, 0.41, 0.56) },
    uHorizonColor: { value: new THREE.Color(0.96, 0.63, 0.36) },
    uSunGlowColor: { value: new THREE.Color(1.0, 0.82, 0.46) },
    uSunDir: { value: new THREE.Vector3(0.5, 0.3, 0.5) },
    uMoonDir: { value: new THREE.Vector3(-0.5, 0.5, 0.5) },
    uSunsetFactor: { value: 0.5 },
    uDayFactor: { value: 0.5 },
    uNightFactor: { value: 0.0 },
    uMoonPhase: { value: 0.62 },
    uMeteorHead: { value: new THREE.Vector3(0, 1, 0) },
    uMeteorTail: { value: new THREE.Vector3(0, 1, 0) },
    uMeteorFade: { value: 0 },
    // M2-3 ② shared 2D cloud sheet (single projected layer, zero extra draw calls)
    uCloudTex: { value: getSharedCloudNoiseTexture() },
    uCloudOffset: { value: new THREE.Vector2(0, 0) },
    uCirrusOffset: { value: new THREE.Vector2(0, 0) },
    uCloudCoverage: { value: CLOUD_CONFIG.coverage },
    uCloudLit: { value: new THREE.Color(0.98, 0.84, 0.68) },
    uCloudShadow: { value: new THREE.Color(0.42, 0.48, 0.58) },
  };

  const domeMat = new THREE.ShaderMaterial({
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    uniforms,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.name = 'SkyDome';
  dome.renderOrder = 0;
  group.add(dome);

  const stars = createStarfield();
  group.add(stars.points);

  // M2-3 ② cloud-sheet drift state (unified wind field; deterministic & allocation-free)
  const windState = createWindStateBuffer();
  const cloudOffsetState = createCloudOffsetState();
  const cirrusOffsetState = createCloudOffsetState();
  const cirrusSpeedScale = CLOUD_CONFIG.cirrusSpeed / CLOUD_CONFIG.driftSpeed;
  // F5 meteor scheduler state (night-gated deterministic slots, reused every frame)
  const meteorState = createMeteorStateBuffer();
  // F6 optional rain shower: darkens/thickens the cloud sheet without new textures.
  let rainFactor = 0;

  function update(elapsedTime, dt, celestial) {
    const p = celestial.palette;
    uniforms.uZenithColor.value.setRGB(p.skyZenith[0], p.skyZenith[1], p.skyZenith[2], THREE.SRGBColorSpace);
    uniforms.uMidColor.value.setRGB(p.skyMid[0], p.skyMid[1], p.skyMid[2], THREE.SRGBColorSpace);
    uniforms.uHorizonColor.value.setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2], THREE.SRGBColorSpace);
    uniforms.uSunGlowColor.value.setRGB(p.sunGlow[0], p.sunGlow[1], p.sunGlow[2], THREE.SRGBColorSpace);
    uniforms.uSunDir.value.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]);
    uniforms.uMoonDir.value.set(celestial.moonDir[0], celestial.moonDir[1], celestial.moonDir[2]);
    uniforms.uSunsetFactor.value = celestial.sunsetFactor;
    uniforms.uDayFactor.value = celestial.dayFactor;
    uniforms.uNightFactor.value = celestial.nightFactor;
    uniforms.uMoonPhase.value = celestial.moonPhase ?? 0.62;

    // F5 meteor streak (21:00-03:00, night-gated, one 0.7 s event at a time).
    getMeteorState(elapsedTime, celestial.hours, celestial.nightFactor, meteorState);
    const mHead = uniforms.uMeteorHead.value;
    const mTail = uniforms.uMeteorTail.value;
    if (meteorState.active) {
      mHead.set(meteorState.head[0], meteorState.head[1], meteorState.head[2]);
      mTail.set(meteorState.tail[0], meteorState.tail[1], meteorState.tail[2]);
      uniforms.uMeteorFade.value = meteorState.fade;
    } else {
      uniforms.uMeteorFade.value = 0;
    }

    // Cloud drift follows the world wind (sea breeze by day, land breeze at
    // night); cirrus rides the same bearing slightly faster.
    getWindState(elapsedTime, celestial.dayFactor, windState);
    advanceCloudOffset(cloudOffsetState, windState, dt, cloudOffsetState);
    advanceCloudOffset(cirrusOffsetState, windState, dt, cirrusOffsetState, cirrusSpeedScale);
    uniforms.uCloudOffset.value.set(cloudOffsetState.x, cloudOffsetState.y);
    uniforms.uCirrusOffset.value.set(cirrusOffsetState.x, cirrusOffsetState.y);
    // Day/night cloud tinting shares the dayNight palette with the sky & fog.
    uniforms.uCloudLit.value.setRGB(p.cloudTop[0], p.cloudTop[1], p.cloudTop[2], THREE.SRGBColorSpace);
    uniforms.uCloudShadow.value.setRGB(p.cloudBottom[0], p.cloudBottom[1], p.cloudBottom[2], THREE.SRGBColorSpace);
    // F6 rain mood: thicker, darker cloud sheet (palette multiply only).
    const cloudDim = 1 - 0.35 * rainFactor;
    uniforms.uCloudLit.value.multiplyScalar(cloudDim);
    uniforms.uCloudShadow.value.multiplyScalar(cloudDim);
    uniforms.uCloudCoverage.value = CLOUD_CONFIG.coverage + 0.22 * rainFactor;

    stars.uniforms.uTime.value = elapsedTime;
    stars.uniforms.uOpacity.value = celestial.starOpacity;
    stars.points.rotation.y = elapsedTime * 0.0025;
  }

  return {
    group,
    update,
    // F5 QA hook: current meteor event (head/tail dirs + fade) for captures & tests.
    getMeteorState: () => ({
      active: meteorState.active,
      fade: meteorState.fade,
      head: meteorState.head.slice(),
      tail: meteorState.tail.slice(),
    }),
    // F2c: live cloud-sheet state so ground cloud shadows drift with the sky.
    getCloudState: () => ({
      offset: cloudOffsetState,
      cirrusOffset: cirrusOffsetState,
      coverage: CLOUD_CONFIG.coverage,
    }),
    setRainFactor: (f) => {
      rainFactor = Math.max(0, Math.min(1, Number(f) || 0));
    },
    dispose: () => {
      domeGeo.dispose();
      domeMat.dispose();
      stars.dispose();
      // shared cloud noise texture is memoized app-wide (sky + ocean) — not disposed here
    },
  };
}
