import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  REFLECTION_DEGRADATION_STEPS,
  REFLECTION_LAYER,
  REFLECTION_RAY_GROWTH,
  REFLECTION_RAY_MARCH_STEPS,
  REFLECTION_RAY_START,
  applyReflectionDegradation,
  createReflectionGovernor,
  getReflectionConfig,
  shouldUpdateReflection,
} from '../src/data/reflection.js';
import {
  OCEAN_FRAGMENT_SHADER,
  OCEAN_VERTEX_SHADER,
  createOcean,
} from '../src/scene/createOcean.js';
import {
  registerStaticReflectionLayers,
} from '../src/scene/createReflections.js';
import { TIDE_POOL_FRAGMENT_SHADER } from '../src/scene/createLandforms.js';

test('F1 reflection tiers: High realtime 128² every 2 frames, Medium/Low pre-baked PMREM 6/3', () => {
  const high = getReflectionConfig('high');
  assert.equal(high.mode, 'realtime');
  assert.equal(high.cubeSize, 128);
  assert.equal(high.updateIntervalFrames, 2, 'High refreshes the cube every 2 frames');
  assert.equal(high.planarScale, 0.5, 'High planar mirror at 1/2 resolution');

  const medium = getReflectionConfig('medium');
  assert.equal(medium.mode, 'pmrem');
  assert.equal(medium.cubeSize, 0);
  assert.equal(medium.updateIntervalFrames, 0, 'pre-baked tiers never run the cube pass');
  assert.equal(medium.pmremLevels, 6);
  assert.equal(medium.planarScale, 0.25);

  const low = getReflectionConfig('low');
  assert.equal(low.pmremLevels, 3);
  assert.equal(low.planarEnabled, false, 'Low drops the planar mirror');

  assert.equal(getReflectionConfig('unknown'), medium, 'unknown tiers fall back to Medium');
});

test('F1 frame cadence gate: update only on interval multiples and never when disabled', () => {
  assert.equal(shouldUpdateReflection(0, 2), true);
  assert.equal(shouldUpdateReflection(1, 2), false);
  assert.equal(shouldUpdateReflection(2, 2), true);
  assert.equal(shouldUpdateReflection(3, 2), false);
  assert.equal(shouldUpdateReflection(8, 4), true);
  assert.equal(shouldUpdateReflection(6, 4), false);
  assert.equal(shouldUpdateReflection(100, 0), false, 'interval 0 means never');
  assert.equal(shouldUpdateReflection(100, -2), false);
  assert.equal(shouldUpdateReflection(100, Number.NaN), false);
});

test('F1 degradation ladder: cube resolution/cadence fall first, planar last, cube off at the end', () => {
  const high = getReflectionConfig('high');
  const l1 = applyReflectionDegradation(high, 1);
  assert.equal(l1.cubeSize, 64, 'first step halves the cube');
  assert.equal(l1.planarEnabled, true, 'planar survives the first cube trim');
  const l2 = applyReflectionDegradation(high, 2);
  assert.equal(l2.updateIntervalFrames, 4, 'then the update interval doubles');
  const l3 = applyReflectionDegradation(high, 3);
  assert.equal(l3.cubeSize, 32);
  const l5 = applyReflectionDegradation(high, 5);
  assert.equal(l5.planarScale, 0.25);
  const l6 = applyReflectionDegradation(high, 6);
  assert.equal(l6.planarEnabled, false);
  const last = applyReflectionDegradation(high, REFLECTION_DEGRADATION_STEPS.length);
  assert.equal(last.cubeSize, 0);
  assert.equal(last.updateIntervalFrames, 0, 'cube pass is fully off at the end');
  assert.equal(last.degradationLevel, REFLECTION_DEGRADATION_STEPS.length);
});

test('F1 reflection governor: degrades after sustained low FPS, recovers after sustained high FPS', () => {
  const gov = createReflectionGovernor(getReflectionConfig('high'));
  assert.equal(gov.getLevel(), 0);

  // Reflection ladder has hysteresis: 3 low windows do nothing, the 4th steps once.
  for (let i = 0; i < 3; i += 1) assert.equal(gov.evaluate(32).changed, false);
  let d = gov.evaluate(32);
  assert.equal(d.changed, true);
  assert.equal(d.direction, 'down');
  assert.equal(d.config.cubeSize, 64);

  // Exhaust the whole ladder.
  for (let i = 0; i < REFLECTION_DEGRADATION_STEPS.length * 4; i += 1) gov.evaluate(30);
  assert.equal(gov.getLevel(), REFLECTION_DEGRADATION_STEPS.length);
  assert.equal(gov.isExhausted(), true);
  assert.equal(gov.getConfig().cubeSize, 0);

  // Recovery walks back up only after 8 high windows.
  for (let i = 0; i < 7; i += 1) assert.equal(gov.evaluate(60).changed, false);
  d = gov.evaluate(60);
  assert.equal(d.changed, true);
  assert.equal(d.direction, 'up');
  assert.equal(gov.getLevel(), REFLECTION_DEGRADATION_STEPS.length - 1);
});

test('F1 ocean shader: height-field ray-march island shadow + cube/PMREM reflection wiring', () => {
  assert.equal(REFLECTION_RAY_MARCH_STEPS, 5);
  assert.equal(REFLECTION_RAY_START, 8.0);
  assert.equal(REFLECTION_RAY_GROWTH, 1.55);

  assert.ok(OCEAN_FRAGMENT_SHADER.includes('float islandReflectionShadow(vec3 origin, vec3 dir)'));
  assert.ok(
    OCEAN_FRAGMENT_SHADER.includes(`for (int i = 0; i < ${REFLECTION_RAY_MARCH_STEPS}; i += 1)`),
    'ray-march step count comes from the testable policy constant',
  );
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('sampleTerrainHeightForRay(p.xz)'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('textureCube(uReflectCube, R, uCubeMipBias)'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('textureCubeUV(envMap, envMapRotation * R, roughQ)'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('uIslandShadowStrength'));
  assert.ok(OCEAN_FRAGMENT_SHADER.includes('#include <cube_uv_reflection_fragment>'));
  assert.ok(!OCEAN_VERTEX_SHADER.includes('uReflectCube'), 'reflection sampling stays fragment-side');
});

test('F1 ocean reflection uniforms: defaults off, setReflection wires cube/PMREM state', () => {
  const ocean = createOcean({ heightMapSize: 64 });
  const u = ocean.uniforms;
  assert.equal(u.uHasCubeReflection.value, 0);
  assert.equal(u.uUsePmrem.value, 0);
  assert.equal(u.uIslandShadowStrength.value, 1.0);
  assert.equal(u.uCubeMipBias.value, 0.2);

  const fakeCube = new THREE.CubeTexture();
  ocean.setReflection({
    cubeTexture: fakeCube,
    hasCube: true,
    cubeMipBias: 1.2,
    usePmrem: false,
    pmremRoughness: 0.33,
    pmremLevels: 6,
  });
  assert.equal(u.uReflectCube.value, fakeCube);
  assert.equal(u.uHasCubeReflection.value, 1);
  assert.equal(u.uCubeMipBias.value, 1.2);
  assert.equal(u.uPmremRoughness.value, 0.33);
  assert.equal(u.uPmremLevels.value, 6);
  assert.ok(ocean.mesh.material.defines && 'USE_ENVMAP' in ocean.mesh.material.defines,
    'PMREM CubeUV sampling requires the USE_ENVMAP define');
  assert.equal(ocean.mesh.material.defines.ENVMAP_TYPE_CUBE_UV, '');
  ocean.dispose();
});

test('F1 reflection layer registration: only opaque static meshes and lights join the layer', () => {
  const root = new THREE.Group();
  const opaque = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  const transparent = new THREE.Mesh(
    new THREE.BoxGeometry(),
    new THREE.MeshBasicMaterial({ transparent: true }),
  );
  const points = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial());
  const ocean = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  ocean.name = 'DynamicOcean';
  const excluded = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  excluded.userData.excludeFromReflection = true;
  const light = new THREE.DirectionalLight();
  root.add(opaque, transparent, points, ocean, excluded, light);

  const count = registerStaticReflectionLayers([root]);
  assert.equal(count, 1, 'exactly one opaque, non-excluded, non-ocean mesh registered');
  const reflectLayers = new THREE.Layers();
  reflectLayers.set(REFLECTION_LAYER);
  assert.ok(opaque.layers.test(reflectLayers));
  assert.ok(!transparent.layers.test(reflectLayers));
  assert.ok(!points.layers.test(reflectLayers));
  assert.ok(!ocean.layers.test(reflectLayers));
  assert.ok(!excluded.layers.test(reflectLayers));
  assert.ok(light.layers.test(reflectLayers), 'lights must join or the pass renders black');
});

test('F1 tide-pool shader samples the planar mirror through the shared texture matrix', () => {
  assert.ok(TIDE_POOL_FRAGMENT_SHADER.includes('uniform sampler2D uReflectionTex;'));
  assert.ok(TIDE_POOL_FRAGMENT_SHADER.includes('uniform float uReflectionStrength;'));
  assert.ok(TIDE_POOL_FRAGMENT_SHADER.includes('varying vec4 vReflectUv;'));
  assert.ok(TIDE_POOL_FRAGMENT_SHADER.includes('texture2D(uReflectionTex, ruv)'));
});
