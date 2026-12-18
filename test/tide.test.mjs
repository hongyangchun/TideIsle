import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  TIDE_CONFIG,
  createTideStateBuffer,
  getTideExtrema,
  getTidePoolState,
  getTideState,
} from '../src/data/tide.js';
import {
  CREEK_POINTS,
  LANDMARKS,
  TIDE_POOLS,
  getWaveHeight,
} from '../src/data/islandMath.js';
import {
  WATERFALL_SPEC,
  getWaterfallProfile,
} from '../src/data/waterfall.js';
import { OCEAN_VERTEX_SHADER, OCEAN_FRAGMENT_SHADER, createOcean } from '../src/scene/createOcean.js';
import { WATERFALL_FRAGMENT_SHADER, WATERFALL_VERTEX_SHADER, TIDE_POOL_FRAGMENT_SHADER } from '../src/scene/createLandforms.js';
import { createTerrain } from '../src/scene/createTerrain.js';
import { computeCelestialState, createCelestialStateBuffer, formatTime } from '../src/data/dayNight.js';
import { formatTideReadout } from '../src/ui/hud.js';

test('M2-5 tide: pure curve hits configurable high/low extrema at period phase offsets', () => {
  const ext = getTideExtrema(TIDE_CONFIG);
  assert.equal(ext.highLevel, 0.32);
  assert.equal(ext.lowLevel, -0.32);
  assert.ok(Math.abs(ext.periodHours - 12.42) < 1e-9);

  // Default phase pinned to 10:00: a phase mutation (10 -> 9) must be caught here,
  // not only by the custom-config case below (review P2-4).
  assert.equal(TIDE_CONFIG.phaseOffsetHours, 10, 'default first high tide is 10:00');
  const extDefault = getTideExtrema();
  assert.ok(Math.abs(extDefault.highHours - 10) < 1e-9, `default high tide hour ${extDefault.highHours}`);
  assert.ok(Math.abs(extDefault.highHourOffset - 10) < 1e-9, `default high tide offset ${extDefault.highHourOffset}`);
  assert.ok(Math.abs(extDefault.lowHours - 3.79) < 1e-9, `default low tide hour ${extDefault.lowHours}`);
  // Same instants as the README/HUD wording: 10:00 high, 16:12 low, 22:25 second high.
  const unwrappedLow = extDefault.lowHours + TIDE_CONFIG.periodHours;
  const secondHigh = extDefault.highHours + TIDE_CONFIG.periodHours;
  assert.ok(Math.abs(unwrappedLow - 16.21) < 1e-9, `unwrapped low tide ${unwrappedLow}`);
  assert.ok(Math.abs(secondHigh - 22.42) < 1e-9, `second high tide ${secondHigh}`);
  assert.equal(formatTime(extDefault.highHours), '10:00');
  assert.equal(formatTime(extDefault.lowHours), '03:47');
  assert.equal(formatTime(unwrappedLow), '16:12');
  assert.equal(formatTime(secondHigh), '22:25');

  const high = getTideState(ext.highHours);
  const low = getTideState(ext.lowHours);
  assert.ok(Math.abs(high.level - ext.highLevel) < 1e-9, `high level ${high.level}`);
  assert.ok(Math.abs(low.level - ext.lowLevel) < 1e-9, `low level ${low.level}`);
  assert.equal(high.state, 'high');
  assert.equal(low.state, 'low');
  assert.equal(high.isHigh, true);
  assert.equal(low.isLow, true);

  // Periodicity: one full tidal period later the curve repeats.
  for (const delta of [0, 0.9, 3.1, 6.2]) {
    const a = getTideState(2 + delta);
    const b = getTideState(2 + delta + TIDE_CONFIG.periodHours);
    assert.ok(Math.abs(a.level - b.level) < 1e-9, `period repeat at delta=${delta}`);
  }
});

test('M2-5 tide: phase direction (rising / falling) follows the derivative of the curve', () => {
  const ext = getTideExtrema(TIDE_CONFIG);
  // A quarter period before high tide the water is rising; after it is falling.
  const beforeHigh = getTideState(ext.highHours - TIDE_CONFIG.periodHours * 0.25);
  const afterHigh = getTideState(ext.highHours + TIDE_CONFIG.periodHours * 0.25);
  assert.equal(beforeHigh.state, 'rising');
  assert.equal(beforeHigh.rising, true);
  assert.equal(afterHigh.state, 'falling');
  assert.equal(afterHigh.falling, true);

  // Rate sign and finite-difference slope agree across a sweep.
  for (let i = 0; i < 24; i += 1) {
    const h = i * 0.5;
    const s = getTideState(h);
    assert.ok(s.level >= TIDE_CONFIG.lowLevel - 1e-9 && s.level <= TIDE_CONFIG.highLevel + 1e-9);
    assert.ok(s.normalized >= 0 && s.normalized <= 1);
    const eps = 1e-4;
    const finite = (getTideState(h + eps).level - getTideState(h - eps).level) / (2 * eps);
    assert.ok(Math.abs(finite - s.rate) < 1e-3, `rate mismatch at h=${h}`);
    if (s.state === 'rising' || s.state === 'falling') {
      assert.equal(s.state, s.rate > 0 ? 'rising' : 'falling');
    }
    assert.ok(Number.isFinite(s.phase) && s.phase >= 0 && s.phase < Math.PI * 2 + 1e-9);
  }
  assert.ok(Math.abs(beforeHigh.phase - Math.PI * 1.5) < 1e-9);
});

test('M2-5 tide: extrema, period and phase offset are configurable', () => {
  const custom = { periodHours: 10, highLevel: 0.5, lowLevel: -0.1, phaseOffsetHours: 2 };
  const ext = getTideExtrema(custom);
  assert.equal(ext.periodHours, 10);
  assert.equal(ext.highLevel, 0.5);
  assert.equal(ext.lowLevel, -0.1);
  assert.equal(ext.highHours, 2);
  assert.equal(ext.lowHours, 7);
  assert.ok(Math.abs(getTideState(2, custom).level - 0.5) < 1e-9);
  assert.ok(Math.abs(getTideState(7, custom).level + 0.1) < 1e-9);
  assert.ok(Math.abs(getTideState(2, custom).normalized - 1) < 1e-9);
  assert.ok(Math.abs(getTideState(7, custom).normalized - 0) < 1e-9);
  assert.equal(getTideState(2 - 2.5, custom).state, 'rising');
  assert.equal(getTideState(2 + 2.5, custom).state, 'falling');

  // Buffer reuse contract + safe non-finite fallback.
  const buf = createTideStateBuffer();
  assert.equal(getTideState(5, TIDE_CONFIG, buf), buf);
  const bad = getTideState(Number.NaN);
  assert.ok(Number.isFinite(bad.level) && Number.isFinite(bad.rate) && Number.isFinite(bad.phase));
});

test('M2-5 tide pools: high tide fills the basin, low tide drains & exposes it', () => {
  const high = TIDE_CONFIG.highLevel;
  const low = TIDE_CONFIG.lowLevel;
  const mid = (high + low) * 0.5;
  for (const pool of TIDE_POOLS) {
    const sHigh = getTidePoolState(pool, high);
    const sMid = getTidePoolState(pool, mid);
    const sLow = getTidePoolState(pool, low);

    assert.ok(sHigh.filled, 'high tide fills tide pool');
    assert.equal(sHigh.fill, 1);
    assert.ok(Math.abs(sHigh.waterLevel - pool.waterY) < 1e-9, 'filled pool reaches its rim');
    assert.equal(sHigh.radiusScale, 1);
    assert.equal(sHigh.alpha, 1);
    assert.equal(sHigh.exposed, 0);

    assert.ok(sLow.exposedDry, 'low tide exposes tide pool basin');
    assert.equal(sLow.fill, 0);
    assert.equal(sLow.exposed, 1);
    assert.ok(sLow.waterLevel < pool.waterY - 0.2, 'low tide water recedes below rim');
    assert.ok(sLow.waterLevel > sLow.bedY, 'low tide retains a shallow film above the bed');
    assert.ok(sLow.radiusScale < 0.7, 'water disc shrinks at low tide');
    assert.ok(sLow.alpha < 0.5, 'low tide water turns shallow/transparent');

    assert.ok(sMid.fill > sLow.fill && sMid.fill < sHigh.fill, 'fill increases monotonically with tide');
    assert.ok(sMid.waterLevel > sLow.waterLevel && sMid.waterLevel < sHigh.waterLevel);
  }
});

test('M2-5 tide: ocean base level, terrain wet line, buoyancy and HUD all follow the tide', () => {
  // Ocean shader adds uTideLevel below the Gerstner wave fleet.
  assert.ok(OCEAN_VERTEX_SHADER.includes('uniform float uTideLevel;'));
  assert.ok(OCEAN_VERTEX_SHADER.includes('worldPos.y += uTideLevel;'));
  assert.ok(OCEAN_VERTEX_SHADER.includes('uTideLevel - terrainH'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('vWorldPos.y'), 'fragment depth follows raised ocean surface');

  const ocean = createOcean({ heightMapSize: 64 });
  assert.equal(ocean.uniforms.uTideLevel.value, 0);
  const cel = createCelestialStateBuffer();
  computeCelestialState(12, cel);
  ocean.update(1.0, cel, 0.27);
  assert.ok(Math.abs(ocean.uniforms.uTideLevel.value - 0.27) < 1e-9);
  ocean.dispose();

  const terrain = createTerrain({ segments: 24, textures: null });
  terrain.update(1.0, cel, -0.28);
  assert.ok(Math.abs(terrain.uniforms.uTideLevel.value + 0.28) < 1e-9);
  terrain.dispose();

  // CPU buoyancy = tide + Gerstner fleet (default tide 0 keeps legacy contract).
  assert.ok(Math.abs(getWaveHeight(60, 60, 2.3, -8, 0) - getWaveHeight(60, 60, 2.3, -8)) < 1e-12);
  const deepBase = getWaveHeight(60, 60, 2.3, -8, 0);
  const deepHigh = getWaveHeight(60, 60, 2.3, -8, 0.3);
  assert.ok(Math.abs(deepHigh - deepBase - 0.3) < 1e-6, 'deep-water buoyancy rises with tide');
  assert.ok(Math.abs(getWaveHeight(-16, 29.5, 3.7, -0.02, -0.31) + 0.31) < 0.02, 'calm waterline follows tide');

  const archSrc = readFileSync(new URL('../src/scene/createArchitecture.js', import.meta.url), 'utf8');
  assert.ok(archSrc.includes('getWaveHeight(boatPos.x, boatPos.z, elapsedTime, boatTerrainH, tide)'), 'fishing boat buoyancy wired to tide');
  const mainSrc = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  for (const call of [
    'terrain.update(elapsedTime, celestialState, tideState.level)',
    'landforms.update(elapsedTime, celestialState, tideState.level)',
    'ocean.update(elapsedTime, celestialState, tideState.level)',
    'props.update(elapsedTime, celestialState, tideState.level)',
  ]) {
    assert.ok(mainSrc.includes(call), `main loop must pass tide: ${call}`);
  }

  // HUD readout labels rising/falling/high/low.
  assert.equal(formatTideReadout({ state: 'rising', level: 0.18 }), '↑ 涨潮 +0.18m');
  assert.equal(formatTideReadout({ state: 'falling', level: -0.05 }), '↓ 退潮 -0.05m');
  assert.equal(formatTideReadout({ state: 'high', level: 0.32 }), '● 高潮 +0.32m');
  assert.equal(formatTideReadout({ state: 'low', level: -0.32 }), '○ 低潮 -0.32m');
  assert.equal(formatTideReadout(null), '');
});

test('M2-5 waterfall: formalized ballistic two-layer curtain is linked to creek & independent of tide', () => {
  const spec = WATERFALL_SPEC;
  const top = getWaterfallProfile(0);
  const mid = getWaterfallProfile(0.5);
  const bottom = getWaterfallProfile(1);
  assert.equal(top.y, spec.topY);
  assert.ok(spec.topY > 13.6, 'crest raised into cliff lip');
  assert.ok(spec.lipTuckZ >= 0.3, 'crest tucked >=0.3 into rock lip');
  assert.ok(Math.abs(bottom.y - (spec.poolSurfaceY - spec.bottomSubmerge)) < 1e-9);
  assert.ok(bottom.y < spec.poolSurfaceY - 0.2, 'curtain foot inserted beneath plunge pool surface');
  assert.ok(top.y > mid.y && mid.y > bottom.y, 'curtain falls monotonically');
  assert.ok(mid.halfWidth > top.halfWidth && bottom.halfWidth > top.halfWidth, 'curtain widens downward');
  assert.ok(mid.bow > 0, 'curtain bows outward mid-fall');
  assert.ok(spec.segmentsX >= 12 && spec.segmentsY >= 32, 'curtain tessellation upgraded');

  // Freshwater circuit linkage: plunge pool -> creek head flows into the bay.
  assert.equal(CREEK_POINTS[0].waterY, 3.15);
  assert.ok(Math.abs(spec.poolSurfaceY - CREEK_POINTS[0].waterY) <= 0.05, 'plunge pool & creek head share water level');
  for (let i = 1; i < CREEK_POINTS.length; i += 1) {
    assert.ok(CREEK_POINTS[i].waterY <= CREEK_POINTS[i - 1].waterY, 'creek flows downhill to the sea');
  }
  assert.ok(Math.hypot(CREEK_POINTS[0].x - LANDMARKS.plungePool.x, CREEK_POINTS[0].z - LANDMARKS.plungePool.z) < 0.5);

  // Two-layer shader signature: inner fast core + slower broken-edge outer film, no top/bottom fade cuts.
  assert.ok(WATERFALL_FRAGMENT_SHADER.includes('Layer A: dense aqua core'));
  assert.ok(WATERFALL_FRAGMENT_SHADER.includes('Layer B: thin outer film'));
  assert.ok(WATERFALL_FRAGMENT_SHADER.includes('filmUv'));
  assert.ok(WATERFALL_FRAGMENT_SHADER.includes('backlit'));
  assert.ok(WATERFALL_FRAGMENT_SHADER.includes('fresnel'));
  assert.ok(!WATERFALL_FRAGMENT_SHADER.includes('topFade'), 'no top fade cut-off');
  assert.ok(!WATERFALL_FRAGMENT_SHADER.includes('botFade'), 'no bottom fade cut-off');
  assert.ok(!WATERFALL_FRAGMENT_SHADER.includes('uTideLevel'), 'waterfall shader must not read tide');
  assert.ok(!WATERFALL_VERTEX_SHADER.includes('uTideLevel'), 'waterfall vertex shader must not read tide');

  // Tide pool shader exposes fill/alpha uniforms for high/low exposure.
  assert.ok(TIDE_POOL_FRAGMENT_SHADER.includes('uniform float uFill;'));
  assert.ok(TIDE_POOL_FRAGMENT_SHADER.includes('uniform float uAlpha;'));

  const lfSrc = readFileSync(new URL('../src/scene/createLandforms.js', import.meta.url), 'utf8');
  assert.ok(lfSrc.includes('tidePools.update(elapsedTime, celestial, tideLevel)'));
  assert.ok(lfSrc.includes('waterFeatures.update(elapsedTime, celestial);'), 'waterfall update receives no tide argument');
});
