import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  ARCH_METRICS,
  planStairFlight,
} from '../src/data/architectureMetrics.js';
import {
  FOOTPATH_POINTS,
  LANDMARKS,
  getIslandHeight,
} from '../src/data/islandMath.js';
import { computeRenderPixelRatio, QUALITY_TIERS } from '../src/data/quality.js';
import { resetSceneGeometryLog, getSceneGeometryLog } from '../src/scene/createStairs.js';

// Minimal 2D canvas stub so createArchitecture can run headless in Node (for scene geometry assertions)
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
resetSceneGeometryLog();
createArchitecture(undefined, []);
const geometryLog = getSceneGeometryLog();
const stairs = geometryLog.stairs;
const pads = geometryLog.pads;

function rectCorners(cx, cz, halfW, halfD, yaw) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  const local = [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ];
  return local.map(([sx, sz]) => [cx + sx * c + sz * s, cz - sx * s + sz * c]);
}

function rectsOverlap(a, b) {
  // Separating Axis Theorem for two convex quads (points in order irrelevant for projections)
  const axes = [];
  for (const poly of [a, b]) {
    for (let i = 0; i < 4; i += 1) {
      const p0 = poly[i];
      const p1 = poly[(i + 1) % 4];
      const ex = p1[0] - p0[0];
      const ey = p1[1] - p0[1];
      const len = Math.hypot(ex, ey);
      if (len > 1e-6) axes.push([-ey / len, ex / len]);
    }
  }
  for (const [ax, ay] of axes) {
    let minA = Infinity;
    let maxA = -Infinity;
    let minB = Infinity;
    let maxB = -Infinity;
    for (const [x, y] of a) {
      const p = x * ax + y * ay;
      if (p < minA) minA = p;
      if (p > maxA) maxA = p;
    }
    for (const [x, y] of b) {
      const p = x * ax + y * ay;
      if (p < minB) minB = p;
      if (p > maxB) maxB = p;
    }
    if (maxA <= minB + 1e-4 || maxB <= minA + 1e-4) return false;
  }
  return true;
}

test('planStairFlight auto-derives ergonomic steps and rejects overly steep runs', () => {
  const ok = planStairFlight(5.06, 3.78, 1.98);
  assert.equal(ok.feasible, true);
  assert.equal(ok.stepCount, 7);
  assert.ok(ok.stepRise >= ARCH_METRICS.RISER_MIN && ok.stepRise <= ARCH_METRICS.RISER_MAX);
  assert.ok(ok.stepRun >= ARCH_METRICS.TREAD_MIN);
  assert.ok(ok.stepCount * ok.stepRun <= 1.98 + 1e-6);

  const tooSteep = planStairFlight(12.38, 8.89, 2.5);
  assert.equal(tooSteep.feasible, false);
  assert.equal(tooSteep.reason, 'run-too-short-for-riser');
  assert.ok(tooSteep.requiredRun > 2.5);
});

test('all scene stair flights satisfy rise 0.14-0.19m, tread >=0.28m and never bury into terrain', () => {
  assert.ok(stairs.length >= 20, `expected >=20 stair flights, got ${stairs.length}`);
  for (const s of stairs) {
    assert.ok(
      s.stepRise >= ARCH_METRICS.RISER_MIN - 1e-6 && s.stepRise <= ARCH_METRICS.RISER_MAX + 1e-6,
      `${s.name}: riser ${s.stepRise.toFixed(3)} outside ${ARCH_METRICS.RISER_MIN}-${ARCH_METRICS.RISER_MAX}`,
    );
    assert.ok(s.stepRun >= ARCH_METRICS.TREAD_MIN - 1e-6, `${s.name}: tread ${s.stepRun.toFixed(3)} < ${ARCH_METRICS.TREAD_MIN}`);
    assert.ok(s.stepCount >= 1, `${s.name}: non-positive step count`);
    assert.equal(s.steps.length, s.stepCount, `${s.name}: recorded step count mismatch`);
    assert.ok(
      s.maxBuriedBy <= 0.1,
      `${s.name}: terrain above tread by ${s.maxBuriedBy.toFixed(3)}m (steps buried)`,
    );
  }

  // Explicit regression checks from review B1/B2/B3/B4/B6
  const byName = Object.fromEntries(stairs.map((s) => [s.name, s]));
  assert.equal(byName['cottage-porch-5'].stepCount, 5);
  assert.equal(byName['cottage-yard-transition-3'].stepCount, 3);
  assert.ok(byName['cottage-yard-transition-3'].stepRise > 0.15 && byName['cottage-yard-transition-3'].stepRise < 0.18);
  assert.ok(byName['lighthouse-upper'].stepCount + byName['lighthouse-lower'].stepCount === 20);
  assert.ok(byName['lighthouse-upper'].stepRun >= 0.28 && byName['lighthouse-lower'].stepRun >= 0.28);
  const wlTotal = ['westlookout-upper-14', 'westlookout-02', 'westlookout-03', 'westlookout-04', 'westlookout-deck-6']
    .reduce((sum, n) => sum + byName[n].stepCount, 0);
  assert.equal(wlTotal, 36);
  assert.ok(byName['covehouse-outward-2'].stepCount >= 2 && byName['covehouse-lower-7'].stepRun >= 0.28);
  assert.ok(byName['fisherhouse-veranda'].stepCount >= 12 && byName['fisherhouse-veranda'].stepCount <= 13);
  assert.equal(byName['boathouse-jetty-connector'].stepCount, 4);
});

test('all scene landing platforms sit above local terrain (not buried)', () => {
  assert.ok(pads.length >= 15);
  for (const p of pads) {
    assert.ok(
      p.aboveCenter >= 0.02,
      `${p.name}: top ${p.topY.toFixed(2)} vs center terrain ${p.centerGround.toFixed(2)} (buried ${(-p.aboveCenter).toFixed(2)}m)`,
    );
  }
  const byName = Object.fromEntries(pads.map((p) => [p.name, p]));
  // Reviewer B2/B3 platform tolerances: landing tops 0.10-0.20m above measured center terrain
  for (const name of [
    'lighthouse-shoulder',
    'westlookout-landing-1',
    'westlookout-landing-2',
    'westlookout-landing-3',
    'westlookout-landing-4',
    'path-landing-4',
  ]) {
    const p = byName[name];
    assert.ok(p, `missing pad ${name}`);
    assert.ok(p.aboveCenter >= 0.1 && p.aboveCenter <= 0.2, `${name} clearance ${p.aboveCenter.toFixed(2)} not in 0.10-0.20m`);
  }
  const lhMid = byName['lighthouse-mid'];
  assert.ok(lhMid.aboveCenter >= 0.1 && lhMid.aboveMaxCorner >= 0.05, 'lighthouse mid landing must not be buried at any corner');
  assert.ok(lhMid.topY - lhMid.maxGround > 0.05);
});

test('Cove House and Fisherman House stair footprints never overlap deck/railing footprints', () => {
  const covePos = LANDMARKS.coveHouse;
  const coveY = getIslandHeight(covePos.x, covePos.z) - 0.12;
  const coveYaw = 0.28;
  const coveM = new THREE.Matrix4().compose(
    new THREE.Vector3(covePos.x, coveY, covePos.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, coveYaw, 0)),
    new THREE.Vector3(1, 1, 1),
  );
  const coveDeckCenterL = new THREE.Vector3(0, 0, 2.55).applyMatrix4(coveM);
  const coveDeck = rectCorners(coveDeckCenterL.x, coveDeckCenterL.z, 4.95 / 2, 1.85 / 2, coveYaw);
  const coveStairs = stairs.filter((s) => s.name.startsWith('covehouse-'));
  assert.ok(coveStairs.length >= 2);
  for (const flight of coveStairs) {
    for (const st of flight.steps) {
      const stepRect = rectCorners(st.centerX, st.centerZ, st.width / 2, st.stepRun / 2, st.yaw);
      assert.equal(
        rectsOverlap(stepRect, coveDeck),
        false,
        `${flight.name}: step at (${st.centerX.toFixed(2)}, ${st.centerZ.toFixed(2)}) overlaps Cove House deck footprint`,
      );
      // Also ensure the first outward steps start through the true front opening x∈[-2.38,-0.75]
      if (flight.name === 'covehouse-outward-2') {
        const inv = coveM.clone().invert();
        const local = new THREE.Vector3(st.centerX, 0, st.centerZ).applyMatrix4(inv);
        assert.ok(local.x > -2.38 && local.x < -0.75, `cove outward step local x=${local.x.toFixed(2)} outside railing opening`);
        assert.ok(local.z >= 3.475, `cove outward step local z=${local.z.toFixed(2)} must sit outside deck front edge 3.475`);
      }
    }
  }

  const fhPos = LANDMARKS.fisherHouse;
  const fhY = getIslandHeight(fhPos.x, fhPos.z) - 0.12;
  const fhYaw = -0.52;
  const fhM = new THREE.Matrix4().compose(
    new THREE.Vector3(fhPos.x, fhY, fhPos.z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, fhYaw, 0)),
    new THREE.Vector3(1, 1, 1),
  );
  const fhDeckCenterL = new THREE.Vector3(-0.55, 0, 2.25).applyMatrix4(fhM);
  const fhDeck = rectCorners(fhDeckCenterL.x, fhDeckCenterL.z, 3.85 / 2, 1.38 / 2, fhYaw);
  const fhStairs = stairs.filter((s) => s.name === 'fisherhouse-veranda');
  assert.equal(fhStairs.length, 1);
  for (const st of fhStairs[0].steps) {
    const stepRect = rectCorners(st.centerX, st.centerZ, st.width / 2, st.stepRun / 2, st.yaw);
    assert.equal(
      rectsOverlap(stepRect, fhDeck),
      false,
      `fisherhouse-veranda step overlaps Fisher House veranda footprint`,
    );
  }
});

test('footpath data stays in sync with bridge/stair landing nodes and has no bridge-underpass point', () => {
  const bridgeWest = FOOTPATH_POINTS[1];
  const bridgeEast = FOOTPATH_POINTS[3];
  assert.ok(Math.abs(bridgeWest.x + 10.67) < 0.02 && Math.abs(bridgeWest.z - 19.86) < 0.02);
  assert.ok(Math.abs(bridgeEast.x + 3.93) < 0.02 && Math.abs(bridgeEast.z - 20.74) < 0.02);
  assert.equal(FOOTPATH_POINTS.some((p) => Math.abs(p.x + 4.3) < 0.01 && Math.abs(p.z - 20.7) < 0.01), false);
  // Every bridge/stair landing path node has a matching generated stair record
  const stairNames = new Set(stairs.map((s) => s.name));
  assert.ok(stairNames.has('path-seg-3') && stairNames.has('path-seg-4'));
});

test('computeRenderPixelRatio enables 0.78x internal scaling at DPR=1 while keeping maxDpr ceilings', () => {
  const high = QUALITY_TIERS.high;
  assert.ok(Math.abs(computeRenderPixelRatio(1, high, high.defaultResolutionScale, 1) - 0.78) < 1e-9);
  assert.ok(Math.abs(computeRenderPixelRatio(2, high, high.defaultResolutionScale, 1) - 1.56) < 1e-9);
  // Existing computeEffectiveDpr contract untouched
  assert.equal(computeRenderPixelRatio(3, high, 1, 1), 2);
  assert.ok(computeRenderPixelRatio(1, high, 0.78, 0.78) < 0.78);
  // Low tier base scale 1 at DPR 1 stays 1
  assert.equal(computeRenderPixelRatio(1, QUALITY_TIERS.low, QUALITY_TIERS.low.defaultResolutionScale, 1), 1);
});
