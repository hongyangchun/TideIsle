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
  uniform vec3 uMidColor;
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

    // 3-stop atmospheric sky gradient:
    // Horizon (warm gold/apricot) -> Mid Band (peach/rose/lavender) -> Zenith (deep cobalt/indigo)
    float lowerBand = smoothstep(0.0, 0.25, up);
    float upperBand = smoothstep(0.18, 0.78, up);
    vec3 sky = mix(uHorizonColor, uMidColor, lowerBand);
    sky = mix(sky, uZenithColor, upperBand);

    // Seamless below-horizon blend matching horizon color
    if (dir.y < 0.0) {
      sky = mix(uHorizonColor, uMidColor * 0.7, clamp(-dir.y * 4.5, 0.0, 1.0));
    }

    // Solar atmospheric scatter halo + luminous solar disc (pow bases protected >= 1e-4)
    float sunCos = max(dot(dir, normalize(uSunDir)), 1e-4);
    float sunHaloWide = pow(sunCos, 7.0) * (0.16 + 0.32 * uSunsetFactor);
    float sunHaloTight = pow(sunCos, 54.0) * 0.55;
    float sunDisc = smoothstep(0.9985, 0.99945, sunCos) * 2.4;
    float sunVisibility = smoothstep(-0.08, 0.04, uSunDir.y);

    sky += uSunGlowColor * (sunHaloWide + sunHaloTight) * sunVisibility;
    sky += vec3(1.0, 0.97, 0.88) * sunDisc * sunVisibility;

    // Gentle directional horizon warmth concentrated near the sun azimuth
    float sunAzimuthGlow = pow(sunCos, 3.2) * pow(max(1.0 - up, 1e-4), 5.5) * uSunsetFactor * 0.38;
    sky += uSunGlowColor * sunAzimuthGlow;

    // Luminous full moon disc & dreamy silver-blue night halo
    float moonCos = max(dot(dir, normalize(uMoonDir)), 1e-4);
    float moonVis = smoothstep(-0.05, 0.08, uMoonDir.y) * (0.28 + 0.72 * uNightFactor);
    float moonHaloWide = pow(moonCos, 10.0) * 0.14;
    float moonHaloTight = pow(moonCos, 85.0) * 0.42;
    float moonDisc = smoothstep(0.9982, 0.99905, moonCos) * 1.85;
    sky += vec3(0.45, 0.65, 1.0) * (moonHaloWide + moonHaloTight) * moonVis;
    sky += vec3(0.95, 0.98, 1.0) * moonDisc * moonVis;

    // Subtle Milky Way diagonal glow at deep night
    float mwCoord = abs(dot(dir, normalize(vec3(0.42, 0.25, -0.87))));
    float milkyWay = exp(-mwCoord * mwCoord * 16.0) * smoothstep(0.04, 0.45, up) * uNightFactor;
    sky += vec3(0.015, 0.03, 0.07) * milkyWay;

    gl_FragColor = vec4(sky, 1.0);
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

const CLOUD_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vLocalY;

  // Compute inverse-transpose of a 3x3 matrix for accurate normals under non-uniform instance scaling
  mat3 inverseTranspose3(mat3 m) {
    float a00 = m[0][0], a01 = m[0][1], a02 = m[0][2];
    float a10 = m[1][0], a11 = m[1][1], a12 = m[1][2];
    float a20 = m[2][0], a21 = m[2][1], a22 = m[2][2];

    float b01 = a22 * a11 - a12 * a21;
    float b11 = -a22 * a10 + a12 * a20;
    float b21 = a21 * a10 - a11 * a20;

    float det = a00 * b01 + a01 * b11 + a02 * b21;
    float invDet = 1.0 / (abs(det) > 1e-6 ? det : 1.0);

    // Cofactor matrix (already transposed when written column-major)
    return mat3(
      b01 * invDet,
      b11 * invDet,
      b21 * invDet,
      (-a22 * a01 + a02 * a21) * invDet,
      (a22 * a00 - a02 * a20) * invDet,
      (-a21 * a00 + a01 * a20) * invDet,
      (a12 * a01 - a02 * a11) * invDet,
      (-a12 * a00 + a02 * a10) * invDet,
      (a11 * a00 - a01 * a10) * invDet
    );
  }

  void main() {
    vLocalY = position.y;
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    mat3 worldMat3 = mat3(modelMatrix) * mat3(instanceMatrix);
    vWorldNormal = normalize(inverseTranspose3(worldMat3) * normal);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const CLOUD_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uBottomColor;
  uniform vec3 uRimColor;
  uniform vec3 uSunDir;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uOpacity;
  uniform float uSunsetFactor;
  uniform float uWrapLimit;

  varying vec3 vWorldNormal;
  varying vec3 vWorldPos;
  varying float vLocalY;

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);

    // Soft wrap-lit cumulus shading: luminous sunlit domes + airy sky-tinted underside
    float sunWrap = clamp(dot(N, L) * 0.5 + 0.5, 0.0, 1.0);
    float verticalGrad = smoothstep(-0.55, 0.72, N.y * 0.65 + vLocalY * 0.45);
    vec3 col = mix(uBottomColor, uTopColor, clamp(verticalGrad * 0.72 + sunWrap * 0.35, 0.0, 1.0));

    // Silver-gold backlit scattering rim near the sun (safe pow bases)
    float forwardScatter = pow(max(dot(-V, L), 1e-4), 3.0);
    float rimEdge = pow(max(1.0 - abs(dot(N, V)), 1e-4), 2.2);
    col += uRimColor * (forwardScatter * 0.28 + rimEdge * 0.22 * (0.4 + 0.6 * uSunsetFactor));

    // Soft painterly silhouette alpha feathering + smooth boundary fade before wrap-around
    float edgeSoft = smoothstep(0.06, 0.62, abs(dot(N, V)));
    float maxCoord = max(abs(vWorldPos.x), abs(vWorldPos.z));
    float wrapFade = 1.0 - smoothstep(uWrapLimit - 70.0, uWrapLimit - 8.0, maxCoord);

    float camDist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-pow(max(camDist * uFogDensity * 0.75, 1e-4), 2.0));
    col = mix(col, uFogColor, clamp(fogFactor * 0.85, 0.0, 0.85));

    float alpha = edgeSoft * wrapFade * uOpacity * (1.0 - fogFactor * 0.35);
    if (alpha < 0.02) discard;
    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Creates painterly, softly backlit multi-turret cumulus cloud clusters with smooth wrap fade.
 */
function createClouds() {
  const rng = createRng(7731);
  const clusterCount = 15;
  const puffsPerCluster = 11;
  const totalPuffs = clusterCount * puffsPerCluster;
  const wrapLimit = 285;

  const geo = new THREE.SphereGeometry(1, 16, 12);
  const pAttr = geo.attributes.position;
  for (let i = 0; i < pAttr.count; i += 1) {
    const vx = pAttr.getX(i);
    const vy = pAttr.getY(i);
    const vz = pAttr.getZ(i);
    const bumpy =
      1.0 +
      0.08 * Math.sin(vx * 3.0 + vz * 2.1) +
      0.06 * Math.cos(vy * 3.4 - vx * 2.2);
    const flatBottomY = vy < 0 ? vy * 0.58 : vy * 0.94;
    pAttr.setXYZ(i, vx * bumpy, flatBottomY * bumpy, vz * bumpy);
  }
  geo.computeVertexNormals();

  const uniforms = {
    uTopColor: { value: new THREE.Color('#fff5e6') },
    uBottomColor: { value: new THREE.Color('#7c7696') },
    uRimColor: { value: new THREE.Color('#ffdba4') },
    uSunDir: { value: new THREE.Vector3(0.5, 0.3, 0.5) },
    uFogColor: { value: new THREE.Color('#c8a8a2') },
    uFogDensity: { value: 0.0016 },
    uOpacity: { value: 0.82 },
    uSunsetFactor: { value: 0.5 },
    uWrapLimit: { value: wrapLimit },
  };

  const mat = new THREE.ShaderMaterial({
    vertexShader: CLOUD_VERTEX_SHADER,
    fragmentShader: CLOUD_FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
  });

  const instanced = new THREE.InstancedMesh(geo, mat, totalPuffs);
  instanced.name = 'DriftingClouds';
  instanced.renderOrder = 1;
  instanced.frustumCulled = false;

  const clusters = [];
  for (let c = 0; c < clusterCount; c += 1) {
    const angle = (c / clusterCount) * Math.PI * 2 + rng() * 0.35;
    const dist = lerp(95, 240, rng());
    const baseY = lerp(54, 82, rng());
    const speed = lerp(0.9, 2.0, rng());
    const puffs = [];

    for (let p = 0; p < puffsPerCluster; p += 1) {
      const isCrown = p >= 7;
      const spreadX = isCrown
        ? (rng() - 0.5) * 14
        : (p - 3) * lerp(3.4, 4.8, rng()) + (rng() - 0.5) * 2.4;
      const spreadZ = (rng() - 0.5) * (isCrown ? 7.5 : 10.5);
      const spreadY = isCrown ? lerp(2.2, 4.8, rng()) : lerp(-0.4, 1.4, rng());
      const radius = isCrown ? lerp(4.2, 6.8, rng()) : lerp(4.8, 8.2, rng());
      puffs.push({
        ox: spreadX,
        oy: spreadY,
        oz: spreadZ,
        sx: radius * lerp(0.95, 1.35, rng()),
        sy: radius * lerp(0.55, 0.82, rng()),
        sz: radius * lerp(0.88, 1.25, rng()),
        rotY: rng() * Math.PI * 2,
      });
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

    for (let c = 0; c < clusters.length; c += 1) {
      const cl = clusters[c];
      cl.x += cl.speed * dt;
      cl.z += cl.speed * 0.2 * dt;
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

    const pal = celestial.palette;
    uniforms.uTopColor.value.setRGB(pal.cloudTop[0], pal.cloudTop[1], pal.cloudTop[2], THREE.SRGBColorSpace);
    uniforms.uBottomColor.value.setRGB(pal.cloudBottom[0], pal.cloudBottom[1], pal.cloudBottom[2], THREE.SRGBColorSpace);
    uniforms.uRimColor.value.setRGB(pal.sunGlow[0], pal.sunGlow[1], pal.sunGlow[2], THREE.SRGBColorSpace);
    uniforms.uFogColor.value.setRGB(pal.fog[0], pal.fog[1], pal.fog[2], THREE.SRGBColorSpace);
    uniforms.uFogDensity.value = celestial.fogDensity;
    uniforms.uSunsetFactor.value = celestial.sunsetFactor;
    uniforms.uOpacity.value = lerp(0.42, 0.86, celestial.dayFactor * 0.72 + celestial.sunsetFactor * 0.28);

    const lightDir = celestial.useMoonShadow ? celestial.moonDir : celestial.sunDir;
    uniforms.uSunDir.value.set(lightDir[0], lightDir[1], lightDir[2]);
  }

  return { mesh: instanced, update, dispose: () => { instanced.dispose(); geo.dispose(); mat.dispose(); } };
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

  const clouds = createClouds();
  group.add(clouds.mesh);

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

    stars.uniforms.uTime.value = elapsedTime;
    stars.uniforms.uOpacity.value = celestial.starOpacity;
    stars.points.rotation.y = elapsedTime * 0.0025;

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
