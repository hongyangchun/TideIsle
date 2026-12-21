import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ANEMONE_PLACEMENTS,
  DOLPHIN_CONFIG,
  FISH_ORBITS,
  FISH_SCHOOLS,
  LIFE2_COUNTS,
  MIGRATION_CONFIG,
  PERCHED_GULL_PERCHES,
  SNAIL_PLACEMENTS,
  createMeteorStateBuffer,
  createMigrationStateBuffer,
  getDolphinLeapState,
  getFishSchoolBedY,
  getLifeAmbienceCounts,
  getMeteorSlot,
  getMeteorState,
  getMigrationBirdSlot,
  getMigrationGate,
  getMigrationStart,
  getMigrationState,
  isDolphinEnabled,
  isMeteorHour,
  sampleMigrationPath,
} from '../src/data/lifeAmbience.js';
import { LANDMARKS, TIDE_POOLS, getIslandHeight, getSeaArchInfo } from '../src/data/islandMath.js';

// ============================================================================
// Counts / quality scaling
// ============================================================================

test('life-2 counts follow the plan budgets and scale down on Low', () => {
  const high = getLifeAmbienceCounts('high');
  assert.ok(high.perchedGulls >= 5 && high.perchedGulls <= 6, `perchedGulls ${high.perchedGulls}`);
  assert.ok(high.migrationBirds >= 9 && high.migrationBirds <= 13, `migrationBirds ${high.migrationBirds}`);
  assert.ok(high.anemones >= 6 && high.anemones <= 8, `anemones ${high.anemones}`);
  assert.equal(high.snails, 20);
  assert.ok(high.fish >= 40 && high.fish <= 60, `fish ${high.fish}`);
  assert.equal(getLifeAmbienceCounts('low').fish, 20, 'Low keeps the plan\'s 20-fish school');
  assert.ok(getLifeAmbienceCounts('low').migrationBirds >= 9);
  assert.equal(getLifeAmbienceCounts('unknown').fish, LIFE2_COUNTS.medium.fish, 'unknown tier falls back to Medium');
});

// ============================================================================
// Perched gulls
// ============================================================================

test('six perched-gull anchors cover piling / roof ridge / arch crown / lighthouse rail', () => {
  assert.equal(PERCHED_GULL_PERCHES.length, 6);
  const kinds = new Set(PERCHED_GULL_PERCHES.map((p) => p.kind));
  for (const kind of ['piling', 'roof-ridge', 'arch-crown', 'lighthouse-rail']) {
    assert.ok(kinds.has(kind), `missing perch kind ${kind}`);
  }

  const arch = getSeaArchInfo();
  const jetty = [LANDMARKS.jettyStart, LANDMARKS.jettyEnd];
  for (const perch of PERCHED_GULL_PERCHES) {
    assert.ok(Number.isFinite(perch.x) && Number.isFinite(perch.y) && Number.isFinite(perch.z));
    // Every perch sits above the terrain below it (never buried in a hill).
    assert.ok(perch.y > getIslandHeight(perch.x, perch.z) + 0.2, `${perch.kind} perch below terrain`);
    if (perch.kind === 'piling') {
      const dStart = Math.hypot(perch.x - jetty[0].x, perch.z - jetty[0].z);
      const dEnd = Math.hypot(perch.x - jetty[1].x, perch.z - jetty[1].z);
      const span = Math.hypot(jetty[1].x - jetty[0].x, jetty[1].z - jetty[0].z) + 2;
      assert.ok(dStart < span && dEnd < span, 'piling perch outside the jetty footprint');
    } else if (perch.kind === 'roof-ridge') {
      assert.ok(Math.hypot(perch.x - LANDMARKS.cottage.x, perch.z - LANDMARKS.cottage.z) < 0.01);
    } else if (perch.kind === 'arch-crown') {
      assert.ok(Math.hypot(perch.x - arch.center.x, perch.z - arch.center.z) < 0.01);
      assert.ok(perch.y > arch.crownHeight, 'arch perch must sit on top of the crown');
    } else if (perch.kind === 'lighthouse-rail') {
      const r = Math.hypot(perch.x - LANDMARKS.lighthouse.x, perch.z - LANDMARKS.lighthouse.z);
      assert.ok(Math.abs(r - 2.36) < 0.02, `rail perch radius ${r} != gallery rail 2.36`);
    }
  }
});

// ============================================================================
// Migratory V flock
// ============================================================================

test('migration gate is dusk/dawn-only: open at the horizon, closed at noon and deep night', () => {
  assert.equal(getMigrationGate(0), 1);
  assert.equal(getMigrationGate(0.8), 0, 'noon must close the gate');
  assert.equal(getMigrationGate(-0.6), 0, 'deep night must close the gate');
  assert.ok(getMigrationGate(-0.1) > 0.5, 'dusk/dawn twilight stays open');
  assert.ok(getMigrationGate(0.09) < 0.2, 'fades out as the sun rises');
  assert.equal(getMigrationGate(Number.NaN), 0);
});

test('migration crossings are 45-70 s apart and never allocate in the hot path', () => {
  for (let i = 0; i < 60; i += 1) {
    const gap = getMigrationStart(i + 1) - getMigrationStart(i);
    assert.ok(gap >= MIGRATION_CONFIG.minInterval - 1e-9 && gap <= MIGRATION_CONFIG.maxInterval + 1e-9, `gap ${gap} at ${i}`);
  }
  const out = createMigrationStateBuffer();
  const first = getMigrationState(100, 0, out);
  assert.equal(first, out, 'state is written into the caller buffer');
  const progressA = out.progress;
  getMigrationState(101.5, 0, out);
  assert.ok(out.progress >= progressA, 'progress advances within a crossing');
  assert.equal(out.active, true);
  getMigrationState(100, 0.9, out);
  assert.equal(out.active, false, 'daylight gate hides the flock');
});

test('migration Bezier corridors stay high above the island and start/end at their anchors', () => {
  const sample = { position: [0, 0, 0], tangent: [0, 0, 0] };
  for (let p = 0; p < MIGRATION_CONFIG.paths.length; p += 1) {
    const path = MIGRATION_CONFIG.paths[p];
    sampleMigrationPath(p, 0, sample);
    assert.deepEqual(sample.position.map((n) => Math.round(n * 1000) / 1000), path.from);
    sampleMigrationPath(p, 1, sample);
    assert.deepEqual(sample.position.map((n) => Math.round(n * 1000) / 1000), path.to);
    for (let k = 0; k <= 10; k += 1) {
      sampleMigrationPath(p, k / 10, sample);
      assert.ok(sample.position[1] > 25, `corridor ${p} dips to y=${sample.position[1]}`);
    }
  }
  const slot = [0, 0, 0];
  getMigrationBirdSlot(0, slot);
  assert.ok(slot.every((v) => v === 0), 'leader flies the path');
  getMigrationBirdSlot(1, slot);
  const leftSide = slot[2];
  getMigrationBirdSlot(2, slot);
  assert.ok(leftSide * slot[2] < 0, 'the V opens on both sides of the leader');
  assert.ok(slot[0] < 0, 'wing birds trail behind the leader');
});

// ============================================================================
// Meteors
// ============================================================================

test('meteor window is 21:00-03:00 and slots land in the 14-38 s band', () => {
  assert.equal(isMeteorHour(22), true);
  assert.equal(isMeteorHour(2.5), true);
  assert.equal(isMeteorHour(12), false);
  assert.equal(isMeteorHour(4), false);
  assert.equal(isMeteorHour(-1), true, 'negative hours wrap to 23:00');
  const a = {};
  const b = {};
  for (let i = 0; i < 80; i += 1) {
    getMeteorSlot(i, a);
    getMeteorSlot(i + 1, b);
    const gap = 26 + b.start - a.start;
    assert.ok(gap >= 14 && gap <= 38, `meteor gap ${gap} at slot ${i}`);
  }
});

test('meteor state is night-gated, deterministic and allocation-free', () => {
  const out = createMeteorStateBuffer();
  const ref = getMeteorState(123.45, 23, 1, out);
  assert.equal(ref, out);
  const copy = { active: out.active, fade: out.fade, head: out.head.slice(), tail: out.tail.slice() };
  getMeteorState(123.45, 23, 1, out);
  assert.equal(out.active, copy.active);
  assert.equal(out.fade, copy.fade);
  assert.deepEqual(out.head, copy.head);

  let activeSamples = 0;
  for (let t = 0; t < 400; t += 0.05) {
    getMeteorState(t, 23, 1, out);
    if (out.active) {
      activeSamples += 1;
      assert.ok(out.fade >= 0 && out.fade <= 1);
      assert.ok(Math.abs(Math.hypot(...out.head) - 1) < 1e-6, 'head stays on the unit sky sphere');
      assert.ok(Math.abs(Math.hypot(...out.tail) - 1) < 1e-6, 'tail stays on the unit sky sphere');
    }
  }
  assert.ok(activeSamples > 0, 'meteors must fire at night');
  assert.ok(activeSamples * 0.05 < 400 * 0.1, 'meteors stay low-probability');
  for (let t = 0; t < 200; t += 0.7) {
    getMeteorState(t, 12, 0, out);
    assert.equal(out.active, false, 'no meteors by day');
  }
});

// ============================================================================
// Tide-pool ecology
// ============================================================================

test('anemones and snails sit on the tide-pool rims (inside the rock ring)', () => {
  assert.ok(ANEMONE_PLACEMENTS.length >= 8, 'placement table covers the 6-8 anemone budget');
  assert.equal(SNAIL_PLACEMENTS.length, 20);
  for (const spot of [...ANEMONE_PLACEMENTS, ...SNAIL_PLACEMENTS]) {
    const pool = TIDE_POOLS.reduce((best, p) =>
      Math.hypot(spot.x - p.x, spot.z - p.z) < Math.hypot(spot.x - best.x, spot.z - best.z) ? p : best,
    );
    const norm = Math.hypot((spot.x - pool.x) / pool.rx, (spot.z - pool.z) / pool.rz);
    assert.ok(norm < 1.45, `placement ${norm.toFixed(2)} pool radii from the pool centre`);
    const y = spot.y ?? spot.bedY;
    assert.ok(Number.isFinite(y) && y > -1 && y < 4, `placement y ${y}`);
  }
});

// ============================================================================
// Fish schools
// ============================================================================

test('fish schools sit on shallow shelves and the orbit table covers the High budget', () => {
  assert.equal(FISH_SCHOOLS.length, 2);
  assert.ok(FISH_ORBITS.length >= LIFE2_COUNTS.high.fish);
  for (const school of FISH_SCHOOLS) {
    const bed = getFishSchoolBedY(school);
    assert.ok(bed < -0.15 && bed > -1.2, `${school.id} seabed ${bed} is not a shallow shelf`);
  }
  for (const orbit of FISH_ORBITS) {
    assert.ok(orbit.school >= 0 && orbit.school < FISH_SCHOOLS.length);
    assert.ok(orbit.ax > 0 && orbit.az > 0 && orbit.ay > 0);
    assert.ok(orbit.sx > 0 && orbit.sz > 0 && orbit.sy > 0);
  }
});

// ============================================================================
// Dolphin pod (implemented, default off)
// ============================================================================

test('dolphin pod is implemented but disabled by default; leap is a bounded arc', () => {
  assert.equal(DOLPHIN_CONFIG.enabled, false);
  assert.equal(isDolphinEnabled(), false);
  const out = { position: [0, 0, 0], pitch: 0, visible: false };
  let peak = 0;
  for (let t = 0; t < DOLPHIN_CONFIG.cycle; t += 0.02) {
    getDolphinLeapState(t, 0, out);
    if (!out.visible) {
      assert.equal(out.position[1], 0);
      continue;
    }
    assert.ok(out.position[1] >= 0);
    peak = Math.max(peak, out.position[1]);
  }
  assert.ok(Math.abs(peak - DOLPHIN_CONFIG.leapHeight) < 0.05, `leap peak ${peak}`);
});

// ============================================================================
// Scene registration (headless build)
// ============================================================================

const { createLifeAmbience } = await import('../src/scene/createLifeAmbience.js');

test('life-2 scene registers exactly six instanced batches (draw-call budget) and no dolphin by default', () => {
  const life = createLifeAmbience({ quality: { tier: 'high' } });
  const batches = [];
  life.group.traverse((o) => {
    if (o.isInstancedMesh) batches.push(o);
  });
  assert.equal(batches.length, 6, 'draw-call budget: six instanced batches');
  assert.deepEqual(
    batches.map((b) => b.name).sort(),
    ['MigratoryVFlock', 'NearShoreFish', 'PerchedGullBodies', 'PerchedGullHeads', 'TidePoolAnemones', 'TidePoolSnails'],
  );
  for (const b of batches) {
    assert.ok(b.count > 0, `${b.name} has zero instances`);
    assert.equal(b.instanceMatrix.count, b.count, `${b.name} matrix/instance count mismatch`);
  }
  assert.equal(life.group.getObjectByName('DolphinPod'), undefined, 'dolphin pod is off by default');

  // A live update with an open migration gate and a half-full tide must not throw
  // and must keep the batch counts stable.
  life.update(30, { sunElevation: 0, nightFactor: 0.4, hours: 18 }, 0.15);
  assert.equal(life.group.getObjectByName('MigratoryVFlock').visible, true);
  assert.equal(batches.length, 6);
});

test('Low tier trims the fish school to 20 while keeping every batch instanced', () => {
  const life = createLifeAmbience({ quality: { tier: 'low' } });
  assert.equal(life.group.getObjectByName('NearShoreFish').count, 20);
  let instanced = 0;
  life.group.traverse((o) => {
    if (o.isInstancedMesh) instanced += 1;
  });
  assert.equal(instanced, 6);
});
