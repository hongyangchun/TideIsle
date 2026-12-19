import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QUALITY_TIERS,
  computeEffectiveDpr,
  createAdaptiveQualityController,
  detectQualityTier,
  getQualityConfig,
} from '../src/data/quality.js';

test('detectQualityTier selects high on desktop, low on mobile, and medium on tablet/touch', () => {
  assert.equal(
    detectQualityTier({ width: 1440, height: 900, devicePixelRatio: 2, isTouch: false, hardwareConcurrency: 8 }),
    'high',
  );
  assert.equal(
    detectQualityTier({ width: 390, height: 844, devicePixelRatio: 3, isTouch: true, userAgent: 'iPhone Mobile' }),
    'low',
  );
  assert.equal(
    detectQualityTier({ width: 1024, height: 768, devicePixelRatio: 2, isTouch: true, hardwareConcurrency: 6 }),
    'medium',
  );
});

test('getQualityConfig returns valid rendering budgets and disables heavy postprocessing on low tier', () => {
  const high = getQualityConfig('high');
  const low = getQualityConfig('low');
  const fallback = getQualityConfig('unknown-tier');

  assert.equal(high.usePostProcessing, true);
  assert.equal(high.bloomEnabled, true);
  assert.ok(high.shadowMapSize >= 2048);
  assert.ok(high.terrainSegments > low.terrainSegments);

  assert.equal(low.usePostProcessing, false);
  assert.equal(low.bloomEnabled, false);
  assert.ok(low.shadowMapSize <= 1024);

  assert.equal(fallback, QUALITY_TIERS.medium);
});

test('computeEffectiveDpr clamps high DPR values and respects adaptive scale factor', () => {  const high = getQualityConfig('high');
  const low = getQualityConfig('low');

  assert.equal(computeEffectiveDpr(3, high, 1.0), 2.0);
  assert.equal(computeEffectiveDpr(3, low, 1.0), 1.5);
  assert.ok(computeEffectiveDpr(2, high, 0.78) < 1.6);
  assert.equal(computeEffectiveDpr(1, high, 0.5), 1);
});

test('createAdaptiveQualityController steps down only on sustained low FPS and recovers smoothly', () => {
  const ctrl = createAdaptiveQualityController(getQualityConfig('high'));

  // Transient single low frame should not immediately thrash quality
  assert.equal(ctrl.evaluate(32).changed, false);
  assert.equal(ctrl.evaluate(58).changed, false);

  // 4 consecutive low FPS windows trigger DPR trim first
  let last = null;
  for (let i = 0; i < 4; i += 1) last = ctrl.evaluate(30);
  assert.equal(last.changed, true);
  assert.ok(last.dprScale < 1.0);
  assert.equal(last.bloomActive, true);

  // Another 4 consecutive low windows disable bloom
  for (let i = 0; i < 4; i += 1) last = ctrl.evaluate(28);
  assert.equal(last.changed, true);
  assert.equal(last.bloomActive, false);

  // Sustained high FPS restores bloom first, then DPR
  for (let i = 0; i < 8; i += 1) last = ctrl.evaluate(60);
  assert.equal(last.changed, true);
  assert.equal(last.bloomActive, true);
});

test('F7 close-up DoF is enabled on High only and never on Medium/Low', () => {
  assert.equal(getQualityConfig('high').dofEnabled, true);
  assert.equal(getQualityConfig('medium').dofEnabled, false);
  assert.equal(getQualityConfig('low').dofEnabled, false);
  // Low disables post-processing entirely, so DoF cannot run there regardless.
  assert.equal(getQualityConfig('low').usePostProcessing, false);
});
