import test from 'node:test';
import assert from 'node:assert/strict';
import { ShaderChunk } from 'three';
import { OCEAN_FRAGMENT_SHADER, OCEAN_VERTEX_SHADER } from '../src/scene/createOcean.js';
import {
  CSM_CASCADE_RANGES,
  PCSS_DEFAULTS,
  SHADOW_DRAW_CALL_BUDGET,
  SHADOW_FPS_BUDGET,
  SHADOW_QUALITY,
  buildPcssChunk,
  classifyCascade,
  computeCascadeBreaks,
  createCsmSplitCallback,
  createShadowUpdatePolicy,
  generateDiskOffsets,
  getShadowQualityConfig,
  selectCascades,
} from '../src/data/shadow.js';

test('F2a shadow tiers: High 3 cascades + PCSS, Medium 2 cascades PCFSoft, Low legacy 1024', () => {
  const high = getShadowQualityConfig('high');
  assert.equal(high.mode, 'csm');
  assert.equal(high.cascades, 3);
  assert.equal(high.pcss, true);
  assert.equal(high.shadowType, 'PCSS');
  assert.equal(high.cascadeMapSizes[0], 2048, 'near cascade keeps the 2048 map');
  assert.equal(high.maxFar, 150);

  const medium = getShadowQualityConfig('medium');
  assert.equal(medium.mode, 'csm');
  assert.equal(medium.cascades, 2);
  assert.equal(medium.pcss, false, 'Medium stays on PCFSoft');
  assert.equal(medium.shadowType, 'PCFSoft');

  const low = getShadowQualityConfig('low');
  assert.equal(low.mode, 'legacy');
  assert.equal(low.cascades, 1);
  assert.equal(low.cascadeMapSizes[0], 1024);
  assert.equal(getShadowQualityConfig('unknown'), SHADOW_QUALITY.medium);

  assert.deepEqual(CSM_CASCADE_RANGES.high, [
    [0, 25],
    [25, 65],
    [65, 150],
  ]);
  assert.equal(SHADOW_DRAW_CALL_BUDGET, 6);
  assert.equal(SHADOW_FPS_BUDGET, 0.1);
});

test('CSM split breaks are normalized to maxFar and feed the custom-split callback', () => {
  const breaks = computeCascadeBreaks(CSM_CASCADE_RANGES.high, 150);
  assert.equal(breaks.length, 3);
  assert.ok(Math.abs(breaks[0] - 25 / 150) < 1e-9);
  assert.ok(Math.abs(breaks[1] - 65 / 150) < 1e-9);
  assert.equal(breaks[2], 1);

  const target = [];
  createCsmSplitCallback(CSM_CASCADE_RANGES.high, 150)(3, 0.5, 150, target);
  assert.equal(target.length, 3);
  assert.deepEqual(target, breaks);
});

test('cascade classification assigns casters by overlap and caps multi-cascade draws', () => {
  const ranges = CSM_CASCADE_RANGES.high;
  assert.deepEqual(classifyCascade(2, 4, ranges), [0]);
  assert.deepEqual(classifyCascade(60, 70, ranges), [1, 2]);
  assert.deepEqual(classifyCascade(10, 140, ranges), [0, 1, 2]);

  // A huge object is capped at the 2 most-overlapping cascades.
  assert.deepEqual(selectCascades(10, 140, ranges, 2), [1, 2]);
  // Small objects keep their single cascade.
  assert.deepEqual(selectCascades(30, 32, ranges, 2), [1]);
});

test('shadow update policy throttles to the frame interval and reacts to sun/camera changes', () => {
  const policy = createShadowUpdatePolicy({ intervalFrames: 2, sunDotEpsilon: 1e-4, cameraMoveEpsilon: 0.01 });
  const sun = [0.5, 0.7, 0.2];
  const cam = { x: 10, y: 5, z: -3 };

  assert.equal(policy.shouldUpdate({ frame: 0, sunDirection: sun, cameraPosition: cam }), true, 'first update always renders');
  assert.equal(policy.shouldUpdate({ frame: 1, sunDirection: sun, cameraPosition: cam }), false, 'interval not elapsed');

  const movedSun = [0.51, 0.69, 0.2];
  assert.equal(policy.shouldUpdate({ frame: 2, sunDirection: movedSun, cameraPosition: cam }), true, 'sun change triggers');

  assert.equal(policy.shouldUpdate({ frame: 3, sunDirection: movedSun, cameraPosition: cam }), false);
  assert.equal(
    policy.shouldUpdate({ frame: 4, sunDirection: movedSun, cameraPosition: { x: 10.5, y: 5, z: -3 } }),
    true,
    'camera movement triggers',
  );
  assert.equal(
    policy.shouldUpdate({ frame: 6, sunDirection: movedSun, cameraPosition: { x: 10.5, y: 5, z: -3 } }),
    false,
    'static scene skips the shadow pass entirely',
  );
  assert.equal(
    policy.shouldUpdate({ frame: 7, sunDirection: movedSun, cameraPosition: { x: 10.5, y: 5, z: -3 }, force: true }),
    true,
    'force bypasses throttle',
  );
});

test('shadow update policy round-robins cascades so one frame refreshes one cascade', () => {
  const policy = createShadowUpdatePolicy({ cascades: 3, maxCascadesPerFrame: 1 });
  assert.deepEqual(policy.nextCascades(), [0]);
  assert.deepEqual(policy.nextCascades(), [1]);
  assert.deepEqual(policy.nextCascades(), [2]);
  assert.deepEqual(policy.nextCascades(), [0]);

  const wide = createShadowUpdatePolicy({ cascades: 3, maxCascadesPerFrame: 3 });
  assert.deepEqual(wide.nextCascades(), [0, 1, 2]);
});

test('PCSS chunk renames the stock sampler and emits the configured tap counts', () => {
  const chunk = buildPcssChunk(ShaderChunk.shadowmap_pars_fragment, {
    blockerSearchTaps: 8,
    pcfTaps: 16,
    searchRadiusTexels: 12,
    penumbraScale: 100,
    minPenumbraTexels: 1,
    maxPenumbraTexels: 8,
  });

  assert.ok(chunk.includes('float getShadowBase('), 'stock getShadow is renamed');
  assert.equal((chunk.match(/float getShadow\(/g) || []).length, 1, 'exactly one PCSS getShadow');
  assert.ok(chunk.includes('mix( 1.0, shadow, shadowIntensity )'), 'shadowIntensity semantics preserved');

  // 8 blocker taps + 16 variable PCF taps, all sampling the shadow map.
  const samples = (chunk.match(/texture2D\( shadowMap,/g) || []).length;
  assert.equal(samples, 8 + 16);
  assert.ok(chunk.includes('* 12.0;'));
  assert.ok(chunk.includes('* 100.0'));
  assert.ok(chunk.includes('clamp( penumbra, 1.00, 8.00 )'));
  assert.ok(chunk.includes('shadow = lit / 16.0'));

  assert.equal(PCSS_DEFAULTS.blockerSearchTaps, 8);
  assert.equal(PCSS_DEFAULTS.pcfTaps, 16);
});

test('ocean glint shadow follows the CSM cascade containing the fragment', () => {
  assert.ok(OCEAN_VERTEX_SHADER.includes('varying float vViewDepth;'));
  assert.ok(OCEAN_VERTEX_SHADER.includes('vViewDepth = -( viewMatrix * worldPosition ).z;'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('varying float vViewDepth;'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('uniform vec2 uCascadeBreaks;'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('uniform float uShadowFar;'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('#if NUM_DIR_LIGHT_SHADOWS > 2'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('#if NUM_DIR_LIGHT_SHADOWS > 1'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('directionalShadowMap[2]'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('vDirectionalShadowCoord[1]'));
});

test('disk offsets are deterministic, unique and inside the unit disk', () => {
  const a = generateDiskOffsets(8);
  const b = generateDiskOffsets(8);
  assert.deepEqual(a, b);
  assert.equal(a.length, 8);
  const seen = new Set(a.map((o) => o.join(',')));
  assert.equal(seen.size, 8);
  for (const [x, y] of a) {
    assert.ok(x * x + y * y <= 1.0001);
  }
});
