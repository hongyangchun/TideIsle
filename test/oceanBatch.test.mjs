import test from 'node:test';
import assert from 'node:assert/strict';
import { createWaterNormalTextures, createFoamBubbleTexture } from '../src/scene/createProceduralTextures.js';
import { ATMOSPHERE_SKY_GLSL } from '../src/scene/atmosphereSky.js';
import { SKY_FRAGMENT_SHADER } from '../src/scene/createSky.js';
import { OCEAN_VERTEX_SHADER, OCEAN_FRAGMENT_SHADER, createOcean } from '../src/scene/createOcean.js';
import { WAVE_COMPONENTS } from '../src/data/islandMath.js';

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

test('M2-2 ocean uniforms: wave fleet wiring matches the shared WAVE_COMPONENTS exactly', () => {
  const ocean = createOcean({ heightMapSize: 64 });
  const uniforms = ocean.uniforms;
  assert.equal(uniforms.uWavesA.value.length, WAVE_COMPONENTS.length);
  assert.equal(uniforms.uWavesB.value.length, WAVE_COMPONENTS.length);
  WAVE_COMPONENTS.forEach((w, i) => {
    const a = uniforms.uWavesA.value[i];
    assert.equal(a.x, w.dirX, `uWavesA[${i}].x must carry dirX`);
    assert.equal(a.y, w.dirZ, `uWavesA[${i}].y must carry dirZ`);
    assert.equal(a.z, w.amp, `uWavesA[${i}].z must carry amp`);
    assert.equal(a.w, w.freq, `uWavesA[${i}].w must carry wavenumber`);
    const b = uniforms.uWavesB.value[i];
    assert.equal(b.x, w.speed, `uWavesB[${i}].x must carry angular frequency`);
    assert.equal(b.y, w.steepness, `uWavesB[${i}].y must carry Gerstner steepness`);
  });
  ocean.dispose();
});

test('M2-2 ocean material: single-batch flags kept, receiveShadow + lights wiring on', () => {
  const ocean = createOcean({ heightMapSize: 64 });
  const { mesh, uniforms } = ocean;
  assert.equal(mesh.name, 'DynamicOcean');
  assert.equal(mesh.renderOrder, 1, 'ocean stays at renderOrder 1 ahead of water overlays');
  assert.equal(mesh.receiveShadow, true, 'ocean must receive island/pier shadows (A-batch ⑧)');
  assert.equal(mesh.geometry.index.count % 3, 0);
  assert.equal(mesh.material.lights, true, 'lights:true feeds shadow uniforms');
  assert.equal(mesh.material.transparent, true, 'transparent alpha blending preserved');
  assert.equal(mesh.material.depthWrite, true, 'depthWrite:true preserved');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('uniform bool receiveShadow;'), 'fragment declares receiveShadow uniform (renderer sets it per object)');
  ocean.dispose();
});

test('M2-2 ocean shaders: A-batch signature pieces present and shared sky embedded twice', () => {
  // Vertex: uniform-array fleet + shared mask formula + shadow varyings
  assert.ok(OCEAN_VERTEX_SHADER.includes(`uniform vec4 uWavesA[${WAVE_COMPONENTS.length}]`));
  assert.ok(OCEAN_VERTEX_SHADER.includes('pow(smoothstep(0.05, 3.2, depth), 0.8)'), 'mask must match getWaveMask verbatim');
  assert.ok(OCEAN_VERTEX_SHADER.includes('1.0 - smoothstep(255.0, 445.0, radialDist)'), 'far damp must match WAVE_MASK_FAR');
  assert.ok(OCEAN_VERTEX_SHADER.includes('shadowmap_vertex'), 'receiveShadow vertex chunk included');

  // Fragment: shared atmosphere used for BOTH reflection and horizon target
  const reflectUses = OCEAN_FRAGMENT_SHADER.split('atmosphereSky(').length - 1 - 1; // minus the GLSL definition
  assert.equal(reflectUses, 2, 'atmosphereSky must drive reflection AND horizon blend');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('getShadow('), 'shadow lookup present');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('pow(NdotH, 700.0)'), 'sun glint lobe present');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('pow(NdotH, 80.0)'), 'sun glitter band present');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('pow(NdotH, 12.0)'), 'environment scatter lobe present');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('smoothstep(0.0, 0.10, safeDepth)'), 'true-alpha waterline edge');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('foam * 0.8'), 'foam mix cap 0.8');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('voronoiCaustics'), 'Voronoi caustic network present');
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('exp(-safeDepth * vec3(0.40, 0.13, 0.10))'), 'per-channel absorption present');
  assert.ok(!OCEAN_FRAGMENT_SHADER.includes('0.84'), 'legacy fixed fresnel damp removed');
});
