import * as THREE from 'three';
import {
  LANDMARKS,
  clamp,
  createRng,
  fbm2D,
  getBiome,
  getCreekProximity,
  getFootpathMask,
  getIslandHeight,
  getSeaArchInfo,
  getTidePoolInfo,
  getWaveHeight,
  lerp,
} from '../data/islandMath.js';
import { createStratifiedRockGeometry } from './createLandforms.js';

/**
 * Generates a procedural red-and-white maritime striped plaster CanvasTexture for the lighthouse.
 */
function createLighthouseTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  // Warm cream masonry base
  ctx.fillStyle = '#f2ede3';
  ctx.fillRect(0, 0, 256, 512);

  // Classic coastal lighthouse vermilion-red bands
  ctx.fillStyle = '#b9382c';
  ctx.fillRect(0, 86, 256, 108);
  ctx.fillRect(0, 294, 256, 114);

  // Stone base plinth tint
  ctx.fillStyle = '#6c6862';
  ctx.fillRect(0, 456, 256, 56);

  // Subtle horizontal masonry seams & weathered speckle
  ctx.fillStyle = 'rgba(35, 28, 22, 0.08)';
  for (let y = 0; y < 512; y += 16) {
    ctx.fillRect(0, y, 256, 1);
  }
  const rng = createRng(404);
  for (let i = 0; i < 900; i += 1) {
    const x = rng() * 256;
    const y = rng() * 512;
    const a = rng() * 0.09;
    ctx.fillStyle = rng() > 0.5 ? `rgba(255,250,240,${a})` : `rgba(40,30,25,${a})`;
    ctx.fillRect(x, y, 2 + rng() * 3, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

/**
 * Builds a volumetric lighthouse light-beam cone with smooth axial and edge falloff.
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
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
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
      void main() {
        // vUv.y = 1 near lantern tip, 0 at far open cone end
        float axial = pow(max(clamp(vUv.y, 0.0, 1.0), 1e-4), 1.45) * smoothstep(0.0, 0.16, vUv.y);
        float edge = pow(max(abs(dot(normalize(vNormal), normalize(vViewDir))), 1e-4), 1.35);
        float alpha = axial * edge * uIntensity * 0.34;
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
 * Hero Landmark 1: Cliffside Lighthouse + Attached Keeper's Cottage.
 */
function createLighthouseAndCottage(textures, disposables) {
  const group = new THREE.Group();
  group.name = 'LighthouseComplex';

  const lhPos = LANDMARKS.lighthouse;
  const lhY = getIslandHeight(lhPos.x, lhPos.z);

  const towerGroup = new THREE.Group();
  towerGroup.position.set(lhPos.x, lhY - 0.5, lhPos.z);
  group.add(towerGroup);

  const stoneMat = new THREE.MeshStandardMaterial({
    color: '#7e786e',
    map: textures?.rock?.map || null,
    normalMap: textures?.rock?.normalMap || null,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: textures?.rock?.roughnessMap || null,
    roughness: 0.9,
  });
  const darkIronMat = new THREE.MeshStandardMaterial({ color: '#242b33', roughness: 0.42, metalness: 0.72 });
  const copperMat = new THREE.MeshStandardMaterial({ color: '#3b625c', roughness: 0.38, metalness: 0.58 });
  const towerTex = createLighthouseTexture();
  const towerMat = new THREE.MeshStandardMaterial({
    map: towerTex,
    normalMap: textures?.plaster?.normalMap || null,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughnessMap: textures?.plaster?.roughnessMap || null,
    roughness: 0.78,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: '#d8ecf4',
    roughness: 0.12,
    metalness: 0.2,
    transparent: true,
    opacity: 0.42,
  });
  const lensMat = new THREE.MeshStandardMaterial({
    color: '#fff4d4',
    emissive: new THREE.Color('#ffca66'),
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });
  const windowGlowMat = new THREE.MeshStandardMaterial({
    color: '#4a3d33',
    emissive: new THREE.Color('#ffaa44'),
    emissiveIntensity: 0.15,
    roughness: 0.3,
  });

  disposables.push(stoneMat, darkIronMat, copperMat, towerTex, towerMat, glassMat, lensMat, windowGlowMat);

  // Octagonal stone masonry pedestal
  const plinthGeo = new THREE.CylinderGeometry(2.65, 3.35, 2.2, 8);
  const plinth = new THREE.Mesh(plinthGeo, stoneMat);
  plinth.position.y = 1.1;
  plinth.castShadow = true;
  plinth.receiveShadow = true;
  towerGroup.add(plinth);
  disposables.push(plinthGeo);

  // Main tapered tower shaft
  const shaftGeo = new THREE.CylinderGeometry(1.55, 2.42, 11.4, 20);
  const shaft = new THREE.Mesh(shaftGeo, towerMat);
  shaft.position.y = 7.4;
  shaft.castShadow = true;
  shaft.receiveShadow = true;
  towerGroup.add(shaft);
  disposables.push(shaftGeo);

  // Small arched tower windows (recessed cleanly inside tapered shaft contour)
  const slotGeo = new THREE.BoxGeometry(0.4, 0.72, 0.28);
  disposables.push(slotGeo);
  const slotSpecs = [
    { y: 4.5, a: 0.6, r: 2.02 },
    { y: 7.4, a: 2.4, r: 1.79 },
    { y: 10.1, a: -0.9, r: 1.61 },
  ];
  for (const s of slotSpecs) {
    const win = new THREE.Mesh(slotGeo, windowGlowMat);
    win.position.set(Math.cos(s.a) * s.r, s.y, Math.sin(s.a) * s.r);
    win.rotation.y = -s.a + Math.PI * 0.5;
    towerGroup.add(win);
  }

  // Corbelled gallery deck
  const corbelGeo = new THREE.CylinderGeometry(2.25, 1.56, 0.65, 20);
  const deckGeo = new THREE.CylinderGeometry(2.38, 2.38, 0.28, 20);
  const corbel = new THREE.Mesh(corbelGeo, stoneMat);
  corbel.position.y = 13.25;
  corbel.castShadow = true;
  const deck = new THREE.Mesh(deckGeo, stoneMat);
  deck.position.y = 13.7;
  deck.castShadow = true;
  deck.receiveShadow = true;
  towerGroup.add(corbel, deck);
  disposables.push(corbelGeo, deckGeo);

  // Gallery iron railing posts & ring
  const railRingGeo = new THREE.TorusGeometry(2.24, 0.055, 8, 24);
  railRingGeo.rotateX(Math.PI / 2);
  const railRing = new THREE.Mesh(railRingGeo, darkIronMat);
  railRing.position.y = 14.55;
  towerGroup.add(railRing);
  disposables.push(railRingGeo);

  const postGeo = new THREE.CylinderGeometry(0.045, 0.045, 0.85, 6);
  disposables.push(postGeo);
  for (let i = 0; i < 12; i += 1) {
    const a = (i / 12) * Math.PI * 2;
    const post = new THREE.Mesh(postGeo, darkIronMat);
    post.position.set(Math.cos(a) * 2.24, 14.18, Math.sin(a) * 2.24);
    towerGroup.add(post);
  }

  // Lantern room glass cylinder + vertical mullions
  const lanternBaseGeo = new THREE.CylinderGeometry(1.42, 1.48, 0.72, 16);
  const lanternBase = new THREE.Mesh(lanternBaseGeo, darkIronMat);
  lanternBase.position.y = 14.18;
  towerGroup.add(lanternBase);

  const glassGeo = new THREE.CylinderGeometry(1.36, 1.36, 1.85, 16, 1, true);
  const glass = new THREE.Mesh(glassGeo, glassMat);
  glass.position.y = 15.42;
  towerGroup.add(glass);

  const mullionGeo = new THREE.CylinderGeometry(0.045, 0.045, 1.88, 6);
  for (let i = 0; i < 8; i += 1) {
    const a = (i / 8) * Math.PI * 2;
    const m = new THREE.Mesh(mullionGeo, darkIronMat);
    m.position.set(Math.cos(a) * 1.38, 15.42, Math.sin(a) * 1.38);
    towerGroup.add(m);
  }

  // Fresnel lens glowing core
  const lensGeo = new THREE.OctahedronGeometry(0.76, 2);
  const lens = new THREE.Mesh(lensGeo, lensMat);
  lens.position.y = 15.42;
  towerGroup.add(lens);

  // Copper dome cap & lightning finial
  const domeGeo = new THREE.SphereGeometry(1.44, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55);
  const dome = new THREE.Mesh(domeGeo, copperMat);
  dome.position.y = 16.3;
  dome.castShadow = true;
  towerGroup.add(dome);

  const finialGeo = new THREE.ConeGeometry(0.14, 1.25, 8);
  const finial = new THREE.Mesh(finialGeo, darkIronMat);
  finial.position.y = 18.0;
  towerGroup.add(finial);

  disposables.push(lanternBaseGeo, glassGeo, mullionGeo, lensGeo, domeGeo, finialGeo);

  // Rotating dual volumetric light beams
  const beamRig = new THREE.Group();
  beamRig.position.y = 15.42;
  towerGroup.add(beamRig);

  const beamMat = createBeamMaterial();
  const beamGeo = new THREE.ConeGeometry(5.6, 54, 24, 1, true);
  // Shift cone so apex starts at the lantern origin and projects outward along +Z
  beamGeo.translate(0, -27, 0);
  beamGeo.rotateX(-Math.PI / 2);
  disposables.push(beamGeo, beamMat);

  // Negative X rotation dips the -Z cone mouth gently downward toward the ocean surface
  const beam1 = new THREE.Mesh(beamGeo, beamMat);
  beam1.rotation.x = -0.08;
  beam1.renderOrder = 3;
  const beam2 = new THREE.Mesh(beamGeo, beamMat);
  beam2.rotation.y = Math.PI;
  beam2.rotation.x = -0.08;
  beam2.renderOrder = 3;
  beamRig.add(beam1, beam2);

  // Local warm point light illuminating the lantern deck & nearby roof at night
  const beaconLight = new THREE.PointLight('#ffd27d', 0, 38, 1.5);
  beaconLight.position.y = 15.6;
  towerGroup.add(beaconLight);

  // ---- Attached Keeper's Cottage ----
  const cotPos = LANDMARKS.cottage;
  const cotY = getIslandHeight(cotPos.x, cotPos.z);
  const cottage = new THREE.Group();
  cottage.position.set(cotPos.x, cotY - 0.35, cotPos.z);
  cottage.rotation.y = -0.35;
  group.add(cottage);

  const stuccoMat = new THREE.MeshStandardMaterial({
    color: '#efe6d5',
    normalMap: textures?.plaster?.normalMap || null,
    normalScale: new THREE.Vector2(0.4, 0.4),
    roughnessMap: textures?.plaster?.roughnessMap || null,
    roughness: 0.86,
  });
  const roofMat = new THREE.MeshStandardMaterial({
    color: '#a34631',
    normalMap: textures?.plaster?.normalMap || null,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughness: 0.78,
  });
  const woodMat = new THREE.MeshStandardMaterial({
    color: '#634128',
    map: textures?.wood?.map || null,
    normalMap: textures?.wood?.normalMap || null,
    roughnessMap: textures?.wood?.roughnessMap || null,
    roughness: 0.84,
  });
  disposables.push(stuccoMat, roofMat, woodMat);

  const cotBaseGeo = new THREE.BoxGeometry(5.6, 1.2, 4.2);
  const cotBase = new THREE.Mesh(cotBaseGeo, stoneMat);
  cotBase.position.y = 0.4;
  cotBase.receiveShadow = true;
  cotBase.castShadow = true;
  cottage.add(cotBase);

  const wallsGeo = new THREE.BoxGeometry(5.1, 2.6, 3.7);
  const walls = new THREE.Mesh(wallsGeo, stuccoMat);
  walls.position.y = 2.25;
  walls.castShadow = true;
  walls.receiveShadow = true;
  cottage.add(walls);

  // Crisp pitched roof built from two angled slabs for clean eaves
  const roofSlopeGeo = new THREE.BoxGeometry(5.65, 0.22, 2.65);
  const roofL = new THREE.Mesh(roofSlopeGeo, roofMat);
  roofL.position.set(0, 4.18, -1.04);
  roofL.rotation.x = -0.58;
  roofL.castShadow = true;
  const roofR = new THREE.Mesh(roofSlopeGeo, roofMat);
  roofR.position.set(0, 4.18, 1.04);
  roofR.rotation.x = 0.58;
  roofR.castShadow = true;

  // Gable end triangles
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-1.85, 0);
  gableShape.lineTo(1.85, 0);
  gableShape.lineTo(0, 1.38);
  gableShape.closePath();
  const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: 5.08, bevelEnabled: false });
  gableGeo.rotateY(Math.PI / 2);
  gableGeo.translate(-2.54, 3.52, 0);
  const gableMesh = new THREE.Mesh(gableGeo, stuccoMat);
  gableMesh.castShadow = true;

  // Stone chimney
  const chimGeo = new THREE.BoxGeometry(0.75, 2.2, 0.75);
  const chim = new THREE.Mesh(chimGeo, stoneMat);
  chim.position.set(1.4, 4.6, -0.8);
  chim.castShadow = true;

  // Wooden door & glowing windows
  const doorGeo = new THREE.BoxGeometry(0.95, 1.75, 0.16);
  const door = new THREE.Mesh(doorGeo, woodMat);
  door.position.set(-1.1, 1.85, 1.86);

  const winGeo = new THREE.BoxGeometry(0.85, 0.85, 0.14);
  const win1 = new THREE.Mesh(winGeo, windowGlowMat);
  win1.position.set(1.0, 2.35, 1.86);
  const win2 = new THREE.Mesh(winGeo, windowGlowMat);
  win2.position.set(-1.1, 2.35, -1.86);
  const win3 = new THREE.Mesh(winGeo, windowGlowMat);
  win3.position.set(1.1, 2.35, -1.86);
  const win4 = new THREE.Mesh(winGeo, windowGlowMat);
  win4.position.set(2.56, 2.35, 0);
  win4.rotation.y = Math.PI / 2;

  cottage.add(roofL, roofR, gableMesh, chim, door, win1, win2, win3, win4);
  disposables.push(cotBaseGeo, wallsGeo, roofSlopeGeo, gableGeo, chimGeo, doorGeo, winGeo);

  const cottageLight = new THREE.PointLight('#ffaa55', 0, 16, 1.8);
  cottageLight.position.set(0.8, 2.5, 2.8);
  cottage.add(cottageLight);

  function update(elapsedTime, celestial) {
    const nightAmt = celestial.nightLightsIntensity;
    beamRig.rotation.y = elapsedTime * 0.58;
    // Soften volumetric beam at golden hour, bloom fully into twilight & night
    beamMat.uniforms.uIntensity.value = nightAmt * nightAmt * 1.15;
    lensMat.emissiveIntensity = lerp(0.55, 5.2, nightAmt);
    windowGlowMat.emissiveIntensity = lerp(0.05, 2.9, nightAmt);
    beaconLight.intensity = nightAmt * 22;
    cottageLight.intensity = nightAmt * 6.5;
  }

  return { group, update };
}

/**
 * Hero Landmark 2: Wooden Bay Jetty with Lantern Post & Gently Bobbing Rowboat.
 */
function createJettyAndBoat(textures, disposables) {
  const group = new THREE.Group();
  group.name = 'JettyAndBoat';

  const start = LANDMARKS.jettyStart;
  const end = LANDMARKS.jettyEnd;
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const length = Math.hypot(dx, dz);
  const yaw = Math.atan2(dx, dz);
  const deckY = 1.25;

  const jetty = new THREE.Group();
  jetty.position.set(start.x, 0, start.z);
  jetty.rotation.y = yaw;
  group.add(jetty);

  const plankMat = new THREE.MeshStandardMaterial({
    color: '#886646',
    map: textures?.wood?.map || null,
    normalMap: textures?.wood?.normalMap || null,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: textures?.wood?.roughnessMap || null,
    roughness: 0.84,
  });
  const darkWoodMat = new THREE.MeshStandardMaterial({
    color: '#523c2a',
    map: textures?.wood?.map || null,
    normalMap: textures?.wood?.normalMap || null,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughness: 0.88,
  });
  const ropeMat = new THREE.MeshStandardMaterial({ color: '#c4ab7e', roughness: 0.95 });
  const ironMat = new THREE.MeshStandardMaterial({ color: '#26292e', roughness: 0.5, metalness: 0.65 });
  const lanternGlowMat = new THREE.MeshStandardMaterial({
    color: '#ffe8b5',
    emissive: new THREE.Color('#ffaa3b'),
    emissiveIntensity: 0.6,
    roughness: 0.2,
  });
  disposables.push(plankMat, darkWoodMat, ropeMat, ironMat, lanternGlowMat);

  // Two longitudinal stringer beams
  const beamGeo = new THREE.BoxGeometry(0.18, 0.22, length);
  const beamL = new THREE.Mesh(beamGeo, darkWoodMat);
  beamL.position.set(-0.95, deckY - 0.14, length * 0.5);
  const beamR = new THREE.Mesh(beamGeo, darkWoodMat);
  beamR.position.set(0.95, deckY - 0.14, length * 0.5);
  jetty.add(beamL, beamR);
  disposables.push(beamGeo);

  // Timber pilings planted into seabed
  const rng = createRng(512);
  const pilingGeo = new THREE.CylinderGeometry(0.15, 0.19, 8.2, 8);
  disposables.push(pilingGeo);
  const pilingPairs = 6;
  for (let i = 0; i < pilingPairs; i += 1) {
    const zLocal = (i / (pilingPairs - 1)) * (length - 0.6) + 0.3;
    for (const side of [-1.12, 1.12]) {
      const piling = new THREE.Mesh(pilingGeo, darkWoodMat);
      piling.position.set(side, deckY - 3.6 + (rng() - 0.5) * 0.15, zLocal);
      piling.castShadow = true;
      piling.receiveShadow = true;
      jetty.add(piling);
    }
  }

  // Individual weathered deck planks with slight organic imperfections
  const plankGeo = new THREE.BoxGeometry(2.5, 0.1, 0.4);
  disposables.push(plankGeo);
  const plankCount = Math.floor(length / 0.48);
  for (let i = 0; i < plankCount; i += 1) {
    const p = new THREE.Mesh(plankGeo, plankMat);
    p.position.set((rng() - 0.5) * 0.05, deckY + (rng() - 0.5) * 0.025, i * 0.48 + 0.25);
    p.rotation.y = (rng() - 0.5) * 0.025;
    p.castShadow = true;
    p.receiveShadow = true;
    jetty.add(p);
  }

  // Mooring bollards with coiled ropes near pier end
  const bollardGeo = new THREE.CylinderGeometry(0.12, 0.14, 0.55, 8);
  const ropeCoilGeo = new THREE.TorusGeometry(0.19, 0.045, 6, 14);
  ropeCoilGeo.rotateX(Math.PI / 2);
  disposables.push(bollardGeo, ropeCoilGeo);

  for (const [bx, bz] of [[-1.0, length - 1.2], [1.0, length - 4.4]]) {
    const b = new THREE.Mesh(bollardGeo, darkWoodMat);
    b.position.set(bx, deckY + 0.24, bz);
    b.castShadow = true;
    const rc = new THREE.Mesh(ropeCoilGeo, ropeMat);
    rc.position.set(bx, deckY + 0.12, bz);
    jetty.add(b, rc);
  }

  // Pier head harbor lantern post
  const postGeo = new THREE.CylinderGeometry(0.08, 0.11, 2.8, 8);
  const armGeo = new THREE.BoxGeometry(0.08, 0.08, 0.72);
  const lampCageGeo = new THREE.CylinderGeometry(0.16, 0.13, 0.34, 6);
  const lampCapGeo = new THREE.ConeGeometry(0.24, 0.18, 6);
  disposables.push(postGeo, armGeo, lampCageGeo, lampCapGeo);

  const post = new THREE.Mesh(postGeo, darkWoodMat);
  post.position.set(1.06, deckY + 1.35, length - 0.45);
  post.castShadow = true;
  const arm = new THREE.Mesh(armGeo, ironMat);
  arm.position.set(1.06, deckY + 2.68, length - 0.15);
  const lampCore = new THREE.Mesh(lampCageGeo, lanternGlowMat);
  lampCore.position.set(1.06, deckY + 2.42, length + 0.12);
  const lampCap = new THREE.Mesh(lampCapGeo, ironMat);
  lampCap.position.set(1.06, deckY + 2.66, length + 0.12);
  jetty.add(post, arm, lampCore, lampCap);

  const pierLight = new THREE.PointLight('#ffb14f', 0, 22, 1.7);
  pierLight.position.set(1.06, deckY + 2.35, length + 0.12);
  jetty.add(pierLight);

  // ---- Handcrafted Wooden Rowboat ----
  const boat = new THREE.Group();
  boat.name = 'WoodenRowboat';
  const boatPos = LANDMARKS.boat;
  boat.position.set(boatPos.x, 0.05, boatPos.z);
  group.add(boat);

  const hullMat = new THREE.MeshStandardMaterial({
    color: '#8e4c32',
    roughness: 0.78,
    side: THREE.DoubleSide,
  });
  const floorboardMat = new THREE.MeshStandardMaterial({ color: '#5b3d26', roughness: 0.9 });
  const trimMat = new THREE.MeshStandardMaterial({ color: '#e5d8c3', roughness: 0.72 });
  disposables.push(hullMat, floorboardMat, trimMat);

  // Sculpted tapered open boat hull (DoubleSide so interior shell is solid from overhead views)
  const hullGeo = new THREE.SphereGeometry(1.15, 18, 12, 0, Math.PI * 2, Math.PI * 0.48, Math.PI * 0.52);
  hullGeo.scale(1.0, 0.68, 2.25);
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.position.y = 0.35;
  hull.castShadow = true;
  hull.receiveShadow = true;
  boat.add(hull);

  // Solid wooden inner floorboard deck inside the hull
  const deckFloorGeo = new THREE.CircleGeometry(0.95, 18);
  deckFloorGeo.rotateX(-Math.PI / 2);
  deckFloorGeo.scale(0.95, 1, 2.02);
  const deckFloor = new THREE.Mesh(deckFloorGeo, floorboardMat);
  deckFloor.position.y = 0.02;
  deckFloor.receiveShadow = true;
  boat.add(deckFloor);
  disposables.push(deckFloorGeo);

  // Gunwale rim
  const rimGeo = new THREE.TorusGeometry(1.14, 0.075, 8, 26);
  rimGeo.rotateX(Math.PI / 2);
  rimGeo.scale(1.0, 1.0, 2.22);
  const rim = new THREE.Mesh(rimGeo, trimMat);
  rim.position.y = 0.42;
  boat.add(rim);

  // Wooden bench thwarts & tucked oars
  const benchGeo = new THREE.BoxGeometry(1.85, 0.09, 0.38);
  const bench1 = new THREE.Mesh(benchGeo, plankMat);
  bench1.position.set(0, 0.32, 0.42);
  const bench2 = new THREE.Mesh(benchGeo, plankMat);
  bench2.position.set(0, 0.32, -0.62);
  bench2.scale.x = 0.85;

  const oarShaftGeo = new THREE.CylinderGeometry(0.032, 0.032, 2.6, 6);
  oarShaftGeo.rotateX(Math.PI / 2);
  const oarBladeGeo = new THREE.BoxGeometry(0.18, 0.03, 0.55);
  for (const side of [-0.55, 0.55]) {
    const oarGroup = new THREE.Group();
    const s = new THREE.Mesh(oarShaftGeo, trimMat);
    const bl = new THREE.Mesh(oarBladeGeo, plankMat);
    bl.position.z = 1.25;
    oarGroup.add(s, bl);
    oarGroup.position.set(side, 0.43, -0.05);
    oarGroup.rotation.y = side * 0.14;
    boat.add(oarGroup);
  }
  boat.add(bench1, bench2);
  disposables.push(hullGeo, rimGeo, benchGeo, oarShaftGeo, oarBladeGeo);

  const boatTerrainH = getIslandHeight(boatPos.x, boatPos.z);

  function update(elapsedTime, celestial) {
    const nightAmt = celestial.nightLightsIntensity;
    lanternGlowMat.emissiveIntensity = lerp(0.5, 4.4, nightAmt);
    pierLight.intensity = nightAmt * 11.5;

    // Realistic buoyant bobbing & gentle pitch/roll matching ocean waves
    const hCenter = getWaveHeight(boatPos.x, boatPos.z, elapsedTime, boatTerrainH);
    const hFore = getWaveHeight(boatPos.x, boatPos.z + 1.5, elapsedTime, boatTerrainH);
    const hSide = getWaveHeight(boatPos.x + 1.1, boatPos.z, elapsedTime, boatTerrainH);

    boat.position.y = hCenter + 0.04;
    boat.rotation.x = (hCenter - hFore) * 0.28;
    boat.rotation.z = (hSide - hCenter) * 0.25;
    boat.rotation.y = 0.62 + Math.sin(elapsedTime * 0.35) * 0.07;
  }

  return { group, update };
}

/**
 * Hero Atmospheric Element: Beach Campfire with Animated Shader Flames, Sparks & Driftwood Seats.
 */
function createCampfire(disposables) {
  const pos = LANDMARKS.campfire;
  const groundY = getIslandHeight(pos.x, pos.z);

  const group = new THREE.Group();
  group.name = 'BeachCampfire';
  group.position.set(pos.x, groundY - 0.05, pos.z);

  const stoneMat = new THREE.MeshStandardMaterial({ color: '#5c5852', roughness: 0.92 });
  const charWoodMat = new THREE.MeshStandardMaterial({ color: '#382418', roughness: 0.94 });
  const driftwoodMat = new THREE.MeshStandardMaterial({ color: '#8f7963', roughness: 0.9 });
  const emberMat = new THREE.MeshStandardMaterial({
    color: '#3a1408',
    emissive: new THREE.Color('#ff5412'),
    emissiveIntensity: 1.5,
    roughness: 0.85,
  });
  disposables.push(stoneMat, charWoodMat, driftwoodMat, emberMat);

  // Ring of coastal stones
  const stoneGeo = new THREE.DodecahedronGeometry(0.24, 0);
  disposables.push(stoneGeo);
  for (let i = 0; i < 11; i += 1) {
    const a = (i / 11) * Math.PI * 2;
    const s = new THREE.Mesh(stoneGeo, stoneMat);
    s.position.set(Math.cos(a) * 0.88, 0.12, Math.sin(a) * 0.88);
    s.scale.set(1.1 + (i % 3) * 0.15, 0.68, 0.95);
    s.rotation.set(i * 0.5, a, i * 0.3);
    s.castShadow = true;
    s.receiveShadow = true;
    group.add(s);
  }

  // Glowing ember mound + crossed logs
  const emberGeo = new THREE.CylinderGeometry(0.62, 0.72, 0.16, 10);
  const emberBed = new THREE.Mesh(emberGeo, emberMat);
  emberBed.position.y = 0.08;
  group.add(emberBed);

  const logGeo = new THREE.CylinderGeometry(0.11, 0.13, 1.35, 7);
  for (let i = 0; i < 5; i += 1) {
    const a = (i / 5) * Math.PI * 2 + 0.2;
    const log = new THREE.Mesh(logGeo, charWoodMat);
    log.position.set(Math.cos(a) * 0.28, 0.28, Math.sin(a) * 0.28);
    log.rotation.set(Math.PI * 0.38, a, 0);
    log.castShadow = true;
    group.add(log);
  }

  // Two rustic driftwood log benches grounded accurately to local sand elevation
  const benchGeo = new THREE.CylinderGeometry(0.24, 0.29, 2.4, 9);
  benchGeo.rotateZ(Math.PI / 2);
  const b1WorldY = getIslandHeight(pos.x - 2.1, pos.z + 1.3);
  const bench1 = new THREE.Mesh(benchGeo, driftwoodMat);
  bench1.position.set(-2.1, b1WorldY - groundY + 0.14, 1.3);
  bench1.rotation.y = 0.55;
  bench1.castShadow = true;
  bench1.receiveShadow = true;

  const b2WorldY = getIslandHeight(pos.x + 2.0, pos.z + 1.4);
  const bench2 = new THREE.Mesh(benchGeo, driftwoodMat);
  bench2.position.set(2.0, b2WorldY - groundY + 0.06, 1.4);
  bench2.rotation.y = -0.62;
  bench2.rotation.z = -0.09;
  bench2.castShadow = true;
  bench2.receiveShadow = true;
  group.add(bench1, bench2);

  disposables.push(emberGeo, logGeo, benchGeo);

  // Animated GLSL volumetric flame tongues
  const flameUniforms = {
    uTime: { value: 0 },
    uPower: { value: 1.0 },
  };
  const flameMat = new THREE.ShaderMaterial({
    uniforms: flameUniforms,
    vertexShader: /* glsl */ `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 p = position;
        float h = clamp(uv.y, 0.0, 1.0);
        p.x += sin(uTime * 6.5 + h * 4.8) * 0.14 * h;
        p.z += cos(uTime * 5.3 + h * 4.1) * 0.12 * h;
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

  const flameOuterGeo = new THREE.ConeGeometry(0.55, 1.65, 12, 8, true);
  const flameOuter = new THREE.Mesh(flameOuterGeo, flameMat);
  flameOuter.position.y = 0.92;
  flameOuter.renderOrder = 3;

  const flameInnerGeo = new THREE.ConeGeometry(0.32, 1.15, 10, 6, true);
  const flameInner = new THREE.Mesh(flameInnerGeo, flameMat);
  flameInner.position.y = 0.72;
  flameInner.rotation.y = 1.1;
  flameInner.renderOrder = 3;
  group.add(flameOuter, flameInner);
  disposables.push(flameMat, flameOuterGeo, flameInnerGeo);

  // Soft circular glowing sprite texture for campfire sparks (prevents square pixel points)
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

  // Rising glowing campfire sparks with independent phase & drift seeds
  const sparkCount = 26;
  const sparkPos = new Float32Array(sparkCount * 3);
  const sparkPhase = new Float32Array(sparkCount);
  const sparkAngle = new Float32Array(sparkCount);
  const sparkRadius = new Float32Array(sparkCount);
  const rng = createRng(8812);
  for (let i = 0; i < sparkCount; i += 1) {
    sparkPhase[i] = rng();
    sparkAngle[i] = rng() * Math.PI * 2;
    sparkRadius[i] = lerp(0.18, 0.68, rng());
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
  group.add(sparks);
  disposables.push(sparkGeo, sparkMat, sparkTex);

  const fireLight = new THREE.PointLight('#ff8630', 4, 36, 1.4);
  fireLight.position.set(0, 1.65, 0);
  const sandBounceLight = new THREE.PointLight('#ffaa55', 1.5, 16, 1.6);
  sandBounceLight.position.set(0, 0.85, 1.2);
  group.add(fireLight, sandBounceLight);

  function update(elapsedTime, celestial) {
    const power = lerp(0.45, 1.32, celestial.nightLightsIntensity);
    flameUniforms.uTime.value = elapsedTime;
    flameUniforms.uPower.value = power;

    const flicker = 0.88 + 0.12 * Math.sin(elapsedTime * 11.3) * Math.cos(elapsedTime * 7.1);
    emberMat.emissiveIntensity = lerp(0.85, 3.6, celestial.nightLightsIntensity) * flicker;
    fireLight.intensity = lerp(2.2, 26.0, celestial.nightLightsIntensity) * flicker;
    sandBounceLight.intensity = lerp(0.6, 8.5, celestial.nightLightsIntensity) * flicker;

    const attr = sparkGeo.attributes.position;
    for (let i = 0; i < sparkCount; i += 1) {
      const cycle = (elapsedTime * (0.36 + (i % 5) * 0.05) + sparkPhase[i]) % 1.0;
      const angle = sparkAngle[i] + Math.sin(elapsedTime * 1.8 + sparkPhase[i] * 6.28) * 0.7;
      const radius = 0.1 + cycle * sparkRadius[i];
      attr.setXYZ(
        i,
        Math.cos(angle) * radius,
        0.35 + cycle * 3.0,
        Math.sin(angle) * radius,
      );
    }
    attr.needsUpdate = true;
    sparkMat.opacity = lerp(0.35, 0.95, celestial.nightLightsIntensity);
  }

  return { group, update };
}

/**
 * Creates a reusable arched pinnate palm frond geometry with notched leaflet silhouette.
 */
function createPalmFrondGeometry() {
  const segments = 10;
  const length = 3.45;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segments; i += 1) {
    const t = i / segments;
    const z = t * length;
    // Graceful upward arch then drooping tip
    const y = Math.sin(t * Math.PI * 0.78) * 0.65 - t * t * 0.78;
    // Tapered feather profile with gentle leaflet notches
    const env = Math.sin(Math.pow(t, 0.65) * Math.PI);
    const notch = i > 0 && i < segments ? (i % 2 === 0 ? 1.0 : 0.76) : 1.0;
    const halfW = 0.64 * env * notch;

    // 3 vertices across: left tip, central raised rib, right tip
    positions.push(-halfW, y - halfW * 0.32, z);
    positions.push(0, y + 0.05, z);
    positions.push(halfW, y - halfW * 0.32, z);

    uvs.push(0, t, 0.5, t, 1, t);

    if (i < segments) {
      const row = i * 3;
      const next = (i + 1) * 3;
      // Left leaflet strip
      indices.push(row, next, row + 1);
      indices.push(row + 1, next, next + 1);
      // Right leaflet strip
      indices.push(row + 1, next + 1, row + 2);
      indices.push(row + 2, next + 1, next + 2);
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
 * Builds a single curved segmented coconut palm trunk along a gentle organic arc.
 */
function createCurvedTrunkGeometry(height, bendX, bendZ) {
  const segs = 9;
  const radial = 7;
  const positions = [];
  const indices = [];

  for (let i = 0; i <= segs; i += 1) {
    const t = i / segs;
    const cx = bendX * t * t;
    const cy = height * t;
    const cz = bendZ * t * t;
    // Ringed bark bulge & natural taper from flared base to slender crown
    const ringBulge = 1.0 + Math.sin(t * Math.PI * 16) * 0.06;
    const radius = lerp(0.34, 0.13, Math.pow(t, 0.72)) * ringBulge;

    for (let j = 0; j <= radial; j += 1) {
      const a = (j / radial) * Math.PI * 2;
      positions.push(cx + Math.cos(a) * radius, cy, cz + Math.sin(a) * radius);
    }
  }

  const stride = radial + 1;
  for (let i = 0; i < segs; i += 1) {
    for (let j = 0; j < radial; j += 1) {
      const a = i * stride + j;
      const b = a + stride;
      indices.push(a, b, a + 1);
      indices.push(a + 1, b, b + 1);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function isNearLandmark(x, z) {
  const arch = getSeaArchInfo();
  const clearZones = [
    { ...LANDMARKS.lighthouse, r: 7.4 },
    { ...LANDMARKS.cottage, r: 6.2 },
    { ...LANDMARKS.campfire, r: 5.0 },
    { ...LANDMARKS.jettyStart, r: 4.8 },
    { ...LANDMARKS.waterfallTop, r: 5.2 },
    { ...LANDMARKS.plungePool, r: 5.4 },
    { ...LANDMARKS.streamMouth, r: 4.2 },
    { ...LANDMARKS.sandSpit, r: 5.5 },
    { ...arch.center, r: 9.0 },
    { ...LANDMARKS.tidePool, r: 4.4 },
    { ...LANDMARKS.tidePoolUpper, r: 3.6 },
    // Keep camera 2 beach foreground & camera 6 campfire sightline clear of obstructing trunks/boulders
    { x: 16.5, z: 24.0, r: 6.2 },
    { x: 8.5, z: 22.0, r: 4.6 },
  ];
  for (const zc of clearZones) {
    if (Math.hypot(x - zc.x, z - zc.z) < zc.r) return true;
  }
  // Keep waterfall sightline corridor unobstructed from bay & jetty cameras
  if (x > -6.2 && x < 2.2 && z > -3.0 && z < 11.5) return true;
  const creek = getCreekProximity(x, z);
  if (creek.dist < creek.width + 1.85) return true;
  if (getFootpathMask(x, z) > 0.32) return true;
  if (getTidePoolInfo(x, z).inPool) return true;
  return false;
}

/**
 * Handcrafted swaying coconut palm grove across beach coves and midland terraces.
 */
function createPalmTrees(disposables) {
  const group = new THREE.Group();
  group.name = 'PalmGrove';

  const trunkMat = new THREE.MeshStandardMaterial({ color: '#785a40', roughness: 0.92 });
  const frondMat = new THREE.MeshStandardMaterial({
    color: '#2f6d2f',
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const frondSunMat = new THREE.MeshStandardMaterial({
    color: '#478234',
    roughness: 0.7,
    side: THREE.DoubleSide,
  });
  const coconutMat = new THREE.MeshStandardMaterial({ color: '#4f331c', roughness: 0.84 });

  const frondGeo = createPalmFrondGeometry();
  const coconutGeo = new THREE.SphereGeometry(0.18, 7, 6);
  disposables.push(trunkMat, frondMat, frondSunMat, coconutMat, frondGeo, coconutGeo);

  const rng = createRng(20261);
  const crowns = [];
  const placed = [];

  // Hand-picked scenic hero palms framing the crescent cove, creek banks, beach & hillside
  const heroCoords = [
    [-17.2, 14.8],
    [-13.5, 13.6],
    [-9.2, 12.2],
    [1.8, 12.6],
    [6.8, 16.2],
    [10.8, 16.8],
    [13.4, 13.8],
    [-20.8, 9.4],
    [-14.5, 7.6],
    [6.2, 8.8],
    [11.2, 6.2],
  ];

  const candidates = [...heroCoords];
  // Add procedurally scattered palms across beach & midland terraces
  for (let i = 0; i < 240 && candidates.length < 72; i += 1) {
    const x = lerp(-32, 24, rng());
    const z = lerp(-24, 24, rng());
    candidates.push([x, z]);
  }

  for (const [x, z] of candidates) {
    if (placed.length >= 34) break;
    if (isNearLandmark(x, z)) continue;

    const biome = getBiome(x, z);
    if (biome.height < 1.2 || biome.height > 12.5 || biome.slope > 0.27) continue;

    let tooClose = false;
    for (const p of placed) {
      if (Math.hypot(x - p[0], z - p[1]) < 3.4) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;
    placed.push([x, z]);

    const height = lerp(5.4, 9.6, rng());
    // Lean slightly outward toward the sea for authentic tropical wind-bent silhouette
    const outAngle = Math.atan2(z, x) + (rng() - 0.5) * 0.9;
    const leanMag = lerp(1.0, 2.5, rng());
    const bendX = Math.cos(outAngle) * leanMag;
    const bendZ = Math.sin(outAngle) * leanMag;

    const tree = new THREE.Group();
    tree.position.set(x, biome.height - 0.25, z);

    const trunkGeo = createCurvedTrunkGeometry(height, bendX, bendZ);
    const trunk = new THREE.Mesh(trunkGeo, trunkMat);
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    tree.add(trunk);
    disposables.push(trunkGeo);

    const crown = new THREE.Group();
    crown.position.set(bendX, height, bendZ);
    tree.add(crown);

    // Clustered coconuts beneath crown
    for (let c = 0; c < 3; c += 1) {
      const ca = (c / 3) * Math.PI * 2 + rng() * 0.5;
      const nut = new THREE.Mesh(coconutGeo, coconutMat);
      nut.position.set(Math.cos(ca) * 0.24, -0.22, Math.sin(ca) * 0.24);
      crown.add(nut);
    }

    // 9 layered arched pinnate fronds
    const frondCount = 9;
    const crownScale = lerp(0.86, 1.22, rng());
    for (let f = 0; f < frondCount; f += 1) {
      const yaw = (f / frondCount) * Math.PI * 2 + (rng() - 0.5) * 0.25;
      const tier = f % 2 === 0 ? -0.06 : 0.28;
      const frond = new THREE.Mesh(frondGeo, f % 2 === 0 ? frondMat : frondSunMat);
      frond.rotation.set(tier + (rng() - 0.5) * 0.14, yaw, (rng() - 0.5) * 0.12);
      frond.scale.setScalar(crownScale * lerp(0.88, 1.12, rng()));
      frond.castShadow = true;
      crown.add(frond);
    }

    crowns.push({
      crown,
      phase: rng() * Math.PI * 2,
      amp: lerp(0.045, 0.085, rng()),
      speed: lerp(1.15, 1.75, rng()),
    });

    group.add(tree);
  }

  function update(elapsedTime) {
    for (let i = 0; i < crowns.length; i += 1) {
      const c = crowns[i];
      const gust = Math.sin(elapsedTime * c.speed + c.phase) + 0.35 * Math.sin(elapsedTime * 2.4 + c.phase * 1.7);
      c.crown.rotation.z = gust * c.amp;
      c.crown.rotation.x = Math.cos(elapsedTime * c.speed * 0.8 + c.phase) * c.amp * 0.7;
    }
  }

  return { group, update };
}

/**
 * Instanced tropical shrubs, coastal grass tufts, and sculpted faceted rocks.
 */
function createVegetationAndRocks(textures, disposables) {
  const group = new THREE.Group();
  group.name = 'VegetationAndRocks';

  const rng = createRng(99104);
  const dummy = new THREE.Object3D();
  const colorTmp = new THREE.Color();

  // ---- 1. Tropical Bushes (InstancedMesh) ----
  const bushGeo = new THREE.DodecahedronGeometry(0.85, 1);
  // Gently displace vertices for organic foliage cluster silhouette
  const bPos = bushGeo.attributes.position;
  for (let i = 0; i < bPos.count; i += 1) {
    const vx = bPos.getX(i);
    const vy = bPos.getY(i);
    const vz = bPos.getZ(i);
    const n = 0.84 + 0.32 * (fbm2D(vx * 1.9 + vy, vz * 1.9 - vy, 2) * 0.5 + 0.5);
    bPos.setXYZ(i, vx * n, vy * n * 0.76, vz * n);
  }
  bushGeo.computeVertexNormals();

  const bushMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.86 });
  const bushPlacements = [];
  for (let i = 0; i < 420 && bushPlacements.length < 130; i += 1) {
    const x = lerp(-34, 28, rng());
    const z = lerp(-26, 22, rng());
    if (isNearLandmark(x, z)) continue;
    const b = getBiome(x, z);
    if (b.height < 2.2 || b.height > 15.5 || b.slope > 0.32) continue;
    bushPlacements.push({ x, y: b.height - 0.15, z, s: lerp(0.65, 1.55, rng()) });
  }

  const bushInst = new THREE.InstancedMesh(bushGeo, bushMat, bushPlacements.length);
  bushInst.castShadow = true;
  bushInst.receiveShadow = true;
  const bushPalette = ['#265c27', '#33702b', '#417a30', '#1f4d24', '#4d7e32'];

  bushPlacements.forEach((p, idx) => {
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, rng() * Math.PI * 2, 0);
    dummy.scale.set(p.s * lerp(0.9, 1.25, rng()), p.s * lerp(0.75, 1.15, rng()), p.s * lerp(0.9, 1.25, rng()));
    dummy.updateMatrix();
    bushInst.setMatrixAt(idx, dummy.matrix);
    colorTmp.set(bushPalette[Math.floor(rng() * bushPalette.length)]);
    bushInst.setColorAt(idx, colorTmp);
  });
  bushInst.instanceMatrix.needsUpdate = true;
  if (bushInst.instanceColor) bushInst.instanceColor.needsUpdate = true;
  group.add(bushInst);
  disposables.push(bushGeo, bushMat);

  // ---- 2. Coastal Grass Tufts (InstancedMesh) ----
  const tuftGeo = new THREE.ConeGeometry(0.16, 0.92, 4, 1);
  tuftGeo.translate(0, 0.44, 0);
  const tuftMat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.82 });
  const tuftPlacements = [];
  for (let i = 0; i < 550 && tuftPlacements.length < 210; i += 1) {
    const x = lerp(-30, 26, rng());
    const z = lerp(-20, 24, rng());
    if (Math.hypot(x - LANDMARKS.campfire.x, z - LANDMARKS.campfire.z) < 2.6) continue;
    const b = getBiome(x, z);
    if (b.height < 1.35 || b.height > 11.5 || b.slope > 0.25) continue;
    tuftPlacements.push({ x, y: b.height - 0.08, z, s: lerp(0.65, 1.3, rng()) });
  }

  const tuftInst = new THREE.InstancedMesh(tuftGeo, tuftMat, tuftPlacements.length);
  tuftInst.receiveShadow = true;
  const grassPalette = ['#5e8b38', '#4c7a30', '#799944', '#869a4b'];
  tuftPlacements.forEach((p, idx) => {
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set((rng() - 0.5) * 0.28, rng() * Math.PI * 2, (rng() - 0.5) * 0.28);
    dummy.scale.set(p.s, p.s * lerp(0.8, 1.35, rng()), p.s);
    dummy.updateMatrix();
    tuftInst.setMatrixAt(idx, dummy.matrix);
    colorTmp.set(grassPalette[Math.floor(rng() * grassPalette.length)]);
    tuftInst.setColorAt(idx, colorTmp);
  });
  tuftInst.instanceMatrix.needsUpdate = true;
  if (tuftInst.instanceColor) tuftInst.instanceColor.needsUpdate = true;
  group.add(tuftInst);
  disposables.push(tuftGeo, tuftMat);

  // ---- 3. Sculpted Stratified Coastal Boulders & Reef Rocks (InstancedMesh) ----
  const rockGeo = createStratifiedRockGeometry(1.0, 0.66, 307);

  const rockMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    map: textures?.rock?.map || null,
    normalMap: textures?.rock?.normalMap || null,
    normalScale: new THREE.Vector2(0.72, 0.72),
    roughnessMap: textures?.rock?.roughnessMap || null,
    roughness: 0.86,
    metalness: 0.03,
  });

  const rockPlacements = [
    // Curated low coastal limestone/slate boulders anchoring beach edges & reef ledges
    { x: 16.5, z: 16.0, s: 1.55 },
    { x: -20.5, z: 19.2, s: 1.75 },
    { x: -22.8, z: 17.6, s: 1.45 },
    { x: 11.2, z: 23.4, s: 1.25 },
    { x: -3.2, z: 8.6, s: 0.95 },
    { x: -6.4, z: 13.4, s: 0.9 },
  ];

  for (let i = 0; i < 360 && rockPlacements.length < 58; i += 1) {
    const x = lerp(-36, 36, rng());
    const z = lerp(-30, 26, rng());
    if (isNearLandmark(x, z)) continue;
    const b = getBiome(x, z);
    // Keep boulders strictly low-profile around shoreline & lower rocky slopes (never on peak summits!)
    const nearCoast = b.height > -1.0 && b.height < 2.2;
    const onLowerSlope = b.height > 2.8 && b.height < 13.5 && b.slope > 0.25;
    if (!nearCoast && !onLowerSlope) continue;
    rockPlacements.push({ x, z, s: lerp(0.6, 1.55, rng()) });
  }

  const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, rockPlacements.length);
  rockInst.castShadow = true;
  rockInst.receiveShadow = true;
  const rockPalette = ['#9a948a', '#aba294', '#868482', '#b4aa98', '#8d8c86'];

  rockPlacements.forEach((p, idx) => {
    const y = getIslandHeight(p.x, p.z);
    dummy.position.set(p.x, y - p.s * 0.34, p.z);
    dummy.rotation.set(rng() * 0.22, rng() * Math.PI * 2, rng() * 0.22);
    dummy.scale.set(p.s * lerp(0.9, 1.35, rng()), p.s * lerp(0.55, 0.92, rng()), p.s * lerp(0.9, 1.3, rng()));
    dummy.updateMatrix();
    rockInst.setMatrixAt(idx, dummy.matrix);
    colorTmp.set(rockPalette[Math.floor(rng() * rockPalette.length)]);
    rockInst.setColorAt(idx, colorTmp);
  });
  rockInst.instanceMatrix.needsUpdate = true;
  if (rockInst.instanceColor) rockInst.instanceColor.needsUpdate = true;
  group.add(rockInst);
  disposables.push(rockGeo, rockMat);

  return { group };
}

/**
 * Builds sculpted organic wing segment geometry (swept tapered airfoil feather blade).
 */
function createGullWingSegmentGeo(span, rootChord, tipChord, sweepBack, droopY) {
  const shape = new THREE.Shape();
  shape.moveTo(0, rootChord * 0.5);
  shape.quadraticCurveTo(span * 0.45, rootChord * 0.56 - sweepBack * 0.25, span, tipChord * 0.4 - sweepBack);
  shape.lineTo(span, -tipChord * 0.6 - sweepBack);
  shape.quadraticCurveTo(span * 0.5, -rootChord * 0.42 - sweepBack * 0.35, 0, -rootChord * 0.5);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.026,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.008,
    bevelSegments: 1,
    curveSegments: 6,
  });
  // Orient flat in XZ plane (X = span outward, Z = forward/back, Y = thickness + gentle arch/droop)
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i += 1) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const t = clamp(vx / Math.max(span, 0.001), 0, 1);
    // Natural cambered curve along span
    pos.setY(i, vy + droopY * t * t);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Handcrafted organic articulated seagulls (streamlined body, 2-segment bent swept wings,
 * feathered tail fan, phase-delayed wingtip flapping) flying on scenic coastal loops
 * clear of camera perches.
 */
function createSeagulls(disposables) {
  const group = new THREE.Group();
  group.name = 'SeagullFlock';

  const bodyMat = new THREE.MeshStandardMaterial({ color: '#f8f9fb', roughness: 0.65 });
  const mantleMat = new THREE.MeshStandardMaterial({ color: '#cfd7e0', roughness: 0.72 });
  const tipMat = new THREE.MeshStandardMaterial({ color: '#27303a', roughness: 0.78 });
  const beakMat = new THREE.MeshStandardMaterial({ color: '#e8a832', roughness: 0.55 });

  // Streamlined teardrop avian torso + slender neck/head via LatheGeometry
  const lathePts = [
    new THREE.Vector2(0.005, -0.46), // tail root
    new THREE.Vector2(0.055, -0.32),
    new THREE.Vector2(0.115, -0.1), // sleek mid-body
    new THREE.Vector2(0.132, 0.08), // rounded chest
    new THREE.Vector2(0.095, 0.24), // neck taper
    new THREE.Vector2(0.072, 0.34), // head
    new THREE.Vector2(0.032, 0.43), // forehead
    new THREE.Vector2(0.004, 0.46),
  ];
  const bodyGeo = new THREE.LatheGeometry(lathePts, 10);
  bodyGeo.rotateX(Math.PI / 2);

  const beakGeo = new THREE.ConeGeometry(0.026, 0.16, 6);
  beakGeo.rotateX(Math.PI / 2);

  // V-shaped fanned tail feathers
  const tailShape = new THREE.Shape();
  tailShape.moveTo(0, 0);
  tailShape.lineTo(0.17, -0.26);
  tailShape.quadraticCurveTo(0, -0.22, -0.17, -0.26);
  tailShape.closePath();
  const tailGeo = new THREE.ExtrudeGeometry(tailShape, { depth: 0.016, bevelEnabled: false });
  tailGeo.rotateX(-Math.PI / 2);

  // 2-segment swept gull wing: arched inner arm + backward-swept tapering outer primary
  const innerWingGeo = createGullWingSegmentGeo(0.46, 0.25, 0.2, 0.06, 0.06);
  const outerWingGeo = createGullWingSegmentGeo(0.52, 0.19, 0.055, 0.22, -0.1);

  disposables.push(bodyMat, mantleMat, tipMat, beakMat, bodyGeo, beakGeo, tailGeo, innerWingGeo, outerWingGeo);

  const rng = createRng(7177);
  const gulls = [];

  // Curated scenic coastal flight orbits (framing lighthouse, outer bay, and high horizon,
  // deliberately staying well clear of Summit Overlook Cam 5 and Beach Cam 2)
  const orbitSpecs = [
    { cx: 22, cz: 4, rx: 19, rz: 16, alt: 23, speed: 0.22 },
    { cx: 26, cz: -4, rx: 24, rz: 19, alt: 27, speed: -0.19 },
    { cx: 14, cz: 22, rx: 22, rz: 16, alt: 17, speed: 0.24 },
    { cx: -14, cz: 34, rx: 24, rz: 15, alt: 16, speed: -0.21 },
    { cx: -28, cz: 14, rx: 20, rz: 18, alt: 21, speed: 0.2 },
    { cx: 6, cz: 30, rx: 28, rz: 14, alt: 20, speed: 0.18 },
    { cx: 34, cz: 14, rx: 18, rz: 20, alt: 25, speed: -0.23 },
    { cx: -8, cz: 26, rx: 32, rz: 18, alt: 28, speed: 0.16 },
    { cx: 18, cz: -14, rx: 22, rz: 16, alt: 30, speed: -0.17 },
    { cx: -22, cz: 30, rx: 18, rz: 14, alt: 15, speed: 0.25 },
  ];

  for (let i = 0; i < orbitSpecs.length; i += 1) {
    const spec = orbitSpecs[i];
    const bird = new THREE.Group();
    const scale = lerp(0.58, 0.84, rng());
    bird.scale.setScalar(scale);

    const body = new THREE.Mesh(bodyGeo, bodyMat);
    const beak = new THREE.Mesh(beakGeo, beakMat);
    beak.position.set(0, -0.01, 0.5);
    const tail = new THREE.Mesh(tailGeo, bodyMat);
    tail.position.set(0, 0.01, -0.4);
    bird.add(body, beak, tail);

    // Right 2-segment wing
    const rightInner = new THREE.Group();
    rightInner.position.set(0.06, 0.04, 0.06);
    rightInner.add(new THREE.Mesh(innerWingGeo, mantleMat));
    const rightOuter = new THREE.Group();
    rightOuter.position.set(0.45, 0.06, -0.06);
    rightOuter.add(new THREE.Mesh(outerWingGeo, tipMat));
    rightInner.add(rightOuter);

    // Left 2-segment wing (mirrored)
    const leftInner = new THREE.Group();
    leftInner.position.set(-0.06, 0.04, 0.06);
    leftInner.scale.x = -1;
    leftInner.add(new THREE.Mesh(innerWingGeo, mantleMat));
    const leftOuter = new THREE.Group();
    leftOuter.position.set(0.45, 0.06, -0.06);
    leftOuter.add(new THREE.Mesh(outerWingGeo, tipMat));
    leftInner.add(leftOuter);

    bird.add(leftInner, rightInner);
    group.add(bird);

    gulls.push({
      bird,
      leftInner,
      leftOuter,
      rightInner,
      rightOuter,
      centerX: spec.cx,
      centerZ: spec.cz,
      radiusX: spec.rx,
      radiusZ: spec.rz,
      altitude: spec.alt,
      angularSpeed: spec.speed,
      phase: rng() * Math.PI * 2,
      flapSpeed: lerp(4.8, 6.8, rng()),
      bobAmp: lerp(0.65, 1.5, rng()),
    });
  }

  function update(elapsedTime, celestial) {
    const speedScale = lerp(0.62, 1.0, celestial.dayFactor);
    for (let i = 0; i < gulls.length; i += 1) {
      const g = gulls[i];
      const t = elapsedTime * g.angularSpeed * speedScale + g.phase;
      const x = g.centerX + Math.cos(t) * g.radiusX;
      const z = g.centerZ + Math.sin(t) * g.radiusZ;
      const y = g.altitude + Math.sin(t * 2.0 + g.phase) * g.bobAmp;

      const vx = -Math.sin(t) * g.radiusX * g.angularSpeed;
      const vz = Math.cos(t) * g.radiusZ * g.angularSpeed;

      g.bird.position.set(x, y, z);
      g.bird.rotation.y = Math.atan2(vx, vz);
      g.bird.rotation.z = Math.sign(g.angularSpeed) * 0.2;

      // Natural alternation between fluid phase-delayed wingbeats and arched M-dihedral gliding
      const glideCycle = Math.sin(elapsedTime * 0.48 + g.phase * 2.1);
      const flapBlend = clamp((glideCycle + 0.2) * 1.4, 0, 1);
      const beatPhase = elapsedTime * g.flapSpeed + g.phase;

      const innerAngle = lerp(0.24, Math.sin(beatPhase) * 0.42 + 0.14, flapBlend);
      const outerAngle = lerp(-0.36, Math.sin(beatPhase - 0.6) * 0.48 - 0.24, flapBlend);

      g.rightInner.rotation.z = innerAngle;
      g.rightOuter.rotation.z = outerAngle;
      g.leftInner.rotation.z = -innerAngle;
      g.leftOuter.rotation.z = outerAngle; // mirrored via leftInner.scale.x = -1
    }
  }

  return { group, update };
}

/**
 * Gently pulsing tropical fireflies over the palm grove & cove clearing at dusk/night.
 */
function createFireflies(disposables) {
  const rng = createRng(44991);
  const count = 72;
  const basePositions = new Float32Array(count * 3);
  const positions = new Float32Array(count * 3);
  const phases = new Float32Array(count);

  let placed = 0;
  for (let i = 0; i < 400 && placed < count; i += 1) {
    const x = lerp(-24, 16, rng());
    const z = lerp(-8, 23, rng());
    const h = getIslandHeight(x, z);
    if (h < 1.2 || h > 11.0) continue;
    basePositions[placed * 3] = x;
    basePositions[placed * 3 + 1] = h + lerp(0.9, 3.6, rng());
    basePositions[placed * 3 + 2] = z;
    phases[placed] = rng() * Math.PI * 2;
    placed += 1;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

  const uniforms = {
    uTime: { value: 0 },
    uIntensity: { value: 0 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aPhase;
      uniform float uTime;
      uniform float uIntensity;
      varying float vPulse;
      void main() {
        vPulse = (0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * 2.6 + aPhase * 3.0))) * uIntensity;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = (18.0 + 14.0 * vPulse) * (16.0 / max(-mvPos.z, 1.0));
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vPulse;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5 || vPulse < 0.01) discard;
        float glow = exp(-d * d * 18.0);
        vec3 col = mix(vec3(0.65, 1.0, 0.35), vec3(1.0, 0.94, 0.52), glow);
        gl_FragColor = vec4(col, glow * vPulse);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });

  const points = new THREE.Points(geo, mat);
  points.name = 'Fireflies';
  points.renderOrder = 3;
  disposables.push(geo, mat);

  function update(elapsedTime, celestial) {
    const intensity = celestial.nightLightsIntensity;
    uniforms.uTime.value = elapsedTime;
    uniforms.uIntensity.value = intensity;
    points.visible = intensity > 0.02;
    if (!points.visible) return;

    const attr = geo.attributes.position;
    for (let i = 0; i < placed; i += 1) {
      const bx = basePositions[i * 3];
      const by = basePositions[i * 3 + 1];
      const bz = basePositions[i * 3 + 2];
      const ph = phases[i];
      attr.setXYZ(
        i,
        bx + Math.sin(elapsedTime * 0.55 + ph) * 1.1,
        by + Math.sin(elapsedTime * 0.9 + ph * 1.7) * 0.45,
        bz + Math.cos(elapsedTime * 0.48 + ph * 1.3) * 1.1,
      );
    }
    attr.needsUpdate = true;
  }

  return { points, update };
}

/**
 * Builds and orchestrates all handcrafted procedural island props.
 */
export function createProps({ textures = null } = {}) {
  const group = new THREE.Group();
  group.name = 'IslandProps';
  const disposables = [];

  const lighthouse = createLighthouseAndCottage(textures, disposables);
  const jettyAndBoat = createJettyAndBoat(textures, disposables);
  const campfire = createCampfire(disposables);
  const palms = createPalmTrees(disposables);
  const vegRocks = createVegetationAndRocks(textures, disposables);
  const seagulls = createSeagulls(disposables);
  const fireflies = createFireflies(disposables);

  group.add(
    lighthouse.group,
    jettyAndBoat.group,
    campfire.group,
    palms.group,
    vegRocks.group,
    seagulls.group,
    fireflies.points,
  );

  function update(elapsedTime, celestial) {
    lighthouse.update(elapsedTime, celestial);
    jettyAndBoat.update(elapsedTime, celestial);
    campfire.update(elapsedTime, celestial);
    palms.update(elapsedTime);
    seagulls.update(elapsedTime, celestial);
    fireflies.update(elapsedTime, celestial);
  }

  function dispose() {
    for (const item of disposables) {
      if (item && typeof item.dispose === 'function') {
        item.dispose();
      }
    }
  }

  return { group, update, dispose };
}
