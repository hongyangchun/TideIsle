import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HUD_IDLE_DELAY_MS,
  formatIdlePage,
  formatIdlePhase,
  isIdleWakeEvent,
  resolveHudAtmosphere,
  shouldEnterIdle,
  shouldIgnoreGlobalShortcut,
  shouldSyncTimeSlider,
} from '../src/ui/hud.js';

test('shouldIgnoreGlobalShortcut blocks shortcuts when form inputs or contentEditable hold focus', () => {
  assert.equal(shouldIgnoreGlobalShortcut({ tagName: 'INPUT', isContentEditable: false }), true);
  assert.equal(shouldIgnoreGlobalShortcut({ tagName: 'TEXTAREA', isContentEditable: false }), true);
  assert.equal(shouldIgnoreGlobalShortcut({ tagName: 'SELECT', isContentEditable: false }), true);
  assert.equal(shouldIgnoreGlobalShortcut({ tagName: 'DIV', isContentEditable: true }), true);

  assert.equal(shouldIgnoreGlobalShortcut({ tagName: 'BUTTON', isContentEditable: false }), false);
  assert.equal(shouldIgnoreGlobalShortcut({ tagName: 'BODY', isContentEditable: false }), false);
  assert.equal(shouldIgnoreGlobalShortcut(null), false);
});

test('shouldSyncTimeSlider prevents auto-play overwrite during pointer scrub, slider focus, or recent manual input', () => {
  assert.equal(
    shouldSyncTimeSlider({ isScrubbing: true, isSliderFocused: false, nowMs: 5000, lastManualInputMs: 0 }),
    false,
  );
  assert.equal(
    shouldSyncTimeSlider({ isScrubbing: false, isSliderFocused: true, nowMs: 5000, lastManualInputMs: 0 }),
    false,
  );
  assert.equal(
    shouldSyncTimeSlider({ isScrubbing: false, isSliderFocused: false, nowMs: 1200, lastManualInputMs: 900 }),
    false,
  );
  assert.equal(
    shouldSyncTimeSlider({ isScrubbing: false, isSliderFocused: false, nowMs: 2000, lastManualInputMs: 900 }),
    true,
  );
});

test('resolveHudAtmosphere maps day, dusk, and night celestial factors accurately', () => {
  assert.equal(resolveHudAtmosphere({ nightFactor: 0.85, sunsetFactor: 0.1 }), 'night');
  assert.equal(resolveHudAtmosphere({ nightFactor: 0.15, sunsetFactor: 0.65 }), 'dusk');
  assert.equal(resolveHudAtmosphere({ nightFactor: 0.0, sunsetFactor: 0.05 }), 'day');
  assert.equal(resolveHudAtmosphere(null), 'day');
});

test('shouldEnterIdle waits 6-8s, ignores blocked contexts, and never re-enters while idle', () => {
  assert.equal(HUD_IDLE_DELAY_MS >= 6000 && HUD_IDLE_DELAY_MS <= 8000, true);
  assert.equal(shouldEnterIdle({ elapsedMs: 6999 }), false);
  assert.equal(shouldEnterIdle({ elapsedMs: 7000 }), true);
  assert.equal(shouldEnterIdle({ elapsedMs: 9000, isIdle: true }), false);
  assert.equal(shouldEnterIdle({ elapsedMs: 9000, isBlocked: true }), false);
  assert.equal(shouldEnterIdle({ elapsedMs: Number.NaN }), false);
  assert.equal(shouldEnterIdle({ elapsedMs: 500, delayMs: 400 }), true);
});

test('isIdleWakeEvent restores the HUD on any pointer, key, wheel, touch or focus input', () => {
  for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart', 'focusin']) {
    assert.equal(isIdleWakeEvent(type), true, `${type} should wake the HUD`);
  }
  for (const type of ['click', 'blur', 'scroll', 'pointerup']) {
    assert.equal(isIdleWakeEvent(type), false, `${type} should not be the wake trigger`);
  }
});

test('idle corner metadata formats the page counter and English phase label', () => {
  assert.equal(formatIdlePage(0), '01 / 06');
  assert.equal(formatIdlePage(5), '06 / 06');
  assert.equal(formatIdlePage(9), '06 / 06');
  assert.equal(formatIdlePage(-3), '01 / 06');
  assert.equal(formatIdlePage(2, 4), '03 / 04');
  assert.equal(formatIdlePhase('Golden Hour'), 'GOLDEN HOUR');
  assert.equal(formatIdlePhase(''), '');
});
