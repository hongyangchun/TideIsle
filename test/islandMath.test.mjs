import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARCHITECTURAL_FOOTPRINTS,
  CREEK_POINTS,
  FOOTPATH_POINTS,
  ISLAND_WORLD_SPAN,
  LANDMARKS,
  TIDE_POOLS,
  bakeIslandHeightField,
  createRng,
  getBiome,
  getCreekProximity,
  getFootpathMask,
  getIslandHeight,
  getSeaArchInfo,
  getSurfaceZone,
  getTerrainHeight,
  getTidePoolInfo,
  getWaveHeight,
  getWaveMask,
  WAVE_COMPONENTS,
  WAVE_MASK_DEPTHS,
  WAVE_MASK_FAR,
  isInsideClearZone,
} from '../src/data/islandMath.js';

test('createRng produces deterministic sequence for same seed', () => {
  const r1 = createRng(42);
  const r2 = createRng(42);
  for (let i = 0; i < 10; i += 1) {
    const a = r1();
    const b = r2();
    assert.equal(a, b);
    assert.ok(a >= 0 && a < 1);
  }
});

test('getTerrainHeight aliases getIslandHeight identically', () => {
  assert.equal(getTerrainHeight, getIslandHeight);
  assert.equal(getTerrainHeight(LANDMARKS.summit.x, LANDMARKS.summit.z), getIslandHeight(LANDMARKS.summit.x, LANDMARKS.summit.z));
});

test('Island heightfield contains sand, grass, rock/peak, and surrounding sea biomes', () => {
  const found = new Set();
  for (let x = -75; x <= 75; x += 3) {
    for (let z = -75; z <= 75; z += 3) {
      found.add(getBiome(x, z).name);
    }
  }
  assert.ok(found.has('deepWater'), 'missing deepWater');
  assert.ok(found.has('sand'), 'missing sand');
  assert.ok(found.has('grass'), 'missing grass');
  assert.ok(found.has('rock') || found.has('peak'), 'missing rock/peak');
});

test('Surface zone classifier exposes rich coastal diorama zones', () => {
  const zones = new Set();
  for (let x = -45; x <= 45; x += 2) {
    for (let z = -35; z <= 35; z += 2) {
      zones.add(getSurfaceZone(x, z).zone);
    }
  }
  for (const required of ['deepWater', 'shallowWater', 'wetSand', 'drySand', 'grass', 'cliff', 'peak', 'creek', 'footpath']) {
    assert.ok(zones.has(required), `missing surface zone: ${required}`);
  }
  assert.equal(getSurfaceZone(LANDMARKS.tidePool.x, LANDMARKS.tidePool.z).zone, 'tidePool');
});

test('Key island landmarks sit at sensible land or sea elevations', () => {
  assert.ok(getIslandHeight(LANDMARKS.lighthouse.x, LANDMARKS.lighthouse.z) > 9.5);
  assert.ok(getIslandHeight(LANDMARKS.campfire.x, LANDMARKS.campfire.z) > 1.0);
  assert.ok(getIslandHeight(LANDMARKS.jettyStart.x, LANDMARKS.jettyStart.z) > 0.0);
  assert.ok(getIslandHeight(LANDMARKS.jettyEnd.x, LANDMARKS.jettyEnd.z) < -1.0);
  assert.ok(getIslandHeight(LANDMARKS.boat.x, LANDMARKS.boat.z) < -1.0);
  assert.ok(getIslandHeight(LANDMARKS.summit.x, LANDMARKS.summit.z) > 20.0);
  // Sprint 1 asymmetric multi-peak, waterfall, sand spit, sea arch & tide pools
  assert.ok(getIslandHeight(LANDMARKS.eastSpur.x, LANDMARKS.eastSpur.z) > 16.0);
  assert.ok(getIslandHeight(LANDMARKS.waterfallTop.x, LANDMARKS.waterfallTop.z) > 12.0);
  assert.ok(getIslandHeight(LANDMARKS.sandSpit.x, LANDMARKS.sandSpit.z) > 0.6);
  assert.ok(getIslandHeight(LANDMARKS.sandSpit.x, LANDMARKS.sandSpit.z) < 2.6);
});

test('Creek channel descends monotonically into the bay with carved bed below water surface', () => {
  for (let i = 0; i < CREEK_POINTS.length; i += 1) {
    const pt = CREEK_POINTS[i];
    const bedY = getIslandHeight(pt.x, pt.z);
    assert.ok(
      bedY < pt.waterY,
      `Creek point ${i} (${pt.x}, ${pt.z}) bed (${bedY.toFixed(2)}) should sit below waterY (${pt.waterY})`,
    );
    if (i > 0) {
      assert.ok(pt.waterY < CREEK_POINTS[i - 1].waterY, `Creek waterY must descend at index ${i}`);
    }
    assert.ok(getCreekProximity(pt.x, pt.z).wetness > 0.8);
  }
});

test('Sea arch spans open seawater tunnel while tide pools and footpath sample cleanly', () => {
  const arch = getSeaArchInfo();
  const centerBed = getIslandHeight(arch.center.x, arch.center.z);
  assert.ok(centerBed < -1.0, `Expected open ocean channel beneath sea arch, got ${centerBed.toFixed(2)}`);
  assert.ok(arch.crownHeight > 6.5 && arch.tunnelClearance > 4.0);

  for (const tp of TIDE_POOLS) {
    const info = getTidePoolInfo(tp.x, tp.z);
    assert.equal(info.inPool, true);
    assert.ok(getIslandHeight(tp.x, tp.z) < tp.waterY, 'Tide pool bed must sit below pool waterY');
  }

  for (const fp of FOOTPATH_POINTS) {
    assert.ok(getFootpathMask(fp.x, fp.z) > 0.5, `Footpath mask should be active at (${fp.x}, ${fp.z})`);
  }
});

test('getWaveHeight dampens amplitude smoothly in shallow water vs deep ocean', () => {
  let maxDeep = 0;
  let maxShallow = 0;
  for (let t = 0; t < 12; t += 0.25) {
    maxDeep = Math.max(maxDeep, Math.abs(getWaveHeight(40, 40, t, -8.0)));
    maxShallow = Math.max(maxShallow, Math.abs(getWaveHeight(40, 40, t, -0.2)));
  }
  assert.ok(maxDeep > maxShallow * 1.8, `expected deep wave (${maxDeep}) > shallow (${maxShallow})`);
});

test('M2-2 wave spectrum: 6 dispersive deep-water components with documented wavelengths', () => {
  assert.equal(WAVE_COMPONENTS.length, 6);
  const lambdas = WAVE_COMPONENTS.map((w) => w.wavelength);
  assert.deepEqual(lambdas, [48, 30, 18, 10.5, 6, 3.2]);
  for (const w of WAVE_COMPONENTS) {
    const dirLen = Math.hypot(w.dirX, w.dirZ);
    assert.ok(Math.abs(dirLen - 1) < 1e-6, `wave direction must be normalized, got ${dirLen}`);
  }
});

test('M2-2 wave spectrum: deep-water dispersion ω=√(g·k) and wavenumber k=2π/λ', () => {
  for (const w of WAVE_COMPONENTS) {
    const expectedFreq = (Math.PI * 2) / w.wavelength;
    assert.ok(Math.abs(w.freq - expectedFreq) < 1e-9, `freq must equal 2π/λ for λ=${w.wavelength}`);
    const expectedSpeed = Math.sqrt(9.81 * w.freq);
    assert.ok(Math.abs(w.speed - expectedSpeed) < 1e-9, `speed must equal √(g·k) for λ=${w.wavelength}`);
  }
});

test('M2-2 wave spectrum: ΣQkA stays in the 0.45–0.55 crest-sharpness band', () => {
  let sumQkA = 0;
  for (const w of WAVE_COMPONENTS) sumQkA += w.steepness * w.freq * w.amp;
  assert.ok(sumQkA > 0.45 && sumQkA < 0.55, `ΣQkA must be in [0.45,0.55], got ${sumQkA.toFixed(4)}`);
  // Loop-free Gerstner: total folding below 1 even at full phase alignment
  assert.ok(sumQkA < 0.9, 'Gerstner crest folding must stay below loop threshold');
});

test('M2-2 wave spectrum: total amplitude bounded for jetty/pier clearance', () => {
  const ampSum = WAVE_COMPONENTS.reduce((acc, w) => acc + w.amp, 0);
  assert.ok(ampSum < 0.5, `Σamp must stay under 0.5 world units, got ${ampSum.toFixed(3)}`);
});

test('M2-2 wave mask: calm at the waterline, full swell in deep water, damped at horizon rim', () => {
  assert.equal(getWaveMask(0.0, 100), 0, 'waterline must be wave-free (no beach clipping)');
  assert.ok(getWaveMask(WAVE_MASK_DEPTHS.near * 0.8, 100) < 0.01, 'sub-threshold depth stays near-flat');
  assert.equal(getWaveMask(6, 100), 1, 'deep water inside 255 radius gets full swell');
  assert.ok(getWaveMask(6, 350) > 0 && getWaveMask(6, 350) < 0.6, 'far-field ramp damps toward rim');
  assert.equal(getWaveMask(6, WAVE_MASK_FAR.far + 15), 0, 'horizon rim is wave-free');
});

test('M2-2 CPU buoyancy matches GPU mask verbatim (shallow damp^0.8 · far damp)', () => {
  // Deep probe: height must equal raw Σ sin·amp · mask(1.0)
  const t = 3.7;
  let raw = 0;
  for (const w of WAVE_COMPONENTS) {
    raw += Math.sin((40 * w.dirX + 40 * w.dirZ) * w.freq + t * w.speed) * w.amp;
  }
  const gpuLike = getWaveHeight(40, 40, t, -8.0);
  assert.ok(Math.abs(gpuLike - raw) < 1e-6, `deep-water elevation ${gpuLike} should equal raw ΣA·sin ${raw}`);

  // Waterline probe: mask → 0 keeps flats & jetty piles clear of wave clipping
  assert.ok(Math.abs(getWaveHeight(-16, 29.5, t, -0.02)) < 0.02, 'waterline elevation must be near zero');
});

test('bakeIslandHeightField produces valid RGBA byte texture with bathymetry, creek plume, and rocky piers', () => {
  const baked = bakeIslandHeightField(64, ISLAND_WORLD_SPAN);
  assert.equal(baked.data.length, 64 * 64 * 4);
  assert.ok(baked.minH < 0 && baked.maxH > 20);
  // Alpha channel always 255
  assert.equal(baked.data[3], 255);
  assert.equal(baked.data[baked.data.length - 1], 255);

  // Verify creek mouth green channel (foam plume) and sea arch pier blue channel (rock surf) are non-zero
  let maxGreen = 0;
  let maxBlue = 0;
  for (let i = 0; i < baked.data.length; i += 4) {
    if (baked.data[i + 1] > maxGreen) maxGreen = baked.data[i + 1];
    if (baked.data[i + 2] > maxBlue) maxBlue = baked.data[i + 2];
  }
  assert.ok(maxGreen > 120, `expected creek outflow plume in G channel, got max=${maxGreen}`);
  assert.ok(maxBlue > 180, `expected rocky surf mask in B channel, got max=${maxBlue}`);
});

test('Sprint 2 fishing village landmarks sit on grounded terraces with clear separation', () => {
  const buildings = [
    { key: 'lighthouse', minH: 11.0, maxSlope: 0.12 },
    { key: 'cottage', minH: 7.5, maxSlope: 0.14 },
    { key: 'boathouse', minH: 0.9, maxSlope: 0.18 },
    { key: 'fisherHouse', minH: 5.0, maxSlope: 0.14 },
    { key: 'coveHouse', minH: 3.8, maxSlope: 0.14 },
    { key: 'westLookout', minH: 5.8, maxSlope: 0.18 },
    { key: 'netRack', minH: 0.35, maxSlope: 0.22 },
  ];

  for (const b of buildings) {
    const pt = LANDMARKS[b.key];
    assert.ok(pt, `Missing LANDMARKS.${b.key}`);
    const info = getSurfaceZone(pt.x, pt.z);
    assert.ok(info.height >= b.minH, `${b.key} elevation too low: ${info.height.toFixed(2)}`);
    assert.ok(info.slope <= b.maxSlope, `${b.key} slope too steep (${info.slope.toFixed(2)} > ${b.maxSlope})`);
    assert.equal(isInsideClearZone(pt.x, pt.z), true, `${b.key} must be protected by isInsideClearZone`);
  }

  // Creek footbridge spans directly over the active creek channel along the footpath
  const br = LANDMARKS.creekBridge;
  assert.ok(getCreekProximity(br.x, br.z).dist < 1.2, 'creekBridge must sit directly over the creek');
  assert.ok(getFootpathMask(br.x, br.z) > 0.6, 'creekBridge must align with FOOTPATH_POINTS');

  // Ensure major enclosed buildings never overlap each other's foundations
  const houses = ['lighthouse', 'cottage', 'boathouse', 'fisherHouse', 'coveHouse', 'westLookout'];
  for (let i = 0; i < houses.length; i += 1) {
    for (let j = i + 1; j < houses.length; j += 1) {
      const a = LANDMARKS[houses[i]];
      const b = LANDMARKS[houses[j]];
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      assert.ok(d >= 5.5, `Buildings ${houses[i]} and ${houses[j]} too close (${d.toFixed(2)})`);
    }
  }
  assert.ok(ARCHITECTURAL_FOOTPRINTS.length >= 10);

  // Net-drying rack keeps clean breathing room from Boathouse wharf
  const nrDist = Math.hypot(LANDMARKS.netRack.x - LANDMARKS.boathouse.x, LANDMARKS.netRack.z - LANDMARKS.boathouse.z);
  assert.ok(nrDist >= 5.0, `netRack too close to boathouse (${nrDist.toFixed(2)})`);
});
