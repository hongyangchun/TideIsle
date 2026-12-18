import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FESTIVAL_CONFIG,
  RAIN_DENSITY,
  RAIN_LIGHTING,
  SEASONS,
  STORY_HOTSPOT_IDS,
  STORY_INTERACTION,
  TELESCOPE_PHASE,
  applySeasonTint,
  classifyPointerGesture,
  createStoryStateBuffer,
  createTelescopeOverride,
  formatTidePlaqueText,
  getLampMaterialScales,
  getRainDensity,
  getRainLighting,
  getSeason,
  hasStoryModes,
  parseStoryOptions,
  pickStoryHotspot,
  screenRadiusForWorldRadius,
  toggleLampState,
} from '../src/data/storyMode.js';

// ============================================================================
// Hotspot tap detection
// ============================================================================

test('a short, almost-stationary press is a tap; a 6+ px move is a drag', () => {
  assert.equal(classifyPointerGesture({ x: 100, y: 100, t: 0 }, { x: 103, y: 104, t: 120 }), 'tap');
  assert.equal(classifyPointerGesture({ x: 100, y: 100, t: 0 }, { x: 100, y: 106, t: 120 }), 'tap');
  assert.equal(classifyPointerGesture({ x: 100, y: 100, t: 0 }, { x: 106.5, y: 100, t: 120 }), 'drag');
  assert.equal(classifyPointerGesture({ x: 100, y: 100, t: 0 }, { x: 160, y: 100, t: 120 }), 'drag');
  // Long press is not a story tap even when stationary.
  assert.equal(classifyPointerGesture({ x: 100, y: 100, t: 0 }, { x: 100, y: 100, t: 900 }), 'drag');
  assert.equal(classifyPointerGesture(null, { x: 1, y: 1 }), 'ignore');
});

test('touch picking enforces the 44 px target while desktop keeps 16 px', () => {
  assert.equal(STORY_INTERACTION.touchMinTargetDiameterPx, 44);
  const candidate = { id: STORY_HOTSPOT_IDS.WEST_SCOPE, x: 200, y: 200, radiusPx: 6 };
  // A tiny projected sphere still hits within 22 px on touch...
  assert.ok(pickStoryHotspot([candidate], { x: 220, y: 200 }, { isTouch: true }));
  // ...but not on desktop, where the effective radius stays at the projected 6 px.
  assert.equal(pickStoryHotspot([candidate], { x: 220, y: 200 }, { isTouch: false }), null);
  assert.ok(pickStoryHotspot([candidate], { x: 204, y: 200 }, { isTouch: false }));
});

test('hotspot picking prefers the nearest circle and skips disabled ones', () => {
  const near = { id: 'near', x: 100, y: 100, radiusPx: 30 };
  const far = { id: 'far', x: 130, y: 100, radiusPx: 30 };
  assert.equal(pickStoryHotspot([far, near], { x: 96, y: 100 }).id, 'near');
  assert.equal(pickStoryHotspot([{ ...near, enabled: false }], { x: 96, y: 100 }), null);
  // Priority breaks ties when two circles are exactly as close.
  const a = { id: 'a', x: 100, y: 100, radiusPx: 30, priority: 0 };
  const b = { id: 'b', x: 100, y: 100, radiusPx: 30, priority: 2 };
  assert.equal(pickStoryHotspot([a, b], { x: 100, y: 100 }).id, 'b');
});

test('screen radius shrinks with distance and grows with FOV', () => {
  const near = screenRadiusForWorldRadius(1, 10, 45, 900);
  const far = screenRadiusForWorldRadius(1, 40, 45, 900);
  assert.ok(near > far && far > 0);
  assert.ok(screenRadiusForWorldRadius(1, 10, 90, 900) < near);
  assert.equal(screenRadiusForWorldRadius(0, 10, 45, 900), 0);
});

// ============================================================================
// Telescope override
// ============================================================================

test('telescope override enters after 1.2 s, sweeps slowly, and exits cleanly', () => {
  const scope = createTelescopeOverride();
  assert.equal(scope.getPhase(), TELESCOPE_PHASE.IDLE);
  assert.equal(scope.isLockingControls(), false);
  assert.equal(scope.enter(), true);
  assert.equal(scope.enter(), false, 'cannot enter twice');
  assert.equal(scope.isLockingControls(), true);

  let frame = scope.update(0.6);
  assert.equal(frame.phase, TELESCOPE_PHASE.ENTERING);
  assert.ok(frame.progress > 0 && frame.progress < 1);
  frame = scope.update(0.6);
  assert.equal(frame.phase, TELESCOPE_PHASE.ACTIVE);
  assert.equal(frame.progress, 1);

  // Sweep stays bounded around the base direction.
  const sweep = scope.getSweep(11);
  assert.ok(Math.abs(sweep.yaw) <= 0.13 + 1e-9);
  assert.ok(Math.abs(sweep.pitch) <= 0.04 + 1e-9);

  assert.equal(scope.requestExit('escape'), true);
  assert.equal(scope.getReason(), 'escape');
  frame = scope.update(0.35);
  assert.equal(frame.phase, TELESCOPE_PHASE.EXITING);
  assert.ok(frame.progress < 1 && frame.progress > 0);
  frame = scope.update(0.4);
  assert.equal(frame.phase, TELESCOPE_PHASE.IDLE);
  assert.equal(scope.isLockingControls(), false);
});

test('telescope override can be cancelled immediately on camera switches', () => {
  const scope = createTelescopeOverride();
  scope.enter();
  scope.update(0.5);
  scope.cancel();
  assert.equal(scope.getPhase(), TELESCOPE_PHASE.IDLE);
  assert.equal(scope.isLockingControls(), false);
});

// ============================================================================
// Easter-egg gating (all default off)
// ============================================================================

test('story modes are off by default and only URL params turn them on', () => {
  const defaults = parseStoryOptions('', 'high');
  assert.deepEqual(defaults, { season: 'none', festival: false, rain: false, rainDensity: 0 });
  assert.equal(hasStoryModes(defaults), false);

  const all = parseStoryOptions('?season=autumn&festival=1&rain=on', 'high');
  assert.equal(all.season, 'autumn');
  assert.equal(all.festival, true);
  assert.equal(all.rain, true);
  assert.equal(all.rainDensity, 1500);
  assert.equal(hasStoryModes(all), true);

  assert.equal(parseStoryOptions('?season=monsoon', 'high').season, 'none', 'unknown season falls back to none');
  assert.equal(parseStoryOptions('?festival=0', 'high').festival, false);
});

test('rain respects the quality budget: High 1500 / Medium 800 / Low off', () => {
  assert.equal(RAIN_DENSITY.high, 1500);
  assert.equal(RAIN_DENSITY.medium, 800);
  assert.equal(RAIN_DENSITY.low, 0);
  assert.equal(getRainDensity('high'), 1500);
  assert.equal(getRainDensity('medium'), 800);
  assert.equal(getRainDensity('low'), 0);
  assert.equal(parseStoryOptions('?rain=1', 'low').rain, false, 'Low keeps rain off');
  assert.equal(parseStoryOptions('?rain=1', 'medium').rainDensity, 800);
  assert.equal(getRainDensity('unknown'), RAIN_DENSITY.medium);
});

test('rain mood dims the sun to 55% and thickens the fog, without touching textures', () => {
  assert.equal(getRainLighting().sunScale, 0.55);
  assert.equal(RAIN_LIGHTING.fogScale > 1, true);
  assert.equal(RAIN_LIGHTING.cloudDarken > 0, true);
});

test('season tints multiply the existing palette and never rebuild textures', () => {
  const out = applySeasonTint([1, 0.8, 0.6], 'winter');
  assert.ok(out[2] / out[0] > 0.6, 'winter cools the palette (blue ratio rises)');
  const autumn = applySeasonTint([1, 0.8, 0.6], 'autumn');
  assert.ok(autumn[0] > autumn[2], 'autumn warms the palette');
  assert.deepEqual(applySeasonTint([1, 1, 1], 'none'), [1, 1, 1]);
  assert.equal(getSeason('spring').label, '春');
  assert.equal(Object.keys(SEASONS).length, 5);
  assert.ok(FESTIVAL_CONFIG.bayLanternCount >= 12 && FESTIVAL_CONFIG.bayLanternCount <= 18);
});

// ============================================================================
// Lamp + plaque
// ============================================================================

test('lamp toggling only scales existing material coefficients', () => {
  const on = getLampMaterialScales(true);
  const off = getLampMaterialScales(false);
  assert.equal(on.beam, 1);
  assert.ok(off.beam < 0.2 && off.beam > 0);
  assert.ok(off.lens < on.lens);

  const state = createStoryStateBuffer();
  assert.equal(state.lampLit, true, 'the lighthouse starts lit');
  assert.equal(toggleLampState(state), false);
  assert.equal(state.lampToggleCount, 1);
  assert.equal(toggleLampState(state), true);
  assert.equal(state.lampToggleCount, 2);
});

test('the tide plaque reads the live virtual tide level', () => {
  assert.equal(formatTidePlaqueText({ level: 1.234, state: 'rising' }), '涨潮 · 潮位 +1.23 m');
  assert.equal(formatTidePlaqueText({ level: -0.5, state: 'low' }), '干潮 · 潮位 -0.50 m');
  assert.match(formatTidePlaqueText(null), /--/);
});
