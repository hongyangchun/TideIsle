import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  LIGHT_BEAM_TIERS,
  computeBeamDayFade,
  computeBeamDistanceFade,
  computeBeamGrain,
  computeBeamOpacity,
  computeBeamWidthScale,
  getLightBeamConfig,
} from '../src/data/lightBeam.js';
import { getQualityConfig } from '../src/data/quality.js';

// Minimal 2D canvas stub so createArchitecture builds headless in Node.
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

test('F2b High beam marches 12-16 steps with dust-mist noise', () => {
  const high = getLightBeamConfig('high');
  assert.equal(high.mode, 'volumetric');
  assert.ok(high.marchSteps >= 12 && high.marchSteps <= 16, `steps ${high.marchSteps} outside 12-16`);
  assert.equal(high.marchSteps, 14);
  assert.ok(high.noiseScale > 0, '3D noise scale must be positive');
  assert.ok(high.angularNoiseScale > 0, '2D angular noise scale must be positive');
  assert.ok(high.noiseOctaves >= 2, 'at least two noise octaves');
  assert.ok(high.grainStrength > 0 && high.grainStrength < 1, 'grain stays in (0,1)');
  assert.ok(high.distanceFalloff > 0, 'distance attenuation configured');
  assert.ok(high.widthSpread > 0, 'grain band widens with range');
});

test('F2b degrade path: Medium/Low keep the additive cone, unknown falls back to High', () => {
  assert.equal(getLightBeamConfig('medium').mode, 'cone');
  assert.equal(getLightBeamConfig('low').mode, 'cone');
  assert.equal(getLightBeamConfig('ultra'), LIGHT_BEAM_TIERS.high);
});

test('F2b beam opacity is inverse to dayFactor and capped in daylight', () => {
  // Inverse: brightest at night, monotonic falloff toward day.
  assert.equal(computeBeamDayFade(0), 1);
  let prev = 1;
  for (let d = 0; d <= 1.0001; d += 0.05) {
    const v = computeBeamDayFade(d);
    assert.ok(v <= prev + 1e-9, `day fade must not increase at dayFactor ${d.toFixed(2)}`);
    prev = v;
  }
  // Daylight ceiling: <= 0.15 by plan, and can be switched fully off.
  assert.ok(computeBeamDayFade(1) <= 0.15);
  assert.equal(computeBeamDayFade(1, 0), 0, 'dayFactor=1 with zero floor fully hides the beam');

  const night = computeBeamOpacity(1.0, 0.0);
  const day = computeBeamOpacity(1.0, 1.0);
  assert.ok(night > day * 4, `night opacity ${night} must clearly beat day ${day}`);
  assert.ok(day <= 0.15, `daylight opacity ${day} exceeds 0.15`);
  assert.equal(computeBeamOpacity(0, 0), 0, 'no night amount means no beam');
});

test('F2b distance attenuation fades while the grain band widens', () => {
  assert.equal(computeBeamDistanceFade(0), 1);
  let prevFade = 1;
  let prevWidth = 1;
  for (let d = 0; d <= 60; d += 5) {
    const fade = computeBeamDistanceFade(d);
    const width = computeBeamWidthScale(d);
    assert.ok(fade <= prevFade + 1e-9, 'distance fade must be monotonic');
    assert.ok(width >= prevWidth - 1e-9, 'width must grow with range');
    prevFade = fade;
    prevWidth = width;
  }
  assert.ok(computeBeamDistanceFade(54) < 0.5, 'offshore beam thins below half');
});

test('F2b grain multiplier is neutral without grain and noise-driven with it', () => {
  assert.equal(computeBeamGrain(0.9, 0.2, 0.5, 0), 1);
  const dark = computeBeamGrain(0.0, 0.0, 0.0);
  const bright = computeBeamGrain(1.0, 1.0, 1.0);
  assert.ok(dark < 1 && bright > 1, 'grain modulates around 1');
  assert.ok(bright > dark);
});

test('F2b architecture wiring: High uses volumetric BackSide material, Medium cone', () => {
  const high = createArchitecture(undefined, [], getQualityConfig('high'));
  const highBeam = high.group.getObjectByName('LighthouseBeam0');
  assert.ok(highBeam, 'High beam mesh present');
  assert.equal(highBeam.material.userData.beamMode, 'volumetric');
  assert.equal(highBeam.material.userData.marchSteps, 14);
  assert.equal(highBeam.material.side, THREE.BackSide);
  assert.equal(highBeam.material.blending, THREE.AdditiveBlending);
  assert.equal(highBeam.material.depthWrite, false);
  assert.ok(highBeam.material.uniforms.uApex, 'apex uniform for world-space march');
  assert.ok(highBeam.material.uniforms.uAxis, 'axis uniform for world-space march');

  const medium = createArchitecture(undefined, [], getQualityConfig('medium'));
  const medBeam = medium.group.getObjectByName('LighthouseBeam0');
  assert.ok(medBeam, 'Medium beam mesh present');
  assert.equal(medBeam.material.userData.beamMode, undefined, 'Medium keeps the legacy cone');
  assert.equal(medBeam.material.side, THREE.DoubleSide);

  // Both tiers still ship exactly two beam draw calls (no new mesh count).
  let highBeams = 0;
  high.group.traverse((o) => {
    if (o.name && o.name.startsWith('LighthouseBeam')) highBeams += 1;
  });
  assert.equal(highBeams, 2);
});

test('F2b QA A/B hook forces cone at High without touching the default', () => {
  const forced = createArchitecture(undefined, [], getQualityConfig('high'), { beamMode: 'cone' });
  const beam = forced.group.getObjectByName('LighthouseBeam0');
  assert.equal(beam.material.userData.beamMode, undefined, '?beam=cone restores the legacy material');
  assert.equal(beam.material.side, THREE.DoubleSide);

  const forcedVol = createArchitecture(undefined, [], getQualityConfig('medium'), {
    beamMode: 'volumetric',
  });
  const volBeam = forcedVol.group.getObjectByName('LighthouseBeam0');
  assert.equal(volBeam.material.userData.beamMode, 'volumetric', '?beam=volumetric opts in on Medium');
});
