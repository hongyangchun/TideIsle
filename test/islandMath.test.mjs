import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CREEK_POINTS,
  FOOTPATH_POINTS,
  ISLAND_WORLD_SPAN,
  LANDMARKS,
  TIDE_POOLS,
  bakeIslandHeightField,
  createRng,
  getBiome,
  getCreekProximity,
  getFootpathMask,
  getIslandHeight,
  getSeaArchInfo,
  getSurfaceZone,
  getTerrainHeight,
  getTidePoolInfo,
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

test('getTerrainHeight aliases getIslandHeight identically', () => {
  assert.equal(getTerrainHeight, getIslandHeight);
  assert.equal(getTerrainHeight(LANDMARKS.summit.x, LANDMARKS.summit.z), getIslandHeight(LANDMARKS.summit.x, LANDMARKS.summit.z));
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

test('Surface zone classifier exposes rich coastal diorama zones', () => {
  const zones = new Set();
  for (let x = -45; x <= 45; x += 2) {
    for (let z = -35; z <= 35; z += 2) {
      zones.add(getSurfaceZone(x, z).zone);
    }
  }
  for (const required of ['deepWater', 'shallowWater', 'wetSand', 'drySand', 'grass', 'cliff', 'peak', 'creek', 'footpath']) {
    assert.ok(zones.has(required), `missing surface zone: ${required}`);
  }
  assert.equal(getSurfaceZone(LANDMARKS.tidePool.x, LANDMARKS.tidePool.z).zone, 'tidePool');
});

test('Key island landmarks sit at sensible land or sea elevations', () => {
  assert.ok(getIslandHeight(LANDMARKS.lighthouse.x, LANDMARKS.lighthouse.z) > 9.5);
  assert.ok(getIslandHeight(LANDMARKS.campfire.x, LANDMARKS.campfire.z) > 1.0);
  assert.ok(getIslandHeight(LANDMARKS.jettyStart.x, LANDMARKS.jettyStart.z) > 0.0);
  assert.ok(getIslandHeight(LANDMARKS.jettyEnd.x, LANDMARKS.jettyEnd.z) < -1.0);
  assert.ok(getIslandHeight(LANDMARKS.boat.x, LANDMARKS.boat.z) < -1.0);
  assert.ok(getIslandHeight(LANDMARKS.summit.x, LANDMARKS.summit.z) > 20.0);
  // Sprint 1 asymmetric multi-peak, waterfall, sand spit, sea arch & tide pools
  assert.ok(getIslandHeight(LANDMARKS.eastSpur.x, LANDMARKS.eastSpur.z) > 16.0);
  assert.ok(getIslandHeight(LANDMARKS.waterfallTop.x, LANDMARKS.waterfallTop.z) > 12.0);
  assert.ok(getIslandHeight(LANDMARKS.sandSpit.x, LANDMARKS.sandSpit.z) > 0.6);
  assert.ok(getIslandHeight(LANDMARKS.sandSpit.x, LANDMARKS.sandSpit.z) < 2.6);
});

test('Creek channel descends monotonically into the bay with carved bed below water surface', () => {
  for (let i = 0; i < CREEK_POINTS.length; i += 1) {
    const pt = CREEK_POINTS[i];
    const bedY = getIslandHeight(pt.x, pt.z);
    assert.ok(
      bedY < pt.waterY,
      `Creek point ${i} (${pt.x}, ${pt.z}) bed (${bedY.toFixed(2)}) should sit below waterY (${pt.waterY})`,
    );
    if (i > 0) {
      assert.ok(pt.waterY < CREEK_POINTS[i - 1].waterY, `Creek waterY must descend at index ${i}`);
    }
    assert.ok(getCreekProximity(pt.x, pt.z).wetness > 0.8);
  }
});

test('Sea arch spans open seawater tunnel while tide pools and footpath sample cleanly', () => {
  const arch = getSeaArchInfo();
  const centerBed = getIslandHeight(arch.center.x, arch.center.z);
  assert.ok(centerBed < -1.0, `Expected open ocean channel beneath sea arch, got ${centerBed.toFixed(2)}`);
  assert.ok(arch.crownHeight > 6.5 && arch.tunnelClearance > 4.0);

  for (const tp of TIDE_POOLS) {
    const info = getTidePoolInfo(tp.x, tp.z);
    assert.equal(info.inPool, true);
    assert.ok(getIslandHeight(tp.x, tp.z) < tp.waterY, 'Tide pool bed must sit below pool waterY');
  }

  for (const fp of FOOTPATH_POINTS) {
    assert.ok(getFootpathMask(fp.x, fp.z) > 0.5, `Footpath mask should be active at (${fp.x}, ${fp.z})`);
  }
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

test('bakeIslandHeightField produces valid RGBA byte texture with bathymetry, creek plume, and rocky piers', () => {
  const baked = bakeIslandHeightField(64, ISLAND_WORLD_SPAN);
  assert.equal(baked.data.length, 64 * 64 * 4);
  assert.ok(baked.minH < 0 && baked.maxH > 20);
  // Alpha channel always 255
  assert.equal(baked.data[3], 255);
  assert.equal(baked.data[baked.data.length - 1], 255);

  // Verify creek mouth green channel (foam plume) and sea arch pier blue channel (rock surf) are non-zero
  let maxGreen = 0;
  let maxBlue = 0;
  for (let i = 0; i < baked.data.length; i += 4) {
    if (baked.data[i + 1] > maxGreen) maxGreen = baked.data[i + 1];
    if (baked.data[i + 2] > maxBlue) maxBlue = baked.data[i + 2];
  }
  assert.ok(maxGreen > 120, `expected creek outflow plume in G channel, got max=${maxGreen}`);
  assert.ok(maxBlue > 180, `expected rocky surf mask in B channel, got max=${maxBlue}`);
});
