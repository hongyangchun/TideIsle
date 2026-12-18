import test from 'node:test';
import assert from 'node:assert/strict';

import { STORY_HOTSPOT_IDS } from '../src/data/storyMode.js';

// Minimal 2D canvas stub so createArchitecture can run headless in Node.
const noop = () => {};
const ctx = new Proxy(
  {},
  {
    get(_t, prop) {
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
        return () => ({ addColorStop: noop });
      }
      if (prop === 'measureText') return () => ({ width: 10 });
      if (prop === 'getImageData') {
        return (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) });
      }
      return noop;
    },
    set() {
      return true;
    },
  },
);
globalThis.document = {
  createElement: () => ({ width: 0, height: 0, style: {}, getContext: () => ctx }),
};

const { createArchitecture } = await import('../src/scene/createArchitecture.js');

const arch = createArchitecture(undefined, []);
const story = arch.story;

test('story hotspots cover lamp, scope and the three small props with finite world anchors', () => {
  assert.equal(story.hotspots.length, 5);
  const ids = new Set(story.hotspots.map((h) => h.id));
  for (const id of Object.values(STORY_HOTSPOT_IDS)) assert.ok(ids.has(id), `missing hotspot ${id}`);
  for (const hotspot of story.hotspots) {
    for (const key of ['x', 'y', 'z']) {
      assert.ok(Number.isFinite(hotspot.center[key]), `${hotspot.id} center.${key}`);
    }
    assert.ok(hotspot.radius > 0);
  }
  const scope = story.hotspots.find((h) => h.id === STORY_HOTSPOT_IDS.WEST_SCOPE);
  assert.equal(scope.kind, 'telescope');
  assert.equal(scope.view.eye.length, 3);
  assert.equal(scope.view.target.length, 3);
});

test('easter-egg modes start OFF and the festival lantern batch is hidden by default', () => {
  const state = story.getState();
  assert.equal(state.modes.season, 'none');
  assert.equal(state.modes.festival, false);
  assert.equal(state.modes.rain, false);
  assert.equal(state.festivalVisible, false);
  assert.equal(story.setFestivalEnabled(true), true);
  assert.equal(story.getState().festivalVisible, true);
  story.setFestivalEnabled(false);
});

test('the lighthouse lamp toggles between two material states and starts lit', () => {
  assert.equal(story.isLampLit(), true);
  const off = story.activateHotspot(STORY_HOTSPOT_IDS.LIGHTHOUSE_LAMP);
  assert.equal(off.lampLit, false);
  assert.equal(story.isLampLit(), false);
  const on = story.activateHotspot(STORY_HOTSPOT_IDS.LIGHTHOUSE_LAMP);
  assert.equal(on.lampLit, true);
  assert.equal(story.getState().lampToggleCount, 2);
});

test('small-prop hotspots report their kind without adding lights', () => {
  assert.equal(story.activateHotspot(STORY_HOTSPOT_IDS.COTTAGE_PORCH_LAMP).kind, 'lantern');
  assert.equal(story.activateHotspot(STORY_HOTSPOT_IDS.BOAT_BOW_LAMP).kind, 'lantern');
  assert.equal(story.activateHotspot(STORY_HOTSPOT_IDS.CAMPFIRE).kind, 'campfire');
  assert.equal(story.activateHotspot('unknown-hotspot'), null);
  let pointLights = 0;
  arch.group.traverse((o) => {
    if (o.isPointLight) pointLights += 1;
  });
  assert.ok(pointLights <= 4, `point lights ${pointLights}`);
});
