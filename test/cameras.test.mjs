import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMERA_PRESETS,
  easeInOutCubic,
  enforceCameraClearance,
  validateCameraPresets,
} from '../src/data/cameras.js';
import { getIslandHeight } from '../src/data/islandMath.js';

test('CAMERA_PRESETS passes full structural validation (6 unique valid viewpoints)', () => {
  const result = validateCameraPresets(CAMERA_PRESETS);
  assert.equal(result.valid, true, `Validation errors: ${result.errors.join('; ')}`);
  assert.equal(CAMERA_PRESETS.length, 6);
});

test('All 6 camera presets have safe clearance above terrain and sea level', () => {
  for (const preset of CAMERA_PRESETS) {
    const [x, y, z] = preset.position;
    const terrainH = getIslandHeight(x, z);
    const minAllowed = Math.max(terrainH + 2.0, 1.6);
    assert.ok(
      y >= minAllowed,
      `Preset ${preset.id} too low: y=${y}, terrain=${terrainH.toFixed(2)}, minAllowed=${minAllowed.toFixed(2)}`,
    );
  }
});

test('All 6 camera presets are spatially distinct', () => {
  for (let i = 0; i < CAMERA_PRESETS.length; i += 1) {
    for (let j = i + 1; j < CAMERA_PRESETS.length; j += 1) {
      const a = CAMERA_PRESETS[i].position;
      const b = CAMERA_PRESETS[j].position;
      const dist = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      assert.ok(dist > 8, `Presets ${CAMERA_PRESETS[i].id} and ${CAMERA_PRESETS[j].id} too close (${dist.toFixed(2)})`);
    }
  }
});

test('enforceCameraClearance lifts underground or underwater coordinates safely', () => {
  const flatGround = () => 10;
  const lifted = enforceCameraClearance([0, 4, 0], flatGround, 2.0, 1.6);
  assert.equal(lifted[1], 12);

  const deepSea = () => -8;
  const liftedSea = enforceCameraClearance([0, -2, 0], deepSea, 2.0, 1.6);
  assert.equal(liftedSea[1], 1.6);
});

test('easeInOutCubic is monotonic with exact endpoints', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(0.5), 0.5);
  assert.equal(easeInOutCubic(1), 1);
  assert.ok(easeInOutCubic(0.25) < 0.25);
  assert.ok(easeInOutCubic(0.75) > 0.75);
});
