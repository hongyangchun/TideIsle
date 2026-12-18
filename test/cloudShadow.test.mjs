import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import {
  CLOUD_SHADOW_DEGRADATION_STEPS,
  CLOUD_SHADOW_PROJECTION,
  CLOUD_SHADOW_TIERS,
  CLOUD_SHADOW_UV_SCALE,
  applyCloudShadowDegradation,
  computeCloudShadowFade,
  coverageToShadowStrength,
  createCloudShadowGovernor,
  getCloudShadowConfig,
  projectCloudShadowUv,
  shouldUpdateCloudShadow,
} from '../src/data/cloudShadow.js';
import { CLOUD_DENSITY_GLSL, CLOUD_LAYER_GLSL } from '../src/scene/atmosphereSky.js';
import {
  CLOUD_SHADOW_GLSL,
  createCloudShadows,
  injectCloudShadow,
} from '../src/scene/createCloudShadows.js';

const makeTexture = () =>
  new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat);

const makeUniforms = () => ({
  uCloudShadowTex: { value: makeTexture() },
  uCloudShadowOffset: { value: new THREE.Vector2() },
  uCloudShadowSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uCloudShadowCoverage: { value: 0.44 },
  uCloudShadowStrength: { value: 0 },
  uCloudShadowParams: { value: new THREE.Vector2(0.0036, 180) },
});

test('F2c tiers: High every frame, Medium every other frame, Low off', () => {
  const high = getCloudShadowConfig('high');
  assert.equal(high.enabled, true);
  assert.equal(high.updateIntervalFrames, 1);

  const medium = getCloudShadowConfig('medium');
  assert.equal(medium.enabled, true);
  assert.equal(medium.updateIntervalFrames, 2, 'Medium refreshes on alternate frames');

  const low = getCloudShadowConfig('low');
  assert.equal(low.enabled, false);
  assert.equal(low.updateIntervalFrames, 0);

  assert.equal(getCloudShadowConfig('unknown'), CLOUD_SHADOW_TIERS.medium);
  assert.ok(Object.isFrozen(CLOUD_SHADOW_TIERS.high));
});

test('F2c projection: uv follows world XZ, sun azimuth and drift offset', () => {
  const sun = [0.5, 0.5, 0.5];
  const p0 = projectCloudShadowUv({ x: 0, y: 0, z: 0 }, sun);
  const p10 = projectCloudShadowUv({ x: 10, y: 0, z: 0 }, sun);
  assert.ok(Math.abs(p10.x - p0.x - 10 * CLOUD_SHADOW_UV_SCALE) < 1e-9, 'world X maps linearly into uv');
  assert.ok(Math.abs(p10.y - p0.y) < 1e-9, 'world Z untouched when moving along X');

  // Drift offset shifts the sample exactly like the sky cloud sheet.
  const drifted = projectCloudShadowUv({ x: 0, y: 0, z: 0 }, sun, undefined, undefined, { x: 0.25, y: -0.5 });
  assert.ok(Math.abs(drifted.x - p0.x - 0.25) < 1e-9);
  assert.ok(Math.abs(drifted.y - p0.y + 0.5) < 1e-9);

  // Sun azimuth decides which way the shadow is displaced (anti-solar offset).
  const east = projectCloudShadowUv({ x: 0, y: 0, z: 0 }, [0.8, 0.5, 0.0]);
  const west = projectCloudShadowUv({ x: 0, y: 0, z: 0 }, [-0.8, 0.5, 0.0]);
  assert.ok(east.x > 0 && west.x < 0, 'shadow offset follows the sun azimuth');
  assert.ok(Math.abs(east.x + west.x) < 1e-9, 'symmetric for opposite sun azimuths');

  // Lower sun stretches the projection (longer shadow travel) than a high sun.
  const lowSun = projectCloudShadowUv({ x: 0, y: 0, z: 0 }, [0.6, 0.3, 0.8]);
  const highSun = projectCloudShadowUv({ x: 0, y: 0, z: 0 }, [0.6, 0.9, 0.8]);
  assert.ok(Math.abs(lowSun.x) > Math.abs(highSun.x), 'grazing sun projects further');

  // Deterministic and finite even below the horizon.
  const a = projectCloudShadowUv({ x: 3, y: 1, z: -2 }, [0.2, 0.7, 0.4]);
  const b = projectCloudShadowUv({ x: 3, y: 1, z: -2 }, [0.2, 0.7, 0.4]);
  assert.deepEqual(a, b);
  const below = projectCloudShadowUv({ x: 0, y: 0, z: 0 }, [0.2, -1, 0.4]);
  assert.ok(Number.isFinite(below.x) && Number.isFinite(below.y));
});

test('F2c coverage mapping: more cloud cover casts a deeper shadow', () => {
  const s02 = coverageToShadowStrength(0.2);
  const s035 = coverageToShadowStrength(0.35);
  const s044 = coverageToShadowStrength(0.44);
  const s055 = coverageToShadowStrength(0.55);
  const s07 = coverageToShadowStrength(0.7);
  assert.ok(s02 < s035 && s035 < s044 && s044 < s055 && s055 < s07, 'monotonic in coverage');
  assert.ok(s02 > 0, 'thin cover keeps a faint footprint');
  assert.ok(Math.abs(s07 - CLOUD_SHADOW_PROJECTION.maxStrength) < 1e-9, 'saturates at max strength');
  assert.equal(coverageToShadowStrength(-1), s02, 'clamped below');
  assert.ok(Math.abs(coverageToShadowStrength(2) - s07) < 1e-12, 'clamped above');
  assert.equal(coverageToShadowStrength(NaN), coverageToShadowStrength(0), 'non-finite falls back to 0');
});

test('F2c day/night fade: fades out at night and low sun elevation', () => {
  assert.equal(computeCloudShadowFade(-0.3, 0), 0, 'night: no cloud shadow');
  assert.equal(computeCloudShadowFade(0.03, 1), 0, 'sun on the horizon: faded out');
  assert.equal(computeCloudShadowFade(0.26, 1), 1, 'full strength once the sun is up');
  assert.equal(computeCloudShadowFade(1, 1), 1);
  assert.equal(computeCloudShadowFade(1, 0), 0, 'dayFactor 0 kills it even with a high sun');

  const mid = computeCloudShadowFade(0.12, 1);
  assert.ok(mid > 0 && mid < 1, `mid elevation is partial, got ${mid}`);
  let prev = 0;
  for (let e = 0; e <= 1; e += 0.05) {
    const f = computeCloudShadowFade(e, 1);
    assert.ok(f >= prev - 1e-9, 'monotonic in sun elevation');
    prev = f;
  }
});

test('F2c cadence: interval gate updates every N frames, 0 means never', () => {
  assert.equal(shouldUpdateCloudShadow(0, 1), true);
  assert.equal(shouldUpdateCloudShadow(1, 1), true);
  assert.equal(shouldUpdateCloudShadow(0, 2), true);
  assert.equal(shouldUpdateCloudShadow(1, 2), false);
  assert.equal(shouldUpdateCloudShadow(2, 2), true);
  assert.equal(shouldUpdateCloudShadow(3, 2), false);
  assert.equal(shouldUpdateCloudShadow(5, 0), false);
  assert.equal(shouldUpdateCloudShadow(5, NaN), false);
});

test('F2c degradation ladder: half-rate -> quarter-rate -> off, with recovery', () => {
  const base = getCloudShadowConfig('high');
  assert.equal(applyCloudShadowDegradation(base, 0).updateIntervalFrames, 1);
  assert.equal(applyCloudShadowDegradation(base, 1).updateIntervalFrames, 2);
  assert.equal(applyCloudShadowDegradation(base, 2).updateIntervalFrames, 4);
  const off = applyCloudShadowDegradation(base, 3);
  assert.equal(off.enabled, false);
  assert.equal(applyCloudShadowDegradation(base, 99).degradationLevel, CLOUD_SHADOW_DEGRADATION_STEPS.length);

  const governor = createCloudShadowGovernor(base);
  assert.equal(governor.getLevel(), 0);
  for (let i = 0; i < 4; i += 1) governor.evaluate(30);
  assert.equal(governor.getLevel(), 1, 'first downgrade after a 4-frame low streak');
  for (let i = 0; i < 4; i += 1) governor.evaluate(30);
  assert.equal(governor.getLevel(), 2);
  for (let i = 0; i < 4; i += 1) governor.evaluate(30);
  assert.equal(governor.getLevel(), 3);
  assert.equal(governor.isExhausted(), true);
  for (let i = 0; i < 12; i += 1) governor.evaluate(30);
  assert.equal(governor.getLevel(), 3, 'stays exhausted');

  for (let i = 0; i < 8; i += 1) governor.evaluate(60);
  assert.equal(governor.getLevel(), 2, 'recovers one step after an 8-frame high streak');
});

test('F2c single cloud-field source: shadows reuse the sky density GLSL verbatim', () => {
  assert.ok(CLOUD_LAYER_GLSL.includes(CLOUD_DENSITY_GLSL), 'sky cloud layer embeds the shared density field');
  assert.ok(CLOUD_SHADOW_GLSL.includes(CLOUD_DENSITY_GLSL), 'cloud shadows embed the same density field');
  assert.equal(CLOUD_LAYER_GLSL.split('float cloudSheetDensity(').length - 1, 1);
  assert.equal(CLOUD_SHADOW_GLSL.split('float cloudSheetDensity(').length - 1, 1);

  assert.ok(CLOUD_SHADOW_GLSL.includes('uCloudShadowSunDir'));
  assert.ok(CLOUD_SHADOW_GLSL.includes('sun.xz * travel'), 'projection displaces along the sun azimuth');
  assert.ok(CLOUD_SHADOW_GLSL.includes('uCloudShadowOffset'), 'drift offset shared with the sky sheet');
  assert.ok(CLOUD_SHADOW_GLSL.includes('smoothstep(0.08, 0.55, density)'), 'contrast curve keeps cores distinct');
  assert.ok(CLOUD_SHADOW_GLSL.includes('* uCloudShadowStrength'));
});

test('F2c material injection scales only direct light and chains previous hooks', () => {
  const calls = [];
  const material = new THREE.MeshStandardMaterial();
  material.onBeforeCompile = function terrainHook(shader) {
    calls.push('terrain');
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      '#include <common>\n// terrain hook',
    );
  };
  const uniforms = makeUniforms();
  assert.equal(injectCloudShadow(material, uniforms), true);
  assert.equal(injectCloudShadow(material, uniforms), false, 'double injection guarded');

  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\nvoid main() {\n#include <project_vertex>\n}',
    fragmentShader: '#include <common>\nvoid main() {\n#include <lights_fragment_end>\n}',
  };
  material.onBeforeCompile(shader, null);
  assert.deepEqual(calls, ['terrain'], 'previous hook still runs');
  assert.ok(shader.fragmentShader.includes('// terrain hook'));
  assert.ok(shader.vertexShader.includes('varying vec3 vCloudShadowWorldPos;'));
  assert.ok(shader.vertexShader.includes('#ifdef USE_INSTANCING'), 'instanced meshes keep correct world pos');
  assert.ok(shader.fragmentShader.includes('cloudShadowVisibility( vCloudShadowWorldPos )'));
  assert.ok(shader.fragmentShader.includes('reflectedLight.directDiffuse *= cloudShadowVis'));
  assert.ok(shader.fragmentShader.includes('reflectedLight.directSpecular *= cloudShadowVis'));
  for (const key of Object.keys(uniforms)) {
    assert.equal(shader.uniforms[key], uniforms[key], `${key} uniform shared, not cloned`);
  }

  // Distinct program cache keys per previous hook (no shader reuse corruption).
  const m1 = new THREE.MeshStandardMaterial();
  m1.onBeforeCompile = function hookA(shader) { shader.vertexShader += '//a'; };
  const m2 = new THREE.MeshStandardMaterial();
  m2.onBeforeCompile = function hookB(shader) { shader.vertexShader += '//b'; };
  injectCloudShadow(m1, makeUniforms());
  injectCloudShadow(m2, makeUniforms());
  assert.notEqual(m1.customProgramCacheKey(), m2.customProgramCacheKey());
});

test('F2c controller: tier cadence, day/night strength and zero lights added', () => {
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  scene.add(mesh);
  const childrenBefore = scene.children.length;

  const high = createCloudShadows({ roots: [scene], quality: { tier: 'high' }, cloudTexture: makeTexture() });
  assert.equal(high.materialCount, 1);
  assert.equal(scene.children.length, childrenBefore, 'no light or helper object added');
  const sun = [0.4, 0.8, 0.2];
  high.update({ sunDir: sun, dayFactor: 1, cloudOffset: { x: 0, y: 0 }, coverage: 0.44 });
  high.update({ sunDir: sun, dayFactor: 1, cloudOffset: { x: 0.1, y: 0 }, coverage: 0.44 });
  let state = high.getState();
  assert.equal(state.enabled, true);
  assert.equal(state.updates, 2, 'High refreshes every frame');
  assert.ok(state.strength > 0.3 && state.strength < 0.7, `daytime strength sane, got ${state.strength}`);
  assert.ok(Math.abs(state.strength - coverageToShadowStrength(0.44)) < 1e-3);

  high.update({ sunDir: [0.4, -0.8, 0.2], dayFactor: 0, cloudOffset: { x: 0.2, y: 0 }, coverage: 0.44 });
  assert.equal(high.getState().strength, 0, 'night kills the shadow');
  high.dispose();
  assert.equal(high.materialCount, 0);

  // Medium refreshes on alternate frames only.
  const mediumScene = new THREE.Scene();
  mediumScene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
  const medium = createCloudShadows({ roots: [mediumScene], quality: { tier: 'medium' }, cloudTexture: makeTexture() });
  medium.update({ sunDir: sun, dayFactor: 1 });
  medium.update({ sunDir: sun, dayFactor: 1 });
  assert.equal(medium.getState().updates, 1, 'Medium updates every other frame');

  // Low patches nothing at all (zero cost baseline).
  const lowScene = new THREE.Scene();
  lowScene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
  const low = createCloudShadows({ roots: [lowScene], quality: { tier: 'low' }, cloudTexture: makeTexture() });
  assert.equal(low.materialCount, 0);
  low.update({ sunDir: sun, dayFactor: 1 });
  assert.equal(low.getState().enabled, false);
  assert.equal(low.getState().updates, 0);
});

test('F2c integration: main wires the controller into the degradation order, no new pass/light', () => {
  const mainSrc = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.ok(mainSrc.includes('createCloudShadows('));
  assert.ok(mainSrc.includes("get('cloudshadow')"), 'A/B URL override present');
  assert.ok(mainSrc.includes('cloudShadows.update('));
  assert.ok(mainSrc.includes('cloudShadowGovernor.evaluate('));
  assert.ok(
    mainSrc.indexOf('reflectionDecision.changed') < mainSrc.indexOf('cloudDecision && cloudDecision.changed'),
    'cloud shadows degrade after reflections',
  );

  const src = readFileSync(new URL('../src/scene/createCloudShadows.js', import.meta.url), 'utf8');
  assert.ok(!/new THREE\.PointLight/.test(src), 'no new point light');
  assert.ok(!/renderer\.render\(/.test(src), 'no new render pass');
  assert.ok(!/WebGLRenderTarget/.test(src), 'no new render target');
});
