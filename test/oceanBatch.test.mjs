import test from 'node:test';
import assert from 'node:assert/strict';
import { createWaterNormalTextures, createFoamBubbleTexture } from '../src/scene/createProceduralTextures.js';
import { ATMOSPHERE_SKY_GLSL } from '../src/scene/atmosphereSky.js';
import { SKY_FRAGMENT_SHADER } from '../src/scene/createSky.js';

test('M2-2 shared atmosphere: sky dome shader is wired to the shared atmosphereSky GLSL', () => {
  assert.ok(SKY_FRAGMENT_SHADER.includes(ATMOSPHERE_SKY_GLSL), 'sky fragment must embed the shared GLSL verbatim');
  assert.ok(SKY_FRAGMENT_SHADER.includes('atmosphereSky('), 'sky fragment must call atmosphereSky()');
  // math moved out: no duplicated inlined gradient/halo code left in the sky main body
  const bodyAfterCall = SKY_FRAGMENT_SHADER.slice(SKY_FRAGMENT_SHADER.lastIndexOf('atmosphereSky('));
  assert.ok(!bodyAfterCall.includes('sunHaloWide'), 'sky main must not re-inline halo math');
});

test('M2-2 water normal texture: tileable, valid channels, deterministic from seed', () => {
  const tex = createWaterNormalTextures(128, 18, 90210);
  const data = tex.image.data;
  assert.equal(data.length, 128 * 128 * 4);

  // Alpha stays opaque; no NaN/zeroed channels anywhere
  let bad = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) bad += 1;
    for (let c = 0; c < 3; c += 1) {
      if (!Number.isFinite(data[i + c]) || data[i + c] < 0 || data[i + c] > 255) bad += 1;
    }
  }
  assert.equal(bad, 0, `normal map has ${bad} invalid texel channels`);

  // B (up axis) dominates: normals mostly face up on a gentle swell field
  let upDominant = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i + 2] > 140) upDominant += 1;
  assert.ok(upDominant > (128 * 128) * 0.5, 'water normals should mostly point up');

  // Deterministic generation from the same seed
  const tex2 = createWaterNormalTextures(128, 18, 90210);
  assert.deepEqual(Buffer.from(tex2.image.data).equals(Buffer.from(data)), true);
  const tex3 = createWaterNormalTextures(128, 18, 12345);
  assert.equal(Buffer.from(tex3.image.data).equals(Buffer.from(data)), false, 'different seed should differ');

  assert.equal(tex.wrapS, 1000); // THREE.RepeatWrapping
  assert.equal(tex.wrapT, 1000);
});

test('M2-2 foam bubble texture: Voronoi cell network with dot bubbles and usable alpha range', () => {
  const tex = createFoamBubbleTexture(128, 10, 70707);
  const data = tex.image.data;
  assert.equal(data.length, 128 * 128 * 4);

  let foamPixels = 0;
  let clearPixels = 0;
  let maxAlpha = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 40) foamPixels += 1;
    if (data[i] < 5) clearPixels += 1;
    if (data[i] > maxAlpha) maxAlpha = data[i];
  }
  const coverage = foamPixels / (data.length / 4);
  assert.ok(coverage > 0.08 && coverage < 0.55, `foam alpha coverage should be 8–55%, got ${(coverage * 100).toFixed(1)}%`);
  assert.ok(clearPixels > 0, 'texture must keep fully transparent gaps for breakup');
  assert.ok(maxAlpha >= 200, 'bubble walls/dots must reach strong alpha');
  assert.equal(tex.wrapS, 1000);
  assert.equal(tex.wrapT, 1000);

  // Deterministic from seed
  const tex2 = createFoamBubbleTexture(128, 10, 70707);
  assert.equal(Buffer.from(tex2.image.data).equals(Buffer.from(data)), true);
});
