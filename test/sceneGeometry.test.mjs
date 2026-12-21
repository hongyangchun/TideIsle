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
  getCreekProximity,
  getIslandHeight,
} from '../src/data/islandMath.js';
import {
  CREEK_STEPPING_STONES,
  LIFE_METRICS,
  SPIT_BOARDWALK,
  SPIT_CAMP,
  WATERFALL_LISTEN_PERCH,
  boardwalkSegmentSlopes,
  computeBoardwalkFlights,
} from '../src/data/lifeDetails.js';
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
const archBuild = createArchitecture(undefined, []);
const archGroup = archBuild.group;
const geometryLog = getSceneGeometryLog();

// Independent world-space mesh scan (round-4 B, T1/T5/T7): expands regular + instanced meshes
// from the built scene graph into oriented boxes (centre, width/height/depth from the geometry
// bounding box x world basis lengths, yaw from the world X basis) — the same quantities the
// reviewer's dump/sceneIndex tools report, recomputed here from the scene itself so structure
// RECORDS can be reconciled against the meshes that actually exist (T1), flights swept against
// them (T5), and the bench seat measured off its real mesh (T7).
function scanWorldMeshes(group) {
  group.updateMatrixWorld(true);
  const out = [];
  const tmpM = new THREE.Matrix4();
  group.traverse((o) => {
    if (!o.geometry) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    // Parent-chain label (first named ancestor) — used by the T1 tender union check.
    let chain = '';
    for (let p = o.parent; p; p = p.parent) {
      if (p.name) { chain = p.name; break; }
    }
    const size = new THREE.Vector3();
    o.geometry.boundingBox.getSize(size);
    const push = (mat) => {
      const e = mat.elements;
      const xLen = Math.hypot(e[0], e[1], e[2]) || 1;
      const yLen = Math.hypot(e[4], e[5], e[6]) || 1;
      const zLen = Math.hypot(e[8], e[9], e[10]) || 1;
      out.push({
        x: e[12], y: e[13], z: e[14],
        width: Math.abs(size.x * xLen), height: Math.abs(size.y * yLen), depth: Math.abs(size.z * zLen),
        yaw: Math.atan2(-e[2] / xLen, e[0] / xLen),
        geo: o.geometry.type,
        chain,
      });
    };
    if (o.isInstancedMesh) {
      for (let i = 0; i < o.count; i++) {
        o.getMatrixAt(i, tmpM);
        push(new THREE.Matrix4().multiplyMatrices(o.matrixWorld, tmpM));
      }
    } else if (o.isMesh) {
      push(o.matrixWorld);
    }
  });
  return out;
}
const worldMeshes = scanWorldMeshes(archGroup);
const stairs = geometryLog.stairs;
const pads = geometryLog.pads;
const props = geometryLog.props;
const railings = geometryLog.railings;
const slabs = geometryLog.slabs;
const structures = geometryLog.structures;

// Flight endpoints that are still allowed to be pushed off their pad face (resolver `relaxed`), keyed by
// `<flight>/<end>` and tagged with the repair stage that owns the fix. This is the single whitelist in the repo:
// the endpoint test asserts that the set of off-face pad anchors equals it exactly, so an endpoint can neither
// be relaxed without being listed here, nor stay listed once it has been fixed. It has to be empty before the
// round-4 re-review: round-4 A1 removed the node-10 / cottage-yard entries, round-4 A2 removed the boathouse
// apron + jetty-head entries (apron registered as a pad, both flights re-laned dead-normal on its south face,
// jetty-head landing re-seated in the plankless bay — P0-1/P1-5). Round-4 A3 removed the last entry:
// the village re-route meets path-node-10's west face dead-normal, so the whitelist is now empty and
// every pad endpoint is held to the formal <=0.05m off-face assertion.
const OFF_FACE_EXEMPTIONS = Object.freeze({});

const PAD_FACE_TOLERANCE = 0.05; // max off-face distance of a pad anchor and max face -> end-tread opening (m)

// Local coordinates of a world point in a pad's frame.
function padLocal(pad, x, z) {
  const dx = x - pad.x;
  const dz = z - pad.z;
  const c = Math.cos(pad.yaw || 0);
  const s = Math.sin(pad.yaw || 0);
  return { lx: dx * c - dz * s, lz: dx * s + dz * c };
}

// Signed distance by which a point lies outside the pad rectangle (negative = inside), measured on the axis
// the point is furthest out on — the same quantity the reviewer's q2 tool reports as "off".
function padOffFace(pad, x, z) {
  const { lx, lz } = padLocal(pad, x, z);
  return Math.max(Math.abs(lx) - pad.width * 0.5, Math.abs(lz) - pad.depth * 0.5);
}

// Which face of the pad a point on/just outside its boundary belongs to, plus that face's outward normal and
// the point's coordinate along the face.
function padFaceAt(pad, x, z) {
  const { lx, lz } = padLocal(pad, x, z);
  const useX = Math.abs(lx) / (pad.width * 0.5) >= Math.abs(lz) / (pad.depth * 0.5);
  const c = Math.cos(pad.yaw || 0);
  const s = Math.sin(pad.yaw || 0);
  // Pad +X axis in world = (cos yaw, -sin yaw); pad +Z axis = (sin yaw, cos yaw).
  if (useX) {
    return { face: lx >= 0 ? 'east' : 'west', nx: lx >= 0 ? c : -c, nz: lx >= 0 ? -s : s, along: lz, len: pad.depth };
  }
  return { face: lz >= 0 ? 'south' : 'north', nx: lz >= 0 ? s : -s, nz: lz >= 0 ? c : -c, along: lx, len: pad.width };
}

function flightEndpoint(flight, side) {
  return side === 'start'
    ? { x: flight.startX, y: flight.startY, z: flight.startZ }
    : { x: flight.endX, y: flight.endY, z: flight.endZ };
}

// Every flight end that is anchored on a registered landing pad: nearest pad within 1.6x its half
// extents at pad-top height. (Round-4 A2: the boathouse apron is now a registered pad too, so the
// former structure-derived apron stand-in is gone.)
function padAnchoredEndpoints() {
  const out = [];
  for (const flight of stairs) {
    for (const side of ['start', 'end']) {
      const e = flightEndpoint(flight, side);
      let best = null;
      for (const pad of pads) {
        const { lx, lz } = padLocal(pad, e.x, e.z);
        const ratio = Math.max(Math.abs(lx) / (pad.width * 0.5), Math.abs(lz) / (pad.depth * 0.5));
        if (!best || ratio < best.ratio) best = { pad, ratio };
      }
      if (!best || best.ratio > 1.6) continue;
      const topY = best.pad.topY;
      if (topY === null || topY === undefined || Math.abs(topY - e.y) > 0.02) continue;
      const off = padOffFace(best.pad, e.x, e.z);
      const gap = flight.steps.length ? faceToTreadGap(flight, side, best.pad, e) : 0;
      // A joint is "open" when the anchor is off its face OR the end tread leaves a slot to the face.
      out.push({ flight, side, ...e, pad: best.pad, padTopY: topY, off, gap, open: Math.max(off, gap) > PAD_FACE_TOLERANCE, key: `${flight.name}/${side}` });
    }
  }
  return out;
}

// Largest opening between the pad face and the near edge of the end tread (both near-edge corners measured
// against the face plane; 0 when the tread nose sits on or under the face).
function faceToTreadGap(flight, side, pad, endpoint) {
  const step = side === 'start' ? flight.steps[0] : flight.steps[flight.steps.length - 1];
  const yaw = step.yaw;
  const ux = Math.sin(yaw);
  const uz = Math.cos(yaw); // travel direction
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw); // lateral direction
  const dir = side === 'start' ? -1 : 1; // from the tread centre toward the pad
  const mx = step.centerX + dir * (step.stepRun * 0.5) * ux;
  const mz = step.centerZ + dir * (step.stepRun * 0.5) * uz;
  const f = padFaceAt(pad, endpoint.x, endpoint.z);
  let gap = 0;
  for (const sign of [-1, 1]) {
    const cx = mx + sign * (step.width * 0.5) * rx;
    const cz = mz + sign * (step.width * 0.5) * rz;
    // Signed distance in front of the face plane (face centre = pad centre + half extent along the normal).
    const half = f.face === 'east' || f.face === 'west' ? pad.width * 0.5 : pad.depth * 0.5;
    const d = (cx - pad.x) * f.nx + (cz - pad.z) * f.nz - half;
    gap = Math.max(gap, d);
  }
  return gap;
}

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

test('scene inventory is exact: 21 stair flights, 29 landing pads and documented step counts', () => {
  assert.equal(stairs.length, 21, `expected exactly 21 stair flights, got ${stairs.length}`);
  assert.equal(pads.length, 29, `expected exactly 29 landing pads, got ${pads.length}`);

  const expectedCounts = {
    'lighthouse-upper': 3,
    'lighthouse-lower': 14, // round-4 B: lhBot moved south + foot raised (T8) — 13 -> 14 steps
    'cottage-porch-5': 5,
    'cottage-yard-transition-3': 6,
    'boathouse-landside': 3,
    'boathouse-jetty-connector': 3,
    'fisherhouse-veranda': 12, // round-4 B: foot nudged 5cm SW (T5 corner clearance) — 13 -> 12 steps
    'covehouse-outward-2': 2,
    'covehouse-lower-10': 10,
    // 'netrack-transition-2' deleted in round-4 B (coordinator decision A — no feasible exit lane)
    'westlookout-01': 19,
    'westlookout-02': 8,
    'westlookout-03': 3,
    'westlookout-04': 6,
    'path-seg-3': 5,
    'path-seg-7': 9,
    'path-seg-8': 8,
    'path-seg-15': 7,
    'jetty-head-2': 2,
    'spit-boardwalk-start': 4,
    'spit-boardwalk-end': 3,
    'waterfall-listen-3': 3,
  };
  assert.deepEqual([...new Set(stairs.map((s) => s.name))].sort(), Object.keys(expectedCounts).sort());
  for (const [name, count] of Object.entries(expectedCounts)) {
    const flight = stairs.find((s) => s.name === name);
    assert.ok(flight, `missing stair flight ${name}`);
    assert.equal(flight.stepCount, count, `${name}: expected ${count} steps, got ${flight.stepCount}`);
    assert.equal(flight.steps.length, count, `${name}: recorded step count mismatch`);
  }
  assert.equal(stairs.filter((s) => s.name === 'lighthouse-upper' || s.name === 'lighthouse-lower').reduce((sum, s) => sum + s.stepCount, 0), 17);
  assert.equal(stairs.filter((s) => s.name.startsWith('westlookout-')).reduce((sum, s) => sum + s.stepCount, 0), 36);
  // (lighthouse total: 3 + 14 — lh-lower went 13 -> 14 in round-4 B with the lhBot move)
  assert.equal(stairs.find((s) => s.name === 'fisherhouse-veranda').stepCount, 12);

  const padNames = pads.map((p) => p.name).sort();
  assert.equal(new Set(padNames).size, 29, 'pad names must be unique');
  assert.ok(padNames.includes('boathouse-apron'), 'missing boathouse-apron pad (round-4 A2 T2)');
  for (let i = 0; i < 7; i += 1) assert.ok(padNames.includes(`lighthouse-terrace-${i}`), `missing lighthouse-terrace-${i}`);
  for (let i = 1; i <= 4; i += 1) assert.ok(padNames.includes(`westlookout-landing-${i}`), `missing westlookout-landing-${i}`);
  assert.ok(padNames.includes('lighthouse-mid-lower'), 'missing lighthouse-mid-lower');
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
  assert.equal(byName['boathouse-jetty-connector'].stepCount, 3);
});

// T8 (round-4 B): dense 13x7 sampling of every tread's full rectangle against terrain.
// buried = terrain height - tread top (positive = tread under terrain).
// HARD thresholds (asserted): any sample buried <= 0.30m, and no tread >50% of samples buried.
// TARGET thresholds (diagnostic only, listed in the round-4 B report): any sample <= 0.10m and
// no tread >25% of samples buried >0.05m. Sampling includes tread edges/corners (the strictest
// reading — corners are where slope burial actually bites).
test('T8: every tread stays out of terrain under dense 13x7 sampling (hard thresholds)', (t) => {
  let checked = 0;
  const targetMisses = [];
  for (const flight of stairs) {
    for (let s = 0; s < flight.steps.length; s++) {
      const step = flight.steps[s];
      const ux = Math.sin(step.yaw);
      const uz = Math.cos(step.yaw); // heading (+local Z)
      const rx = Math.cos(step.yaw);
      const rz = -Math.sin(step.yaw); // lateral (+local X)
      let maxBuried = -Infinity;
      let nAny = 0;
      let n05 = 0;
      const total = 13 * 7;
      for (let a = 0; a < 13; a++) {
        for (let b = 0; b < 7; b++) {
          const lx = (a / 12 - 0.5) * step.width;
          const lz = (b / 6 - 0.5) * step.stepRun;
          const buried = getIslandHeight(step.centerX + rx * lx + ux * lz, step.centerZ + rz * lx + uz * lz) - step.topY;
          if (buried > maxBuried) maxBuried = buried;
          if (buried > 0) nAny++;
          if (buried > 0.05) n05++;
        }
      }
      checked += total;
      const pctAny = (100 * nAny) / total;
      const pct05 = (100 * n05) / total;
      assert.ok(
        maxBuried <= 0.3 + 1e-9,
        `${flight.name} step ${s + 1}: dense sample buried ${maxBuried.toFixed(3)}m (hard max 0.30m)`,
      );
      assert.ok(
        pctAny <= 50 + 1e-9,
        `${flight.name} step ${s + 1}: ${pctAny.toFixed(1)}% of tread area buried (hard max 50%)`,
      );
      if (maxBuried > 0.1 || pct05 > 25) {
        targetMisses.push(
          `${flight.name} step ${s + 1}: max ${maxBuried.toFixed(3)}m, >0.05m on ${pct05.toFixed(1)}%`,
        );
      }
    }
  }
  assert.ok(checked >= 10000, `T8 sweep covered only ${checked} sample points`);
  t.diagnostic(`T8 target-threshold misses (${targetMisses.length}): ${targetMisses.join('; ') || 'none'}`);
});

test('every pad-anchored flight endpoint sits on its pad face (<= 0.05m off) with its end tread closing the joint (<= 0.05m)', () => {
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
    ['path-seg-8', 'start', 'village-square'],
    ['path-seg-8', 'end', 'west-slope-landing-1'],
    ['path-seg-15', 'start', 'path-node-10'],
    ['path-seg-15', 'end', 'cottage-yard-landing'],
    ['fisherhouse-veranda', 'start', 'fisherhouse-stair-threshold'],
    ['covehouse-outward-2', 'end', 'covehouse-turn-landing'],
    ['covehouse-lower-10', 'start', 'covehouse-turn-landing'],
    // round-4 B: netrack-transition-2 deleted (coordinator decision A) — netrack-platform has no anchored flight
    // Round-4 A2 (T2): the boathouse apron is a registered pad; both apron flights anchor on its
    // south face, dead-normal, and jetty-head-2 anchors on the jetty-head landing's east face.
    ['boathouse-landside', 'start', 'boathouse-apron'],
    ['boathouse-jetty-connector', 'start', 'boathouse-apron'],
    ['boathouse-jetty-connector', 'end', 'jetty-head-landing'],
    ['jetty-head-2', 'start', 'jetty-head-landing'],
  ];

  for (const [stairName, side, padName] of requiredEdgeAnchors) {
    const flight = stairs.find((s) => s.name === stairName);
    const pad = padByName[padName];
    assert.ok(flight && pad, `missing ${stairName} or ${padName}`);
    const e = flightEndpoint(flight, side);
    // Pad anchors are never pushed off the face: the resolver slides them along it instead. Only endpoints on
    // the stage-tagged whitelist may still be off-face.
    const off = padOffFace(pad, e.x, e.z);
    const exempt = OFF_FACE_EXEMPTIONS[`${stairName}/${side}`];
    if (!exempt) {
      assert.ok(
        off <= PAD_FACE_TOLERANCE,
        `${stairName} ${side} (${e.x.toFixed(2)},${e.z.toFixed(2)}) is ${off.toFixed(3)}m off ${padName}'s face (max ${PAD_FACE_TOLERANCE}m)`,
      );
      // ...and the end tread's near edge closes the joint: no open slot between face and first/last step.
      const gap = faceToTreadGap(flight, side, pad, e);
      assert.ok(
        gap <= PAD_FACE_TOLERANCE,
        `${stairName} ${side}: opening between ${padName}'s face and the end tread is ${gap.toFixed(3)}m (max ${PAD_FACE_TOLERANCE}m)`,
      );
    }
    // ...never inside any pad footprint (whitelisted or not)...
    assert.ok(padLocalRatio(pad, e.x, e.z) >= 0.995, `${stairName} ${side} endpoint lies inside pad ${padName}`);
    // ...exactly at pad-top height...
    assert.ok(Math.abs(e.y - pad.topY) <= 0.01, `${stairName} ${side} height ${e.y.toFixed(3)} != ${padName} top ${pad.topY.toFixed(3)}`);
    // ...and the adjacent end step within one ergonomic riser of the pad top.
    const endStep = side === 'start' ? flight.steps[0] : flight.steps[flight.steps.length - 1];
    const endDiff = Math.abs(endStep.topY - pad.topY);
    assert.ok(endDiff <= ARCH_METRICS.RISER_MAX + 1e-6, `${stairName} ${side} end step ${endStep.topY.toFixed(3)} vs ${padName} ${pad.topY.toFixed(3)} diff ${endDiff.toFixed(3)} > 0.19m`);
  }

  // The whitelist is exact: the off-face (> 0.05m) pad anchors are precisely the whitelisted endpoints, each
  // tagged with the stage that owns it. Fixing one without deleting its entry fails here, as does relaxing a
  // new endpoint without listing it.
  // The relaxed flags used in the source are exactly the whitelisted endpoints (no relaxed endpoint without a
  // whitelist entry, no entry without a relaxed flag).
  assert.deepEqual(
    [...getSceneGeometryLog().relaxedAnchors].sort(),
    Object.keys(OFF_FACE_EXEMPTIONS).sort(),
    'relaxed pad anchors in the source must match OFF_FACE_EXEMPTIONS one-to-one',
  );
  const anchored = padAnchoredEndpoints();
  const openJoints = anchored.filter((a) => a.open).map((a) => a.key).sort();
  assert.deepEqual(
    openJoints,
    Object.keys(OFF_FACE_EXEMPTIONS).sort(),
    `open pad joints (${openJoints.map((k) => `${k} (${anchored.find((a) => a.key === k).off.toFixed(3)}m off, ${anchored.find((a) => a.key === k).gap.toFixed(3)}m slot)`).join('; ')}) must match the stage-tagged whitelist exactly`,
  );
  for (const a of anchored) {
    const owner = OFF_FACE_EXEMPTIONS[a.key];
    if (!owner) continue;
    assert.ok(a.open, `${a.key} is whitelisted for stage ${owner} but its joint is already closed (off ${a.off.toFixed(3)}m, slot ${a.gap.toFixed(3)}m) — remove the whitelist entry`);
  }
  // Every required edge anchor is covered by the scan (no anchor silently missed).
  for (const [stairName, side] of requiredEdgeAnchors) {
    assert.ok(anchored.some((a) => a.flight.name === stairName && a.side === side), `${stairName}/${side} is not detected as a pad anchor`);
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
          depth <= 0.005,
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

// Gap between two convex quads: the largest separation over the SAT axes (<= 0 when they overlap or touch).
function quadGap(a, b) {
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
  let gap = -Infinity;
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
    gap = Math.max(gap, minB - maxA, minA - maxB);
  }
  return gap;
}

// Flight ends anchored on the same pad face (<= 0.05m off the face, pad-top height).
function sameFaceAnchors() {
  const groups = new Map();
  for (const a of padAnchoredEndpoints()) {
    if (a.off > PAD_FACE_TOLERANCE || !pads.includes(a.pad)) continue;
    const f = padFaceAt(a.pad, a.x, a.z);
    const key = `${a.pad.name}/${f.face}`;
    if (!groups.has(key)) groups.set(key, { pad: a.pad, face: f.face, faceLen: f.len, anchors: [] });
    groups.get(key).anchors.push({ ...a, along: f.along, width: a.flight.width });
  }
  return [...groups.values()].filter((g) => new Set(g.anchors.map((a) => a.flight.name)).size >= 2);
}

test('two flights sharing a pad face fit side by side: face length, centre distance and core gap rules', () => {
  const groups = sameFaceAnchors();
  // The switchback landings that carry a same-face pair with both anchors on the face today, including the
  // round-4 A1 cottage-yard-landing foldback pad: its west face carries cottage-yard-transition-3 and
  // path-seg-15 side by side, so the face-length / centre-distance / core-gap rules apply to it as well.
  // Round-4 A2: the boathouse apron's south face likewise carries boathouse-jetty-connector (along +0.5)
  // and boathouse-landside (along +1.8) side by side, 1.30m centre-to-centre.
  const expectedPairs = [
    'boathouse-apron/south',
    'cottage-yard-landing/west',
    'westlookout-landing-1/east',
    'westlookout-landing-2/west',
    'westlookout-landing-3/east',
    'village-square/west',
  ];
  assert.deepEqual(groups.map((g) => `${g.pad.name}/${g.face}`).sort(), expectedPairs.slice().sort());
  for (const g of groups) {
    const [a, b] = g.anchors;
    const exempt = OFF_FACE_EXEMPTIONS[a.key] || OFF_FACE_EXEMPTIONS[b.key];
    if (exempt) continue; // owned by a later stage; must be removed from the whitelist there
    // Face long enough for both stair widths plus end margins.
    assert.ok(
      g.faceLen >= a.width + b.width + 0.25 - 1e-6,
      `${g.pad.name} ${g.face} face ${g.faceLen.toFixed(2)}m < ${a.flight.name} + ${b.flight.name} widths + 0.25m`,
    );
    // Centre distance leaves a >= 0.15m gap between the two flight cores.
    const centre = Math.abs(a.along - b.along);
    assert.ok(
      centre >= a.width / 2 + b.width / 2 + 0.15 - 1e-6,
      `${g.pad.name} ${g.face}: ${a.flight.name} and ${b.flight.name} centres ${centre.toFixed(3)}m apart < ${(a.width / 2 + b.width / 2 + 0.15).toFixed(2)}m`,
    );
    // Measured core gap between the two flights' tread rectangles.
    let coreGap = Infinity;
    for (const sa of a.flight.steps) {
      for (const sb of b.flight.steps) coreGap = Math.min(coreGap, quadGap(stepRect(sa), stepRect(sb)));
    }
    assert.ok(coreGap >= 0.15 - 1e-6, `${g.pad.name} ${g.face}: core gap ${coreGap.toFixed(3)}m between ${a.flight.name} and ${b.flight.name} < 0.15m`);
  }
});

// ---- 3D oriented-box intersection (cheek walls, handrail envelopes, tread cores) ---------------------
function obbAxes(yaw) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [
    [c, 0, -s],
    [0, 1, 0],
    [s, 0, c],
  ];
}
function obbCorners(b) {
  const [ax, ay, az] = obbAxes(b.yaw);
  const out = [];
  for (const i of [-1, 1]) {
    for (const j of [-1, 1]) {
      for (const k of [-1, 1]) {
        out.push([b.x + i * b.hx * ax[0] + j * b.hy * ay[0] + k * b.hz * az[0], b.y + i * b.hx * ax[1] + j * b.hy * ay[1] + k * b.hz * az[1], b.z + i * b.hx * ax[2] + j * b.hy * ay[2] + k * b.hz * az[2]]);
      }
    }
  }
  return out;
}
function obbProject(pts, ax) {
  let mn = Infinity;
  let mx = -Infinity;
  for (const p of pts) {
    const d = p[0] * ax[0] + p[1] * ax[1] + p[2] * ax[2];
    if (d < mn) mn = d;
    if (d > mx) mx = d;
  }
  return [mn, mx];
}
// Penetration depth of two oriented boxes (min overlap over the 15 SAT axes; 0 when separated or touching).
function obbPenetration(A, B) {
  const ca = obbCorners(A);
  const cb = obbCorners(B);
  const aa = obbAxes(A.yaw);
  const ab = obbAxes(B.yaw);
  const axes = [...aa, ...ab];
  for (const u of aa) {
    for (const v of ab) axes.push([u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]);
  }
  let min = Infinity;
  for (const ax of axes) {
    const l = Math.hypot(ax[0], ax[1], ax[2]);
    if (l < 1e-9) continue;
    const n = [ax[0] / l, ax[1] / l, ax[2] / l];
    const [a0, a1] = obbProject(ca, n);
    const [b0, b1] = obbProject(cb, n);
    const ov = Math.min(a1, b1) - Math.max(a0, b0);
    if (ov <= 1e-6) return 0;
    if (ov < min) min = ov;
  }
  return min;
}
function flightSolids(flight) {
  const steps = flight.steps.map((s) => ({ x: s.centerX, y: (s.topY + s.bottomY) * 0.5, z: s.centerZ, hx: s.width * 0.5, hy: (s.topY - s.bottomY) * 0.5, hz: s.stepRun * 0.5, yaw: s.yaw, kind: 'tread' }));
  const walls = (flight.walls || []).map((w) => ({ x: w.x, y: w.y, z: w.z, hx: w.sx * 0.5, hy: w.sy * 0.5, hz: w.sz * 0.5, yaw: w.yaw, kind: 'cheek wall' }));
  // Handrail envelope: posts + rails of the run, as one thin vertical slab along the run (conservative).
  const rails = (flight.rails || []).map((r) => {
    const dx = r.x1 - r.x0;
    const dz = r.z1 - r.z0;
    const len = Math.hypot(dx, dz) + 0.06;
    const yLo = Math.min(r.y0, r.y1) - 0.05;
    const yHi = Math.max(r.y0, r.y1) + r.height + 0.04;
    return { x: (r.x0 + r.x1) * 0.5, y: (yLo + yHi) * 0.5, z: (r.z0 + r.z1) * 0.5, hx: 0.05, hy: (yHi - yLo) * 0.5, hz: len * 0.5, yaw: Math.atan2(dx, dz), kind: 'handrail' };
  });
  return { steps, guards: [...walls, ...rails] };
}

test('cheek walls and handrails of every flight never interpenetrate another flight (treads, walls, handrails)', () => {
  const solids = stairs.map((f) => ({ name: f.name, ...flightSolids(f) }));
  let checked = 0;
  for (let i = 0; i < solids.length; i += 1) {
    for (let j = 0; j < solids.length; j += 1) {
      if (i === j) continue;
      const A = solids[i];
      const B = solids[j];
      // Pairs touching a whitelisted endpoint belong to the stage that owns that endpoint.
      const owned = [`${A.name}/start`, `${A.name}/end`, `${B.name}/start`, `${B.name}/end`].some((k) => OFF_FACE_EXEMPTIONS[k]);
      if (owned) continue;
      for (const g of A.guards) {
        for (const other of [...B.steps, ...B.guards]) {
          checked += 1;
          const d = obbPenetration(g, other);
          assert.ok(d <= 0.002, `${A.name} ${g.kind} @(${g.x.toFixed(2)},${g.y.toFixed(2)},${g.z.toFixed(2)}) intersects ${B.name} ${other.kind} by ${d.toFixed(3)}m`);
        }
      }
    }
  }
  assert.ok(checked > 2000, `wall/rail interpenetration sweep covered only ${checked} box pairs`);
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
      // Round-4 A2 exception: the landside and jetty-head beach feet land 0.48m apart on open
      // beach (terrain is the landing; landside foot sits one max riser above the sand by design).
      // Both must be grounded (within one riser of terrain) for the exception to apply.
      const beachFeetPair =
        (a.name === 'boathouse-landside' && a.side === 'end' && b.name === 'jetty-head-2' && b.side === 'end') ||
        (b.name === 'boathouse-landside' && b.side === 'end' && a.name === 'jetty-head-2' && a.side === 'end');
      if (beachFeetPair) {
        assert.ok(
          Math.abs(a.y - getIslandHeight(a.x, a.z)) <= ARCH_METRICS.RISER_MAX + 1e-6 &&
            Math.abs(b.y - getIslandHeight(b.x, b.z)) <= ARCH_METRICS.RISER_MAX + 1e-6,
          `${a.name}/${a.side} and ${b.name}/${b.side} are near each other but not both grounded beach feet`,
        );
        continue;
      }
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
  // The boathouse apron is a piled deck set against the retained hillside, not a terrain landing:
  // its uphill (north-east) corner terrain sits above deck level behind the rear/east retaining
  // walls by design (measured aboveMaxCorner -1.78m), so only its centre clearance is asserted.
  const retainedDeckPads = new Set(['boathouse-apron']);
  for (const p of pads) {
    assert.ok(
      p.aboveCenter >= 0.02,
      `${p.name}: top ${p.topY.toFixed(2)} vs center terrain ${p.centerGround.toFixed(2)} (buried ${(-p.aboveCenter).toFixed(2)}m)`,
    );
    if (retainedDeckPads.has(p.name)) continue;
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

// ---- Round-4 B: T1 structure-record <-> real-mesh reconciliation (full island) -----------------
// Every structure record must match at least one real mesh footprint from the independent scene
// scan (±0.02m centre and size, yaw modulo pi) — hand-written records included, so a shrunk or
// wrong-sized record (reviewer mutants b2/i) fails here even with the mesh untouched, and a
// tampered derivation helper fails against the independently recomputed scan. Multi-mesh
// composites get union checks; the single exemption is the jetty-deck design envelope (its
// components — planks, stringers, pilings, curbs — are individually mesh-derived records that
// reconcile above, and the bay-excluding deck fit is T6's job).
function yawDiffModPi(a, b) {
  const d = Math.abs(a - b) % Math.PI;
  return Math.min(d, Math.PI - d);
}
function scanCorners(m) {
  const c = Math.cos(m.yaw);
  const s = Math.sin(m.yaw);
  const out = [];
  for (const i of [-1, 1]) {
    for (const j of [-1, 1]) {
      out.push([m.x + i * (m.width / 2) * c + j * (m.depth / 2) * s, m.z - i * (m.width / 2) * s + j * (m.depth / 2) * c]);
    }
  }
  return out;
}
const T1_EXEMPTIONS = new Map([
  ['jetty-deck', 'design envelope incl. the plankless root bay (record carries bayEndZ for T6); plank/stringer/piling/curb components reconcile individually'],
]);
test('T1: every structure record reconciles with a real mesh footprint (round-4 B)', () => {
  assert.equal(structures.length, 87, `expected exactly 87 structure records, got ${structures.length}`);
  for (const name of [
    'cottage-retaining-north', 'cottage-retaining-west',
    'westlookout-curb-rear', 'westlookout-footing',
    'fisherhouse-veranda-post-0', 'fisherhouse-veranda-post-3',
    'covehouse-deck-post-0', 'covehouse-deck-post-3',
    'cottage-porch-post--2.12', 'cottage-porch-post--0.18',
    'boathouse-retaining-east', 'boathouse-tender',
  ]) {
    assert.ok(structures.some((st) => st.name === name), `missing registered structure ${name}`);
  }
  for (const name of T1_EXEMPTIONS.keys()) {
    assert.ok(structures.some((st) => st.name === name), `T1 exemption ${name} has no record (stale exemption)`);
  }
  assert.ok(worldMeshes.length > 1000, `independent mesh scan covered only ${worldMeshes.length} boxes`);

  for (const rec of structures) {
    if (T1_EXEMPTIONS.has(rec.name)) continue;
    if (rec.shape === 'circle') {
      const hit = worldMeshes.find(
        (m) => Math.hypot(m.x - rec.x, m.z - rec.z) <= 0.02 && Math.abs(Math.max(m.width, m.depth) / 2 - rec.radius) <= 0.02,
      );
      assert.ok(hit, `${rec.name}: no real cylinder footprint matches recorded radius ${rec.radius}m at (${rec.x},${rec.z})`);
      continue;
    }
    if (rec.name === 'boathouse-tender') {
      // Group-derived record (world AABB of the rowboat group): reconcile against the union
      // AABB of the tender group's own meshes (chain label from the scan).
      const parts = worldMeshes.filter((m) => m.chain.includes('RepairYardTender'));
      assert.ok(parts.length >= 2, 'boathouse-tender: no tender-group meshes found in scan');
      let mnx = Infinity, mxx = -Infinity, mnz = Infinity, mxz = -Infinity;
      for (const m of parts) {
        for (const [x, z] of scanCorners(m)) {
          if (x < mnx) mnx = x;
          if (x > mxx) mxx = x;
          if (z < mnz) mnz = z;
          if (z > mxz) mxz = z;
        }
      }
      const ucx = (mnx + mxx) / 2;
      const ucz = (mnz + mxz) / 2;
      // Size tolerance 0.10 (centre stays tight): scan corners are yaw-only approximations of
      // the pitched hull planks, measured drift 0.08/0.07 against the true Box3 AABB record.
      assert.ok(
        Math.abs(ucx - rec.x) <= 0.02 && Math.abs(ucz - rec.z) <= 0.02 &&
          Math.abs(mxx - mnx - rec.width) <= 0.1 && Math.abs(mxz - mnz - rec.depth) <= 0.1,
        `boathouse-tender: record (${rec.x.toFixed(2)},${rec.z.toFixed(2)}) ${rec.width.toFixed(2)}x${rec.depth.toFixed(2)} vs tender-group mesh union AABB centre (${ucx.toFixed(2)},${ucz.toFixed(2)}) ${(mxx - mnx).toFixed(2)}x${(mxz - mnz).toFixed(2)}`,
      );
      continue;
    }
    if (rec.name === 'creek-bridge-deck') {
      // Composite envelope over the deck planks/posts: union of BoxGeometry meshes whose
      // centres fall inside the record rect (record yaw frame), yaw-only corners.
      const c = Math.cos(rec.yaw);
      const s = Math.sin(rec.yaw);
      const toLocal = (x, z) => {
        const dx = x - rec.x;
        const dz = z - rec.z;
        return { lx: dx * c - dz * s, lz: dx * s + dz * c };
      };
      let mnx = Infinity, mxx = -Infinity, mnz = Infinity, mxz = -Infinity, n = 0;
      for (const m of worldMeshes) {
        if (m.geo !== 'BoxGeometry') continue;
        const lc = toLocal(m.x, m.z);
        if (Math.abs(lc.lx) >= rec.width / 2 || Math.abs(lc.lz) >= rec.depth / 2) continue;
        if (yawDiffModPi(m.yaw, rec.yaw) > 0.06) continue;
        n++;
        for (const [x, z] of scanCorners(m)) {
          const l = toLocal(x, z);
          if (l.lx < mnx) mnx = l.lx;
          if (l.lx > mxx) mxx = l.lx;
          if (l.lz < mnz) mnz = l.lz;
          if (l.lz > mxz) mxz = l.lz;
        }
      }
      assert.ok(n >= 10, `creek-bridge-deck: only ${n} deck component meshes found in scan`);
      assert.ok(
        Math.abs(mxx - mnx - rec.width) <= 0.06 && Math.abs(mxz - mnz - rec.depth) <= 0.06 &&
          Math.abs((mnx + mxx) / 2) <= 0.06 && Math.abs((mnz + mxz) / 2) <= 0.06,
        `creek-bridge-deck: record ${rec.width}x${rec.depth} vs component union ${(mxx - mnx).toFixed(2)}x${(mxz - mnz).toFixed(2)} centre (${((mnx + mxx) / 2).toFixed(2)},${((mnz + mxz) / 2).toFixed(2)})`,
      );
      continue;
    }
    const centreCandidates = worldMeshes.filter(
      (m) =>
        Math.abs(m.x - rec.x) <= 0.02 &&
        Math.abs(m.z - rec.z) <= 0.02 &&
        yawDiffModPi(m.yaw, rec.yaw || 0) <= 0.01,
    );
    const hit = centreCandidates.find(
      (m) => Math.abs(m.width - rec.width) <= 0.02 && Math.abs(m.depth - rec.depth) <= 0.02,
    );
    assert.ok(
      hit,
      `${rec.name}: no real mesh footprint within ±0.02m of record (${rec.x.toFixed(2)},${rec.z.toFixed(2)}) ${rec.width?.toFixed(2)}x${rec.depth?.toFixed(2)} yaw=${(rec.yaw || 0).toFixed(3)}${rec.meshDerived ? ' (mesh-derived)' : ' (hand record)'}`,
    );
    if (!rec.meshDerived) {
      // Hand records must describe the LARGEST mesh at their centre/yaw — otherwise a shrunk
      // record silently re-attaches to a smaller concentric mesh (mutant (i): foundation record
      // resized to the wall-box footprint at the same centre, which the plain existence check
      // above would happily match). Mesh-derived records are exempt: their mesh is specific
      // (e.g. porch posts sit concentrically inside their stone pad meshes).
      const largest = centreCandidates.reduce((best, m) => (!best || m.width * m.depth > best.width * best.depth ? m : best), null);
      assert.ok(
        largest && Math.abs(largest.width - rec.width) <= 0.02 && Math.abs(largest.depth - rec.depth) <= 0.02,
        `${rec.name}: hand record ${rec.width.toFixed(2)}x${rec.depth.toFixed(2)} is not the largest concentric mesh (${largest ? `${largest.width.toFixed(2)}x${largest.depth.toFixed(2)}` : 'none'})`,
      );
    }
  }
});

// T6 (round-4 A2): per-step jetty checks for every flight connected to the jetty (the connector
// arriving at the jetty-head landing and jetty-head-2 leaving it). In jetty-local coordinates
// (lx across deck, jz along deck from the root, deck half-width from the jetty-deck record):
//   (i) a tread whose centre lies in the deck rectangle fits the deck width across its full
//       rotated footprint (|lx| + across/2 <= half-width — catches the P2-2 west-edge overhang
//       and mutant (k), the connector start slid 0.75m west along the apron south face);
//   (ii) no tread overlaps the planked deck span (jz >= bayEndZ — the root bay is plankless by
//       design, so bay steps sit grounded on the beach, never under planks/stringers — P1-5);
//   (iii) every tread clears every recorded rope-railing span by width/2 + 0.05m (catches
//       mutant (j), rope railings moved to x=0.6 from z=0.3 through the jetty-head steps).
test('jetty-connected flights fit deck width per step, never under planks, and clear rope railings (T6)', () => {
  const deck = structures.find((st) => st.name === 'jetty-deck');
  const conn = stairs.find((s) => s.name === 'boathouse-jetty-connector');
  const head = stairs.find((s) => s.name === 'jetty-head-2');
  assert.ok(deck && conn && head, 'missing jetty deck structure or jetty-connected flights');
  assert.ok(Number.isFinite(deck.bayEndZ), 'jetty-deck record must carry bayEndZ');
  const halfW = deck.width / 2;
  const jLen = deck.depth;
  const c = Math.cos(deck.yaw);
  const s = Math.sin(deck.yaw);
  // Jetty-local: lx across deck, jz from deck root (landside edge) seaward.
  const toJet = (x, z) => {
    const dx = x - deck.x;
    const dz = z - deck.z;
    return { lx: dx * c - dz * s, jz: dx * s + dz * c + jLen / 2 };
  };
  const deckX = [c, -s]; // world (x,z) of deck-local +X
  const deckZ = [s, c]; // world (x,z) of deck-local +Z (seaward)
  const jetToWorld = (lx, jz) => ({
    x: deck.x + deckX[0] * lx + deckZ[0] * (jz - jLen / 2),
    z: deck.z + deckX[1] * lx + deckZ[1] * (jz - jLen / 2),
  });
  // Planked deck rectangle (bay excluded) as a world rect for tread SAT.
  const plankedCenter = jetToWorld(0, (deck.bayEndZ + jLen) / 2);
  const plankedRect = rectCorners(plankedCenter.x, plankedCenter.z, halfW, (jLen - deck.bayEndZ) / 2, deck.yaw);

  // Connector landing point lies on the deck span, inside the deck width.
  const endJet = toJet(conn.endX, conn.endZ);
  assert.ok(endJet.jz >= 0 && endJet.jz <= jLen, 'connector must land within the jetty deck length');
  assert.ok(
    Math.abs(endJet.lx) + conn.width / 2 <= halfW,
    `connector end (lx ${endJet.lx.toFixed(2)}) plus stair half width overhangs the deck width`,
  );

  for (const flight of [conn, head]) {
    for (const step of flight.steps) {
      const jc = toJet(step.centerX, step.centerZ);
      // (i) Width rule for centres over the deck span (jz in [0, jLen]). Round-4 B: the old
      // |lx| <= halfW precondition let a west-slid tread exit the checked region entirely
      // (mutant (k) form); steps over the span must fit the width wherever their centre sits.
      // Steps landward of the root (jz < 0, grounded in the bay/on the beach) stay exempt.
      if (jc.jz >= 0 && jc.jz <= jLen) {
        const heading = [Math.sin(step.yaw), Math.cos(step.yaw)];
        const right = [Math.cos(step.yaw), -Math.sin(step.yaw)];
        const across =
          step.width * Math.abs(right[0] * deckX[0] + right[1] * deckX[1]) +
          step.stepRun * Math.abs(heading[0] * deckX[0] + heading[1] * deckX[1]);
        assert.ok(
          Math.abs(jc.lx) + across / 2 <= halfW + 1e-6,
          `${flight.name} step (${step.centerX.toFixed(2)},${step.centerZ.toFixed(2)}) centre jet-lx ${jc.lx.toFixed(3)} + across/2 ${(across / 2).toFixed(3)} overhangs deck half-width ${halfW.toFixed(2)}`,
        );
      }
      // (ii) No tread under the planked deck.
      const depth = quadOverlapDepth(stepRect(step), plankedRect);
      assert.ok(
        depth <= 0.02,
        `${flight.name} step (${step.centerX.toFixed(2)},${step.centerZ.toFixed(2)}) overlaps planked deck (jz>=${deck.bayEndZ}) by ${depth.toFixed(3)}m`,
      );
    }
  }

  // (iii) Rope-railing clearance for every step of both jetty-connected flights.
  const segments = railings
    .filter((r) => r.name && r.name.startsWith('jetty-'))
    .map((r) => ({ x1: r.x1, z1: r.z1, x2: r.x2, z2: r.z2 }));
  assert.ok(segments.length >= 4, `expected recorded jetty railing spans, got ${segments.length}`);
  for (const flight of [conn, head]) {
    for (const step of flight.steps) {
      for (const seg of segments) {
        const d = distPointToSegment(step.centerX, step.centerZ, { x: seg.x1, z: seg.z1 }, { x: seg.x2, z: seg.z2 });
        assert.ok(
          d >= step.width / 2 + 0.05,
          `${flight.name} step (${step.centerX.toFixed(2)},${step.centerZ.toFixed(2)}) passes within ${d.toFixed(2)}m of a jetty rope railing span`,
        );
      }
    }
  }
});

// M2-0 (P2-3'): the jetty-head-landing pad <-> first deck plank seam on the walk line must stay
// closed by the threshold board. Measured baseline (M2-0): pad cap north edge at walk line
// jet-lx ~0.43 sits at jz ~1.59, first plank south edge jz ~1.83 (0.24m notch, stringer top 1.32
// at its bottom). The board butts plank-4 (0.025m uniform gap, parallel jitter yaw), tucks under
// the pad cap lip across the whole walk funnel (jet-lx 0.10..0.75), tops out flush with the plank
// (1.41), and rests on stringers 0 / +0.98.
test('jetty-head threshold board closes the pad<->plank seam on the walk line (M2-0 P2-3)', () => {
  const deck = structures.find((st) => st.name === 'jetty-deck');
  const pad = pads.find((p) => p.name === 'jetty-head-landing');
  const board = structures.find((st) => st.name === 'jetty-head-threshold-board');
  const plank4 = structures.find((st) => st.name === 'jetty-plank-4');
  const str0 = structures.find((st) => st.name === 'jetty-stringer-0');
  const strE = structures.find((st) => st.name === 'jetty-stringer-0.98');
  assert.ok(deck && pad && board && plank4 && str0 && strE, 'missing deck/pad/board/plank-4/stringer records');
  assert.equal(board.category, 'jetty-timber', 'threshold board must be registered as jetty timber');

  const jLen = deck.depth;
  const c = Math.cos(deck.yaw);
  const s = Math.sin(deck.yaw);
  const toJet = (x, z) => {
    const dx = x - deck.x;
    const dz = z - deck.z;
    return { lx: dx * c - dz * s, jz: dx * s + dz * c + jLen / 2 };
  };
  const bj = toJet(board.x, board.z);
  const p4j = toJet(plank4.x, plank4.z);
  const boardYawL = board.yaw - deck.yaw;
  const plankYawL = plank4.yaw - deck.yaw;
  // Board must be deck-aligned (parallel to the planks) so the butt gap stays uniform.
  assert.ok(Math.abs(boardYawL - plankYawL) <= 0.005, `board local yaw ${boardYawL.toFixed(4)} must match plank-4 ${plankYawL.toFixed(4)}`);
  const boardS = (lx) => bj.jz - board.depth / 2 / Math.cos(boardYawL) + (lx - bj.lx) * Math.tan(boardYawL);
  const boardN = (lx) => bj.jz + board.depth / 2 / Math.cos(boardYawL) + (lx - bj.lx) * Math.tan(boardYawL);
  const plankS = (lx) => p4j.jz - plank4.depth / 2 + (lx - p4j.lx) * Math.tan(plankYawL);
  // (i) Butt to the first plank: no piercing, uniform hairline gap on the board's whole span.
  for (const lx of [bj.lx - board.width / 2 + 0.02, bj.lx, bj.lx + board.width / 2 - 0.02]) {
    const gap = plankS(lx) - boardN(lx);
    assert.ok(gap >= -0.005 && gap <= 0.04, `board->plank gap at lx ${lx.toFixed(2)} is ${gap.toFixed(3)}m (want 0..0.04 butt)`);
  }
  // (ii) Pad cap north boundary must reach the board's south edge across the walk funnel
  // (butt or tuck-under; no exposed-stringer gap on the walking line).
  const pc = Math.cos(pad.yaw);
  const ps = Math.sin(pad.yaw);
  const capCorners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => {
    const wx = pad.x + (i * pad.width / 2 + 0.04 * i) * pc + (j * pad.depth / 2 + 0.04 * j) * ps;
    const wz = pad.z - (i * pad.width / 2 + 0.04 * i) * ps + (j * pad.depth / 2 + 0.04 * j) * pc;
    return toJet(wx, wz);
  });
  const padNorthAt = (lx) => {
    let best = -Infinity;
    for (let e = 0; e < 4; e += 1) {
      const A = capCorners[e];
      const B = capCorners[(e + 1) % 4];
      const dx = B.lx - A.lx;
      if (Math.abs(dx) < 1e-9) continue;
      const t = (lx - A.lx) / dx;
      if (t < -1e-9 || t > 1 + 1e-9) continue;
      best = Math.max(best, A.jz + t * (B.jz - A.jz));
    }
    return best;
  };
  for (let lx = 0.1; lx <= 0.751; lx += 0.05) {
    const gap = boardS(lx) - padNorthAt(lx);
    assert.ok(gap <= 0.03, `pad->board gap at lx ${lx.toFixed(2)} is ${gap.toFixed(3)}m (walk-line seam must stay closed)`);
  }
  // (iii) Surface steps: board top flush with the plank top and never above the pad cap top.
  assert.ok(Math.abs(board.topY - plank4.topY) <= 0.02, `board top ${board.topY.toFixed(3)} must sit flush with plank top ${plank4.topY.toFixed(3)}`);
  assert.ok(board.topY <= pad.topY - 0.02, `board top ${board.topY.toFixed(3)} must stay below the pad cap top ${pad.topY.toFixed(3)} (hidden tuck)`);
  // (iv) Supported: bottom rests on the stringer tops, plan covers both stringer lines.
  for (const str of [str0, strE]) {
    const sj = toJet(str.x, str.z);
    assert.ok(Math.abs(board.bottomY - str.topY) <= 0.02, `board bottom ${board.bottomY.toFixed(3)} must rest on stringer top ${str.topY.toFixed(3)}`);
    const near = Math.abs(sj.lx - bj.lx) < board.width / 2 + str.width / 2;
    assert.ok(near, `stringer at lx ${sj.lx.toFixed(2)} must pass under the board for support`);
  }
});

// T5 (round-4 A2): boathouse/jetty-cluster treads, cheek walls and handrails must not intersect
// any mesh-derived structure (retaining walls, slipway, tender, jetty planks/stringers/curb/
// pilings) in 3D. The only tolerated overlap is a stair sitting on a deck/platform component,
// whitelisted per flight x component below — currently NONE are needed: the plankless bay and
// the south-face lanes keep every tread clear of every recorded mesh (measured).
const T5_SITTING_WHITELIST = new Set([]);
test('boathouse/jetty stairs never intersect real mesh structures (T5)', () => {
  const meshStructs = structures.filter((st) => st.meshDerived);
  assert.ok(meshStructs.length >= 40, `expected >=40 mesh-derived structures, got ${meshStructs.length}`);
  for (const name of ['boathouse-retaining-east', 'boathouse-retaining-rear', 'boathouse-tender']) {
    assert.ok(meshStructs.some((st) => st.name === name), `missing mesh-derived structure ${name}`);
  }
  assert.ok(meshStructs.some((st) => st.name.startsWith('boathouse-slipway-')), 'missing slipway mesh records');
  assert.ok(meshStructs.some((st) => st.name.startsWith('jetty-plank-')), 'missing jetty plank mesh records');
  assert.ok(meshStructs.some((st) => st.name.startsWith('jetty-piling-')), 'missing jetty piling mesh records');
  assert.ok(meshStructs.some((st) => st.name === 'jetty-curb-west-a'), 'missing jetty curb mesh record');

  const cluster = ['boathouse-landside', 'boathouse-jetty-connector', 'jetty-head-2']; // round-4 B: netrack-transition-2 deleted (decision A)
  const boxes = meshStructs.map((st) => ({
    name: st.name,
    box: {
      x: st.x,
      y: (st.topY + st.bottomY) * 0.5,
      z: st.z,
      hx: st.width * 0.5,
      hy: Math.max(0.01, (st.topY - st.bottomY) * 0.5),
      hz: st.depth * 0.5,
      yaw: st.yaw || 0,
    },
  }));
  let checked = 0;
  const whitelistedHits = new Set();
  for (const name of cluster) {
    const flight = stairs.find((f) => f.name === name);
    assert.ok(flight, `missing cluster flight ${name}`);
    const { steps, guards } = flightSolids(flight);
    for (const solid of [...steps, ...guards]) {
      for (const { name: sName, box } of boxes) {
        checked += 1;
        const d = obbPenetration(solid, box);
        if (d <= 0.002) continue;
        const key = `${name}:${sName}`;
        if (T5_SITTING_WHITELIST.has(key)) {
          whitelistedHits.add(key);
          continue;
        }
        assert.fail(
          `${name} ${solid.kind} @(${solid.x.toFixed(2)},${solid.y.toFixed(2)},${solid.z.toFixed(2)}) intersects mesh structure ${sName} by ${d.toFixed(3)}m (not whitelisted)`,
        );
      }
    }
  }
  assert.ok(checked > 500, `T5 sweep covered only ${checked} box pairs`);
  // Whitelist hygiene: every listed pair must still actually overlap (no stale entries).
  for (const key of T5_SITTING_WHITELIST) {
    assert.ok(whitelistedHits.has(key), `T5 whitelist entry ${key} no longer overlaps anything - remove it`);
  }
});

// ---- Round-4 B: T5 full-island flight-vs-structure sweep --------------------------------------
// Every flight's tread cores, cheek walls and handrail envelopes against EVERY registered
// structure's real-mesh 3D box (record rect; Y from the mesh-derived record, the scan-matched
// mesh, or the component union for composites). The only tolerated overlaps are stairs founded
// on a deck/platform component, whitelisted per flight x structure below with measured depths
// (stale entries and over-depth hits fail). This extends the A2 cluster sweep (kept above) to
// the whole island, including the round-4 B registrations (retaining walls, wlCurb, posts).
const T5B_SITTING_WHITELIST = new Map([
  // Stair founded on the lighthouse plinth terrace tiers (whole flight lies on the plinth by
  // design; depth vs the conservative square-at-record-radius box — reviewer q1 measures the
  // same 0.407m against its cylinder-as-box).
  ['lighthouse-upper:lighthouse-plinth', 0.407],
  // Connector + jetty-head steps sit in the plankless root bay; the jetty-deck RECORD is the
  // full-length envelope (incl. bay), so plan overlap with the envelope is by construction —
  // real plank/stringer/piling meshes clear these flights (A2 T5 sweep above, T6 per-step).
  ['boathouse-jetty-connector:jetty-deck', 0.121],
  ['jetty-head-2:jetty-deck', 0.027],
  // Last jetty-head tread founded against the creek-bridge west abutment's west face on the
  // beach (tread top 0.17m above the cap top; corner contact measured 0.119m — every
  // abutment-clear foot grid-searched round-4 B broke the 2-step rise/run window).
  ['jetty-head-2:creek-bridge-west-abut', 0.119],
  // First cheek-wall segment founded against the cottage porch masonry skirt NE corner
  // (wall end buried 0.060m into the skirt corner by construction).
  ['cottage-porch-5:cottage-porch', 0.06],
  // First tread founded on the Fisher House foundation SE top edge — the threshold pad is the
  // veranda deck extension over the foundation corner (reviewer q1 measures the same 0.038m).
  ['fisherhouse-veranda:fisherhouse-foundation', 0.038],
]);
// 3D solid box for a structure record: rect from the record, Y from matched real mesh(es).
function structureSolidBox(rec) {
  const yaw = rec.yaw || 0;
  const box = (cx, cz, w, d, topY, bottomY) => ({
    x: cx, y: (topY + bottomY) * 0.5, z: cz,
    hx: w * 0.5, hy: Math.max(0.01, (topY - bottomY) * 0.5), hz: d * 0.5, yaw,
  });
  if (rec.shape === 'circle') {
    const tiers = worldMeshes.filter(
      (m) => Math.hypot(m.x - rec.x, m.z - rec.z) <= 0.02 && Math.abs(Math.max(m.width, m.depth) / 2 - rec.radius) <= 0.02,
    );
    assert.ok(tiers.length >= 1, `${rec.name}: no plinth tier meshes in scan`);
    const topY = Math.max(...tiers.map((m) => m.y + m.height / 2));
    const bottomY = Math.min(...tiers.map((m) => m.y - m.height / 2));
    // Square footprint at the record radius (conservative vs the octagon tiers).
    return box(rec.x, rec.z, rec.radius * 2, rec.radius * 2, topY, bottomY);
  }
  if (rec.name === 'boathouse-tender') {
    // Group-derived record: width/depth are the WORLD AABB extents of the rowboat group, so the
    // sweep box must be axis-aligned (yaw 0) — using the group yaw would fabricate a rotated
    // footprint larger than the boat (westlookout-01 false hit measured round-4 B).
    const parts = worldMeshes.filter((m) => m.chain.includes('RepairYardTender'));
    assert.ok(parts.length >= 2, 'boathouse-tender: no tender meshes in scan');
    return { ...box(rec.x, rec.z, rec.width, rec.depth,
      Math.max(...parts.map((m) => m.y + m.height / 2)), Math.min(...parts.map((m) => m.y - m.height / 2))), yaw: 0 };
  }
  if (rec.topY != null && rec.bottomY != null) {
    return box(rec.x, rec.z, rec.width, rec.depth, rec.topY, rec.bottomY);
  }
  if (rec.name === 'creek-bridge-deck') {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const parts = worldMeshes.filter((m) => {
      if (m.geo !== 'BoxGeometry') return false;
      const dx = m.x - rec.x;
      const dz = m.z - rec.z;
      return Math.abs(dx * c - dz * s) < rec.width / 2 && Math.abs(dx * s + dz * c) < rec.depth / 2;
    });
    assert.ok(parts.length >= 10, 'creek-bridge-deck: no deck component meshes in scan');
    return box(rec.x, rec.z, rec.width, rec.depth,
      Math.max(...parts.map((m) => m.y + m.height / 2)), Math.min(...parts.map((m) => m.y - m.height / 2)));
  }
  if (rec.name === 'jetty-deck') {
    const planks = structures.filter((st) => st.name.startsWith('jetty-plank-'));
    assert.ok(planks.length >= 10, 'jetty-deck: no plank records for Y range');
    return box(rec.x, rec.z, rec.width, rec.depth,
      Math.max(...planks.map((p) => p.topY)), Math.min(...planks.map((p) => p.bottomY)));
  }
  const hit = worldMeshes.find(
    (m) =>
      Math.abs(m.x - rec.x) <= 0.02 &&
      Math.abs(m.z - rec.z) <= 0.02 &&
      Math.abs(m.width - rec.width) <= 0.02 &&
      Math.abs(m.depth - rec.depth) <= 0.02 &&
      yawDiffModPi(m.yaw, yaw) <= 0.01,
  );
  assert.ok(hit, `${rec.name}: no scan mesh to take the Y range from (see T1)`);
  return box(rec.x, rec.z, rec.width, rec.depth, hit.y + hit.height / 2, hit.y - hit.height / 2);
}
test('T5 full island: stairs never intersect registered structure meshes in 3D (round-4 B)', () => {
  assert.ok(structures.length >= 80, `expected >=80 registered structures, got ${structures.length}`);
  const boxes = structures.map((rec) => ({ name: rec.name, box: structureSolidBox(rec) }));
  let checked = 0;
  const whitelistedHits = new Map();
  for (const flight of stairs) {
    const { steps, guards } = flightSolids(flight);
    for (const solid of [...steps, ...guards]) {
      for (const { name: sName, box } of boxes) {
        checked += 1;
        const d = obbPenetration(solid, box);
        if (d <= 0.002) continue;
        const key = `${flight.name}:${sName}`;
        if (T5B_SITTING_WHITELIST.has(key)) {
          const prev = whitelistedHits.get(key) || 0;
          if (d > prev) whitelistedHits.set(key, d);
          continue;
        }
        assert.fail(
          `${flight.name} ${solid.kind} @(${solid.x.toFixed(2)},${solid.y.toFixed(2)},${solid.z.toFixed(2)}) intersects structure ${sName} by ${d.toFixed(3)}m (not whitelisted)`,
        );
      }
    }
  }
  assert.ok(checked > 15000, `T5 full-island sweep covered only ${checked} box pairs`);
  for (const [key, maxDepth] of T5B_SITTING_WHITELIST) {
    const seen = whitelistedHits.get(key);
    assert.ok(seen != null && seen > 0.002, `T5 whitelist entry ${key} no longer overlaps anything - remove it`);
    assert.ok(
      seen <= maxDepth + 0.01,
      `T5 whitelist ${key}: measured penetration ${seen.toFixed(3)}m exceeds recorded sitting depth ${maxDepth.toFixed(3)}m (+0.01 tolerance)`,
    );
  }
});

// ---- Round-4 A3: T9 tread-vs-building, T10 tread-vs-slab, T11 festoon post registration --------
// Convex polygon intersection area (Sutherland-Hodgman clip of subject against a convex clip polygon).
function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x1, z1] = pts[i];
    const [x2, z2] = pts[(i + 1) % pts.length];
    a += x1 * z2 - x2 * z1;
  }
  return Math.abs(a) * 0.5;
}
function convexOverlapArea(subject, clip) {
  // Ensure clip polygon is CCW in (x,z) so "inside" is the left side of each edge.
  let signed = 0;
  for (let i = 0; i < clip.length; i += 1) {
    const [x1, z1] = clip[i];
    const [x2, z2] = clip[(i + 1) % clip.length];
    signed += x1 * z2 - x2 * z1;
  }
  const cl = signed < 0 ? [...clip].reverse() : clip;
  let poly = subject.map((p) => [...p]);
  for (let e = 0; e < cl.length; e += 1) {
    const [ax, az] = cl[e];
    const [bx, bz] = cl[(e + 1) % cl.length];
    const inside = (p) => (bx - ax) * (p[1] - az) - (bz - az) * (p[0] - ax) >= -1e-12;
    const intersect = (p1, p2) => {
      const d1 = (bx - ax) * (p1[1] - az) - (bz - az) * (p1[0] - ax);
      const d2 = (bx - ax) * (p2[1] - az) - (bz - az) * (p2[0] - ax);
      const t = d1 / (d1 - d2);
      return [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t];
    };
    const out = [];
    for (let i = 0; i < poly.length; i += 1) {
      const cur = poly[i];
      const prev = poly[(i + poly.length - 1) % poly.length];
      if (inside(cur)) {
        if (!inside(prev)) out.push(intersect(prev, cur));
        out.push(cur);
      } else if (inside(prev)) {
        out.push(intersect(prev, cur));
      }
    }
    poly = out;
    if (!poly.length) return 0;
  }
  return polygonArea(poly);
}
// Distance from a point to a convex quad (0 when inside).
function pointToQuadDistance(px, pz, quad) {
  let inside = true;
  let minD = Infinity;
  for (let i = 0; i < quad.length; i += 1) {
    const [ax, az] = quad[i];
    const [bx, bz] = quad[(i + 1) % quad.length];
    const ex = bx - ax;
    const ez = bz - az;
    const len2 = ex * ex + ez * ez;
    const t = Math.max(0, Math.min(1, ((px - ax) * ex + (pz - az) * ez) / len2));
    const dx = px - (ax + ex * t);
    const dz = pz - (az + ez * t);
    minD = Math.min(minD, Math.hypot(dx, dz));
    const cross = ex * (pz - az) - ez * (px - ax);
    if (i === 0) inside = cross >= 0;
    else if (cross < 0) inside = false;
  }
  // Inside test assumes consistent winding; verify with centroid sign instead when needed.
  if (inside) {
    let cx = 0;
    let cz = 0;
    for (const [x, z] of quad) { cx += x; cz += z; }
    cx /= quad.length; cz /= quad.length;
    const ref = Math.sign((quad[1][0] - quad[0][0]) * (cz - quad[0][1]) - (quad[1][1] - quad[0][1]) * (cx - quad[0][0])) || 1;
    for (let i = 0; i < quad.length; i += 1) {
      const [ax, az] = quad[i];
      const [bx, bz] = quad[(i + 1) % quad.length];
      const cross = (bx - ax) * (pz - az) - (bz - az) * (px - ax);
      if (Math.sign(cross) !== ref && Math.abs(cross) > 1e-9) { inside = false; break; }
    }
  }
  return inside ? 0 : minD;
}

test('T9: no tread sits inside a building footprint >5% of its core area (round-4 A3)', () => {
  const buildingRects = structures
    .filter((st) => st.shape === 'rect' && (st.category === 'building' || st.category === 'porch'))
    .map((st) => ({ name: st.name, rect: rectCorners(st.x, st.z, st.width / 2, st.depth / 2, st.yaw || 0) }));
  assert.ok(buildingRects.length >= 6, `expected >=6 building/porch structure rects, got ${buildingRects.length}`);
  let checked = 0;
  for (const flight of stairs) {
    for (const step of flight.steps) {
      const treadRect = stepRect(step);
      const treadArea = step.width * step.stepRun;
      for (const b of buildingRects) {
        checked += 1;
        const overlap = convexOverlapArea(treadRect, b.rect);
        assert.ok(
          overlap / treadArea <= 0.05 + 1e-9,
          `${flight.name} tread at (${step.centerX.toFixed(2)},${step.centerZ.toFixed(2)}) overlaps ${b.name} by ${(100 * overlap / treadArea).toFixed(1)}% (max 5%)`,
        );
      }
    }
  }
  // Exact accounting (round-4 B): every tread x building pair must have been visited — the old
  // ">1000" sanity bound went stale when the netrack flight was deleted and fisherhouse-veranda
  // dropped a step (125 treads x 8 buildings = exactly 1000).
  assert.equal(
    checked,
    stairs.reduce((sum, s) => sum + s.steps.length, 0) * buildingRects.length,
    `T9 sweep covered ${checked} tread/structure pairs, expected every tread x building pair`,
  );
});

test('T10: no tread core rectangle rides on any footpath slab (round-4 A3)', () => {
  assert.ok(slabs.length >= 40, `expected >=40 recorded slab tiles, got ${slabs.length}`);
  assert.ok(slabs.some((s) => s.name.startsWith('path-seg-')), 'missing main-path slab records');
  assert.ok(slabs.some((s) => s.name === 'campfire-branch'), 'missing campfire branch slab records');
  const slabRects = slabs.map((s) => ({ name: s.name, rect: rectCorners(s.x, s.z, s.width / 2, s.depth / 2, s.yaw || 0) }));
  for (const flight of stairs) {
    for (const step of flight.steps) {
      const treadRect = stepRect(step);
      for (const s of slabRects) {
        const depth = quadOverlapDepth(treadRect, s.rect);
        assert.ok(
          depth <= 0.02,
          `${flight.name} tread at (${step.centerX.toFixed(2)},${step.centerZ.toFixed(2)}) overlaps slab ${s.name} at (${s.rect[0][0].toFixed(2)},${s.rect[0][1].toFixed(2)}) by ${depth.toFixed(3)}m`,
        );
      }
    }
  }
});

test('west-branch beach chain connects main path to lookout trail (M2-0 P2-1)', () => {
  // The full west beach route: creek-bridge west landing -> FOOTPATH_POINTS[0] beach head ->
  // jetty-head-2 flight foot -> across the bay mouth -> round-4 B strip -> westlookout-01's first
  // tread east face. Every sample must sit within 0.20m of recorded paving (beach slabs, the
  // jetty-head-2 / bay-connector / westlookout-01 treads, landing pads, and the creek-bridge deck
  // + west abutment). Measured M2-0 worst: 0.063m (jetty-head-2 east tread face).
  const chainSlabs = slabs.filter((s) => s.name === 'west-branch-link');
  assert.ok(chainSlabs.length >= 8, `expected the full 8-slab west-branch beach chain, got ${chainSlabs.length}`);
  const paving = [];
  for (const s of slabs) paving.push({ name: s.name, rect: rectCorners(s.x, s.z, s.width / 2, s.depth / 2, s.yaw || 0) });
  for (const f of stairs) {
    if (!/jetty-head-2|westlookout-01|boathouse-jetty-connector/.test(f.name)) continue;
    for (const step of f.steps) paving.push({ name: f.name, rect: stepRect(step) });
  }
  for (const p of pads) paving.push({ name: p.name, rect: rectCorners(p.x, p.z, p.width / 2, p.depth / 2, p.yaw) });
  for (const st of structures) {
    if (!/creek-bridge-(deck|west-abut)/.test(st.name)) continue;
    paving.push({ name: st.name, rect: rectCorners(st.x, st.z, st.width / 2, st.depth / 2, st.yaw) });
  }
  const route = [
    [-10.67, 19.86], [-10.82, 19.31], [-11.417, 19.53], [-13.62, 19.64], [-14.3, 19.375], [-16.25, 19.3], [-16.8, 19.3],
  ];
  for (let leg = 0; leg < route.length - 1; leg += 1) {
    const [ax, az] = route[leg];
    const [bx, bz] = route[leg + 1];
    const n = Math.max(4, Math.round(Math.hypot(bx - ax, bz - az) / 0.1));
    for (let i = 0; i <= n; i += 1) {
      const t = i / n;
      const px = ax + (bx - ax) * t;
      const pz = az + (bz - az) * t;
      let d = Infinity;
      let who = '';
      for (const p of paving) {
        const dd = pointToQuadDistance(px, pz, p.rect);
        if (dd < d) { d = dd; who = p.name; }
      }
      assert.ok(
        d <= 0.20,
        `beach route sample (${px.toFixed(2)},${pz.toFixed(2)}) is ${d.toFixed(3)}m from the nearest paving (${who}) — west-branch chain has a bare gap`,
      );
    }
  }
});

test('steep slab trains are exactly the registered exemptions and carry handrail + warning marker (M2-0)', () => {
  // M2-0 known limitation 1, formal disposition: slab trains whose mean chord exceeds 30deg cannot
  // host a compliant flight (measured: the required riser exceeds the 0.19m limit at tread >=0.28m
  // within each train's run), so they are exempted as warning-marked, handrailed steep paths. The
  // registry must match the built scene exactly in both directions.
  const STEEP_SLAB_EXEMPTIONS = new Map([
    ['path-seg-9', 'mean chord 35.6deg, max hop 56deg; compliant flight needs riser 0.28m > 0.19m limit; 4 hop handrails on the west drop side + Steep! bollard at the south base'],
    ['path-seg-16', 'mean chord 49.2deg; compliant flight needs riser 0.253m > 0.19m limit; 2 hop handrails on the west side + Steep! bollard at the south base'],
  ]);
  const terrainOf = (s) => getIslandHeight(s.x, s.z);
  const trains = new Map();
  for (const s of slabs) {
    if (!s.name.startsWith('path-seg-')) continue;
    if (!trains.has(s.name)) trains.set(s.name, []);
    trains.get(s.name).push(s);
  }
  const steep = new Map();
  for (const [name, arr] of trains) {
    const spanX = Math.max(...arr.map((s) => s.x)) - Math.min(...arr.map((s) => s.x));
    const spanZ = Math.max(...arr.map((s) => s.z)) - Math.min(...arr.map((s) => s.z));
    const alongZ = spanZ >= spanX;
    arr.sort((a, b) => (alongZ ? a.z - b.z : a.x - b.x));
    const A = arr[0];
    const B = arr[arr.length - 1];
    const run = Math.hypot(B.x - A.x, B.z - A.z);
    const rise = Math.abs(terrainOf(B) - terrainOf(A));
    const deg = (Math.atan2(rise, run) * 180) / Math.PI;
    if (deg > 30) steep.set(name, { arr, deg, alongZ });
  }
  assert.deepEqual(
    [...steep.keys()].sort(),
    [...STEEP_SLAB_EXEMPTIONS.keys()].sort(),
    'steep slab trains must match STEEP_SLAB_EXEMPTIONS exactly (both directions)',
  );
  for (const [name, { arr, deg, alongZ }] of steep) {
    assert.ok(STEEP_SLAB_EXEMPTIONS.get(name).length > 20, `exemption reason for ${name} must be documented`);
    // Handrails: one railing run per hop, endpoints beside the train on the drop side.
    const hopRails = railings.filter((r) => r.start && arr.some((s) => Math.hypot(r.start.x - s.x, r.start.z - s.z) < 1.0));
    assert.ok(
      hopRails.length >= arr.length - 1,
      `${name} (${deg.toFixed(1)}deg) must carry one handrail run per hop (found ${hopRails.length}, need >=${arr.length - 1})`,
    );
    // Posts grounded: each rail endpoint y must match the terrain there (no floating rails).
    for (const r of hopRails) {
      const dyS = Math.abs(r.start.y - getIslandHeight(r.start.x, r.start.z));
      const dyE = Math.abs(r.end.y - getIslandHeight(r.end.x, r.end.z));
      assert.ok(dyS <= 0.05 && dyE <= 0.05, `${name} handrail endpoint off terrain by ${Math.max(dyS, dyE).toFixed(3)}m`);
    }
    // Warning bollard at the south base of the climb.
    const south = arr[alongZ ? arr.length - 1 : 0];
    const warn = props.find((p) => p.name === 'steep-warn' && Math.hypot(p.x - south.x, p.z - south.z) < 1.6);
    assert.ok(warn, `${name} must have a Steep! warning bollard within 1.6m of its south base (${south.x.toFixed(2)},${south.z.toFixed(2)})`);
  }
  assert.equal(props.filter((p) => p.name === 'steep-warn').length, 2, 'exactly two steep-path warning bollards expected');
});

test('netrack platform is formally registered as a decorative, unreachable work platform (M2-0 limitation 2)', () => {
  // M2-0 known limitation 2, formal disposition = platform purpose conversion. Measured M2-0
  // four-side sampling (terrain below the 1.017m top at 0.3/0.6/0.9/1.2m from the centre):
  // west (depth- face, toward the jetty root) 0.38/0.25/0.15/0.06 — the bank rises back to flush
  // within ~1.4m, so the usable 0.56m two-tread run only offers a 0.277m drop (< the 0.28m
  // two-riser minimum) and longer treads are buried; the south-east bank dips just 0.45-0.55
  // before rising flush at 1.5m; the east creek and seaward faces fall 1.2-1.5m into the lagoon.
  // No compliant exit exists in any direction (confirms round-4 B), so the platform is registered
  // as a decorative work platform that must never be claimed reachable.
  const nr = pads.find((p) => p.name === 'netrack-platform');
  assert.ok(nr, 'missing netrack-platform pad record');
  assert.equal(nr.purpose, 'decorative-work-platform', 'netrack platform must be registered with its decorative purpose');
  assert.equal(nr.reachable, false, 'netrack platform must be registered as not reachable');
  assert.ok(Math.abs(nr.topY - 1.017) <= 0.01, `netrack platform top ${nr.topY.toFixed(3)} must stay 1.017 (M2-0 measured)`);
  assert.ok(Math.abs(nr.width - 2.0) <= 0.01 && Math.abs(nr.depth - 1.25) <= 0.01, 'netrack platform must stay 2.00x1.25m');
  // No formal exit: no flight endpoint (or tread) may sit on or beside any of its faces.
  const facePts = [];
  const c = Math.cos(nr.yaw);
  const s = Math.sin(nr.yaw);
  for (const [sx, sz] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
    facePts.push({ x: nr.x + sx * (nr.width / 2) * c + sz * (nr.depth / 2) * s, z: nr.z - sx * (nr.width / 2) * s + sz * (nr.depth / 2) * c });
  }
  for (const f of stairs) {
    for (const end of [[f.startX, f.startZ], [f.endX, f.endZ]]) {
      if (end[0] == null) continue;
      for (const fp of facePts) {
        const d = Math.hypot(end[0] - fp.x, end[1] - fp.z);
        assert.ok(
          d >= 0.30,
          `flight ${f.name} endpoint sits ${d.toFixed(2)}m from the netrack platform face — a formal exit must not exist while the platform is unreachable`,
        );
      }
    }
  }
  // The corrected measured claim: the west flank (world -x, pad-local -z) keeps a flat shelf
  // for ~1.2m before the bank rises back flush at ~1.4m — informal beach access only.
  // Pin the documented M2-0 measurements point by point (review P2-5): a 0.62m-wide
  // tolerance cannot detect shelf drift.
  const wdx = -s;
  const wdz = -c;
  for (const [t, expected] of [[0.3, 0.38], [0.6, 0.25], [0.9, 0.15], [1.2, 0.06]]) {
    const drop = nr.topY - getIslandHeight(nr.x + wdx * t, nr.z + wdz * t);
    assert.ok(
      Math.abs(drop - expected) <= 0.05,
      `netrack west shelf at ${t.toFixed(1)}m measures ${drop.toFixed(3)}m below the top (doc claims ${expected.toFixed(2)} +/- 0.05)`,
    );
  }
  const beyond = nr.topY - getIslandHeight(nr.x + wdx * 1.4, nr.z + wdz * 1.4);
  assert.ok(beyond <= 0.1, `netrack west bank must rise back flush within ~1.4m, measured ${beyond.toFixed(2)}m below the top`);
});

test('T11: festoon lamp post is registered as a prop and keeps >=0.30m net clearance (round-4 A3)', () => {
  const post = props.find((p) => p.name === 'festoon-post');
  assert.ok(post, 'missing festoon-post prop record (T11 registration)');
  const netTo = (rect) => pointToQuadDistance(post.x, post.z, rect) - post.radius;
  for (const flight of stairs) {
    for (const step of flight.steps) {
      const net = netTo(stepRect(step));
      assert.ok(net >= 0.3 - 1e-6, `festoon-post at (${post.x.toFixed(2)},${post.z.toFixed(2)}) is only ${net.toFixed(2)}m clear of ${flight.name} tread at (${step.centerX.toFixed(2)},${step.centerZ.toFixed(2)}) (needs >=0.30m)`);
    }
  }
  for (const s of slabs) {
    const net = netTo(rectCorners(s.x, s.z, s.width / 2, s.depth / 2, s.yaw || 0));
    assert.ok(net >= 0.3 - 1e-6, `festoon-post is only ${net.toFixed(2)}m clear of slab ${s.name} (needs >=0.30m)`);
  }
  for (const st of structures.filter((x) => x.shape === 'rect')) {
    const net = netTo(rectCorners(st.x, st.z, st.width / 2, st.depth / 2, st.yaw || 0));
    assert.ok(net >= 0.3 - 1e-6, `festoon-post is only ${net.toFixed(2)}m clear of structure ${st.name} (needs >=0.30m)`);
  }
  for (const pad of pads) {
    if (post.allowOnPad) break;
    const net = netTo(rectCorners(pad.x, pad.z, pad.width / 2, pad.depth / 2, pad.yaw || 0));
    assert.ok(net >= 0.3 - 1e-6, `festoon-post is only ${net.toFixed(2)}m clear of pad ${pad.name} (needs >=0.30m)`);
  }
});

test('fisherhouse bench sits on its recorded level terrace with compliant seat height', () => {
  const bench = props.find((p) => p.name === 'fisherhouse-bench');
  assert.ok(bench, 'missing fisherhouse-bench record');
  assert.ok(bench.benchTerracePad, 'bench must reference its terrace pad');
  const terrace = pads.find((p) => p.name === bench.benchTerracePad);
  assert.ok(terrace, `missing terrace pad ${bench.benchTerracePad}`);
  assert.ok(terrace.aboveMaxCorner >= -0.05, 'bench terrace uphill corner buried');
  // T7 (round-4 B): seat height measured off the REAL seat mesh — world top from the independent
  // scan minus the terrace pad top. (The old assertion subtracted two recorded constants,
  // benchSeatY - benchSurfaceY = BENCH_SEAT_HEIGHT by construction, so mutant (g) — seat mesh
  // raised 0.6m with records untouched — passed it; this form catches that.)
  const seatMesh = worldMeshes.find(
    (m) =>
      Math.hypot(m.x - bench.x, m.z - bench.z) <= 0.05 &&
      Math.abs(m.width - bench.benchWidth) <= 0.02 &&
      Math.abs(m.depth - bench.benchDepth) <= 0.02,
  );
  assert.ok(seatMesh, 'fisherhouse bench: no real seat mesh matches the bench record footprint');
  const seatTopY = seatMesh.y + seatMesh.height / 2;
  const seatClearance = seatTopY - terrace.topY;
  assert.ok(
    seatClearance >= 0.4 - 1e-6 && seatClearance <= 0.5 + 1e-6,
    `bench seat mesh top ${seatTopY.toFixed(3)} - terrace top ${terrace.topY.toFixed(3)} = ${seatClearance.toFixed(3)}m outside 0.40-0.50m`,
  );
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
  assert.ok(stairNames.has('path-seg-3') && stairNames.has('path-seg-15'));
});

test('repeated scene builds do not accumulate geometry registry records', () => {
  const before = { stairs: stairs.length, pads: pads.length, props: props.length };
  assert.deepEqual(before, { stairs: 21, pads: 29, props: 34 });
  resetSceneGeometryLog();
  assert.equal(getSceneGeometryLog().stairs.length, 0);
  createArchitecture(undefined, []);
  const rebuilt = getSceneGeometryLog();
  assert.equal(rebuilt.stairs.length, 21);
  assert.equal(rebuilt.pads.length, 29);
  assert.equal(rebuilt.props.length, 34);
  // Also safe without an explicit reset because createArchitecture resets per build.
  createArchitecture(undefined, []);
  assert.equal(getSceneGeometryLog().stairs.length, 21);
  assert.equal(getSceneGeometryLog().pads.length, 29);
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

// ---- F3: instanced tiled roofs & 48-segment lighthouse banding -------------------
test('F3 tiled roofs: ~1500 instanced shingles batched to one draw per roof material', () => {
  const stats = archGroup.userData.roofTileStats;
  assert.ok(stats, 'roof tile stats recorded on the architecture group');
  assert.ok(stats.totalTiles >= 1200 && stats.totalTiles <= 2400, `total tiles ${stats.totalTiles} outside plan range`);
  assert.ok(stats.totalRidgeCaps >= 80, `expected a ridge-cap run per gable, got ${stats.totalRidgeCaps}`);
  for (const building of ['keepers-cottage', 'boat-repair-shed', 'fisherman-house', 'cove-cottage']) {
    const b = stats.perBuilding[building];
    assert.ok(b, `missing tiled roof for ${building}`);
    assert.ok(b.tiles >= 150 && b.tiles <= 400, `${building}: ${b.tiles} tiles outside the 150-400 plan range`);
  }
  for (const [key, r] of Object.entries(stats.perRoof)) {
    assert.ok(r.rows >= 2 && r.cols >= 2, `${key}: degenerate grid ${r.rows}x${r.cols}`);
    assert.ok(r.tiles > 0, `${key}: no tiles`);
  }
  // Every shingle shares one 2-triangle geometry and the static batcher collapsed them
  // into exactly one InstancedMesh per roof material (the draw-call guarantee).
  const shingleMeshes = [];
  archGroup.traverse((o) => {
    if (!o.isMesh || !o.geometry?.userData?.roofShingle) return;
    shingleMeshes.push(o);
    assert.equal(o.geometry.index.count / 3, 2, 'each shingle is 2 triangles (allowed 2-4)');
  });
  assert.equal(shingleMeshes.length, 3, `expected 3 batched shingle InstancedMeshes (terracotta/slate/cedar), got ${shingleMeshes.length}`);
  const instances = shingleMeshes.reduce((sum, m) => {
    assert.ok(m.isInstancedMesh, 'every shingle must end up in an InstancedMesh');
    return sum + m.count;
  }, 0);
  assert.equal(instances, stats.totalTiles + stats.totalRidgeCaps, 'batched instance count matches the recorded tile + ridge-cap tally');
});

test('F3 lighthouse: 48-segment shaft in six red/white bands plus cornice', () => {
  const meta = archGroup.userData.lighthouse;
  assert.ok(meta, 'lighthouse metadata recorded on the architecture group');
  assert.equal(meta.shaftSegments, 48);
  assert.equal(meta.bands.length, 6);
  assert.deepEqual(meta.bands.map((b) => b.tone), ['white', 'red', 'white', 'red', 'white', 'red']);
  assert.equal(meta.bands[0].t0, 0, 'bands start at the shaft foot');
  assert.equal(meta.bands[5].t1, 1, 'bands reach the gallery');
  for (let i = 1; i < meta.bands.length; i += 1) {
    assert.ok(Math.abs(meta.bands[i].t0 - meta.bands[i - 1].t1) < 1e-9, `band ${i} does not start where band ${i - 1} ends`);
  }

  const tower = archGroup.getObjectByName('SculptedLighthouse');
  assert.ok(tower, 'lighthouse group present');
  const white = tower.getObjectByName('LighthouseShaftWhite');
  const red = tower.getObjectByName('LighthouseShaftRed');
  assert.ok(white && red, 'both band meshes present');
  assert.notEqual(white.material.uuid, red.material.uuid, 'red and white keep independent materials');

  // Geometric proof of 48 radial segments: distinct ring angles at the lowest ring.
  const ringAngles = (geometry) => {
    const pos = geometry.attributes.position;
    let minY = Infinity;
    for (let i = 0; i < pos.count; i += 1) minY = Math.min(minY, pos.getY(i));
    const angles = new Set();
    for (let i = 0; i < pos.count; i += 1) {
      if (Math.abs(pos.getY(i) - minY) > 1e-6) continue;
      const a = ((Math.atan2(pos.getX(i), pos.getZ(i)) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      angles.add(Math.round(a * 1000));
    }
    return angles.size;
  };
  assert.equal(ringAngles(white.geometry), 48, 'white band ring has 48 radial segments');
  assert.equal(ringAngles(red.geometry), 48, 'red band ring has 48 radial segments');

  const cornice = tower.getObjectByName('LighthouseShaftCornice');
  assert.ok(cornice, 'shaft cornice present');
  assert.equal(cornice.geometry.parameters.radialSegments, 48);
});

// ---------------------------------------------------------------------------
// F4 living details: work yard, spit camp, stepping stones, boardwalk, listen perch
// ---------------------------------------------------------------------------
function segmentDistance(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  let t = len2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function pointRectDistance(px, pz, rect) {
  const yaw = rect.yaw || 0;
  const dx = px - rect.x;
  const dz = pz - rect.z;
  const lx = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  const lz = dx * Math.sin(yaw) + dz * Math.cos(yaw);
  return Math.hypot(Math.max(Math.abs(lx) - rect.width * 0.5, 0), Math.max(Math.abs(lz) - rect.depth * 0.5, 0));
}

test('F4: village work yard & spit camp props are registered, low and separated', () => {
  const names = new Set(props.map((p) => p.name));
  for (const n of [
    'fish-drying-rack',
    'net-repair-table',
    'yard-crate',
    'yard-basket',
    'yard-rope',
    'netrack-fish-basket',
    'camp-tent',
    'camp-chair-a',
    'camp-chair-b',
    'camp-buoy-string',
    'listen-lantern',
  ]) {
    assert.ok(names.has(n), `missing F4 prop record ${n}`);
  }
  // 18 dried fish in one instanced draw call.
  const dryingFish = archGroup.getObjectByName('DryingFish');
  assert.ok(dryingFish && dryingFish.isInstancedMesh, 'dried fish must be a single InstancedMesh');
  assert.equal(dryingFish.count, LIFE_METRICS.fishCount);
  // Camp tent keeps the plan's >=3 unit clearance from the beached skiff and stays under the
  // 2.4 silhouette limit; the chairs keep a body's width from the tent.
  const skiff = { x: 21.3, z: 23.1 };
  assert.ok(
    Math.hypot(SPIT_CAMP.tent.x - skiff.x, SPIT_CAMP.tent.z - skiff.z) >= LIFE_METRICS.tentSkiffClearance - 1e-6,
    'tent too close to the beached skiff',
  );
  assert.ok(LIFE_METRICS.tentPeakHeight < LIFE_METRICS.lowStructureHeight, 'tent must stay below the 2.4m silhouette limit');
  for (const chair of [SPIT_CAMP.chairA, SPIT_CAMP.chairB]) {
    assert.ok(Math.hypot(chair.x - SPIT_CAMP.tent.x, chair.z - SPIT_CAMP.tent.z) >= 1.0, 'chair inside the tent');
  }
});

test('F4: spit boardwalk deck is continuous, low-slope and its end flights are compliant', () => {
  const deckSlabs = slabs.filter((s) => s.name === 'spit-boardwalk');
  assert.equal(deckSlabs.length, SPIT_BOARDWALK.route.length - 1, 'one deck slab record per boardwalk segment');
  const slopes = boardwalkSegmentSlopes();
  assert.ok(Math.max(...slopes) <= LIFE_METRICS.boardwalkMaxRampDeg + 1e-6, `boardwalk ramp ${Math.max(...slopes).toFixed(1)}deg too steep`);
  for (let i = 0; i < SPIT_BOARDWALK.route.length; i += 1) {
    const p = SPIT_BOARDWALK.route[i];
    assert.ok(
      SPIT_BOARDWALK.deckY[i] - getIslandHeight(p.x, p.z) >= 0.19,
      `boardwalk node ${i} is buried in the dune`,
    );
    if (i > 0) {
      const q = SPIT_BOARDWALK.route[i - 1];
      assert.ok(Math.hypot(p.x - q.x, p.z - q.z) > 0.5, 'boardwalk nodes must be distinct');
    }
  }
  const flights = computeBoardwalkFlights();
  for (const [name, spec] of [
    ['spit-boardwalk-start', flights.start],
    ['spit-boardwalk-end', flights.end],
  ]) {
    const plan = planStairFlight(spec.startY, spec.endY, spec.run);
    assert.ok(plan.feasible, `${name} entry is not a feasible flight (${plan.reason})`);
    assert.ok(plan.stepRise >= ARCH_METRICS.RISER_MIN - 1e-6 && plan.stepRise <= ARCH_METRICS.RISER_MAX + 1e-6, `${name} riser ${plan.stepRise.toFixed(3)}`);
    assert.ok(plan.stepRun >= ARCH_METRICS.TREAD_MIN - 1e-6, `${name} tread ${plan.stepRun.toFixed(3)}`);
    const flight = stairs.find((s) => s.name === name);
    assert.ok(flight, `missing registered flight ${name}`);
    assert.equal(flight.stepCount, plan.stepCount, `${name} registered step count differs from plan`);
    assert.equal(flight.startY, spec.startY);
    assert.equal(flight.endY, spec.endY);
  }
  // Cove House clearance: the boardwalk keeps >1.7m from the cove-house lower flight line and
  // >2m from its turn landing (stair half-widths 0.6 + deck half-width 0.55 = 1.15m minimum).
  for (const p of SPIT_BOARDWALK.route) {
    const d = segmentDistance(p.x, p.z, 13.64, 20.09, 10.09, 21.11);
    assert.ok(d >= 1.9, `boardwalk node (${p.x},${p.z}) only ${d.toFixed(2)}m from the cove-house lower flight`);
    assert.ok(Math.hypot(p.x - 13.64, p.z - 20.09) >= 2.2, `boardwalk node too close to the cove-house turn landing`);
  }
});

test('F4: creek stepping stones are seated in the bed with wet tops above water and walkable gaps', () => {
  const records = slabs.filter((s) => s.name === 'creek-stepping-stone');
  assert.equal(records.length, CREEK_STEPPING_STONES.length, 'every stepping stone must be registered');
  const bridge = structures.find((s) => s.name === 'creek-bridge-deck');
  assert.ok(bridge, 'missing creek bridge deck record');
  for (const st of CREEK_STEPPING_STONES) {
    assert.ok(st.topY - st.bedY >= 0.1, `stone at (${st.x},${st.z}) does not rise out of the bed`);
    assert.ok(st.embed >= 0.1, 'stone must sink into the bed');
    assert.ok(pointRectDistance(st.x, st.z, bridge) >= st.radius + 0.4, 'stepping stone under the bridge deck');
    const creek = getCreekProximity(st.x, st.z);
    if (st.bedY < creek.waterY) {
      const above = st.topY - creek.waterY;
      assert.ok(above >= 0.15 - 1e-6 && above <= 0.25 + 1e-6, `wet stone top ${above.toFixed(2)}m above water (want 0.15-0.25)`);
    }
  }
  for (let i = 1; i < CREEK_STEPPING_STONES.length; i += 1) {
    const a = CREEK_STEPPING_STONES[i - 1];
    const b = CREEK_STEPPING_STONES[i];
    const gap = Math.hypot(b.x - a.x, b.z - a.z) - a.radius - b.radius;
    assert.ok(gap <= LIFE_METRICS.steppingStoneGapMax, `stride gap ${gap.toFixed(2)}m too wide`);
    assert.ok(gap >= -0.05, `stones ${i - 1}/${i} overlap by ${(-gap).toFixed(2)}m`);
    assert.ok(Math.abs(b.topY - a.topY) <= 0.22, `stone top step ${Math.abs(b.topY - a.topY).toFixed(2)}m too tall`);
  }
});

test('F4: waterfall listening perch is a compliant flight with a seated bench and grounded lantern', () => {
  const flight = stairs.find((s) => s.name === WATERFALL_LISTEN_PERCH.stepFlight.name);
  assert.ok(flight, 'missing waterfall-listening stair flight');
  assert.equal(flight.stepCount, 3);
  assert.ok(flight.stepRise >= ARCH_METRICS.RISER_MIN - 1e-6 && flight.stepRise <= ARCH_METRICS.RISER_MAX + 1e-6);
  assert.ok(flight.stepRun >= ARCH_METRICS.TREAD_MIN - 1e-6);
  assert.equal(flight.endY, WATERFALL_LISTEN_PERCH.ledge.topY, 'flight top must meet the ledge');
  const seatAbove = WATERFALL_LISTEN_PERCH.bench.seatY - WATERFALL_LISTEN_PERCH.ledge.topY;
  assert.ok(
    Math.abs(seatAbove - ARCH_METRICS.BENCH_SEAT_HEIGHT) <= 0.06,
    `bench seat ${seatAbove.toFixed(2)}m above the ledge (want ${ARCH_METRICS.BENCH_SEAT_HEIGHT})`,
  );
  const poolWater = getCreekProximity(WATERFALL_LISTEN_PERCH.ledge.x, WATERFALL_LISTEN_PERCH.ledge.z).waterY;
  assert.ok(WATERFALL_LISTEN_PERCH.ledge.topY - poolWater >= 0.5, 'listening ledge must stand clear above the plunge pool');
  const ln = WATERFALL_LISTEN_PERCH.lantern;
  assert.ok(Math.abs(ln.baseY - getIslandHeight(ln.x, ln.z)) < 1e-9, 'lantern base must be sampled from terrain');
  assert.ok(ln.height <= 0.8, 'low stone lantern stays low');
});
