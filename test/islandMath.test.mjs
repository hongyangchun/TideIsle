import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ISLAND_WORLD_SPAN,
  LANDMARKS,
  bakeIslandHeightField,
  createRng,
  getBiome,
  getIslandHeight,
  getWaveHeight,
} from '../src/data/islandMath.js';

test('createRng produces deterministic sequence for same seed', () => {
  const r1 = createRng(42);
  const r2 = createRng(42);
  for (let i = 0; i < 10; i += 1) {
    const a = r1();
    const b = r2();
    assert.equal(a, b);
    assert.ok(a >= 0 && a < 1);
  }
});

test('Island heightfield contains sand, grass, rock/peak, and surrounding sea biomes', () => {
  const found = new Set();
  for (let x = -75; x <= 75; x += 3) {
    for (let z = -75; z <= 75; z += 3) {
      found.add(getBiome(x, z).name);
    }
  }
  assert.ok(found.has('deepWater'), 'missing deepWater');
  assert.ok(found.has('sand'), 'missing sand');
  assert.ok(found.has('grass'), 'missing grass');
  assert.ok(found.has('rock') || found.has('peak'), 'missing rock/peak');
});

test('Key island landmarks sit at sensible land or sea elevations', () => {
  assert.ok(getIslandHeight(LANDMARKS.lighthouse.x, LANDMARKS.lighthouse.z) > 9.5);
  assert.ok(getIslandHeight(LANDMARKS.campfire.x, LANDMARKS.campfire.z) > 1.0);
  assert.ok(getIslandHeight(LANDMARKS.jettyStart.x, LANDMARKS.jettyStart.z) > 0.0);
  assert.ok(getIslandHeight(LANDMARKS.jettyEnd.x, LANDMARKS.jettyEnd.z) < -1.0);
  assert.ok(getIslandHeight(LANDMARKS.boat.x, LANDMARKS.boat.z) < -1.0);
  assert.ok(getIslandHeight(LANDMARKS.summit.x, LANDMARKS.summit.z) > 20.0);
});

test('getWaveHeight dampens amplitude smoothly in shallow water vs deep ocean', () => {
  let maxDeep = 0;
  let maxShallow = 0;
  for (let t = 0; t < 12; t += 0.25) {
    maxDeep = Math.max(maxDeep, Math.abs(getWaveHeight(40, 40, t, -8.0)));
    maxShallow = Math.max(maxShallow, Math.abs(getWaveHeight(40, 40, t, -0.2)));
  }
  assert.ok(maxDeep > maxShallow * 1.8, `expected deep wave (${maxDeep}) > shallow (${maxShallow})`);
});

test('bakeIslandHeightField produces valid RGBA byte texture data', () => {
  const baked = bakeIslandHeightField(32, ISLAND_WORLD_SPAN);
  assert.equal(baked.data.length, 32 * 32 * 4);
  assert.ok(baked.minH < 0 && baked.maxH > 20);
  // Alpha channel always 255
  assert.equal(baked.data[3], 255);
  assert.equal(baked.data[baked.data.length - 1], 255);
});
