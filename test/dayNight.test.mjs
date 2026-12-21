import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_START_HOUR,
  MOON_PHASE_OFFSET,
  computeCelestialState,
  formatTime,
  getCelestialState,
  getMoonIllumination,
  getMoonPhase,
  getTimePhase,
  normalizeHours,
} from '../src/data/dayNight.js';

test('normalizeHours wraps negative and >= 24 values into [0, 24)', () => {
  assert.equal(normalizeHours(0), 0);
  assert.equal(normalizeHours(24), 0);
  assert.equal(normalizeHours(26.5), 2.5);
  assert.equal(normalizeHours(-2), 22);
  assert.equal(normalizeHours(Number.NaN), DEFAULT_START_HOUR);
});

test('formatTime outputs HH:MM padded format', () => {
  assert.equal(formatTime(0), '00:00');
  assert.equal(formatTime(6.5), '06:30');
  assert.equal(formatTime(17.65), '17:39');
  assert.equal(formatTime(23.99), '23:59');
  assert.equal(formatTime(24), '00:00');
});

test('getTimePhase maps all major day/night phases accurately', () => {
  assert.equal(getTimePhase(5.5).id, 'dawn');
  assert.equal(getTimePhase(8.0).id, 'morning');
  assert.equal(getTimePhase(12.5).id, 'day');
  assert.equal(getTimePhase(17.5).id, 'dusk');
  assert.equal(getTimePhase(19.5).id, 'twilight');
  assert.equal(getTimePhase(23.0).id, 'night');
  assert.equal(getTimePhase(2.0).id, 'night');
});

test('getCelestialState computes realistic sun/moon arcs and night lighting', () => {
  const noon = getCelestialState(12);
  const midnight = getCelestialState(0);
  const dusk = getCelestialState(17.65);

  // Sun high at noon, below horizon at midnight
  assert.ok(noon.sunElevation > 0.7, `expected high sun at noon, got ${noon.sunElevation}`);
  assert.ok(midnight.sunElevation < -0.7, `expected sun below horizon at midnight, got ${midnight.sunElevation}`);
  assert.ok(midnight.moonElevation > 0.7, `expected high moon at midnight, got ${midnight.moonElevation}`);

  // Unit direction vectors
  const sunNorm = Math.hypot(...noon.sunDir);
  const moonNorm = Math.hypot(...midnight.moonDir);
  assert.ok(Math.abs(sunNorm - 1) < 1e-6);
  assert.ok(Math.abs(moonNorm - 1) < 1e-6);

  // Night lights & stars off at noon, active at midnight
  assert.equal(noon.nightLightsIntensity, 0);
  assert.equal(noon.starOpacity, 0);
  assert.ok(midnight.nightLightsIntensity > 0.95);
  assert.ok(midnight.starOpacity > 0.95);
  assert.equal(midnight.useMoonShadow, true);
  assert.equal(noon.useMoonShadow, false);

  // Golden hour sunset factor is warm & active
  assert.ok(dusk.sunsetFactor > 0.35, `expected strong sunsetFactor at dusk, got ${dusk.sunsetFactor}`);

  // Continuous wraparound between 0 and 24
  const wrap = getCelestialState(24);
  assert.deepEqual(midnight.palette.skyZenith, wrap.palette.skyZenith);
});

test('moon phase cycles on the 24h clock, wraps seamlessly and drives illumination', () => {
  assert.ok(Math.abs(getMoonPhase(0) - MOON_PHASE_OFFSET) < 1e-12);
  assert.ok(Math.abs(getMoonPhase(24) - getMoonPhase(0)) < 1e-12, 'midnight wrap is seamless');
  assert.ok(Math.abs(((getMoonPhase(6) - getMoonPhase(0) + 1) % 1) - 0.25) < 1e-12, 'phase advances 0.25 per 6h');
  for (let h = -30; h < 60; h += 0.7) {
    const phase = getMoonPhase(h);
    assert.ok(phase >= 0 && phase < 1, `phase ${phase} outside [0,1)`);
    const illum = getMoonIllumination(phase);
    assert.ok(illum >= 0 && illum <= 1, `illumination ${illum} outside [0,1]`);
  }
  assert.ok(Math.abs(getMoonIllumination(0.5) - 1) < 1e-12, 'full moon is fully lit');
  assert.ok(Math.abs(getMoonIllumination(0)) < 1e-12, 'new moon is dark');
  const state = computeCelestialState(21.5);
  assert.ok(state.moonPhase >= 0 && state.moonPhase < 1);
  assert.equal(state.moonIllumination, getMoonIllumination(state.moonPhase));
});
