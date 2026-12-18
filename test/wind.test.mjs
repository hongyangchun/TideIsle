import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WIND_CONFIG,
  createWindStateBuffer,
  getWindState,
} from '../src/data/wind.js';

test('getWindState writes into the provided buffer and returns it (zero allocation contract)', () => {
  const buffer = createWindStateBuffer();
  const returned = getWindState(4.2, 0.8, buffer);
  assert.equal(returned, buffer);
  assert.equal(typeof buffer.dirX, 'number');
  assert.equal(typeof buffer.dirZ, 'number');
  assert.equal(typeof buffer.strength, 'number');
  assert.equal(typeof buffer.gust, 'number');
});

test('wind direction is a unit horizontal vector across a sweep of time and daylight', () => {
  for (let i = 0; i < 64; i += 1) {
    const elapsed = i * 3.7;
    const day = (i % 8) / 7;
    const s = getWindState(elapsed, day, createWindStateBuffer());
    const len = Math.hypot(s.dirX, s.dirZ);
    assert.ok(Math.abs(len - 1) < 1e-9, `direction length ${len} at t=${elapsed} day=${day}`);
  }
});

test('gust envelope stays in [0, 1] and actually varies over time', () => {
  let min = 1;
  let max = 0;
  for (let i = 0; i < 120; i += 1) {
    const g = getWindState(i * 1.31, 1, createWindStateBuffer()).gust;
    assert.ok(g >= 0 && g <= 1, `gust ${g} out of range at t=${i * 1.31}`);
    min = Math.min(min, g);
    max = Math.max(max, g);
  }
  assert.ok(max - min > 0.25, `gust barely varied: range ${max - min}`);
});

test('day sea breeze is stronger than the night land breeze', () => {
  const noon = getWindState(12, 1, createWindStateBuffer()).strength;
  const midnight = getWindState(12, 0, createWindStateBuffer()).strength;
  assert.equal(noon, WIND_CONFIG.dayStrength);
  assert.equal(midnight, WIND_CONFIG.nightStrength);
  assert.ok(noon > midnight);
});

test('day and night wind directions oppose each other (onshore vs offshore)', () => {
  const samples = 40;
  let minSeparation = Math.PI;
  for (let i = 0; i < samples; i += 1) {
    const elapsed = i * 9.1;
    const a = getWindState(elapsed, 1, createWindStateBuffer()).angle;
    const b = getWindState(elapsed, 0, createWindStateBuffer()).angle;
    let d = Math.abs(a - b) % (2 * Math.PI);
    if (d > Math.PI) d = 2 * Math.PI - d;
    minSeparation = Math.min(minSeparation, d);
  }
  assert.ok(minSeparation > 2.2, `day/night bearing separation too small: ${minSeparation.toFixed(3)} rad`);
});

test('wind evolves continuously (no teleporting direction or strength jumps)', () => {
  const s0 = getWindState(100, 1, createWindStateBuffer());
  const dt = 0.1;
  for (let i = 1; i <= 30; i += 1) {
    const s1 = getWindState(100 + i * dt, 1, createWindStateBuffer());
    let dAngle = Math.abs(s1.angle - s0.angle) % (2 * Math.PI);
    if (dAngle > Math.PI) dAngle = 2 * Math.PI - dAngle;
    assert.ok(dAngle < 0.05, `angle jumped ${dAngle.toFixed(4)} rad over ${i * dt}s`);
    assert.ok(Math.abs(s1.strength - s0.strength) < 1e-6, 'strength should not drift without dayFactor change');
  }
});

test('wind is deterministic for identical inputs', () => {
  const a = getWindState(77.7, 0.42, createWindStateBuffer());
  const b = getWindState(77.7, 0.42, createWindStateBuffer());
  assert.equal(a.angle, b.angle);
  assert.equal(a.dirX, b.dirX);
  assert.equal(a.dirZ, b.dirZ);
  assert.equal(a.strength, b.strength);
  assert.equal(a.gust, b.gust);
});

test('gust direction component follows the wandering bearing, not a fixed axis', () => {
  const early = getWindState(0, 1, createWindStateBuffer());
  const later = getWindState(160, 1, createWindStateBuffer());
  const dot = early.dirX * later.dirX + early.dirZ * later.dirZ;
  // With ±0.63 rad total wander amplitude the bearing must swing noticeably.
  assert.ok(dot < 0.9995, `bearing never wandered (dot=${dot.toFixed(6)})`);
});

test('non-finite inputs fall back to safe defaults instead of NaN-poisoning uniforms', () => {
  const s = getWindState(Number.NaN, Number.NaN, createWindStateBuffer());
  assert.ok(Number.isFinite(s.dirX) && Number.isFinite(s.dirZ));
  assert.ok(Number.isFinite(s.strength) && Number.isFinite(s.gust));
});
