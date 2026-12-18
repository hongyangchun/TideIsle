import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ATMOSPHERE_SKY_GLSL, CLOUD_LAYER_GLSL } from '../src/scene/atmosphereSky.js';
import { SKY_FRAGMENT_SHADER, CLOUD_CONFIG, advanceCloudOffset } from '../src/scene/createSky.js';
import { OCEAN_FRAGMENT_SHADER } from '../src/scene/createOcean.js';
import { createCloudNoiseTexture } from '../src/scene/createProceduralTextures.js';
import { getWindState, createWindStateBuffer } from '../src/data/wind.js';
import { createSky } from '../src/scene/createSky.js';

test('M2-3 analytic atmosphere: per-channel Rayleigh + Mie forward scattering + horizon haze', () => {
  // Signature stays the 9-arg shared contract (sky dome + ocean reflection + horizon blend)
  assert.match(ATMOSPHERE_SKY_GLSL, /vec3 atmosphereSky\(\s*vec3 dir,\s*vec3 sunDir,\s*vec3 moonDir,/);

  // Per-channel Rayleigh coefficients & view/sun airmass transmittance
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('betaR ='), 'per-channel Rayleigh coefficient vector present');
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('exp(-betaR * viewAirmass'), 'view transmittance applied');
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('exp(-betaR * sunAirmass'), 'sun transmittance (elevation-consistent sun colour) present');

  // Mie forward scattering lobe (Henyey-Greenstein) drives the solar aureole
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('mieHG'), 'Mie HG forward-scatter term present');

  // Horizon haze band + Venus (anti-solar) belt
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('hazeBand'), 'horizon haze band present');
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('venusBelt'), 'Venus anti-solar belt present');

  // Day/night celestial consistency kept: moon disc, milky way, sun/moon visibility ramps
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('moonDisc'), 'moon disc preserved');
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('milkyWay'), 'milky way preserved');
  assert.ok(ATMOSPHERE_SKY_GLSL.includes('sunVisibility'), 'sun visibility ramp preserved');
});

test('M2-3 single sky source: shared GLSL embedded verbatim in sky dome AND ocean, no forks', () => {
  assert.ok(SKY_FRAGMENT_SHADER.includes(ATMOSPHERE_SKY_GLSL), 'sky dome embeds shared GLSL verbatim');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes(ATMOSPHERE_SKY_GLSL), 'ocean embeds shared GLSL verbatim');

  const skyUses = SKY_FRAGMENT_SHADER.split('atmosphereSky(').length - 1;
  const oceanUses = OCEAN_FRAGMENT_SHADER.split('atmosphereSky(').length - 1;
  assert.equal(skyUses, 2, 'sky calls definition reference + 1 invocation');
  assert.equal(oceanUses, 3, 'ocean calls definition reference + reflection + horizon blend');

  // No second atmosphere definition anywhere else
  const skySrc = readFileSync(new URL('../src/scene/createSky.js', import.meta.url), 'utf8');
  const oceanSrc = readFileSync(new URL('../src/scene/createOcean.js', import.meta.url), 'utf8');
  const moduleSrc = readFileSync(new URL('../src/scene/atmosphereSky.js', import.meta.url), 'utf8');
  const definitions =
    (moduleSrc.match(/vec3 atmosphereSky\(/g) || []).length +
    (skySrc.match(/vec3 atmosphereSky\(/g) || []).length +
    (oceanSrc.match(/vec3 atmosphereSky\(/g) || []).length;
  assert.equal(definitions, 1, 'atmosphereSky is defined exactly once (atmosphereSky.js)');
});

test('M2-3 shared 2D cloud layer: one implementation projected in sky dome AND ocean reflection', () => {
  assert.ok(SKY_FRAGMENT_SHADER.includes(CLOUD_LAYER_GLSL), 'sky dome embeds cloud layer GLSL verbatim');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes(CLOUD_LAYER_GLSL), 'ocean reflection embeds cloud layer GLSL verbatim');

  const skyCloudUses = SKY_FRAGMENT_SHADER.split('atmosphereCloudLayer(').length - 1;
  const oceanCloudUses = OCEAN_FRAGMENT_SHADER.split('atmosphereCloudLayer(').length - 1;
  assert.equal(skyCloudUses, 2, 'sky: definition reference + 1 invocation');
  assert.equal(oceanCloudUses, 1, 'ocean: full-layer definition reference only (no direct call)');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('atmosphereCloudLayerCheap('), 'ocean uses the 2-tap reflection variant');
  assert.equal(OCEAN_FRAGMENT_SHADER.split('atmosphereCloudLayerCheap(').length - 1, 2, 'cheap variant: definition reference + 1 invocation');
  assert.equal(SKY_FRAGMENT_SHADER.split('atmosphereCloudLayerCheap(').length - 1, 1, 'sky carries the cheap definition only (shared module), no cheap call');

  assert.ok(CLOUD_LAYER_GLSL.includes('cloudSheetDensity'), 'density field helper present');
  assert.ok(CLOUD_LAYER_GLSL.includes('selfShadow'), 'cheap density self-shadow present');
  assert.ok(CLOUD_LAYER_GLSL.includes('cirrus'), 'high cirrus layer present');
  assert.ok(CLOUD_LAYER_GLSL.includes('moonTint'), 'night clouds take moonlight tint');
});

test('M2-3 cloud noise texture: deterministic, tiling, 4-channel roles', () => {
  const tex = createCloudNoiseTexture(256, 31337);
  assert.equal(tex.image.width, 256);
  assert.equal(tex.wrapS, 1000); // THREE.RepeatWrapping
  assert.equal(tex.wrapT, 1000);
  assert.equal(tex.generateMipmaps, true, 'mipmaps for cheap distance falloff');

  const data = tex.image.data;
  assert.equal(data.length, 256 * 256 * 4);

  // Channel roles: R broad density field, G mid detail, B high-freq erosion, A Worley invert
  let rMid = 0, gVar = 0, bNonzero = 0, aHigh = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > 80 && data[i] < 200) rMid += 1;
    gVar += data[i + 1];
    if (data[i + 2] > 12) bNonzero += 1;
    if (data[i + 3] > 140) aHigh += 1;
  }
  const n = data.length / 4;
  const rFrac = rMid / n;
  assert.ok(rFrac > 0.04 && rFrac < 0.72, `R broad-field coverage sane, got ${(rFrac * 100).toFixed(1)}%`);
  assert.ok(gVar / n > 20, 'G detail channel has variation');
  assert.ok(bNonzero / n > 0.3, 'B erosion channel populated');
  assert.ok(aHigh / n > 0.2 && aHigh / n < 0.9, `A worley-invert balanced, got ${(aHigh / n * 100).toFixed(1)}%`);

  // Determinism
  const tex2 = createCloudNoiseTexture(256, 31337);
  assert.deepEqual(Buffer.from(tex2.image.data).equals(Buffer.from(data)), true);
  const tex3 = createCloudNoiseTexture(256, 40521);
  assert.equal(Buffer.from(tex3.image.data).equals(Buffer.from(data)), false, 'different seed differs');

  // Toroidal tiling: the seam step (x=size-1 -> x=0) must be statistically no
  // larger than any other horizontal step (a broken wrap shows a hard seam).
  const size = 256;
  let seamDiff = 0;
  let sumStepDiff = 0;
  let steps = 0;
  for (let y = 0; y < size; y += 1) {
    for (let c = 0; c < 4; c += 1) {
      seamDiff += Math.abs(data[y * size * 4 + c] - data[(y * size + size - 1) * 4 + c]);
    }
    for (let x = 0; x < size - 1; x += 1) {
      for (let c = 0; c < 4; c += 1) {
        sumStepDiff += Math.abs(data[(y * size + x) * 4 + c] - data[(y * size + x + 1) * 4 + c]);
        steps += 1;
      }
    }
  }
  const avgStep = sumStepDiff / Math.max(steps, 1);
  const avgSeamStep = seamDiff / size / 4;
  assert.ok(
    avgSeamStep < avgStep * 2.2 + 6,
    `seam step ${avgSeamStep.toFixed(1)} must be ~average step ${avgStep.toFixed(1)} (tileable)`,
  );
});

test('M2-3 cloud drift config: pure, wind-driven, deterministic, day vs night speed', () => {
  assert.ok(Object.isFrozen(CLOUD_CONFIG), 'config frozen');
  assert.ok(CLOUD_CONFIG.coverage >= 0.35 && CLOUD_CONFIG.coverage <= 0.55, 'coverage within plan 0.35-0.55');
  assert.ok(CLOUD_CONFIG.offsetWrap >= 16, 'uv offset wrap keeps float precision bounded');

  const wind = createWindStateBuffer();
  const out = { x: 0, y: 0 };

  // Zero dt = no drift
  getWindState(10, 1.0, wind);
  advanceCloudOffset({ x: 3, y: 4 }, wind, 0, out);
  assert.equal(out.x, 3);
  assert.equal(out.y, 4);

  // Drift follows the wind bearing (day sea breeze)
  advanceCloudOffset({ x: 0, y: 0 }, wind, 1, out);
  const toSigned = (v) => (v > CLOUD_CONFIG.offsetWrap / 2 ? v - CLOUD_CONFIG.offsetWrap : v);
  const dx = toSigned(out.x);
  const dz = toSigned(out.y);
  assert.ok(Math.abs(dx) > 1e-4 || Math.abs(dz) > 1e-4, 'clouds actually move');
  const windDot = dx * wind.dirX + dz * wind.dirZ;
  assert.ok(windDot > 0, 'drift direction matches wind field');

  // Deterministic
  const out2 = { x: 0, y: 0 };
  advanceCloudOffset({ x: 0, y: 0 }, wind, 1, out2);
  assert.equal(out2.x, out.x);
  assert.equal(out2.y, out.y);

  // Day breeze (strength 1.0) drifts faster than night land breeze (strength 0.38)
  const dayWind = createWindStateBuffer();
  const nightWind = createWindStateBuffer();
  getWindState(0, 1.0, dayWind);
  getWindState(0, 0.0, nightWind);
  const dayOut = { x: 0, y: 0 };
  const nightOut = { x: 0, y: 0 };
  advanceCloudOffset({ x: 0, y: 0 }, dayWind, 1, dayOut);
  advanceCloudOffset({ x: 0, y: 0 }, nightWind, 1, nightOut);
  const dayDist = Math.hypot(toSigned(dayOut.x), toSigned(dayOut.y));
  const nightDist = Math.hypot(toSigned(nightOut.x), toSigned(nightOut.y));
  assert.ok(dayDist > nightDist * 2, `day drift ${dayDist.toFixed(3)} >> night ${nightDist.toFixed(3)}`);

  // Offset stays bounded inside the wrap window (float precision after hours of runtime)
  let o = { x: 0, y: 0 };
  for (let i = 0; i < 5000; i += 1) {
    o = advanceCloudOffset(o, dayWind, 0.5);
  }
  assert.ok(o.x >= 0 && o.x < CLOUD_CONFIG.offsetWrap, 'x stays in wrap window');
  assert.ok(o.y >= 0 && o.y < CLOUD_CONFIG.offsetWrap, 'y stays in wrap window');
});

test('M2-3 sky rebuild: sphere-cloud mesh removed, single projected layer wired', () => {
  const sky = createSky();
  const names = [];
  let triangles = 0;
  sky.group.traverse((obj) => {
    names.push(obj.name);
    if (obj.isMesh && obj.geometry) {
      const idx = obj.geometry.index;
      triangles += idx ? idx.count / 3 : obj.geometry.attributes.position.count / 3;
    }
  });

  assert.ok(!names.includes('DriftingClouds'), '165-puff instanced sphere clouds deleted');
  assert.ok(triangles < 12000, `sky system triangles cut from ~61k to ${triangles} (58k sphere clouds removed)`);

  const dome = sky.group.children.find((c) => c.name === 'SkyDome');
  assert.ok(dome, 'sky dome present');
  const u = dome.material.uniforms;
  assert.ok(u.uCloudTex && u.uCloudTex.value.isDataTexture, 'cloud noise texture bound');
  assert.ok(u.uCloudOffset && u.uCloudOffset.value && u.uCloudOffset.value.isVector2, 'cumulus wind offset uniform');
  assert.ok(u.uCirrusOffset && u.uCirrusOffset.value && u.uCirrusOffset.value.isVector2, 'cirrus offset uniform');
  assert.ok(Math.abs(u.uCloudCoverage.value - CLOUD_CONFIG.coverage) < 1e-6, 'coverage comes from shared config');
  sky.dispose();
});
