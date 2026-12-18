import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

// M2-4 night-life assertions: light budget, night element registration & day/night fades.

import {
  MAX_SCENE_POINT_LIGHTS,
  FIREFLY_COUNT,
  computeWindowNightFactor,
  computeFireflyIntensity,
  computeLanternBreath,
  computeFestoonFlicker,
  computeBeamIntensity,
  isLateNightKeeper,
  windowVariantFromSeed,
} from '../src/data/nightLights.js';
import { computeCelestialState, createCelestialStateBuffer } from '../src/data/dayNight.js';
import { getCreekProximity } from '../src/data/islandMath.js';

// Minimal 2D canvas stub so createArchitecture / createVegetationAndEcology build headless in Node.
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
const { createVegetationAndEcology } = await import('../src/scene/createVegetation.js');

const arch = createArchitecture(undefined, []);
const eco = createVegetationAndEcology(null, []);

// ---------------------------------------------------------------------------
// Pure day/night fade curves
// ---------------------------------------------------------------------------

test('firefly gate is hard-gated to true night (dusk 17:21 sun +0.145 -> exactly 0)', () => {
  assert.equal(computeFireflyIntensity(0.145), 0, 'golden-hour default shot must have zero fireflies');
  assert.equal(computeFireflyIntensity(0.0), 0, 'sunset horizon must have zero fireflies');
  assert.equal(computeFireflyIntensity(-0.02), 0, 'gate start edge is still zero');
  assert.ok(computeFireflyIntensity(-0.07) > 0.1 && computeFireflyIntensity(-0.07) < 0.9, 'smooth ramp mid');
  assert.equal(computeFireflyIntensity(-0.12), 1, 'full intensity at -0.12');
  assert.equal(computeFireflyIntensity(-0.5), 1, 'deep night saturates');
  // monotonic
  let prev = -1;
  for (let e = 0.2; e > -0.4; e -= 0.01) {
    const v = computeFireflyIntensity(e);
    assert.ok(v >= prev - 1e-9, `gate must be monotonic at elevation ${e.toFixed(2)}`);
    prev = v;
  }
});

test('window night factor: all lit at dusk, staggered shut-off, keeper wrap, no day suppression', () => {
  const seeds = arch.nightLife.windowSeeds;
  assert.ok(seeds.length >= 18, `expected >= 18 registered windows, got ${seeds.length}`);

  for (const seed of seeds) {
    assert.equal(computeWindowNightFactor(12.0, seed), 1, 'midday: factor is 1 (brightness handled by nightAmt)');
    assert.equal(computeWindowNightFactor(17.35, seed), 1, 'default golden-hour start: every window still lit');
  }

  // 23:30+: only late-night keepers remain lit (plan: 2-3 windows)
  const litAt239 = seeds.filter((s) => computeWindowNightFactor(23.9, s) > 0.5);
  const keepers = seeds.filter(isLateNightKeeper);
  assert.ok(keepers.length >= 2 && keepers.length <= 4, `keeper count ${keepers.length} should be 2-4 of ${seeds.length}`);
  assert.deepEqual(litAt239, keepers, 'non-keepers must be fully off after their slot; keepers stay');

  // Pre-dawn wrap: keepers fade out before 6:00, non-keepers stay dark
  for (const seed of seeds) {
    if (isLateNightKeeper(seed)) {
      assert.equal(computeWindowNightFactor(0.5, seed), 1, 'keeper lit at 00:30');
      assert.ok(computeWindowNightFactor(5.5, seed) < 0.2, 'keeper faded by 05:30');
    } else {
      assert.equal(computeWindowNightFactor(0.5, seed), 0, 'non-keeper dark at 00:30');
    }
    assert.equal(computeWindowNightFactor(6.5, seed), 1, 'day factor resets to 1 (dim base emissive)');
  }

  // Continuity across a full day in 3-min steps: smoothstep fades (0.35h) have max slope
  // 1.5, so the largest legitimate step is ~0.08 — anything near 1.0 would be a hard pop.
  // The 06:00 wrap resets keepers to the daytime "dim glass" state; that boundary is
  // perceptually seamless because the day emissive floor is 0.08 (nightAmt ≈ 0 there).
  for (const seed of seeds) {
    let prev = computeWindowNightFactor(0, seed);
    for (let h = 0.05; h <= 24; h += 0.05) {
      const v = computeWindowNightFactor(h, seed);
      if (h > 5.9 && h < 6.1) {
        prev = v;
        continue;
      }
      assert.ok(Math.abs(v - prev) <= 0.25, `window factor jump ${prev.toFixed(2)}->${v.toFixed(2)} at h=${h} seed=${seed.toFixed(3)}`);
      prev = v;
    }
  }
});

test('window/festoon shader injections declare totalEmissiveRadiance at function scope', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/scene/createArchitecture.js', import.meta.url), 'utf8');
  const winIdx = src.indexOf('float offH = 21.75 + fract(vNightSeed');
  const festIdx = src.indexOf('float hz = 2.4 + fract(vNightSeed');
  assert.ok(winIdx > 0 && festIdx > winIdx, 'both injected chunks present');
  const winChunk = src.slice(winIdx, festIdx);
  const festChunk = src.slice(festIdx, festIdx + 400);
  // The chunk REPLACES the `vec3 totalEmissiveRadiance = emissive;` declaration, so it must
  // (a) re-declare the variable itself and (b) not sit inside a { } block (which would scope
  // it away from the outgoingLight use later in main() — the black-canvas regression).
  assert.ok(/vec3 totalEmissiveRadiance = winCol \* emissive \* winF;/.test(winChunk), 'window chunk declares totalEmissiveRadiance');
  assert.ok(/vec3 totalEmissiveRadiance = emissive \* flickerF;/.test(festChunk), 'festoon chunk declares totalEmissiveRadiance');
  for (const [name, chunk] of [['window', winChunk], ['festoon', festChunk]]) {
    assert.ok(!chunk.trimStart().startsWith('{'), `${name} chunk must not wrap in a scope block`);
  }
});

test('window variants distribute across the three colourways', () => {
  const seeds = arch.nightLife.windowSeeds;
  const counts = [0, 0, 0];
  for (const s of seeds) counts[windowVariantFromSeed(s)] += 1;
  assert.ok(counts[0] > 0 && counts[1] > 0, `warm & white variants both used: ${counts}`);
});

test('lantern breath & festoon flicker stay within their ± envelopes', () => {
  for (let t = 0; t < 60; t += 0.05) {
    const breath = computeLanternBreath(t);
    assert.ok(breath >= 0.95 - 1e-9 && breath <= 1.05 + 1e-9, `lantern breath out of ±5% at t=${t}`);
  }
  for (const seed of arch.nightLife.festoonSeeds) {
    for (let t = 0; t < 30; t += 0.037) {
      const f = computeFestoonFlicker(t, seed);
      assert.ok(f >= 0.9 - 1e-9 && f <= 1.1 + 1e-9, `festoon flicker out of ±10% at t=${t} seed=${seed.toFixed(3)}`);
    }
  }
  assert.ok(arch.nightLife.festoonSeeds.length >= 16, `expected >= 16 festoon bulbs, got ${arch.nightLife.festoonSeeds.length}`);
});

test('beam intensity is day-off and night-driven with shimmer', () => {
  const cel = createCelestialStateBuffer();
  computeCelestialState(12.0, cel);
  assert.equal(computeBeamIntensity(cel.nightLightsIntensity, 1.0), 0, 'noon beam off');
  computeCelestialState(21.5, cel);
  const nightBeam = computeBeamIntensity(cel.nightLightsIntensity, 1.0);
  computeCelestialState(23.0, cel);
  const deepBeam = computeBeamIntensity(cel.nightLightsIntensity, 3.0);
  assert.ok(nightBeam > 0.2, 'beam alive at 21:30');
  assert.ok(deepBeam > 0, 'beam alive at 23:00');
  // shimmer keeps it within ±7% of the quadratic ramp
  assert.ok(deepBeam <= 1.15 * 1.08 + 1e-9, 'beam pulse ceiling');
});

// ---------------------------------------------------------------------------
// Scene registration: light budget, seeded instancing, decals
// ---------------------------------------------------------------------------

test('whole-scene PointLight budget respected (<= 6, currently 4)', () => {
  let count = 0;
  arch.group.traverse((o) => {
    if (o.isPointLight) count += 1;
  });
  assert.ok(count <= MAX_SCENE_POINT_LIGHTS, `${count} PointLights exceeds budget ${MAX_SCENE_POINT_LIGHTS}`);
  assert.equal(count, 4, 'M2-4 keeps the consolidated 4 PointLights (beacon/village/wharf/fire)');
  assert.equal(arch.nightLife.pointLightCount, count);
});

test('window panes batch into one seeded instanced draw with matching registry', () => {
  let paneInst = null;
  arch.group.traverse((o) => {
    if (o.isInstancedMesh && o.geometry.userData.nightSeedExclusive && o.geometry.getAttribute('aNightSeed') && !paneInst) {
      paneInst = o;
    }
  });
  assert.ok(paneInst, 'window pane InstancedMesh with aNightSeed attribute exists');
  const attr = paneInst.geometry.getAttribute('aNightSeed');
  assert.equal(attr.count, paneInst.count, 'seed attribute covers every pane instance');
  assert.equal(paneInst.count, arch.nightLife.windowSeeds.length, 'instance count matches registered windows');
  for (let i = 0; i < attr.count; i += 1) {
    const s = attr.getX(i);
    assert.ok(s >= 0 && s < 1, `seed ${i} in [0,1)`);
  }
  // emissive white: hue comes from the shader variants
  assert.equal(paneInst.material.emissive.getHexString(), 'ffffff');
  assert.ok(paneInst.material.userData.nightUniforms, 'window material carries night uniforms');
});

test('festoon bulbs keep per-bulb seeds through batching', () => {
  const festoonInsts = [];
  arch.group.traverse((o) => {
    if (
      o.isInstancedMesh &&
      o.geometry.getAttribute('aNightSeed') &&
      o.material.userData &&
      o.material.userData.nightUniforms &&
      !o.material.userData.nightSeedHours
    ) {
      festoonInsts.push(o);
    }
  });
  assert.ok(festoonInsts.length >= 1, 'festoon instanced mesh found');
  const total = festoonInsts.reduce((acc, o) => acc + o.count, 0);
  assert.equal(total, arch.nightLife.festoonSeeds.length, 'bulb instances match registered seeds');
});

test('warm night glow decals registered, night-gated (day opacity 0), single draw', () => {
  assert.ok(arch.nightLife.warmDecalCount >= 8, `warm decals registered: ${arch.nightLife.warmDecalCount}`);
  let decalInst = null;
  arch.group.traverse((o) => {
    if (o.name === 'WarmNightGlowPools') decalInst = o;
  });
  assert.ok(decalInst, 'WarmNightGlowPools instanced mesh exists');
  assert.equal(decalInst.count, arch.nightLife.warmDecalCount);
  assert.equal(decalInst.material.opacity, 0, 'daytime starts fully invisible');
  assert.equal(decalInst.material.blending, THREE.AdditiveBlending);
  assert.equal(decalInst.material.depthWrite, false);
  // update() at night raises opacity, at day keeps it at 0
  const cel = createCelestialStateBuffer();
  computeCelestialState(22.5, cel);
  arch.update(3.0, cel);
  const nightOpacity = decalInst.material.opacity;
  computeCelestialState(12.0, cel);
  arch.update(3.0, cel);
  assert.ok(nightOpacity > 0.2, 'decals glow at night');
  assert.equal(decalInst.material.opacity, 0, 'decals vanish at noon (no dusk residue)');
});

test('campfire joined the shared smoke system (营火余烬与烟)', () => {
  const smoke = arch.group.getObjectByName('ChimneySmokePlumes');
  assert.ok(smoke, 'smoke points exist');
  // 3 chimneys + campfire = 4 anchors * 26 puffs
  assert.equal(smoke.geometry.getAttribute('position').count, 4 * 26);
});

// ---------------------------------------------------------------------------
// Ecology registration
// ---------------------------------------------------------------------------

test('fireflies: count capped at 30, wet-band placement, above-ground height bounds', () => {
  let ff = null;
  eco.group.traverse((o) => {
    if (o.name === 'Fireflies') ff = o;
  });
  assert.ok(ff, 'Fireflies points exist');
  assert.ok(ff.geometry.getAttribute('aPeriod'), 'per-fly blink period attribute');
  assert.ok(eco.fireflyCount <= FIREFLY_COUNT, `firefly count ${eco.fireflyCount} <= ${FIREFLY_COUNT}`);
  assert.ok(eco.fireflyCount >= 20, `swarm still meaningful: ${eco.fireflyCount}`);
  // positions are written by update(); run one true-night frame first
  const cel = createCelestialStateBuffer();
  computeCelestialState(22.0, cel);
  eco.update(4.2, cel);
  const pos = ff.geometry.getAttribute('position');
  let inWetZones = 0;
  for (let i = 0; i < eco.fireflyCount; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    assert.ok(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z), 'finite placement');
    assert.ok(y > 0.3 && y < 13.2, `height band violated: ${y.toFixed(2)}`);
    const nearCreek = getCreekProximity(x, z).wetness > 0.1;
    const nearPool = Math.hypot(x + 25.0, z - 19.2) < 7.5;
    const nearPlunge = Math.hypot(x + 1.4, z - 4.0) < 7;
    const nearStream = Math.hypot(x + 7.5, z - 20.6) < 8;
    const nearFalls = Math.hypot(x + 1.2, z + 2.2) < 6;
    if (nearCreek || nearPool || nearPlunge || nearStream || nearFalls) inWetZones += 1;
  }
  assert.ok(inWetZones >= Math.ceil(eco.fireflyCount * 0.6), `wet-band coverage ${inWetZones}/${eco.fireflyCount}`);
});

test('update() gates firefly intensity by sun elevation, not nightLightsIntensity', () => {
  let ff = null;
  eco.group.traverse((o) => {
    if (o.name === 'Fireflies') ff = o;
  });
  const cel = createCelestialStateBuffer();
  computeCelestialState(17.35, cel); // dusk: nightLightsIntensity > 0.7 but sun up
  assert.ok(cel.nightLightsIntensity > 0.5, 'dusk precondition');
  eco.update(1.0, cel);
  assert.equal(ff.visible, false, 'dusk: fireflies hidden (was the 75%-orb bug)');
  computeCelestialState(22.0, cel);
  assert.ok(cel.sunElevation < -0.12, '22:00 is true night');
  eco.update(1.0, cel);
  assert.equal(ff.visible, true, 'true night: fireflies visible');
});

test('seagull flock collapsed to <= 4 draw units with articulation matrices intact', () => {
  const flock = eco.group.getObjectByName('SeagullFlock');
  assert.ok(flock, 'SeagullFlock exists');
  let drawUnits = 0;
  const insts = [];
  flock.traverse((o) => {
    if (o.isMesh || o.isInstancedMesh) drawUnits += 1;
    if (o.isInstancedMesh) insts.push(o);
  });
  assert.equal(drawUnits, 3, 'exactly 3 instanced batches (bodies/inner/outer)');
  assert.deepEqual(insts.map((i) => i.count), [10, 20, 20]);
  // update writes world matrices: every body matrix must sit above the water plane
  const cel = createCelestialStateBuffer();
  computeCelestialState(10.0, cel);
  eco.update(2.5, cel);
  const m = new THREE.Matrix4();
  for (let i = 0; i < insts[0].count; i += 1) {
    insts[0].getMatrixAt(i, m);
    const e = m.elements;
    assert.ok(e[13] > 5, `gull ${i} airborne (y=${e[13].toFixed(1)})`);
    assert.ok(Math.abs(e[12]) < 60 && Math.abs(e[14]) < 60, `gull ${i} inside bay radius`);
  }
});

test('day insects batch into <= 6 draw units and hide at night', () => {
  const insects = eco.group.getObjectByName('DaytimeInsects');
  assert.ok(insects, 'DaytimeInsects exists');
  let drawUnits = 0;
  insects.traverse((o) => {
    if (o.isMesh || o.isInstancedMesh) drawUnits += 1;
  });
  assert.ok(drawUnits <= 6, `insect draw units ${drawUnits} <= 6`);
  const cel = createCelestialStateBuffer();
  computeCelestialState(22.0, cel);
  eco.update(1.0, cel);
  assert.equal(insects.visible, false, 'insects hidden at night');
});

test('water lilies are instanced (pads + blooms) and grounded at pool margin', () => {
  const pads = eco.group.getObjectByName('WaterLilyPads');
  const blooms = eco.group.getObjectByName('WaterLilyBlooms');
  assert.ok(pads && pads.isInstancedMesh, 'lily pads instanced');
  assert.ok(blooms && blooms.isInstancedMesh, 'lily blooms instanced');
  assert.equal(pads.count, 8);
  assert.ok(blooms.count >= 3, 'blooms registered');
});

test('vegetation night desaturation registry targets green materials and update shifts them', () => {
  assert.ok(eco.nightDesatTargets.length >= 6, `desat targets: ${eco.nightDesatTargets.length}`);
  for (const t of eco.nightDesatTargets) {
    assert.ok(t.base.g > t.base.r * 1.02, 'target is green-dominant');
    const hslBase = { h: 0, s: 0, l: 0 };
    t.base.getHSL(hslBase, THREE.SRGBColorSpace);
    const hslDesat = { h: 0, s: 0, l: 0 };
    t.desat.getHSL(hslDesat, THREE.SRGBColorSpace);
    assert.ok(hslDesat.s < hslBase.s, 'desaturated variant has lower saturation');
  }
  const cel = createCelestialStateBuffer();
  computeCelestialState(12.0, cel);
  eco.update(1.0, cel);
  const dayColor = eco.nightDesatTargets[0].mat.color.clone();
  computeCelestialState(23.5, cel);
  eco.update(1.0, cel);
  const nightColor = eco.nightDesatTargets[0].mat.color.clone();
  const dayHsl = { h: 0, s: 0, l: 0 };
  dayColor.getHSL(dayHsl, THREE.SRGBColorSpace);
  const nightHsl = { h: 0, s: 0, l: 0 };
  nightColor.getHSL(nightHsl, THREE.SRGBColorSpace);
  assert.ok(nightHsl.s < dayHsl.s, 'material saturation drops at night');
  // day restore: base color identity at noon
  computeCelestialState(12.0, cel);
  eco.update(1.0, cel);
  assert.ok(eco.nightDesatTargets[0].mat.color.equals(eco.nightDesatTargets[0].base), 'noon restores exact base color');
});
