import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TIDE_POOLS, clamp, createRng, getIslandHeight, lerp, smoothstep } from '../data/islandMath.js';
import { TIDE_CONFIG, getTidePoolState } from '../data/tide.js';
import {
  ANEMONE_PLACEMENTS,
  DOLPHIN_CONFIG,
  FISH_ORBITS,
  FISH_SCHOOLS,
  MIGRATION_CONFIG,
  PERCHED_GULL_PERCHES,
  SNAIL_PLACEMENTS,
  createMigrationStateBuffer,
  getDolphinLeapState,
  getFishSchoolBedY,
  getLifeAmbienceCounts,
  getMigrationBirdSlot,
  getMigrationState,
  isDolphinEnabled,
  sampleMigrationPath,
} from '../data/lifeAmbience.js';

/**
 * F5 living ambience, all instanced (6 extra draw calls at High, 0 when the
 * dolphin pod is off):
 * 1. perched seagulls (body batch + articulated head batch) on jetty piles,
 *    cottage ridge, sea-arch crown and lighthouse gallery rail;
 * 2. migratory V-flock with a vertex-shader wing beat, dusk/dawn gated;
 * 3. tide-pool anemones (vertex sway) and small snails;
 * 4. two near-shore fish schools on Lissajous orbits (Low = 20 fish);
 * 5. an implemented-but-default-off dolphin pod (DOLPHIN_CONFIG.enabled).
 *
 * Every per-frame path reuses module/closure scratch objects: the update loop
 * performs zero allocations.
 */

function tintGeometry(geo, hex) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const c = new THREE.Color(hex);
  const count = g.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    arr[i * 3] = c.r;
    arr[i * 3 + 1] = c.g;
    arr[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

function mergeColored(parts) {
  return mergeGeometries(parts, false);
}

function disposeAll(list) {
  for (const item of list) if (item && typeof item.dispose === 'function') item.dispose();
}

// ============================================================================
// Perched seagull geometry (body with folded wings + separate head/beak)
// ============================================================================

function createPerchedGullGeometries() {
  const body = tintGeometry(new THREE.SphereGeometry(0.13, 8, 6), '#f6f7f9');
  body.scale(0.92, 0.82, 1.55);
  body.translate(0, 0, -0.01);

  const breast = tintGeometry(new THREE.SphereGeometry(0.09, 7, 5), '#ffffff');
  breast.scale(0.95, 0.9, 1.1);
  breast.translate(0, -0.03, 0.1);

  const tail = tintGeometry(new THREE.ConeGeometry(0.075, 0.24, 4), '#eef0f3');
  tail.rotateX(-Math.PI / 2 - 0.28);
  tail.translate(0, 0.02, -0.27);

  const wingL = tintGeometry(new THREE.SphereGeometry(0.1, 7, 5), '#cfd7e0');
  wingL.scale(0.45, 0.55, 1.5);
  wingL.rotateY(0.18);
  wingL.translate(-0.09, 0.05, -0.06);
  const wingR = tintGeometry(new THREE.SphereGeometry(0.1, 7, 5), '#cfd7e0');
  wingR.scale(0.45, 0.55, 1.5);
  wingR.rotateY(-0.18);
  wingR.translate(0.09, 0.05, -0.06);

  const bodyGeo = mergeColored([body, breast, tail, wingL, wingR]);

  const head = tintGeometry(new THREE.SphereGeometry(0.062, 8, 6), '#fbfcfd');
  head.translate(0, 0, 0.02);
  const beak = tintGeometry(new THREE.ConeGeometry(0.02, 0.075, 5), '#e8a832');
  beak.rotateX(Math.PI / 2);
  beak.translate(0, -0.008, 0.105);
  const headGeo = mergeColored([head, beak]);

  return { bodyGeo, headGeo };
}

// ============================================================================
// Migratory bird geometry (body + two wings tagged for the vertex-shader flap)
// ============================================================================

function createMigratoryBirdGeometry() {
  const positions = [];
  const wings = [];

  const pushTri = (a, b, c, wa, wb, wc) => {
    positions.push(...a, ...b, ...c);
    wings.push(wa, wb, wc);
  };

  // Body: slim diamond (nose +Z, tail -Z, 8 triangles).
  const nose = [0, 0, 0.16];
  const rear = [0, 0, -0.12];
  const top = [0, 0.05, 0.02];
  const bottom = [0, -0.04, 0.02];
  const left = [-0.035, 0, 0.02];
  const right = [0.035, 0, 0.02];
  pushTri(nose, top, left, 0, 0, 0);
  pushTri(nose, left, bottom, 0, 0, 0);
  pushTri(nose, bottom, right, 0, 0, 0);
  pushTri(nose, right, top, 0, 0, 0);
  pushTri(rear, left, top, 0, 0, 0);
  pushTri(rear, bottom, left, 0, 0, 0);
  pushTri(rear, right, bottom, 0, 0, 0);
  pushTri(rear, top, right, 0, 0, 0);

  // Wings: one quad per side spanning ±X, chord along Z.
  for (const sign of [-1, 1]) {
    const root = [sign * 0.03, 0.01, 0.05];
    const rootBack = [sign * 0.03, 0.01, -0.05];
    const tip = [sign * 0.42, 0.03, -0.02];
    const tipBack = [sign * 0.4, 0.03, -0.09];
    pushTri(root, tip, rootBack, 0.1, 1, 0.1);
    pushTri(rootBack, tip, tipBack, 0.1, 1, 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wings, 1));
  return geo;
}

// ============================================================================
// Anemone geometry (short column + tentacle crown, tagged for vertex sway)
// ============================================================================

function createAnemoneGeometry() {
  const parts = [];
  const tag = (geo, tentacle, angle) => {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const count = g.attributes.position.count;
    const tArr = new Float32Array(count).fill(tentacle);
    const aArr = new Float32Array(count).fill(angle);
    g.setAttribute('aTentacle', new THREE.BufferAttribute(tArr, 1));
    g.setAttribute('aAngle', new THREE.BufferAttribute(aArr, 1));
    parts.push(g);
    return g;
  };

  const column = new THREE.CylinderGeometry(0.055, 0.08, 0.13, 8, 1);
  column.translate(0, 0.065, 0);
  tag(column, 0, 0);

  const tentacle = new THREE.ConeGeometry(0.012, 0.14, 4);
  tentacle.translate(0, 0.07, 0);
  const tentacleCount = 20;
  for (let i = 0; i < tentacleCount; i += 1) {
    const a = (i / tentacleCount) * Math.PI * 2;
    const g = tentacle.clone();
    g.rotateX(0.62 + (i % 3) * 0.08);
    g.rotateY(a);
    g.translate(Math.cos(a) * 0.045, 0.125, Math.sin(a) * 0.045);
    tag(g, 1, a);
  }
  tentacle.dispose();
  return mergeGeometries(parts, false);
}

// ============================================================================
// Snail geometry (shell + foot)
// ============================================================================

function createSnailGeometry() {
  const shell = tintGeometry(new THREE.SphereGeometry(0.036, 7, 5), '#c7935a');
  shell.scale(1, 0.9, 1.15);
  shell.translate(0, 0.035, -0.005);
  const whorl = tintGeometry(new THREE.ConeGeometry(0.022, 0.05, 6), '#8a5a30');
  whorl.rotateZ(Math.PI / 2);
  whorl.translate(0.028, 0.04, 0);
  const foot = tintGeometry(new THREE.SphereGeometry(0.03, 6, 4), '#e6cfa8');
  foot.scale(1.2, 0.35, 1.5);
  foot.translate(0, 0.012, 0.02);
  return mergeColored([shell, whorl, foot]);
}

// ============================================================================
// Fish geometry: exactly 12 triangles (8-face diamond body + 4-face tail fin)
// ============================================================================

function createFishGeometry() {
  const pos = [];
  const col = [];
  const back = new THREE.Color('#26384a');
  const belly = new THREE.Color('#8fa7ad');
  const pushTri = (a, b, c) => {
    const tri = [a, b, c];
    for (const v of tri) {
      pos.push(v[0], v[1], v[2]);
      const t = clamp(v[1] / 0.06 + 0.5, 0, 1);
      const c = belly.clone().lerp(back, t);
      col.push(c.r, c.g, c.b);
    }
  };

  const nose = [0, 0, 0.12];
  const tailBase = [0, 0, -0.07];
  const top = [0, 0.05, -0.005];
  const bottom = [0, -0.04, -0.005];
  const left = [-0.03, 0, -0.005];
  const right = [0.03, 0, -0.005];

  pushTri(nose, top, left);
  pushTri(nose, left, bottom);
  pushTri(nose, bottom, right);
  pushTri(nose, right, top);
  pushTri(tailBase, left, top);
  pushTri(tailBase, bottom, left);
  pushTri(tailBase, right, bottom);
  pushTri(tailBase, top, right);

  // Forked tail: 4 triangles (two per side).
  const tailTop = [0, 0.055, -0.16];
  const tailBottom = [0, -0.05, -0.16];
  const tailMid = [0, 0, -0.1];
  pushTri(tailBase, tailTop, tailMid);
  pushTri(tailMid, tailTop, tailBase);
  pushTri(tailBase, tailMid, tailBottom);
  pushTri(tailMid, tailBase, tailBottom);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

// ============================================================================
// Dolphin geometry (lathe spindle + dorsal fin), only built when enabled
// ============================================================================

function createDolphinGeometries() {
  const profile = [
    new THREE.Vector2(0.001, -0.5),
    new THREE.Vector2(0.05, -0.36),
    new THREE.Vector2(0.1, -0.12),
    new THREE.Vector2(0.115, 0.1),
    new THREE.Vector2(0.08, 0.3),
    new THREE.Vector2(0.04, 0.42),
    new THREE.Vector2(0.001, 0.48),
  ];
  const body = new THREE.LatheGeometry(profile, 10);
  body.rotateX(Math.PI / 2);
  const fin = new THREE.ConeGeometry(0.03, 0.12, 4);
  fin.rotateX(Math.PI * 0.45);
  fin.translate(0, 0.09, -0.02);
  const bodyGeo = mergeGeometries([body.toNonIndexed(), fin.toNonIndexed()], false);
  body.dispose();
  fin.dispose();
  return bodyGeo;
}

// ============================================================================
// Builder
// ============================================================================

export function createLifeAmbience({ quality = null } = {}) {
  const group = new THREE.Group();
  group.name = 'LifeAmbience';
  const disposables = [];
  const counts = getLifeAmbienceCounts(quality?.tier || 'high');
  const rng = createRng(20241);

  // ---- shared scratch (never allocated in update) ----
  const m4a = new THREE.Matrix4();
  const m4b = new THREE.Matrix4();
  const m4c = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const vec = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const birdSlot = [0, 0, 0];
  const pathSample = { position: [0, 0, 0], tangent: [0, 0, 0] };
  const migrationLeader = [0, 0, 0];
  const migrationState = createMigrationStateBuffer();
  const poolStateBuffer = { fill: 0.5, waterLevel: 0, radiusScale: 1, alpha: 1, exposed: 0, filled: false, exposedDry: false, bedY: 0, rimY: 0 };
  const poolFill = new Float32Array(TIDE_POOLS.length);
  const poolLevel = new Float32Array(TIDE_POOLS.length);
  const dolphinState = { position: [0, 0, 0], pitch: 0, visible: false };

  // ==========================================================================
  // 1. PERCHED SEAGULLS (2 draw calls: body batch + head batch)
  // ==========================================================================
  const { bodyGeo: perchedBodyGeo, headGeo: perchedHeadGeo } = createPerchedGullGeometries();
  const perchedMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72 });
  disposables.push(perchedBodyGeo, perchedHeadGeo, perchedMat);

  const perchCount = Math.min(counts.perchedGulls, PERCHED_GULL_PERCHES.length);
  const perchBodyInst = new THREE.InstancedMesh(perchedBodyGeo, perchedMat, perchCount);
  const perchHeadInst = new THREE.InstancedMesh(perchedHeadGeo, perchedMat, perchCount);
  perchBodyInst.name = 'PerchedGullBodies';
  perchHeadInst.name = 'PerchedGullHeads';
  perchBodyInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  perchHeadInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(perchBodyInst, perchHeadInst);

  const perches = PERCHED_GULL_PERCHES.slice(0, perchCount).map((p, i) => ({
    ...p,
    phase: rng() * Math.PI * 2 + i * 1.3,
  }));

  // ==========================================================================
  // 2. MIGRATORY V-FLOCK (1 draw call, vertex-shader wing beat)
  // ==========================================================================
  const migrationGeo = createMigratoryBirdGeometry();
  const migrationCount = counts.migrationBirds;
  const migrationPhases = new THREE.InstancedBufferAttribute(new Float32Array(migrationCount), 1);
  for (let i = 0; i < migrationCount; i += 1) migrationPhases.setX(i, rng() * Math.PI * 2);
  migrationGeo.setAttribute('aPhase', migrationPhases);

  const migrationUniforms = { uTime: { value: 0 }, uOpacity: { value: 0 } };
  const migrationMat = new THREE.ShaderMaterial({
    uniforms: migrationUniforms,
    vertexShader: /* glsl */ `
      attribute float aWing;
      attribute float aPhase;
      uniform float uTime;
      varying float vShade;
      void main() {
        vec3 p = position;
        float flap = sin(uTime * 2.6 + aPhase);
        p.y += aWing * flap * 0.34;
        p.z += aWing * aWing * flap * 0.06;
        vShade = 1.0 - aWing * 0.30;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      varying float vShade;
      void main() {
        gl_FragColor = vec4(vec3(0.10, 0.12, 0.15) * vShade, uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const migrationInst = new THREE.InstancedMesh(migrationGeo, migrationMat, migrationCount);
  migrationInst.name = 'MigratoryVFlock';
  migrationInst.frustumCulled = false;
  migrationInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(migrationInst);
  disposables.push(migrationGeo, migrationMat);

  // ==========================================================================
  // 3. TIDE-POOL ECOLOGY (2 draw calls: anemones + snails)
  // ==========================================================================
  const anemoneGeo = createAnemoneGeometry();
  const anemoneUniforms = { uTime: { value: 0 } };
  const anemoneMat = new THREE.ShaderMaterial({
    uniforms: anemoneUniforms,
    vertexShader: /* glsl */ `
      attribute float aTentacle;
      attribute float aAngle;
      attribute float aPhase;
      uniform float uTime;
      varying float vT;
      void main() {
        vec3 p = position;
        float sway = sin(uTime * 2.1 + aAngle * 3.0 + aPhase);
        float curl = cos(uTime * 1.7 + aAngle * 2.0 + aPhase);
        p.x += aTentacle * aTentacle * sway * 0.045;
        p.z += aTentacle * aTentacle * curl * 0.04;
        vT = aTentacle;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vT;
      void main() {
        vec3 col = mix(vec3(0.58, 0.14, 0.26), vec3(0.98, 0.55, 0.5), vT);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const anemoneCount = Math.min(counts.anemones, ANEMONE_PLACEMENTS.length);
  const anemonePhases = new THREE.InstancedBufferAttribute(new Float32Array(anemoneCount), 1);
  for (let i = 0; i < anemoneCount; i += 1) anemonePhases.setX(i, ANEMONE_PLACEMENTS[i].phase);
  anemoneGeo.setAttribute('aPhase', anemonePhases);
  const anemoneInst = new THREE.InstancedMesh(anemoneGeo, anemoneMat, anemoneCount);
  anemoneInst.name = 'TidePoolAnemones';
  anemoneInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(anemoneInst);
  disposables.push(anemoneGeo, anemoneMat);

  const snailGeo = createSnailGeometry();
  const snailMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
  const snailCount = Math.min(counts.snails, SNAIL_PLACEMENTS.length);
  const snailInst = new THREE.InstancedMesh(snailGeo, snailMat, snailCount);
  snailInst.name = 'TidePoolSnails';
  group.add(snailInst);
  disposables.push(snailGeo, snailMat);
  for (let i = 0; i < snailCount; i += 1) {
    const s = SNAIL_PLACEMENTS[i];
    euler.set(0, s.yaw, 0);
    quat.setFromEuler(euler);
    vec.set(s.x, s.y, s.z);
    scl.set(s.scale, s.scale, s.scale);
    m4a.compose(vec, quat, scl);
    snailInst.setMatrixAt(i, m4a);
  }
  snailInst.instanceMatrix.needsUpdate = true;

  // ==========================================================================
  // 4. NEAR-SHORE FISH SCHOOLS (1 draw call)
  // ==========================================================================
  const fishGeo = createFishGeometry();
  const fishMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  const fishCount = Math.min(counts.fish, FISH_ORBITS.length);
  const fishInst = new THREE.InstancedMesh(fishGeo, fishMat, fishCount);
  fishInst.name = 'NearShoreFish';
  fishInst.frustumCulled = false;
  fishInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(fishInst);
  disposables.push(fishGeo, fishMat);
  const fishBedY = FISH_SCHOOLS.map((s) => getFishSchoolBedY(s));

  // ==========================================================================
  // 5. DOLPHIN POD (implemented, default OFF: DOLPHIN_CONFIG.enabled)
  // ==========================================================================
  const dolphinEnabled = isDolphinEnabled();
  let dolphinInst = null;
  if (dolphinEnabled) {
    const dolphinGeo = createDolphinGeometries();
    const dolphinMat = new THREE.MeshStandardMaterial({ color: '#5b6f80', roughness: 0.5 });
    dolphinInst = new THREE.InstancedMesh(dolphinGeo, dolphinMat, DOLPHIN_CONFIG.podSize);
    dolphinInst.name = 'DolphinPod';
    dolphinInst.frustumCulled = false;
    dolphinInst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(dolphinInst);
    disposables.push(dolphinGeo, dolphinMat);
  }

  // ==========================================================================
  // Per-frame update (allocation-free)
  // ==========================================================================
  function update(elapsedTime, celestial, tideLevel = 0) {
    const t = elapsedTime;

    // ---- 1. perched gulls: occasional head turn / peck, tail rock ----------
    for (let i = 0; i < perches.length; i += 1) {
      const p = perches[i];
      const ph = p.phase;
      const breathe = Math.sin(t * 1.25 + ph) * 0.018;
      const alert = smoothstep(0.55, 0.95, Math.sin(t * 0.21 + ph * 1.7));
      const peck = Math.max(0, Math.sin(t * 0.37 + ph * 2.3) - 0.93) / 0.07;
      const headYaw = Math.sin(t * 1.7 + ph) * 0.55 * alert;
      euler.set(breathe + peck * 0.12, p.yaw + Math.sin(t * 0.13 + ph) * 0.05, Math.sin(t * 0.9 + ph) * 0.02);
      quat.setFromEuler(euler);
      vec.set(p.x, p.y, p.z);
      scl.set(p.scale, p.scale, p.scale);
      m4a.compose(vec, quat, scl);
      perchBodyInst.setMatrixAt(i, m4a);
      // head pivots on the front-top of the body
      m4b.makeTranslation(0, 0.075, 0.115);
      m4c.makeRotationY(headYaw);
      m4b.multiply(m4c);
      m4c.makeRotationX(-peck * 0.9);
      m4b.multiply(m4c);
      m4b.premultiply(m4a);
      perchHeadInst.setMatrixAt(i, m4b);
    }
    perchBodyInst.instanceMatrix.needsUpdate = true;
    perchHeadInst.instanceMatrix.needsUpdate = true;

    // ---- 2. migratory V-flock: dusk/dawn gated Bezier crossing ------------
    getMigrationState(t, celestial.sunElevation, migrationState);
    migrationInst.visible = migrationState.active;
    migrationMat.uniforms.uTime.value = t;
    migrationMat.uniforms.uOpacity.value = migrationState.opacity;
    if (migrationState.active) {
      sampleMigrationPath(migrationState.pathIndex, migrationState.progress, pathSample);
      const bx = pathSample.position[0];
      const by = pathSample.position[1];
      const bz = pathSample.position[2];
      migrationLeader[0] = bx;
      migrationLeader[1] = by;
      migrationLeader[2] = bz;
      const tx = pathSample.tangent[0];
      const tz = pathSample.tangent[2];
      const tl = Math.hypot(tx, tz) || 1;
      const dirX = tx / tl;
      const dirZ = tz / tl;
      const sideX = dirZ;
      const sideZ = -dirX;
      const yaw = Math.atan2(dirX, dirZ);
      for (let i = 0; i < migrationCount; i += 1) {
        getMigrationBirdSlot(i, birdSlot);
        vec.set(
          bx + dirX * birdSlot[0] + sideX * birdSlot[2],
          by + birdSlot[1] + Math.sin(t * 0.7 + i * 1.9) * 0.25,
          bz + dirZ * birdSlot[0] + sideZ * birdSlot[2],
        );
        euler.set(0, yaw + Math.sin(t * 0.6 + i) * 0.04, Math.sin(t * 0.9 + i * 1.3) * 0.08);
        quat.setFromEuler(euler);
        scl.set(2.4, 2.4, 2.4);
        m4a.compose(vec, quat, scl);
        migrationInst.setMatrixAt(i, m4a);
      }
      migrationInst.instanceMatrix.needsUpdate = true;
    }

    // ---- 3. tide-pool anemones: breathing + retraction when the pool drains
    for (let p = 0; p < TIDE_POOLS.length; p += 1) {
      getTidePoolState(TIDE_POOLS[p], tideLevel, TIDE_CONFIG, poolStateBuffer);
      poolFill[p] = poolStateBuffer.fill;
      poolLevel[p] = poolStateBuffer.waterLevel;
    }
    anemoneUniforms.uTime.value = t;
    for (let i = 0; i < anemoneCount; i += 1) {
      const a = ANEMONE_PLACEMENTS[i];
      const breathe = 0.9 + Math.sin(t * 1.4 + a.phase) * 0.1;
      const retract = 0.25 + 0.75 * clamp(poolFill[a.pool], 0, 1);
      // Attached to the pool bed; the 2x scale puts the tentacle crown at the
      // waterline so it reads through the glassy tide-pool surface.
      vec.set(a.x, a.bedY + 0.02, a.z);
      euler.set(0, a.phase, 0);
      quat.setFromEuler(euler);
      scl.set(a.scale, a.scale * breathe * retract, a.scale);
      m4a.compose(vec, quat, scl);
      anemoneInst.setMatrixAt(i, m4a);
    }
    anemoneInst.instanceMatrix.needsUpdate = true;

    // ---- 4. fish schools: shallow-water Lissajous swim ----------------------
    const waterCap = tideLevel - 0.10;
    for (let i = 0; i < fishCount; i += 1) {
      const o = FISH_ORBITS[i];
      const school = FISH_SCHOOLS[o.school];
      const bed = fishBedY[o.school];
      const px = school.x + Math.sin(t * o.sx + o.phase) * school.rx * o.ax;
      const pz = school.z + Math.cos(t * o.sz + o.phase * 1.3) * school.rz * o.az;
      const py = Math.min(bed + 0.30 + Math.sin(t * o.sy + o.phaseY) * 0.10 * o.ay, waterCap);
      const floor = bed + 0.07;
      const alive = py > floor + 0.02 ? 1 : 0;
      const vx = Math.cos(t * o.sx + o.phase) * o.sx;
      const vz = -Math.sin(t * o.sz + o.phase * 1.3) * o.sz;
      euler.set(0, Math.atan2(vx, vz), 0);
      quat.setFromEuler(euler);
      vec.set(px, py, pz);
      const s = alive * o.scale;
      scl.set(s, s, s);
      m4a.compose(vec, quat, scl);
      fishInst.setMatrixAt(i, m4a);
    }
    fishInst.instanceMatrix.needsUpdate = true;

    // ---- 5. dolphin pod (only when explicitly enabled) ---------------------
    if (dolphinInst) {
      for (let i = 0; i < DOLPHIN_CONFIG.podSize; i += 1) {
        getDolphinLeapState(t, i, dolphinState);
        if (!dolphinState.visible) {
          scl.set(0, 0, 0);
          vec.set(0, 0, 0);
          quat.identity();
        } else {
          vec.set(dolphinState.position[0], dolphinState.position[1] + tideLevel, dolphinState.position[2]);
          euler.set(dolphinState.pitch, 0, 0);
          quat.setFromEuler(euler);
          scl.set(1, 1, 1);
        }
        m4a.compose(vec, quat, scl);
        dolphinInst.setMatrixAt(i, m4a);
      }
      dolphinInst.instanceMatrix.needsUpdate = true;
    }
  }

  function getLifeState() {
    return {
      counts: { ...counts },
      dolphinEnabled,
      perches: perches.map((p) => ({ kind: p.kind, x: p.x, y: p.y, z: p.z })),
      migration: {
        active: migrationState.active,
        gate: migrationState.gate,
        progress: migrationState.progress,
        crossing: migrationState.crossing,
        leader: migrationLeader.slice(),
      },
    };
  }

  return { group, update, getLifeState, dispose: () => disposeAll(disposables) };
}
