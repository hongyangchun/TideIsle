import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { getWindState } from '../src/data/wind.js';

// Minimal 2D canvas stub so vegetation modules can build headless in Node.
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

const { createVegetationAndEcology } = await import('../src/scene/createVegetation.js');

const disposables = [];
const ecology = createVegetationAndEcology(null, disposables);
const group = ecology.group;

test('ecology group builds with instanced vegetation batches (instance registration intact)', () => {
  group.updateMatrixWorld(true);
  const instanced = [];
  group.traverse((obj) => {
    if (obj.isInstancedMesh && obj.instanceMatrix) instanced.push(obj);
  });
  assert.ok(instanced.length >= 8, `expected >=8 InstancedMesh batches, found ${instanced.length}`);
  for (const inst of instanced) {
    assert.ok(inst.count > 0, `${inst.name || inst.uuid} has zero instances`);
    assert.equal(inst.instanceMatrix.count, inst.count, `${inst.name || inst.uuid} matrix/instance count mismatch`);
  }
});

test('wind uniforms are exposed and fully rewired by update() from getWindState', () => {
  const u = ecology.windUniforms;
  assert.ok(u, 'windUniforms must be exposed on the ecology module');
  assert.ok(u.uTime && u.uWindDir && u.uWindStrength && u.uWindGust, 'missing wind uniform slots');

  const elapsed = 42.7;
  const dayFactor = 0.86;
  ecology.update(elapsed, { dayFactor, sunsetFactor: 0, nightLightsIntensity: 0 });
  const expected = getWindState(elapsed, dayFactor, getWindState(0, 1, createBufferShim()));

  assert.equal(u.uTime.value, elapsed);
  assert.ok(Math.abs(u.uWindDir.value.x - expected.dirX) < 1e-12);
  assert.ok(Math.abs(u.uWindDir.value.y - expected.dirZ) < 1e-12);
  assert.ok(Math.abs(u.uWindStrength.value - expected.strength) < 1e-12);
  assert.ok(Math.abs(u.uWindGust.value - expected.gust) < 1e-12);
  assert.equal(ecology.windState.dirX, expected.dirX);
});

function createBufferShim() {
  return { angle: 0, dirX: 1, dirZ: 0, strength: 1, gust: 0 };
}

test('day vs night update actually swings the shared wind direction uniform', () => {
  ecology.update(10, { dayFactor: 1, sunsetFactor: 0, nightLightsIntensity: 0 });
  const dayDir = ecology.windUniforms.uWindDir.value.clone();
  ecology.update(10, { dayFactor: 0, sunsetFactor: 0, nightLightsIntensity: 0 });
  const nightDir = ecology.windUniforms.uWindDir.value;
  assert.ok(dayDir.dot(nightDir) < 0.9, `day/night directions too similar: ${dayDir.dot(nightDir)}`);
});

test('wind-swayed materials all share the unified uniform objects (single write updates everything)', () => {
  const swayed = [];
  group.traverse((obj) => {
    if (obj.isMesh || obj.isInstancedMesh) {
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && typeof m.onBeforeCompile === 'function' && typeof m.customProgramCacheKey === 'function' && String(m.customProgramCacheKey()).startsWith('tideisle-wind')) {
          swayed.push(m);
        }
      }
    }
  });
  assert.ok(swayed.length >= 5, `expected >=5 wind-swayed materials, found ${swayed.length}`);
  const u = ecology.windUniforms;
  for (const m of swayed) {
    // Capture the shader-uniform wiring the material will register at first compile.
    const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <begin_vertex>", fragmentShader: '' };
    m.onBeforeCompile(shader);
    assert.equal(shader.uniforms.uWindTime, u.uTime, 'uTime not shared');
    assert.equal(shader.uniforms.uWindDir, u.uWindDir, 'uWindDir not shared');
    assert.equal(shader.uniforms.uWindStrength, u.uWindStrength, 'uWindStrength not shared');
    assert.equal(shader.uniforms.uWindGust, u.uWindGust, 'uWindGust not shared');
    assert.ok(shader.vertexShader.includes('uWindDir'), 'vertex shader ignores wind direction');
    assert.ok(shader.vertexShader.includes('uWindGust'), 'vertex shader ignores gust envelope');
  }
  // Sanity: shared uniform object must be a THREE.Vector2 for direct uniform upload.
  assert.ok(u.uWindDir.value instanceof THREE.Vector2);
});
