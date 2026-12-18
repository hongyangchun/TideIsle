import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { getWindState } from '../src/data/wind.js';
import { getIslandHeight } from '../src/data/islandMath.js';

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

// ---- M2-1 foliage detail cards (leaf atlas + ecological density zoning) ----

function findCardBatch() {
  let cards = null;
  group.traverse((obj) => {
    if (obj.name === 'FoliageDetailCards') cards = obj;
  });
  return cards;
}

test('foliage detail card batch exists: atlas material, alphaTest, no shadow casting, one draw call', () => {
  const cards = findCardBatch();
  assert.ok(cards, 'FoliageDetailCards InstancedMesh missing');
  assert.ok(cards.isInstancedMesh);
  assert.equal(cards.count, cards.instanceMatrix.count);
  assert.equal(cards.castShadow, false, 'cards must not cast shadows (perf plan)');
  const mat = cards.material;
  assert.equal(mat.alphaTest, 0.45);
  assert.ok(mat.map, 'card material must reference the leaf atlas texture');
  assert.equal(mat.map.wrapS, THREE.ClampToEdgeWrapping, 'atlas must clamp to prevent cell bleed');
  assert.equal(mat.map.colorSpace, THREE.SRGBColorSpace);
  assert.ok(typeof mat.onBeforeCompile === 'function');
  assert.equal(String(mat.customProgramCacheKey()), 'tideisle-foliage-card-v1');
});

test('card instance registration: cell + sway attributes valid, terrain-grounded placements', () => {
  const cards = findCardBatch();
  assert.ok(cards);
  const cellAttr = cards.geometry.getAttribute('aCardCell');
  const swayAttr = cards.geometry.getAttribute('aSwayAmp');
  assert.ok(cellAttr && cellAttr.count === cards.count, 'aCardCell instanced attribute missing/mismatched');
  assert.ok(swayAttr && swayAttr.count === cards.count, 'aSwayAmp instanced attribute missing/mismatched');

  const cellHistogram = {};
  for (let i = 0; i < cellAttr.count; i += 1) {
    const cell = cellAttr.getX(i);
    assert.ok(Number.isInteger(cell) && cell >= 0 && cell <= 7, `cell index ${cell} out of atlas range`);
    cellHistogram[cell] = (cellHistogram[cell] || 0) + 1;
    const sway = swayAttr.getX(i);
    assert.ok(sway > 0.2 && sway <= 1.3, `sway amplitude ${sway} out of tuned range`);
  }
  // Species variety: meadow, dune and broadleaf cells must all be populated.
  assert.ok(cellHistogram[0] >= 200, `meadow grass cards too few: ${cellHistogram[0]}`);
  assert.ok(cellHistogram[1] >= 60, `dune grass cards too few: ${cellHistogram[1]}`);
  assert.ok(cellHistogram[2] >= 40, `broadleaf sprig cards too few: ${cellHistogram[2]}`);
  assert.ok(cellHistogram[3] >= 20, `fern frond cards too few: ${cellHistogram[3]}`);
  assert.ok(cellHistogram[4] + cellHistogram[5] >= 30, `flower cards too few: ${cellHistogram[4] + cellHistogram[5]}`);
  // Dry straw tufts are the 5-10% seasonal accent inside the meadow population.
  const dryShare = cellHistogram[6] / cards.count;
  assert.ok(dryShare > 0.02 && dryShare < 0.14, `dry-tuft share out of band: ${dryShare.toFixed(3)}`);
});

test('card placement matches world geometry: instance y sits on the island heightfield', () => {
  const cards = findCardBatch();
  assert.ok(cards);
  const m = new THREE.Matrix4();
  m.identity();
  let checked = 0;
  for (let i = 0; i < cards.count && checked < 60; i += 7) {
    const arr = cards.instanceMatrix.array;
    // Instance i translation lives at floats [12..14] of its 16-float block.
    const base = i * 16;
    const x = arr[base + 12];
    const y = arr[base + 13];
    const z = arr[base + 14];
    const ground = getIslandHeight(x, z);
    assert.ok(Math.abs(y - ground) < 0.35, `card ${i} floats/buries: y=${y.toFixed(2)} ground=${ground.toFixed(2)} at (${x.toFixed(1)},${z.toFixed(1)})`);
    checked += 1;
  }
  assert.ok(checked >= 20, 'not enough instances sampled');
});

