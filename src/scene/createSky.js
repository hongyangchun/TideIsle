import * as THREE from 'three';
import { createRng, lerp } from '../data/islandMath.js';

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldDir = normalize(position);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uZenithColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uSunGlowColor;
  uniform vec3 uSunDir;
  uniform vec3 uMoonDir;
  uniform float uSunsetFactor;
  uniform float uDayFactor;
  uniform float uNightFactor;

  varying vec3 vWorldDir;

  void main() {
    vec3 dir = normalize(vWorldDir);
    float up = clamp(dir.y, 0.0, 1.0);

    // Smooth atmospheric vertical gradient
    float horizonCurve = pow(1.0 - up, 2.35);
    vec3 sky = mix(uZenithColor, uHorizonColor, horizonCurve);

    // Subtle below-horizon blend so distant water/sky never seam
    if (dir.y < 0.0) {
      sky = mix(uHorizonColor, uZenithColor * 0.45, clamp(-dir.y * 4.0, 0.0, 1.0));
    }

    // Solar atmospheric scatter halo + crisp sun disc
    float sunCos = max(dot(dir, normalize(uSunDir)), 0.0);
    float sunHaloWide = pow(sunCos, 6.0) * (0.25 + 0.55 * uSunsetFactor);
    float sunHaloTight = pow(sunCos, 48.0) * 0.65;
    float sunDisc = smoothstep(0.9986, 0.99945, sunCos) * 2.4;
    float sunVisibility = smoothstep(-0.08, 0.04, uSunDir.y);

    sky += uSunGlowColor * (sunHaloWide + sunHaloTight) * sunVisibility;
    sky += vec3(1.0, 0.96, 0.86) * sunDisc * sunVisibility;

    // Warm horizon band glow near the sun azimuth at sunrise/sunset
    float sunAzimuthGlow = pow(sunCos, 2.5) * pow(1.0 - up, 5.0) * uSunsetFactor * 0.55;
    sky += uSunGlowColor * sunAzimuthGlow;

    // Lunar disc & cool silver moon halo at night
    float moonCos = max(dot(dir, normalize(uMoonDir)), 0.0);
    float moonVis = smoothstep(-0.05, 0.08, uMoonDir.y) * (0.25 + 0.75 * uNightFactor);
    float moonHalo = pow(moonCos, 24.0) * 0.28 + pow(moonCos, 160.0) * 0.45;
    float moonDisc = smoothstep(0.9991, 0.99955, moonCos) * 1.45;
    sky += vec3(0.72, 0.84, 1.0) * moonHalo * moonVis;
    sky += vec3(0.95, 0.97, 1.0) * moonDisc * moonVis;

    gl_FragColor = vec4(sky, 1.0);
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
    float twinkle = 0.72 + 0.28 * sin(uTime * 1.9 + aPhase);
    vAlpha = uOpacity * twinkle;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = clamp(aSize * (420.0 / max(-mvPos.z, 1.0)), 1.5, 7.5);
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
    float core = smoothstep(0.5, 0.05, d);
    gl_FragColor = vec4(vColor, core * vAlpha);
  }
`;

function createStarfield() {
  const rng = createRng(90421);
  const count = 1500;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const sizes = new Float32Array(count);
  const phases = new Float32Array(count);

  const radius = 440;
  const palette = [
    new THREE.Color('#ffffff'),
    new THREE.Color('#dce8ff'),
    new THREE.Color('#fff2d6'),
    new THREE.Color('#b9d4ff'),
  ];

  for (let i = 0; i < count; i += 1) {
    const theta = rng() * Math.PI * 2;
    const u = rng();
    // Concentrate stars across upper sky dome (y >= 0.04)
    const y = 0.04 + Math.pow(u, 0.68) * 0.96;
    const r = Math.sqrt(Math.max(0, 1 - y * y));

    positions[i * 3] = Math.cos(theta) * r * radius;
    positions[i * 3 + 1] = y * radius;
    positions[i * 3 + 2] = Math.sin(theta) * r * radius;

    const c = palette[Math.floor(rng() * palette.length)];
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;

    sizes[i] = lerp(2.2, 6.2, Math.pow(rng(), 2.0));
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
  points.frustumCulled = false;

  return { points, uniforms, dispose: () => { geo.dispose(); mat.dispose(); } };
}

/**
 * Creates stylized drifting 3D cumulus cloud clusters using a single InstancedMesh for 60 FPS.
 */
function createClouds() {
  const rng = createRng(7731);
  const clusterCount = 16;
  const puffsPerCluster = 6;
  const totalPuffs = clusterCount * puffsPerCluster;

  const geo = new THREE.IcosahedronGeometry(1, 2);
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.95,
    metalness: 0.0,
    transparent: true,
    opacity: 0.86,
    fog: true,
  });

  const instanced = new THREE.InstancedMesh(geo, mat, totalPuffs);
  instanced.name = 'DriftingClouds';
  instanced.castShadow = false;
  instanced.receiveShadow = false;

  const clusters = [];
  for (let c = 0; c < clusterCount; c += 1) {
    const angle = (c / clusterCount) * Math.PI * 2 + rng() * 0.35;
    const dist = lerp(75, 225, rng());
    const baseY = lerp(50, 74, rng());
    const speed = lerp(1.1, 2.4, rng());
    const puffs = [];

    for (let p = 0; p < puffsPerCluster; p += 1) {
      const spreadX = (p - (puffsPerCluster - 1) * 0.5) * lerp(4.2, 6.2, rng());
      const spreadZ = (rng() - 0.5) * 9.5;
      const spreadY = (1 - Math.abs(p - 2.5) / 3.0) * lerp(1.5, 3.6, rng());
      const sx = lerp(6.0, 12.5, rng());
      const sy = lerp(2.8, 5.2, rng());
      const sz = lerp(5.0, 10.5, rng());
      puffs.push({ ox: spreadX, oy: spreadY, oz: spreadZ, sx, sy, sz, rotY: rng() * Math.PI });
    }

    clusters.push({
      x: Math.cos(angle) * dist,
      y: baseY,
      z: Math.sin(angle) * dist,
      speed,
      puffs,
    });
  }

  const dummy = new THREE.Object3D();

  function update(dt, celestial) {
    let idx = 0;
    const wrapLimit = 260;

    for (let c = 0; c < clusters.length; c += 1) {
      const cl = clusters[c];
      cl.x += cl.speed * dt;
      cl.z += cl.speed * 0.22 * dt;
      if (cl.x > wrapLimit) cl.x = -wrapLimit;
      if (cl.z > wrapLimit) cl.z = -wrapLimit;

      for (let p = 0; p < cl.puffs.length; p += 1) {
        const pf = cl.puffs[p];
        dummy.position.set(cl.x + pf.ox, cl.y + pf.oy, cl.z + pf.oz);
        dummy.rotation.set(0, pf.rotY, 0);
        dummy.scale.set(pf.sx, pf.sy, pf.sz);
        dummy.updateMatrix();
        instanced.setMatrixAt(idx, dummy.matrix);
        idx += 1;
      }
    }
    instanced.instanceMatrix.needsUpdate = true;

    const ct = celestial.palette.cloudTint;
    mat.color.setRGB(ct[0], ct[1], ct[2], THREE.SRGBColorSpace);
    mat.emissive.setRGB(
      ct[0] * (0.16 + 0.14 * celestial.sunsetFactor),
      ct[1] * (0.14 + 0.1 * celestial.sunsetFactor),
      ct[2] * (0.15 + 0.08 * celestial.nightFactor),
      THREE.SRGBColorSpace,
    );
    mat.opacity = lerp(0.55, 0.88, celestial.dayFactor * 0.7 + celestial.sunsetFactor * 0.3);
  }

  return { mesh: instanced, update, dispose: () => { geo.dispose(); mat.dispose(); } };
}

export function createSky() {
  const group = new THREE.Group();
  group.name = 'SkySystem';

  const domeGeo = new THREE.SphereGeometry(500, 48, 32);
  const uniforms = {
    uZenithColor: { value: new THREE.Color(0.12, 0.36, 0.72) },
    uHorizonColor: { value: new THREE.Color(0.95, 0.65, 0.45) },
    uSunGlowColor: { value: new THREE.Color(1.0, 0.8, 0.48) },
    uSunDir: { value: new THREE.Vector3(0.5, 0.3, 0.5) },
    uMoonDir: { value: new THREE.Vector3(-0.5, 0.3, -0.5) },
    uSunsetFactor: { value: 0.5 },
    uDayFactor: { value: 0.5 },
    uNightFactor: { value: 0.0 },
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
  group.add(dome);

  const stars = createStarfield();
  group.add(stars.points);

  const clouds = createClouds();
  group.add(clouds.mesh);

  function update(elapsedTime, dt, celestial) {
    const p = celestial.palette;
    uniforms.uZenithColor.value.setRGB(p.skyZenith[0], p.skyZenith[1], p.skyZenith[2], THREE.SRGBColorSpace);
    uniforms.uHorizonColor.value.setRGB(p.skyHorizon[0], p.skyHorizon[1], p.skyHorizon[2], THREE.SRGBColorSpace);
    uniforms.uSunGlowColor.value.setRGB(p.sunGlow[0], p.sunGlow[1], p.sunGlow[2], THREE.SRGBColorSpace);
    uniforms.uSunDir.value.set(celestial.sunDir[0], celestial.sunDir[1], celestial.sunDir[2]);
    uniforms.uMoonDir.value.set(celestial.moonDir[0], celestial.moonDir[1], celestial.moonDir[2]);
    uniforms.uSunsetFactor.value = celestial.sunsetFactor;
    uniforms.uDayFactor.value = celestial.dayFactor;
    uniforms.uNightFactor.value = celestial.nightFactor;

    stars.uniforms.uTime.value = elapsedTime;
    stars.uniforms.uOpacity.value = celestial.starOpacity;
    stars.points.rotation.y = elapsedTime * 0.003;

    clouds.update(dt, celestial);
  }

  return {
    group,
    update,
    dispose: () => {
      domeGeo.dispose();
      domeMat.dispose();
      stars.dispose();
      clouds.dispose();
    },
  };
}
