import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import {
  ARCH_METRICS,
  planStairFlight,
} from '../src/data/architectureMetrics.js';
import {
  BRANCH_FOOTPATHS,
  FOOTPATH_POINTS,
  LANDMARKS,
  getIslandHeight,
} from '../src/data/islandMath.js';
import { computeRenderPixelRatio, QUALITY_TIERS } from '../src/data/quality.js';
import {
  getPadEdgePoint,
  resetSceneGeometryLog,
  getSceneGeometryLog,
} from '../src/scene/createStairs.js';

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
const props = geometryLog.props;
const railings = geometryLog.railings;
const structures = geometryLog.structures;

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

function quadOverlapDepth(a, b) {
  // Separating Axis Theorem minimum penetration depth for two convex quads (0 when separated).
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
  let minDepth = Infinity;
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
    const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
    if (overlap <= 0) return 0;
    if (overlap < minDepth) minDepth = overlap;
  }
  return minDepth;
}

function rectsOverlap(a, b) {
  // Predicate for deck-footprint assertions (1e-4 separation tolerance).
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

function stepRect(step) {
  return rectCorners(step.centerX, step.centerZ, step.width / 2, step.stepRun / 2, step.yaw);
}

function padRect(pad) {
  return rectCorners(pad.x, pad.z, pad.width / 2, pad.depth / 2, pad.yaw || 0);
}

function padLocalRatio(pad, x, z) {
  const dx = x - pad.x;
  const dz = z - pad.z;
  const c = Math.cos(pad.yaw || 0);
  const s = Math.sin(pad.yaw || 0);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return Math.max(Math.abs(lx) / (pad.width * 0.5), Math.abs(lz) / (pad.depth * 0.5));
}

function distPointToSegment(px, pz, a, b) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  let t = l2 ? ((px - a.x) * dx + (pz - a.z) * dz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + dx * t), pz - (a.z + dz * t));
}

function minFootpathDistance(x, z) {
  let minDist = Infinity;
  for (const points of [FOOTPATH_POINTS, ...Object.values(BRANCH_FOOTPATHS)]) {
    for (let i = 0; i < points.length - 1; i += 1) {
      minDist = Math.min(minDist, distPointToSegment(x, z, points[i], points[i + 1]));
    }
  }
  return minDist;
}

function railingSegments() {
  // Normalizes the two railing record shapes (railing runs vs recorded jetty spans).
  return railings.map((r) => {
    if (r.start && r.end) return { x1: r.start.x, z1: r.start.z, x2: r.end.x, z2: r.end.z };
    return { x1: r.x1, z1: r.z1, x2: r.x2, z2: r.z2 };
  });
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

test('scene inventory is exact: 20 stair flights, 25 landing pads and documented step counts', () => {
  assert.equal(stairs.length, 20, `expected exactly 20 stair flights, got ${stairs.length}`);
  assert.equal(pads.length, 25, `expected exactly 25 landing pads, got ${pads.length}`);

  const expectedCounts = {
    'lighthouse-upper': 3,
    'lighthouse-lower': 16,
    'cottage-porch-5': 5,
    'cottage-yard-transition-3': 6,
    'boathouse-landside': 2,
    'boathouse-jetty-connector': 4,
    'fisherhouse-veranda': 13,
    'covehouse-outward-2': 2,
    'covehouse-lower-10': 10,
    'netrack-transition-2': 2,
    'westlookout-01': 19,
    'westlookout-02': 8,
    'westlookout-03': 3,
    'westlookout-04': 6,
    'path-seg-3': 5,
    'path-seg-7': 9,
    'path-seg-9': 7,
    'path-seg-10': 12,
    'path-seg-11': 5,
    'jetty-head-2': 2,
  };
  assert.deepEqual([...new Set(stairs.map((s) => s.name))].sort(), Object.keys(expectedCounts).sort());
  for (const [name, count] of Object.entries(expectedCounts)) {
    const flight = stairs.find((s) => s.name === name);
    assert.ok(flight, `missing stair flight ${name}`);
    assert.equal(flight.stepCount, count, `${name}: expected ${count} steps, got ${flight.stepCount}`);
    assert.equal(flight.steps.length, count, `${name}: recorded step count mismatch`);
  }
  assert.equal(stairs.filter((s) => s.name === 'lighthouse-upper' || s.name === 'lighthouse-lower').reduce((sum, s) => sum + s.stepCount, 0), 19);
  assert.equal(stairs.filter((s) => s.name.startsWith('westlookout-')).reduce((sum, s) => sum + s.stepCount, 0), 36);
  assert.equal(stairs.find((s) => s.name === 'fisherhouse-veranda').stepCount, 13);

  const padNames = pads.map((p) => p.name).sort();
  assert.equal(new Set(padNames).size, 25, 'pad names must be unique');
  for (let i = 0; i < 7; i += 1) assert.ok(padNames.includes(`lighthouse-terrace-${i}`), `missing lighthouse-terrace-${i}`);
  for (let i = 1; i <= 4; i += 1) assert.ok(padNames.includes(`westlookout-landing-${i}`), `missing westlookout-landing-${i}`);
});

test('all scene stair flights satisfy rise 0.14-0.19m, tread >=0.28m and never bury into terrain', () => {
  for (const s of stairs) {
    assert.ok(
      s.stepRise >= ARCH_METRICS.RISER_MIN - 1e-6 && s.stepRise <= ARCH_METRICS.RISER_MAX + 1e-6,
      `${s.name}: riser ${s.stepRise.toFixed(3)} outside ${ARCH_METRICS.RISER_MIN}-${ARCH_METRICS.RISER_MAX}`,
    );
    assert.ok(s.stepRun >= ARCH_METRICS.TREAD_MIN - 1e-6, `${s.name}: tread ${s.stepRun.toFixed(3)} < ${ARCH_METRICS.TREAD_MIN}`);
    assert.ok(s.stepCount >= 1, `${s.name}: non-positive step count`);
    assert.equal(s.steps.length, s.stepCount, `${s.name}: recorded step count mismatch`);
    assert.ok(
      s.maxBuriedBy <= 0.08,
      `${s.name}: terrain above tread by ${s.maxBuriedBy.toFixed(3)}m (steps buried)`,
    );
  }

  const byName = Object.fromEntries(stairs.map((s) => [s.name, s]));
  assert.equal(byName['cottage-porch-5'].stepCount, 5);
  assert.equal(byName['cottage-yard-transition-3'].stepCount, 6);
  assert.ok(byName['lighthouse-upper'].stepRun >= 0.28 && byName['lighthouse-lower'].stepRun >= 0.28);
  assert.ok(byName['covehouse-outward-2'].stepCount >= 2 && byName['covehouse-lower-10'].stepRun >= 0.28);
  assert.equal(byName['boathouse-jetty-connector'].stepCount, 4);
});

test('every flight endpoint sits on its recorded landing pad face at pad-top height', () => {
  const padByName = Object.fromEntries(pads.map((p) => [p.name, p]));
  const requiredEdgeAnchors = [
    ['cottage-porch-5', 'end', 'cottage-porch-landing'],
    ['cottage-yard-transition-3', 'start', 'cottage-porch-landing'],
    ['cottage-yard-transition-3', 'end', 'cottage-yard-landing'],
    ['lighthouse-upper', 'start', 'lighthouse-shoulder'],
    ['lighthouse-upper', 'end', 'lighthouse-mid'],
    ['lighthouse-lower', 'start', 'lighthouse-mid-lower'],
    ['westlookout-01', 'end', 'westlookout-landing-1'],
    ['westlookout-02', 'start', 'westlookout-landing-1'],
    ['westlookout-02', 'end', 'westlookout-landing-2'],
    ['westlookout-03', 'start', 'westlookout-landing-2'],
    ['westlookout-03', 'end', 'westlookout-landing-3'],
    ['westlookout-04', 'start', 'westlookout-landing-3'],
    ['westlookout-04', 'end', 'westlookout-landing-4'],
    ['path-seg-3', 'end', 'path-landing-4'],
    ['path-seg-7', 'end', 'village-square'],
    ['path-seg-9', 'end', 'path-node-10'],
    ['path-seg-10', 'start', 'path-node-10'],
    ['path-seg-10', 'end', 'cottage-yard-landing'],
    ['path-seg-11', 'start', 'cottage-yard-landing'],
    ['fisherhouse-veranda', 'start', 'fisherhouse-stair-threshold'],
    ['covehouse-outward-2', 'end', 'covehouse-turn-landing'],
    ['covehouse-lower-10', 'start', 'covehouse-turn-landing'],
    ['netrack-transition-2', 'start', 'netrack-platform'],
    ['jetty-head-2', 'start', 'jetty-head-landing'],
  ];

  for (const [stairName, side, padName] of requiredEdgeAnchors) {
    const flight = stairs.find((s) => s.name === stairName);
    const pad = padByName[padName];
    assert.ok(flight && pad, `missing ${stairName} or ${padName}`);
    const ex = side === 'start' ? flight.startX : flight.endX;
    const ey = side === 'start' ? flight.startY : flight.endY;
    const ez = side === 'start' ? flight.startZ : flight.endZ;
    // Endpoint must sit on (or just outside, after corner-clip nudging) the pad boundary...
    // getPadEdgePoint uses the OBB support distance, so diagonal anchors legitimately land
    // up to ~sqrt(2) half-extents outside the footprint; never inside, never far away.
    const ratio = padLocalRatio(pad, ex, ez);
    assert.ok(
      ratio >= 0.995 && ratio <= 1.6,
      `${stairName} ${side} (${ex.toFixed(2)},${ez.toFixed(2)}) is not anchored on ${padName}'s boundary (ratio ${ratio.toFixed(3)})`,
    );
    // ...exactly at pad-top height...
    assert.ok(Math.abs(ey - pad.topY) <= 0.01, `${stairName} ${side} height ${ey.toFixed(3)} != ${padName} top ${pad.topY.toFixed(3)}`);
    // ...and the adjacent end step within one ergonomic riser of the pad top.
    const endStep = side === 'start' ? flight.steps[0] : flight.steps[flight.steps.length - 1];
    const endDiff = Math.abs(endStep.topY - pad.topY);
    assert.ok(endDiff <= ARCH_METRICS.RISER_MAX + 1e-6, `${stairName} ${side} end step ${endStep.topY.toFixed(3)} vs ${padName} ${pad.topY.toFixed(3)} diff ${endDiff.toFixed(3)} > 0.19m`);
  }

  for (const flight of stairs) {
    for (const [label, x, y, z] of [
      ['start', flight.startX, flight.startY, flight.startZ],
      ['end', flight.endX, flight.endY, flight.endZ],
    ]) {
      for (const pad of pads) {
        const ratio = padLocalRatio(pad, x, z);
        assert.ok(
          ratio >= 0.995,
          `${flight.name} ${label} endpoint lies inside pad ${pad.name} (ratio ${ratio.toFixed(3)})`,
        );
      }
    }
    for (const step of flight.steps) {
      const sRect = stepRect(step);
      for (const pad of pads) {
        const depth = quadOverlapDepth(sRect, padRect(pad));
        assert.ok(
          depth <= 0.01,
          `${flight.name}: tread at (${step.centerX.toFixed(2)},${step.centerZ.toFixed(2)}) overlaps pad ${pad.name} by ${depth.toFixed(3)}m`,
        );
      }
    }
  }
});

test('no two distinct flights overlap: every step core pair has zero SAT intersection (<=0.02m)', () => {
  let worst = { depth: 0, pair: '' };
  for (let i = 0; i < stairs.length; i += 1) {
    for (let j = i + 1; j < stairs.length; j += 1) {
      const a = stairs[i];
      const b = stairs[j];
      for (const sa of a.steps) {
        const ra = stepRect(sa);
        for (const sb of b.steps) {
          const rb = stepRect(sb);
          const depth = quadOverlapDepth(ra, rb);
          if (depth > worst.depth) {
            worst = { depth, pair: `${a.name} x ${b.name}` };
          }
          assert.ok(
            depth <= 0.02,
            `${a.name} step (${sa.centerX.toFixed(2)},${sa.centerZ.toFixed(2)}) overlaps ${b.name} step (${sb.centerX.toFixed(2)},${sb.centerZ.toFixed(2)}) by ${depth.toFixed(3)}m`,
          );
        }
      }
    }
  }
  assert.ok(worst.depth <= 0.02, `worst stair-stair overlap ${worst.depth.toFixed(3)}m (${worst.pair})`);
});

test('flights that share a nearby endpoint (<0.6m) both meet on a recorded landing pad', () => {
  const endpoints = stairs.flatMap((s) => [
    { name: s.name, side: 'start', x: s.startX, z: s.startZ, y: s.startY },
    { name: s.name, side: 'end', x: s.endX, z: s.endZ, y: s.endY },
  ]);
  for (let i = 0; i < endpoints.length; i += 1) {
    for (let j = i + 1; j < endpoints.length; j += 1) {
      const a = endpoints[i];
      const b = endpoints[j];
      if (a.name === b.name) continue;
      const d = Math.hypot(a.x - b.x, a.z - b.z);
      if (d >= 0.6) continue;
      const padA = pads.find((p) => padLocalRatio(p, a.x, a.z) <= 1.001 && Math.abs(a.y - p.topY) <= 0.02);
      const padB = pads.find((p) => padLocalRatio(p, b.x, b.z) <= 1.001 && Math.abs(b.y - p.topY) <= 0.02);
      assert.ok(
        padA && padB,
        `${a.name}/${a.side} and ${b.name}/${b.side} share an endpoint ${d.toFixed(2)}m apart without landing pads (${padA?.name ?? 'none'} / ${padB?.name ?? 'none'})`,
      );
    }
  }
});

test('all landing platforms keep >=1.0m net landing face and no corner is deeply buried', () => {
  // The fisherhouse bench terrace is a 1.8x0.92m bench plinth (not a walking landing);
  // every other recorded pad must offer a >=1.0m square landing face.
  const walkable = pads.filter((p) => p.name !== 'fisherhouse-bench-terrace');
  for (const p of walkable) {
    assert.ok(p.width >= 1.0 - 1e-9, `${p.name}: width ${p.width} < 1.0m`);
    assert.ok(p.depth >= 1.0 - 1e-9, `${p.name}: depth ${p.depth} < 1.0m`);
    assert.ok(p.width * p.depth >= 1.0 - 1e-9, `${p.name}: net landing area ${p.width * p.depth} < 1.0m2`);
  }
  for (const p of pads) {
    assert.ok(
      p.aboveCenter >= 0.02,
      `${p.name}: top ${p.topY.toFixed(2)} vs center terrain ${p.centerGround.toFixed(2)} (buried ${(-p.aboveCenter).toFixed(2)}m)`,
    );
    assert.ok(
      p.aboveMaxCorner >= -0.05,
      `${p.name}: uphill corner buried by ${(-p.aboveMaxCorner).toFixed(2)}m (top ${p.topY.toFixed(2)}, max corner ground ${p.maxGround.toFixed(2)})`,
    );
  }
  const byName = Object.fromEntries(pads.map((p) => [p.name, p]));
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
    assert.ok(p.aboveMaxCorner >= -0.05, `${name} uphill corner buried`);
  }
  const lhMid = byName['lighthouse-mid'];
  assert.ok(lhMid.aboveMaxCorner >= 0.05, 'lighthouse mid landing must not be buried at any corner');
  assert.ok(lhMid.topY - lhMid.maxGround >= 0.05);
});

test('props and trail lamps stay clear of stairs/pads; lamps are >=0.8m off footpath centerlines', () => {
  const allStepRects = [];
  for (const flight of stairs) {
    for (const step of flight.steps) allStepRects.push({ name: flight.name, rect: stepRect(step) });
  }
  const allPadRects = pads
    .filter((p) => p.name !== 'fisherhouse-bench-terrace')
    .map((p) => ({ name: p.name, rect: padRect(p) }));
  const lamps = props.filter((p) => p.name === 'trail-lamp');
  assert.equal(lamps.length, 9, `expected 9 trail lamps, got ${lamps.length}`);

  for (const prop of props) {
    const pRect = rectCorners(prop.x, prop.z, prop.radius, prop.radius, 0);
    for (const s of allStepRects) {
      const depth = quadOverlapDepth(pRect, s.rect);
      assert.ok(
        depth <= 0.02,
        `prop ${prop.name} at (${prop.x.toFixed(2)},${prop.z.toFixed(2)}) overlaps stair ${s.name} by ${depth.toFixed(2)}m`,
      );
    }
    if (!prop.allowOnPad) {
      for (const p of allPadRects) {
        const depth = quadOverlapDepth(pRect, p.rect);
        assert.ok(
          depth <= 0.02,
          `prop ${prop.name} at (${prop.x.toFixed(2)},${prop.z.toFixed(2)}) overlaps pad ${p.name} by ${depth.toFixed(2)}m`,
        );
      }
    }
    if (prop.name === 'trail-lamp') {
      const pathDist = minFootpathDistance(prop.x, prop.z);
      assert.ok(
        pathDist >= 0.8 - 1e-6,
        `trail lamp at (${prop.x.toFixed(2)},${prop.z.toFixed(2)}) is only ${pathDist.toFixed(2)}m from footpath centerline (needs >=0.8m)`,
      );
    }
  }
  // Explicit regression checks for props called out in review B6.
  const bench = props.find((p) => p.name === 'fisherhouse-bench');
  const laundry = props.find((p) => p.name === 'fisherhouse-laundry-post');
  assert.ok(bench && laundry, 'missing fisherhouse bench/laundry post records');
  assert.equal(bench.allowOnPad, true);
  assert.equal(laundry.allowOnPad, false);
});

test('props, lamps and signposts clear every recorded architectural structure footprint', () => {
  assert.ok(structures.length >= 12, `expected >=12 recorded structures, got ${structures.length}`);
  assert.ok(structures.some((st) => st.name === 'lighthouse-plinth' && st.shape === 'circle'));
  for (const name of [
    'cottage-foundation',
    'cottage-porch',
    'boathouse-body',
    'boathouse-apron',
    'fisherhouse-foundation',
    'fisherhouse-veranda',
    'covehouse-foundation',
    'covehouse-deck',
    'creek-bridge-deck',
    'westlookout-deck',
    'jetty-deck',
  ]) {
    assert.ok(structures.some((st) => st.name === name), `missing recorded structure ${name}`);
  }

  for (const prop of props) {
    const pRect = rectCorners(prop.x, prop.z, prop.radius, prop.radius, 0);
    for (const st of structures) {
      if (st.shape === 'circle') {
        const gap = Math.hypot(prop.x - st.x, prop.z - st.z) - st.radius - prop.radius;
        assert.ok(
          gap >= -0.02,
          `prop ${prop.name} enters ${st.name} plinth radius by ${(-gap).toFixed(2)}m`,
        );
      } else if (st.width != null && st.depth != null) {
        const depth = quadOverlapDepth(pRect, rectCorners(st.x, st.z, st.width / 2, st.depth / 2, st.yaw || 0));
        assert.ok(
          depth <= 0.02,
          `prop ${prop.name} at (${prop.x.toFixed(2)},${prop.z.toFixed(2)}) intersects structure ${st.name} by ${depth.toFixed(2)}m`,
        );
      }
    }
  }
});

test('boathouse jetty connector stays strictly within jetty deck width and clears rope railings', () => {
  const deck = structures.find((st) => st.name === 'jetty-deck');
  const conn = stairs.find((s) => s.name === 'boathouse-jetty-connector');
  assert.ok(deck && conn, 'missing jetty deck structure or connector flight');
  const c = Math.cos(deck.yaw);
  const s = Math.sin(deck.yaw);
  const toLocal = (x, z) => {
    const dx = x - deck.x;
    const dz = z - deck.z;
    return { lx: dx * c - dz * s, lz: dx * s + dz * c };
  };
  const endLocal = toLocal(conn.endX, conn.endZ);
  // Landing point on the deck, and the whole stair width strictly inside the deck planks.
  assert.ok(Math.abs(endLocal.lz) <= deck.depth / 2, 'connector must land within the jetty deck length');
  assert.ok(
    Math.abs(endLocal.lx) + conn.width / 2 <= deck.width / 2,
    `connector end (lx ${endLocal.lx.toFixed(2)}) plus stair half width overhangs the deck width`,
  );

  const segments = railings
    .filter((r) => r.name && r.name.startsWith('jetty-'))
    .map((r) => ({ x1: r.x1, z1: r.z1, x2: r.x2, z2: r.z2 }));
  assert.ok(segments.length >= 4, `expected recorded jetty railing spans, got ${segments.length}`);
  for (const step of conn.steps) {
    for (const seg of segments) {
      const d = distPointToSegment(step.centerX, step.centerZ, { x: seg.x1, z: seg.z1 }, { x: seg.x2, z: seg.z2 });
      assert.ok(
        d >= step.width / 2 + 0.05,
        `connector step (${step.centerX.toFixed(2)},${step.centerZ.toFixed(2)}) passes within ${d.toFixed(2)}m of a jetty rope railing span`,
      );
    }
  }
});

test('fisherhouse bench sits on its recorded level terrace with compliant seat height', () => {
  const bench = props.find((p) => p.name === 'fisherhouse-bench');
  assert.ok(bench, 'missing fisherhouse-bench record');
  assert.ok(bench.benchTerracePad, 'bench must reference its terrace pad');
  const terrace = pads.find((p) => p.name === bench.benchTerracePad);
  assert.ok(terrace, `missing terrace pad ${bench.benchTerracePad}`);
  assert.ok(terrace.aboveMaxCorner >= -0.05, 'bench terrace uphill corner buried');
  // Seat clearance above the terrace surface must be 0.40-0.50m (BENCH_SEAT_HEIGHT contract).
  const seatClearance = bench.benchSeatY - bench.benchSurfaceY;
  assert.ok(seatClearance >= 0.4 - 1e-6 && seatClearance <= 0.5 + 1e-6, `bench seat clearance ${seatClearance.toFixed(2)}m outside 0.40-0.50m`);
  // The bench slab and legs sit on the terrace cap, so the seat is level by construction:
  // require the bench surface to coincide with the terrace pad top.
  assert.ok(Math.abs(bench.benchSurfaceY - terrace.topY) <= 0.01, `bench surface ${bench.benchSurfaceY?.toFixed(2)} != terrace top ${terrace.topY.toFixed(2)}`);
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
      const sRect = rectCorners(st.centerX, st.centerZ, st.width / 2, st.stepRun / 2, st.yaw);
      assert.equal(
        rectsOverlap(sRect, coveDeck),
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
    const sRect = rectCorners(st.centerX, st.centerZ, st.width / 2, st.stepRun / 2, st.yaw);
    assert.equal(
      rectsOverlap(sRect, fhDeck),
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
  assert.ok(stairNames.has('path-seg-3') && stairNames.has('path-seg-10'));
});

test('repeated scene builds do not accumulate geometry registry records', () => {
  const before = { stairs: stairs.length, pads: pads.length, props: props.length };
  assert.deepEqual(before, { stairs: 20, pads: 25, props: 20 });
  resetSceneGeometryLog();
  assert.equal(getSceneGeometryLog().stairs.length, 0);
  createArchitecture(undefined, []);
  const rebuilt = getSceneGeometryLog();
  assert.equal(rebuilt.stairs.length, 20);
  assert.equal(rebuilt.pads.length, 25);
  assert.equal(rebuilt.props.length, 20);
  // Also safe without an explicit reset because createArchitecture resets per build.
  createArchitecture(undefined, []);
  assert.equal(getSceneGeometryLog().stairs.length, 20);
  assert.equal(getSceneGeometryLog().pads.length, 25);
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
