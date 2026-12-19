import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CAMERA_PRESETS,
  computeDofCocPixels,
  computeResponsiveCameraParams,
  easeInOutCubic,
  enforceCameraClearance,
  formatPresetHour,
  resolveDofSettings,
  validateCameraPresets,
  validateDofPresets,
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

test('Arc-lifted transitions between all 6 camera presets maintain safe terrain and sea clearance', () => {
  for (let i = 0; i < CAMERA_PRESETS.length; i += 1) {
    for (let j = 0; j < CAMERA_PRESETS.length; j += 1) {
      if (i === j) continue;
      const a = CAMERA_PRESETS[i].position;
      const b = CAMERA_PRESETS[j].position;
      const chord = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

      for (let step = 0; step <= 24; step += 1) {
        const rawT = step / 24;
        const t = easeInOutCubic(rawT);
        const arcLift = Math.sin(rawT * Math.PI) * Math.min(10, chord * 0.12);
        const interp = [
          a[0] + (b[0] - a[0]) * t,
          a[1] + (b[1] - a[1]) * t + arcLift,
          a[2] + (b[2] - a[2]) * t,
        ];
        const safe = enforceCameraClearance(interp, getIslandHeight, 2.2, 1.8);
        const groundY = getIslandHeight(safe[0], safe[2]);
        assert.ok(safe[1] >= groundY + 2.2 - 1e-6);
        assert.ok(safe[1] >= 1.8 - 1e-6);
      }
    }
  }
});

test('All 6 camera presets have distinct view directions and concise non-truncating captions', () => {
  const viewDirs = CAMERA_PRESETS.map((p) => {
    const dx = p.target[0] - p.position[0];
    const dy = p.target[1] - p.position[1];
    const dz = p.target[2] - p.position[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    return [dx / len, dy / len, dz / len];
  });

  for (let i = 0; i < CAMERA_PRESETS.length; i += 1) {
    const desc = CAMERA_PRESETS[i].description;
    assert.ok(desc.length >= 12 && desc.length <= 44, `Preset ${CAMERA_PRESETS[i].id} caption length (${desc.length}) should stay concise`);
    for (let j = i + 1; j < CAMERA_PRESETS.length; j += 1) {
      const dot =
        viewDirs[i][0] * viewDirs[j][0] +
        viewDirs[i][1] * viewDirs[j][1] +
        viewDirs[i][2] * viewDirs[j][2];
      assert.ok(dot < 0.985, `Presets ${CAMERA_PRESETS[i].id} and ${CAMERA_PRESETS[j].id} share nearly identical sightline`);
    }
  }
});

test('computeResponsiveCameraParams compensates portrait aspect (<1) with wider FOV and safe pull-back', () => {
  const portraitAspect = 390 / 844;
  for (const preset of CAMERA_PRESETS) {
    const desk = computeResponsiveCameraParams(preset, 1440 / 900);
    assert.equal(desk.fov, preset.fov);
    assert.equal(desk.distanceScale, 1.0);
    assert.deepEqual(desk.position, preset.position);

    const mob = computeResponsiveCameraParams(preset, portraitAspect);
    assert.ok(mob.fov > preset.fov && mob.fov <= 62, `Portrait FOV out of range for ${preset.id}: ${mob.fov}`);
    assert.ok(mob.distanceScale > 1.2 && mob.distanceScale <= 1.44);

    const safe = enforceCameraClearance(mob.position, getIslandHeight, 2.0, 1.6);
    assert.ok(safe[1] >= getIslandHeight(safe[0], safe[2]) + 2.0 - 1e-6);
  }
});

test('All 6 presets include valid photographic metadata (lensMm, recommendedHour, non-diorama captions)', () => {
  for (const preset of CAMERA_PRESETS) {
    assert.ok(Number.isFinite(preset.lensMm) && preset.lensMm >= 24 && preset.lensMm <= 50, `Invalid lensMm for ${preset.id}`);
    assert.ok(
      Number.isFinite(preset.recommendedHour) && preset.recommendedHour >= 0 && preset.recommendedHour < 24,
      `Invalid recommendedHour for ${preset.id}`,
    );
    assert.ok(!/微缩|沙盘|Diorama/i.test(preset.description), `Legacy diorama wording in ${preset.id}`);
    assert.ok(!/微缩|沙盘|Diorama/i.test(preset.en), `Legacy diorama wording in ${preset.id} en`);
  }
  assert.equal(formatPresetHour(16.83), '16:50');
  assert.equal(formatPresetHour(6.67), '06:40');
  assert.equal(formatPresetHour(25.5), '01:30');
  assert.equal(formatPresetHour(Number.NaN), '--:--');
});

test('computeResponsiveCameraParams uses the mild portrait formula (narrow*14 FOV, 1.21+narrow*0.42 pull-back)', () => {
  for (const preset of CAMERA_PRESETS) {
    const aspect = 390 / 844;
    const narrow = Math.min(1 - aspect, 0.65);
    const expectedFov = Math.min(Math.max(preset.fov + narrow * 14, preset.fov), 62);
    const expectedScale = Math.min(Math.max(1.21 + narrow * 0.42, 1.21), 1.44);
    const mob = computeResponsiveCameraParams(preset, aspect);
    assert.ok(Math.abs(mob.fov - expectedFov) < 1e-9, `Portrait FOV mismatch for ${preset.id}`);
    assert.ok(Math.abs(mob.distanceScale - expectedScale) < 1e-9, `Portrait scale mismatch for ${preset.id}`);

    const tablet = computeResponsiveCameraParams(preset, 768 / 1024);
    assert.ok(tablet.fov > preset.fov && tablet.fov < mob.fov);
    assert.ok(tablet.distanceScale > 1.21 && tablet.distanceScale < mob.distanceScale);
  }
});

test('F7 close-up DoF is limited to near presets with planned focus distances and 6-8px CoC', () => {
  const result = validateDofPresets(CAMERA_PRESETS);
  assert.equal(result.valid, true, `DoF validation errors: ${result.errors.join('; ')}`);

  const byId = Object.fromEntries(CAMERA_PRESETS.map((p) => [p.id, p]));
  assert.deepEqual(resolveDofSettings(byId['fishing-village'], 'high'), {
    enabled: true,
    focusDistance: 20,
    maxCocPx: 7,
  });
  assert.deepEqual(resolveDofSettings(byId['moonlit-camp'], 'high'), {
    enabled: true,
    focusDistance: 24,
    maxCocPx: 7,
  });
  const cliff = resolveDofSettings(byId['cliff-lighthouse'], 'high');
  assert.equal(cliff.enabled, true);
  assert.equal(cliff.focusDistance, 60);
  assert.ok(cliff.maxCocPx > 0 && cliff.maxCocPx <= 8);

  // Panoramas must never get a tilt-shift style blur.
  for (const id of ['bay-panorama', 'arch-waterfall', 'summit-overlook']) {
    assert.equal(resolveDofSettings(byId[id], 'high').enabled, false, `${id} must stay DoF-free`);
  }

  // cam6 focus stays inside the planned 22-26 m band.
  const camp = resolveDofSettings(byId['moonlit-camp'], 'high');
  assert.ok(camp.focusDistance >= 22 && camp.focusDistance <= 26);

  // Medium/Low always disable DoF.
  for (const tier of ['medium', 'low']) {
    for (const preset of CAMERA_PRESETS) {
      assert.equal(resolveDofSettings(preset, tier).enabled, false, `${preset.id} DoF must be off on ${tier}`);
    }
  }
});

test('computeDofCocPixels scales the 1080p cap with the drawing buffer and stays bounded', () => {
  assert.equal(computeDofCocPixels(7, 1080), 7);
  assert.equal(computeDofCocPixels(7, 540), 3.5);
  assert.ok(Math.abs(computeDofCocPixels(7, 1440) - 9.3333) < 0.001);
  assert.equal(computeDofCocPixels(99, 1080), 8); // clamped to the design cap
  assert.equal(computeDofCocPixels(7, 0), 7); // falls back to the 1080p reference
});

test('idle viewfinder captions stay short (<=14 chars) for every camera', () => {
  for (const preset of CAMERA_PRESETS) {
    assert.equal(typeof preset.idleCaption, 'string');
    assert.ok(preset.idleCaption.length > 0 && preset.idleCaption.length <= 14, `idleCaption too long: ${preset.idleCaption}`);
  }
});
