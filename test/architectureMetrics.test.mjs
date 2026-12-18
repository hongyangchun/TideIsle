import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ARCH_METRICS,
  computeStairFlight,
  computePilingMetrics,
  computeRailingPostCount,
  classifyPathSlope,
  planShingleGrid,
} from '../src/data/architectureMetrics.js';
import {
  LANDMARKS,
  FOOTPATH_POINTS,
  BRANCH_FOOTPATHS,
  getFootpathMask,
} from '../src/data/islandMath.js';

test('computeStairFlight produces ergonomic risers within architectural module', () => {
  for (const rise of [0.37, 0.88, 1.0, 3.46, 6.06]) {
    const flight = computeStairFlight(rise);
    assert.ok(flight.stepCount >= 2, `rise ${rise} should need multiple steps`);
    assert.ok(
      flight.riser >= ARCH_METRICS.RISER_MIN - 1e-6 && flight.riser <= ARCH_METRICS.RISER_MAX + 1e-6,
      `rise ${rise} riser ${flight.riser} outside ${ARCH_METRICS.RISER_MIN}-${ARCH_METRICS.RISER_MAX}`,
    );
    assert.ok(flight.riser <= ARCH_METRICS.RISER_MAX);
  }
  assert.equal(computeStairFlight(0.01).stepCount, 0);
});

test('computePilingMetrics grounds every piling below the seabed and below deck', () => {
  const deepWater = computePilingMetrics(1.33, -7.84);
  assert.equal(deepWater.grounded, true);
  assert.ok(deepWater.bottomY <= -7.84 - ARCH_METRICS.PILING_EMBED_DEPTH + 1e-6);
  assert.ok(deepWater.bottomY < 1.33 - 0.8);
  assert.ok(Math.abs(deepWater.centerY - (deepWater.topY + deepWater.bottomY) * 0.5) < 1e-9);

  const upland = computePilingMetrics(1.98, 1.6);
  assert.equal(upland.grounded, true);
  assert.ok(upland.bottomY <= 1.6 - ARCH_METRICS.PILING_EMBED_DEPTH + 1e-6);
});

test('computeRailingPostCount and classifyPathSlope follow safety thresholds', () => {
  assert.equal(computeRailingPostCount(0), 2);
  assert.ok(computeRailingPostCount(4.0, 1.15) >= 5);
  assert.equal(classifyPathSlope(4, 0.1).mode, 'flat');
  assert.equal(classifyPathSlope(4, 0.8).mode, 'gentle');
  assert.equal(classifyPathSlope(4, 2.0).mode, 'stairs');
});

test('relocated creek-mouth bridge anchor matches footpath and stick to islandMath single source', () => {
  assert.deepEqual(LANDMARKS.creekBridge, { x: -7.3, z: 20.3 });
  assert.ok(getFootpathMask(LANDMARKS.creekBridge.x, LANDMARKS.creekBridge.z) > 0.6);
  for (const fp of FOOTPATH_POINTS) {
    assert.ok(getFootpathMask(fp.x, fp.z) > 0.5, `Main footpath point (${fp.x}, ${fp.z}) must have active path mask`);
  }
});

test('branch footpaths connect every landmark and main path no longer clips building footprints', () => {
  for (const [name, points] of Object.entries(BRANCH_FOOTPATHS)) {
    assert.ok(points.length >= 2, `Branch ${name} needs at least two points`);
    for (const p of points) {
      assert.ok(getFootpathMask(p.x, p.z) > 0.5, `Branch ${name} point (${p.x}, ${p.z}) must have active mask`);
    }
  }
  const minDistance = (landmark) =>
    Math.min(...FOOTPATH_POINTS.map((p) => Math.hypot(p.x - landmark.x, p.z - landmark.z)));
  assert.ok(minDistance(LANDMARKS.cottage) > 2.4, 'Main path must route outside Keeper Cottage walls');
  assert.ok(minDistance(LANDMARKS.lighthouse) > 3.9, 'Main path must stop outside lighthouse plinth');
  assert.ok(minDistance(LANDMARKS.fisherHouse) > 2.2, 'Main path must not clip Fisherman House');
  assert.ok(minDistance(LANDMARKS.coveHouse) > 2.2, 'Main path must not clip Cove House');
});

test('F3 planShingleGrid: staggered bond covers the slope with overlapping rows', () => {
  const grid = planShingleGrid({ acrossLen: 6.15, slopeLen: 2.95, tileWidth: 0.34, rowPitch: 0.28, tileLength: 0.42, margin: 0.06 });
  assert.equal(grid.cols, 18, '6.03m usable width / 0.34m tile');
  assert.equal(grid.rows, 10, 'rows sized so the last row reaches the eave');
  assert.ok(Math.abs(grid.stepX * grid.cols - grid.spanAcross) < 1e-9, 'columns exactly span the usable width');
  assert.ok(grid.pitch < grid.tileLength, 'rows must overlap (pitch < tile length)');
  assert.ok(grid.overlap > 0.1 && grid.overlap < 0.2, `expected ~0.15m overlap, got ${grid.overlap}`);
  assert.equal(grid.stagger, 0.5, 'alternate rows offset by half a tile');
  assert.equal(grid.tiles, grid.rows * grid.cols);
  assert.ok(Math.abs((grid.rows - 1) * grid.pitch + grid.tileLength - grid.spanSlope) < 1e-9, 'first to last row exactly covers the slope');
});

test('F3 planShingleGrid: degenerate slopes stay finite with at least one tile', () => {
  for (const opts of [
    { acrossLen: 0, slopeLen: 0 },
    { acrossLen: 0.05, slopeLen: 0.05 },
    { acrossLen: 2, slopeLen: 0.1 },
    { acrossLen: Number.NaN, slopeLen: Number.NaN },
    { acrossLen: 3, slopeLen: 1, rowPitch: 5, tileLength: 0.4 },
  ]) {
    const grid = planShingleGrid(opts);
    assert.ok(grid.cols >= 1 && grid.rows >= 1);
    assert.ok(Number.isFinite(grid.stepX) && Number.isFinite(grid.pitch));
    assert.ok(grid.overlap >= 0, 'overlap never goes negative');
    assert.ok(grid.tiles >= 1);
  }
});
