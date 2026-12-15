import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldIgnoreGlobalShortcut, shouldSyncTimeSlider } from '../src/ui/hud.js';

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
