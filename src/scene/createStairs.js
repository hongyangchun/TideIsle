import * as THREE from 'three';
import { getIslandHeight, lerp } from '../data/islandMath.js';
import {
  ARCH_METRICS,
  computePilingMetrics,
  computeRailingPostCount,
  planStairFlight,
} from '../data/architectureMetrics.js';

// Development / QA geometry registry: records every generated stair flight and landing pad so
// scene-level tests can assert real riser/tread/landing geometry (not just pure helpers).
const sceneGeometryLog = {
  stairs: [],
  pads: [],
  railings: [],
  props: [],
  slabs: [],
  structures: [],
  // "<stair>/<start|end>" of every endpoint that was resolved with the relaxed (push-outward) behaviour, so
  // scene tests can match the flags used in the source against the stage-tagged whitelist one-to-one.
  relaxedAnchors: new Set(),
};

export function resetSceneGeometryLog() {
  sceneGeometryLog.stairs.length = 0;
  sceneGeometryLog.pads.length = 0;
  sceneGeometryLog.railings.length = 0;
  sceneGeometryLog.props.length = 0;
  sceneGeometryLog.slabs.length = 0;
  sceneGeometryLog.structures.length = 0;
  sceneGeometryLog.relaxedAnchors.clear();
}

export function getSceneGeometryLog() {
  return sceneGeometryLog;
}

/**
 * Records a prop footprint (bench, lamp post, signpost, barrel, crate, laundry post, woodpile...)
 * for scene-level clearance assertions.
 */
export function recordSceneProp(name, x, z, radius = 0.25, extra = {}) {
  sceneGeometryLog.props.push({ name, x, z, radius, allowOnPad: false, ...extra });
}

/**
 * Records one placed footpath slab tile (round-4 A3 T10: stair treads must never ride on path slabs).
 */
export function recordSceneSlab(name, x, z, width, depth, yaw) {
  sceneGeometryLog.slabs.push({ name, x, z, width, depth, yaw });
}

/**
 * Records an architectural solid/deck/plinth footprint for scene-level obstacle clearance checks.
 */
export function recordSceneStructure(name, spec) {
  sceneGeometryLog.structures.push({ name, ...spec });
}

/**
 * Records an existing mesh (or group) as a landing pad in `geometryLog.pads`, for decks that are
 * built directly (not via `createLandingPad`) but still host pad-anchored flights — e.g. the
 * boathouse apron. Terrain sampling matches `createLandingPad` (centre + 4 corners).
 */
export function recordScenePad({ name, x, z, topY, width = 1.4, depth = 1.3, yaw = 0, bottomY = null }) {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const centerGround = getIslandHeight(x, z);
  let minGround = centerGround;
  let maxGround = centerGround;
  for (const sx of [-hw, hw]) {
    for (const sz of [-hd, hd]) {
      const wx = x + sx * cosY + sz * sinY;
      const wz = z - sx * sinY + sz * cosY;
      const gh = getIslandHeight(wx, wz);
      if (gh < minGround) minGround = gh;
      if (gh > maxGround) maxGround = gh;
    }
  }
  const entry = {
    name,
    x,
    z,
    topY,
    width,
    depth,
    yaw,
    bottomY: bottomY ?? minGround - 0.35,
    centerGround,
    minGround,
    maxGround,
    aboveCenter: topY - centerGround,
    aboveMaxCorner: topY - maxGround,
  };
  sceneGeometryLog.pads.push(entry);
  return entry;
}

/**
 * Derives a structure record from a real mesh's world matrix + geometry bounding box (footprint
 * centre, width/depth, yaw, plus world top/bottom). For groups, falls back to the world AABB.
 * Lets scene tests check stairs against the meshes that actually exist, not hand-written rects.
 */
export function recordSceneStructureFromMesh(name, mesh, { category = 'mesh' } = {}) {
  mesh.updateWorldMatrix(true, false);
  const bb = new THREE.Box3().setFromObject(mesh);
  const center = new THREE.Vector3();
  bb.getCenter(center);
  let x;
  let z;
  let width;
  let depth;
  let yaw;
  if (mesh.geometry) {
    const geo = mesh.geometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    const size = new THREE.Vector3();
    geo.boundingBox.getSize(size);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    mesh.matrixWorld.decompose(pos, quat, scl);
    x = pos.x;
    z = pos.z;
    width = Math.abs(size.x * scl.x);
    depth = Math.abs(size.z * scl.z);
    const e = mesh.matrixWorld.elements;
    const xLen = Math.hypot(e[0], e[1], e[2]) || 1;
    // Local +X axis in world = (cos yaw, 0, -sin yaw) for a Y-rotated object.
    yaw = Math.atan2(-e[2] / xLen, e[0] / xLen);
  } else {
    const size = new THREE.Vector3();
    bb.getSize(size);
    x = center.x;
    z = center.z;
    width = size.x;
    depth = size.z;
    const e = mesh.matrixWorld.elements;
    const xLen = Math.hypot(e[0], e[1], e[2]) || 1;
    yaw = Math.atan2(-e[2] / xLen, e[0] / xLen);
  }
  const entry = {
    name,
    shape: 'rect',
    category,
    meshDerived: true,
    x,
    z,
    width,
    depth,
    yaw,
    topY: bb.max.y,
    bottomY: bb.min.y,
  };
  sceneGeometryLog.structures.push(entry);
  return entry;
}

/**
 * Records a guardrail post or span (e.g. jetty rope railing) for clearance assertions.
 */
export function recordSceneRailing(name, spec) {
  sceneGeometryLog.railings.push({ name, ...spec });
}

/**
 * Returns the point on the edge of an oriented rectangular pad/landing in the direction
 * of (towardX, towardZ), so stair flights always start/end outside the pad footprint.
 */
export function getPadEdgePoint(pad, towardX, towardZ) {
  const dx = towardX - pad.x;
  const dz = towardZ - pad.z;
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return { x: pad.x, z: pad.z, y: pad.topY };
  const ux = dx / len;
  const uz = dz / len;
  const yaw = pad.yaw || 0;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const lx = ux * cosY - uz * sinY;
  const lz = ux * sinY + uz * cosY;
  const halfW = (pad.width || 1.3) * 0.5;
  const halfD = (pad.depth || 1.3) * 0.5;
  // Support distance of the oriented rectangle along the travel direction: the entire stair
  // tread cross-section starts/ends outside the pad footprint, even on angled approaches.
  const t = halfW * Math.abs(lx) + halfD * Math.abs(lz);
  return { x: pad.x + ux * t, z: pad.z + uz * t, y: pad.topY };
}

/**
 * Returns the world anchor point on a specific local face ('north' | 'south' | 'east' | 'west')
 * of a rectangular pad, optionally shifted laterally by `alongOffset` along that edge.
 */
export function getPadFacePoint(pad, side, alongOffset = 0) {
  const yaw = pad.yaw || 0;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const halfW = (pad.width || 1.3) * 0.5;
  const halfD = (pad.depth || 1.3) * 0.5;
  let lx = 0;
  let lz = 0;
  if (side === 'north') {
    lx = alongOffset;
    lz = -halfD;
  } else if (side === 'south') {
    lx = alongOffset;
    lz = halfD;
  } else if (side === 'east') {
    lx = halfW;
    lz = alongOffset;
  } else if (side === 'west') {
    lx = -halfW;
    lz = alongOffset;
  } else {
    throw new Error(`Unsupported pad face side: ${side}`);
  }
  return {
    x: pad.x + lx * cosY + lz * sinY,
    z: pad.z - lx * sinY + lz * cosY,
    y: pad.topY,
  };
}

function obbCorners2D(cx, cz, halfW, halfD, yaw) {
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return [
    [-halfW, -halfD],
    [halfW, -halfD],
    [halfW, halfD],
    [-halfW, halfD],
  ].map(([lx, lz]) => [cx + lx * c + lz * s, cz - lx * s + lz * c]);
}

function satOverlapDepth2D(polyA, polyB) {
  let minDepth = Infinity;
  for (const poly of [polyA, polyB]) {
    for (let i = 0; i < 4; i += 1) {
      const p0 = poly[i];
      const p1 = poly[(i + 1) % 4];
      const ex = p1[0] - p0[0];
      const ez = p1[1] - p0[1];
      const len = Math.hypot(ex, ez);
      if (len < 1e-6) continue;
      const ax = -ez / len;
      const az = ex / len;
      let minA = Infinity;
      let maxA = -Infinity;
      let minB = Infinity;
      let maxB = -Infinity;
      for (const [x, z] of polyA) {
        const proj = x * ax + z * az;
        if (proj < minA) minA = proj;
        if (proj > maxA) maxA = proj;
      }
      for (const [x, z] of polyB) {
        const proj = x * ax + z * az;
        if (proj < minB) minB = proj;
        if (proj > maxB) maxB = proj;
      }
      const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
      if (overlap <= 0) return 0;
      if (overlap < minDepth) minDepth = overlap;
    }
  }
  return minDepth;
}

function maxFlightPadOverlap(aPt, bPt, stairWidth, pad) {
  if (!pad) return 0;
  const runDist = Math.hypot(bPt.x - aPt.x, bPt.z - aPt.z);
  const plan = planStairFlight(aPt.y, bPt.y, runDist);
  if (!plan.feasible || !plan.stepCount) return 0;
  const yaw = Math.atan2(bPt.x - aPt.x, bPt.z - aPt.z);
  const dx = bPt.x - aPt.x;
  const dz = bPt.z - aPt.z;
  const padPoly = obbCorners2D(pad.x, pad.z, pad.width * 0.5, pad.depth * 0.5, pad.yaw || 0);
  let worst = 0;
  for (let i = 0; i < plan.stepCount; i += 1) {
    const t = (i + 0.5) / plan.stepCount;
    const stepPoly = obbCorners2D(
      aPt.x + dx * t,
      aPt.z + dz * t,
      stairWidth * 0.5,
      plan.stepRun * 0.5,
      yaw,
    );
    worst = Math.max(worst, satOverlapDepth2D(stepPoly, padPoly));
  }
  return worst;
}

/**
 * Local frame of one rectangular face of a pad: outward unit normal (nx, nz), unit tangent along the face
 * (tx, tz), face centre and face length.
 */
function padFaceFrame(pad, side) {
  const yaw = pad.yaw || 0;
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const halfW = (pad.width || 1.3) * 0.5;
  const halfD = (pad.depth || 1.3) * 0.5;
  const frames = {
    north: { nx: -sinY, nz: -cosY, len: pad.width || 1.3, dist: halfD },
    south: { nx: sinY, nz: cosY, len: pad.width || 1.3, dist: halfD },
    east: { nx: cosY, nz: -sinY, len: pad.depth || 1.3, dist: halfW },
    west: { nx: -cosY, nz: sinY, len: pad.depth || 1.3, dist: halfW },
  };
  const f = frames[side];
  if (!f) throw new Error(`Unsupported pad face side: ${side}`);
  // Pad +X axis (world) = (cos yaw, -sin yaw); the tangent is chosen so that +along == pad-local +X on the
  // north/south faces and pad-local +Z on the east/west faces (same convention as getPadFacePoint).
  const tx = side === 'north' || side === 'south' ? cosY : sinY;
  const tz = side === 'north' || side === 'south' ? -sinY : cosY;
  return { nx: f.nx, nz: f.nz, tx, tz, len: f.len, cx: pad.x + f.nx * f.dist, cz: pad.z + f.nz * f.dist };
}

function flightPadOverlap(aPt, bPt, stairWidth, pads) {
  let worst = 0;
  for (const pad of pads) {
    worst = Math.max(worst, maxFlightPadOverlap(aPt, bPt, stairWidth, pad));
  }
  return worst;
}

const PAD_ANCHOR_TOLERANCE = 0.005; // max tread-core / pad SAT depth still counted as "no clip" (m)

/**
 * Resolves exact flight endpoints from pad faces or fixed points.
 *
 * Pad-anchored endpoints are placed ON the pad face and are never pushed off it. When an angled first/last
 * tread would clip a pad corner, the anchor is slid along its face (keeping the whole stair width on the face
 * with `margin` at both ends) until the tread cores leave every pad footprint. If no such position exists the
 * call fails loudly in strict mode (the default), naming the flight and the pad, instead of silently pushing
 * the endpoint off the face and leaving an open slot over the drop.
 *
 * `relaxed: true` on an endpoint keeps the legacy behaviour for that flight (requested along even beyond the
 * usable face, then push outward along the travel direction). It is reserved for endpoints whose layout is
 * owned by a later repair stage and must be whitelisted per endpoint (with the owning stage) in
 * test/sceneGeometry.test.mjs. Everything else is strict.
 *
 * @param {{x:number,z:number,y:number,pad?:object,side?:string,along?:number,relaxed?:boolean}} aSpec
 * @param {{x:number,z:number,y:number,pad?:object,side?:string,along?:number,relaxed?:boolean}} bSpec
 * @param {number} stairWidth
 * @param {{margin?:number,name?:string,strict?:boolean}} [opts]
 */
export function resolvePadAnchoredEndpoints(aSpec, bSpec, stairWidth, { margin = 0.05, name = 'unnamed-stair', strict = true } = {}) {
  const specs = [aSpec, bSpec];
  const states = specs.map((spec) => (spec.pad ? { pad: spec.pad, relaxed: spec.relaxed === true, nominal: spec.along ?? 0 } : null));
  const pads = states.filter(Boolean).map((st) => st.pad);

  const rangeOf = (st) => Math.max(0, st.face.len * 0.5 - stairWidth * 0.5 - margin);
  const pointAt = (st, along) => ({ x: st.face.cx + st.face.tx * along, z: st.face.cz + st.face.tz * along });
  const clampAlong = (st, value) => Math.max(-rangeOf(st), Math.min(rangeOf(st), value));
  const footOf = (st, p) => (p.x - st.face.cx) * st.face.tx + (p.z - st.face.cz) * st.face.tz;
  // Anchor points carry their walking height (pad top or fixed-point height) so the tread layout used for the
  // clipping check is the real one.
  const yOf = (i) => (specs[i].pad ? specs[i].pad.topY : specs[i].y);
  const padPointAt = (st, along, y) => ({ ...pointAt(st, along), y });
  const overlapAt = (p, q) => flightPadOverlap(p, q, stairWidth, pads);

  states.forEach((st, i) => {
    if (!st) return;
    const other = specs[1 - i].pad ? { x: specs[1 - i].pad.x, z: specs[1 - i].pad.z } : { x: specs[1 - i].x, z: specs[1 - i].z };
    let side = specs[i].side;
    if (!side) {
      // Auto face: the face whose outward normal points at the other endpoint, preferring faces that can
      // actually host the flight (other endpoint in front, perpendicular foot inside the usable length).
      let best = null;
      for (const candidate of ['north', 'south', 'east', 'west']) {
        st.side = candidate;
        st.face = padFaceFrame(st.pad, candidate);
        const dx = other.x - st.face.cx;
        const dz = other.z - st.face.cz;
        const dist = Math.hypot(dx, dz) || 1e-9;
        const front = dx * st.face.nx + dz * st.face.nz;
        const fits = front > 0 && Math.abs(footOf(st, other)) <= rangeOf(st) + 1e-9;
        const score = (fits ? 0 : 100) + (front > 0 ? 0 : 50) + (1 - front / dist);
        if (!best || score < best.score) best = { score, side: candidate };
      }
      side = best.side;
    }
    st.side = side;
    st.face = padFaceFrame(st.pad, side);
  });

  // Relaxed flights keep the legacy behaviour bit-for-bit: their layout belongs to a later stage and must not
  // be re-shaped as a side effect of this one.
  if (states.some((st) => st && st.relaxed)) {
    states.forEach((st, i) => {
      if (st && st.relaxed) sceneGeometryLog.relaxedAnchors.add(`${name}/${i === 0 ? 'start' : 'end'}`);
    });
    let a = states[0] ? padPointAt(states[0], states[0].nominal, yOf(0)) : { x: aSpec.x, z: aSpec.z, y: yOf(0) };
    let b = states[1] ? padPointAt(states[1], states[1].nominal, yOf(1)) : { x: bSpec.x, z: bSpec.z, y: yOf(1) };
    for (let iter = 0; iter < 12; iter += 1) {
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const run = Math.hypot(dx, dz);
      if (run < 1e-4) break;
      const plan = planStairFlight(yOf(0), yOf(1), run);
      if (!plan.feasible) break;
      const ux = dx / run;
      const uz = dz / run;
      const ov = states.map((st) => (st ? maxFlightPadOverlap(a, b, stairWidth, st.pad) : 0));
      if (ov[0] <= PAD_ANCHOR_TOLERANCE && ov[1] <= PAD_ANCHOR_TOLERANCE) break;
      const push = ov.map((o) => (o > PAD_ANCHOR_TOLERANCE ? Math.min(o + 0.015, 0.25) : 0));
      if (run - push[0] - push[1] < (plan.requiredRun || 0.28)) break;
      a = { x: a.x + ux * push[0], z: a.z + uz * push[0], y: yOf(0) };
      b = { x: b.x - ux * push[1], z: b.z - uz * push[1], y: yOf(1) };
    }
    return { startX: a.x, startZ: a.z, startY: yOf(0), endX: b.x, endZ: b.z, endY: yOf(1) };
  }

  let pts = specs.map((spec, i) =>
    states[i] ? padPointAt(states[i], clampAlong(states[i], states[i].nominal), yOf(i)) : { x: spec.x, z: spec.z, y: yOf(i) },
  );
  const overlap = () => overlapAt(pts[0], pts[1]);

  if (pads.length > 0 && overlap() > PAD_ANCHOR_TOLERANCE) {
    // (a) Minimal slide: from the nominal position, walk outward along the face in 1cm steps (both ways) and
    //     take the nearest along whose tread cores no longer clip any pad. Alternate between the two pad ends.
    const minimalSlide = (i) => {
      const st = states[i];
      if (!st) return false;
      const other = pts[1 - i];
      const start = clampAlong(st, st.nominal);
      const range = rangeOf(st);
      if (overlapAt(pts[i], other) <= PAD_ANCHOR_TOLERANCE) return false;
      for (let step = 0.01; step <= range + 1e-9; step += 0.01) {
        for (const sign of [1, -1]) {
          const along = clampAlong(st, start + sign * step);
          const cand = padPointAt(st, along, yOf(i));
          if (overlapAt(cand, other) <= PAD_ANCHOR_TOLERANCE) {
            pts[i] = cand;
            return true;
          }
        }
      }
      return false;
    };
    for (let iter = 0; iter < 6 && overlap() > PAD_ANCHOR_TOLERANCE; iter += 1) {
      const moved = [minimalSlide(1), minimalSlide(0)];
      if (!moved[0] && !moved[1]) break;
    }
    // (b) Dense joint search over both along positions (one pad end: 1D, two pad ends: 2D), keeping the
    //     solution closest to the requested alongs among the clipping-free ones.
    if (overlap() > PAD_ANCHOR_TOLERANCE) {
      const samples = 81;
      const alongs = states.map((st) => {
        if (!st) return [null];
        const r = rangeOf(st);
        return Array.from({ length: samples }, (_, k) => -r + (2 * r * k) / (samples - 1));
      });
      let best = null;
      for (const la of alongs[0]) {
        for (const lb of alongs[1]) {
          const cand = [
            la === null ? pts[0] : padPointAt(states[0], la, yOf(0)),
            lb === null ? pts[1] : padPointAt(states[1], lb, yOf(1)),
          ];
          if (overlapAt(cand[0], cand[1]) > PAD_ANCHOR_TOLERANCE) continue;
          const cost = (la === null ? 0 : Math.abs(la - clampAlong(states[0], states[0].nominal))) +
            (lb === null ? 0 : Math.abs(lb - clampAlong(states[1], states[1].nominal)));
          if (!best || cost < best.cost) best = { cost, cand };
        }
      }
      if (best) pts = best.cand;
    }
  }

  const [a, b] = pts;
  const clipped = overlap();
  if (clipped > PAD_ANCHOR_TOLERANCE && strict) {
    const describe = (i) => {
      const st = states[i];
      if (!st) return null;
      const p = pts[i];
      const other = pts[1 - i];
      const heading = Math.atan2(other.x - p.x, other.z - p.z);
      const offDeg = Math.abs((((heading - Math.atan2(st.face.nx, st.face.nz)) * 180) / Math.PI + 540) % 360 - 180);
      return (
        `${i === 0 ? 'start' : 'end'} @ ${st.pad.name || 'pad'}.${st.side} (along ${footOf(st, p).toFixed(2)} of +-${rangeOf(st).toFixed(2)}, ` +
        `face length ${st.face.len.toFixed(2)} vs stair width ${stairWidth.toFixed(2)} + 2 x ${margin.toFixed(2)} margin, ` +
        `travel ${offDeg.toFixed(1)} deg off the face normal)`
      );
    };
    const details = states.map((st, i) => describe(i)).filter(Boolean).join('; ');
    throw new Error(
      `[resolvePadAnchoredEndpoints] stair "${name}" cannot be anchored on its pad face(s) without clipping: ${details}. ` +
        `Best tread-core/pad overlap ${clipped.toFixed(3)}m (max ${PAD_ANCHOR_TOLERANCE}m). ` +
        `Fix the layout: slide the along, enlarge/rotate the pad or change the heading (endpoints are never pushed off a face).`,
    );
  }
  return { startX: a.x, startZ: a.z, startY: yOf(0), endX: b.x, endZ: b.z, endY: yOf(1) };
}

/**
 * Grounds a vertical post/column at world (wx, wz) from `getIslandHeight(wx, wz) - embed`
 * up to `topY`, with an optional stone plinth pad at ground level.
 */
export function createGroundedPost(
  parent,
  {
    x,
    z,
    topY,
    radius = 0.08,
    isSquare = true,
    mat,
    padMat = null,
    padSize = 0.32,
    padHeight = 0.28,
    embed = 0.45,
    geos,
  },
) {
  const groundY = getIslandHeight(x, z);
  const m = computePilingMetrics(topY, groundY, embed);
  const post = new THREE.Mesh(isSquare ? geos.unitBox : geos.unitCyl, mat);
  if (isSquare) {
    post.scale.set(radius * 2, m.length, radius * 2);
  } else {
    post.scale.set(radius, m.length, radius);
  }
  post.position.set(x, m.centerY, z);
  post.castShadow = true;
  post.receiveShadow = true;
  parent.add(post);

  if (padMat) {
    const pad = new THREE.Mesh(geos.unitBox, padMat);
    pad.scale.set(padSize, padHeight + 0.35, padSize);
    pad.position.set(x, groundY + padHeight * 0.5 - 0.175, z);
    pad.castShadow = true;
    pad.receiveShadow = true;
    parent.add(pad);
  }
  return post;
}

/**
 * Computes a landing/platform top elevation safely above every terrain corner of its footprint
 * (default clearance 0.12m) so platforms are never buried into the hillside.
 */
export function getPadTopY(x, z, width = 1.4, depth = 1.3, yaw = 0, clearance = 0.12) {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const hw = width * 0.5;
  const hd = depth * 0.5;
  let maxGround = getIslandHeight(x, z);
  for (const sx of [-hw, 0, hw]) {
    for (const sz of [-hd, 0, hd]) {
      const wx = x + sx * cosY + sz * sinY;
      const wz = z - sx * sinY + sz * cosY;
      const gh = getIslandHeight(wx, wz);
      if (gh > maxGround) maxGround = gh;
    }
  }
  return maxGround + clearance;
}

/**
 * Builds a solidly grounded rectangular stone or timber landing platform centered at world (x, z)
 * with top surface at `topY` and foundation skirt extending below surrounding terrain (zero float).
 */
export function createLandingPad(
  parent,
  {
    name = 'landing-pad',
    x,
    z,
    topY,
    width = 1.4,
    depth = 1.3,
    yaw = 0,
    topThickness = 0.16,
    mat,
    topMat = null,
    geos,
    embed = 0.75,
    extra = null,
  },
) {
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const hw = width * 0.5;
  const hd = depth * 0.5;

  // Sample all 4 corners + center so foundation reaches below the lowest downhill corner
  const centerGround = getIslandHeight(x, z);
  let minGround = centerGround;
  let maxGround = centerGround;
  for (const sx of [-hw, hw]) {
    for (const sz of [-hd, hd]) {
      const wx = x + sx * cosY + sz * sinY;
      const wz = z - sx * sinY + sz * cosY;
      const gh = getIslandHeight(wx, wz);
      if (gh < minGround) minGround = gh;
      if (gh > maxGround) maxGround = gh;
    }
  }

  const bottomY = Math.min(minGround - embed, topY - topThickness - 0.35);
  const bodyH = Math.max(0.35, topY - topThickness - bottomY);

  const landingGroup = new THREE.Group();
  landingGroup.position.set(x, 0, z);
  landingGroup.rotation.y = yaw;

  const base = new THREE.Mesh(geos.unitBox, mat);
  base.scale.set(width, bodyH, depth);
  base.position.set(0, bottomY + bodyH * 0.5, 0);
  base.castShadow = true;
  base.receiveShadow = true;
  landingGroup.add(base);

  const cap = new THREE.Mesh(geos.unitBox, topMat || mat);
  cap.scale.set(width + 0.08, topThickness, depth + 0.08);
  cap.position.set(0, topY - topThickness * 0.5, 0);
  cap.castShadow = true;
  cap.receiveShadow = true;
  landingGroup.add(cap);

  parent.add(landingGroup);
  sceneGeometryLog.pads.push({
    name,
    x,
    z,
    topY,
    width,
    depth,
    yaw,
    bottomY,
    centerGround,
    minGround,
    maxGround,
    aboveCenter: topY - centerGround,
    aboveMaxCorner: topY - maxGround,
    ...(extra || {}),
  });
  return landingGroup;
}

/**
 * Builds a compliant guardrail/handrail run (default 1.05m tall with mid-rail,
 * vertical posts, and optional toe kickboard) between two 3D points in parent's coordinate space.
 */
export function createRailingRun(
  parent,
  pStart,
  pEnd,
  {
    height = ARCH_METRICS.RAIL_HEIGHT,
    midRailHeight = ARCH_METRICS.MID_RAIL_HEIGHT,
    kickboard = false,
    postSpacing = 1.15,
    postRadius = 0.048,
    railThickness = 0.068,
    mat,
    railMat = null,
    geos,
  },
) {
  const dx = pEnd.x - pStart.x;
  const dy = pEnd.y - pStart.y;
  const dz = pEnd.z - pStart.z;
  const horizLen = Math.hypot(dx, dz);
  const fullLen = Math.hypot(dx, dy, dz);
  if (fullLen < 0.15) return null;

  const rGroup = new THREE.Group();
  const postCount = computeRailingPostCount(horizLen, postSpacing);
  const effectiveRailMat = railMat || mat;

  // Vertical posts
  for (let i = 0; i < postCount; i += 1) {
    const t = i / (postCount - 1);
    const px = lerp(pStart.x, pEnd.x, t);
    const py = lerp(pStart.y, pEnd.y, t);
    const pz = lerp(pStart.z, pEnd.z, t);

    const post = new THREE.Mesh(geos.unitBox, mat);
    post.scale.set(postRadius * 2, height + 0.06, postRadius * 2);
    post.position.set(px, py + height * 0.5 - 0.02, pz);
    post.castShadow = true;
    rGroup.add(post);
  }

  // Helper to place an angled rail bar along the run at vertical offset `hOff`
  const addBar = (hOff, thickY, thickW, barMat) => {
    const midX = (pStart.x + pEnd.x) * 0.5;
    const midY = (pStart.y + pEnd.y) * 0.5 + hOff;
    const midZ = (pStart.z + pEnd.z) * 0.5;

    const bar = new THREE.Mesh(geos.unitBox, barMat);
    bar.scale.set(thickW, thickY, fullLen + 0.06);
    bar.position.set(midX, midY, midZ);
    const target = new THREE.Vector3(pEnd.x, pEnd.y + hOff, pEnd.z);
    bar.lookAt(target);
    bar.castShadow = true;
    rGroup.add(bar);
  };

  // Top handrail
  addBar(height, railThickness, railThickness * 1.15, effectiveRailMat);
  // Mid rail
  if (midRailHeight > 0.15 && midRailHeight < height - 0.15) {
    addBar(midRailHeight, railThickness * 0.68, railThickness * 0.72, mat);
  }
  // Optional toe kickboard (bridges, elevated galleries)
  if (kickboard) {
    addBar(ARCH_METRICS.KICKBOARD_HEIGHT * 0.5 + 0.01, ARCH_METRICS.KICKBOARD_HEIGHT, 0.055, mat);
  }

  parent.add(rGroup);
  sceneGeometryLog.railings.push({
    start: { x: pStart.x, y: pStart.y, z: pStart.z },
    end: { x: pEnd.x, y: pEnd.y, z: pEnd.z },
    height,
  });
  return rGroup;
}

/**
 * Builds a complete grounded stone or timber staircase flight in world coordinates from
 * (startX, startY, startZ) to (endX, endY, endZ), with:
 * - Solid individual steps whose skirts extend below terrain (never floating!)
 * - Optional flanking stone cheek/retaining walls
 * - Optional 1.05m handrails (left/right) with mid-rails
 *
 * Works cleanly for both ascending (endY > startY) and descending (endY < startY) runs.
 */
export function createStoneStairFlight(
  parent,
  {
    name = 'unnamed-stair',
    startX,
    startZ,
    startY,
    endX,
    endZ,
    endY,
    width = 1.35,
    mats,
    geos,
    stepMat = null,
    baseMat = null,
    railMat = null,
    sideWalls = true,
    wallLeft = true,
    wallRight = true,
    railLeft = false,
    railRight = false,
    embed = 0.65,
    targetRiser = ARCH_METRICS.RISER,
  },
) {
  const dx = endX - startX;
  const dz = endZ - startZ;
  const runDist = Math.hypot(dx, dz);
  const rise = endY - startY;

  // Always derive step count from real rise + horizontal run; reject infeasible geometry loudly
  // instead of silently building 45–80° micro-steps or overlapping treads.
  const flight = planStairFlight(startY, endY, runDist, { targetRiser });
  if (!flight.feasible) {
    throw new Error(
      `[createStoneStairFlight] Invalid stair flight "${name}": rise=${rise.toFixed(3)}m run=${runDist.toFixed(3)}m ` +
        `(${flight.reason}, need >=${(flight.requiredRun || 0).toFixed(2)}m run for ${flight.minSteps || '?'} steps)`,
    );
  }
  const count = flight.stepCount;
  if (count < 1) return null;
  const yaw = Math.atan2(dx, dz);
  const stepRun = flight.stepRun;
  const absStepRise = flight.stepRise;
  const signedStepRise = rise >= 0 ? absStepRise : -absStepRise;
  const stepSlope = stepRun > 0 ? absStepRise / stepRun : 99;
  if (Math.abs(stepSlope - 0) > 0 && (absStepRise < ARCH_METRICS.RISER_MIN - 1e-6 || absStepRise > ARCH_METRICS.RISER_MAX + 1e-6 || stepRun < ARCH_METRICS.TREAD_MIN - 1e-6)) {
    throw new Error(
      `[createStoneStairFlight] "${name}" violates stair module: riser=${absStepRise.toFixed(3)} tread=${stepRun.toFixed(3)}`,
    );
  }

  const stairGroup = new THREE.Group();
  const treadMat = stepMat || mats.stoneTrim;
  const skirtMat = baseMat || mats.masonry;
  const effectiveRailMat = railMat || mats.darkWood;

  const ux = dx / runDist;
  const uz = dz / runDist;
  // Perpendicular right vector (+X in stair frame when facing +Z along travel)
  const rx = -uz;
  const rz = ux;

  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  const recordedSteps = [];
  // Cheek-wall and handrail solids of this flight (world-space OBBs / runs) for scene-level
  // wall-vs-flight interpenetration assertions.
  const recordedWalls = [];
  const recordedRails = [];

  for (let i = 0; i < count; i += 1) {
    const tMid = (i + 0.5) / count;
    const cx = startX + dx * tMid;
    const cz = startZ + dz * tMid;
    // Unified tread formula for ascending & descending flights: upper/lower deck flush at end.
    const topY = startY + (i + 1) * signedStepRise;

    // Sample left, center, right terrain so step foundation always buries deeply into downhill side
    const gC = getIslandHeight(cx, cz);
    const gL = getIslandHeight(cx - rx * (width * 0.55), cz - rz * (width * 0.55));
    const gR = getIslandHeight(cx + rx * (width * 0.55), cz + rz * (width * 0.55));
    const minG = Math.min(gC, gL, gR);
    const bottomY = Math.min(minG - embed, topY - absStepRise - 0.28);
    const blockH = Math.max(0.24, topY - bottomY);

    // Solid grounded riser/skirt block (core slice exactly stepRun so edge-anchored flights never enter pads)
    const block = new THREE.Mesh(geos.unitBox, skirtMat);
    block.scale.set(width, blockH, stepRun);
    block.position.set(cx, bottomY + blockH * 0.5, cz);
    block.rotation.y = yaw;
    block.castShadow = true;
    block.receiveShadow = true;
    stairGroup.add(block);

    // Subtle stone nosing tread cap (tiny overhang for crisp architectural shadow line)
    const tread = new THREE.Mesh(geos.unitBox, treadMat);
    tread.scale.set(width + 0.06, 0.075, stepRun + 0.05);
    tread.position.set(cx, topY - 0.035, cz);
    tread.rotation.y = yaw;
    tread.castShadow = true;
    tread.receiveShadow = true;
    stairGroup.add(tread);

    recordedSteps.push({
      centerX: cx,
      centerZ: cz,
      topY,
      groundY: gC,
      buriedBy: Math.max(0, gC - topY),
      bottomY,
      width,
      stepRun,
      yaw,
    });
  }

  // Optional flanking stone cheek walls (stepped coping along both sides of staircase)
  if (sideWalls) {
    const cheekW = 0.22;
    const cheekSegs = Math.max(2, Math.ceil(count / 3));
    for (const side of [-1, 1]) {
      if (side < 0 && !wallLeft) continue;
      if (side > 0 && !wallRight) continue;
      const sideOff = side * (width * 0.5 + cheekW * 0.45);
      for (let s = 0; s < cheekSegs; s += 1) {
        const t0 = s / cheekSegs;
        const t1 = (s + 1) / cheekSegs;
        const tM = (t0 + t1) * 0.5;
        const segLen = (t1 - t0) * runDist + 0.12;
        const wx = startX + dx * tM + rx * sideOff;
        const wz = startZ + dz * tM + rz * sideOff;
        const topY = lerp(startY, endY, tM) + 0.26;
        const gY = getIslandHeight(wx, wz);
        const botY = Math.min(gY - embed, topY - 0.55);
        const wallH = Math.max(0.45, topY - botY);

        const wall = new THREE.Mesh(geos.unitBox, skirtMat);
        wall.scale.set(cheekW, wallH, segLen);
        wall.position.set(wx, botY + wallH * 0.5, wz);
        wall.rotation.y = yaw;
        wall.castShadow = true;
        wall.receiveShadow = true;
        stairGroup.add(wall);
        recordedWalls.push({
          x: wx,
          y: botY + wallH * 0.5,
          z: wz,
          sx: cheekW,
          sy: wallH,
          sz: segLen,
          yaw,
          side,
        });
      }
    }
  }

  // Handrails (1.05m height above stair pitch line)
  const railSideOffset = width * 0.5 + (sideWalls ? 0.10 : 0.02);
  if (railLeft) {
    const p0 = new THREE.Vector3(startX - rx * railSideOffset, startY + 0.08, startZ - rz * railSideOffset);
    const p1 = new THREE.Vector3(endX - rx * railSideOffset, endY + 0.08, endZ - rz * railSideOffset);
    createRailingRun(stairGroup, p0, p1, {
      height: ARCH_METRICS.RAIL_HEIGHT,
      mat: effectiveRailMat,
      geos,
    });
    recordedRails.push({ x0: p0.x, y0: p0.y, z0: p0.z, x1: p1.x, y1: p1.y, z1: p1.z, height: ARCH_METRICS.RAIL_HEIGHT, side: -1 });
  }
  if (railRight) {
    const p0 = new THREE.Vector3(startX + rx * railSideOffset, startY + 0.08, startZ + rz * railSideOffset);
    const p1 = new THREE.Vector3(endX + rx * railSideOffset, endY + 0.08, endZ + rz * railSideOffset);
    createRailingRun(stairGroup, p0, p1, {
      height: ARCH_METRICS.RAIL_HEIGHT,
      mat: effectiveRailMat,
      geos,
    });
    recordedRails.push({ x0: p0.x, y0: p0.y, z0: p0.z, x1: p1.x, y1: p1.y, z1: p1.z, height: ARCH_METRICS.RAIL_HEIGHT, side: 1 });
  }

  parent.add(stairGroup);
  sceneGeometryLog.stairs.push({
    name,
    startX,
    startZ,
    startY,
    endX,
    endZ,
    endY,
    width,
    sideWalls,
    horizontalRun: runDist,
    rise,
    stepCount: count,
    stepRise: absStepRise,
    stepRun,
    slopeDeg: flight.slopeDeg,
    yaw,
    steps: recordedSteps,
    walls: recordedWalls,
    rails: recordedRails,
    maxBuriedBy: recordedSteps.reduce((m, s) => Math.max(m, s.buriedBy), 0),
  });
  return { group: stairGroup, stepCount: count, stepRise: absStepRise, stepRun, slopeDeg: flight.slopeDeg, yaw, cosY, sinY };
}

/**
 * Builds a 2.5m human-scale maritime timber trail lamp post grounded on a 0.35m stone plinth pad.
 * Zero new PointLights — uses existing shared lanternGlow emissive material.
 */
export function createTrailLampPost(parent, { x, z, yaw = 0, mats, geos }) {
  const groundY = getIslandHeight(x, z);
  const postH = ARCH_METRICS.PATH_LAMP_HEIGHT;
  const lg = new THREE.Group();
  lg.position.set(x, groundY, z);
  lg.rotation.y = yaw;

  // Grounded stone plinth pad (extends -0.45 below terrain so slope never exposes bottom)
  const pad = new THREE.Mesh(geos.unitBox, mats.masonry);
  pad.scale.set(0.38, 0.80, 0.38);
  pad.position.set(0, -0.05, 0);
  pad.castShadow = true;
  pad.receiveShadow = true;

  // Main timber post (~2.5m total height)
  const post = new THREE.Mesh(geos.unitBox, mats.darkWood);
  post.scale.set(0.11, postH, 0.11);
  post.position.set(0, postH * 0.5 + 0.18, 0);
  post.castShadow = true;

  // Iron bracket arm + diagonal scroll brace
  const arm = new THREE.Mesh(geos.unitBox, mats.iron);
  arm.scale.set(0.055, 0.055, 0.52);
  arm.position.set(0, postH + 0.08, 0.22);

  const brace = new THREE.Mesh(geos.unitBox, mats.iron);
  brace.scale.set(0.04, 0.04, 0.38);
  brace.position.set(0, postH - 0.06, 0.14);
  brace.rotation.x = -0.78;

  // Hanging lantern housing
  const cap = new THREE.Mesh(geos.smallCone, mats.iron);
  cap.scale.set(0.16, 0.12, 0.16);
  cap.position.set(0, postH - 0.04, 0.42);
  const glass = new THREE.Mesh(geos.unitCyl, mats.lanternGlow);
  glass.scale.set(0.095, 0.20, 0.095);
  glass.position.set(0, postH - 0.18, 0.42);
  const base = new THREE.Mesh(geos.unitCyl, mats.iron);
  base.scale.set(0.11, 0.04, 0.11);
  base.position.set(0, postH - 0.29, 0.42);

  lg.add(pad, post, arm, brace, cap, glass, base);
  parent.add(lg);
  recordSceneProp('trail-lamp', x, z, 0.24);
  return lg;
}

/**
 * Builds a grounded wooden coastal directional signpost at a trail junction.
 */
function createSignboardTexture(label, arrow) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#b08a5d';
  ctx.fillRect(0, 0, 256, 64);
  // Wood grain streaks
  ctx.strokeStyle = 'rgba(58,40,24,0.22)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 5; i += 1) {
    ctx.beginPath();
    ctx.moveTo(0, 8 + i * 12);
    ctx.bezierCurveTo(70, 5 + i * 12, 170, 11 + i * 12, 256, 7 + i * 12);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(34,24,16,0.55)';
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, 252, 60);
  ctx.fillStyle = '#241a12';
  ctx.font = 'bold 25px system-ui, -apple-system, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const text = `${arrow ? `${arrow} ` : ''}${label || ''}`.trim();
  ctx.fillText(text, 128, 34);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function createWoodenSignpost(parent, { x, z, boards = [], mats, geos, disposables = null }) {
  const groundY = getIslandHeight(x, z);
  const sg = new THREE.Group();
  sg.position.set(x, groundY, z);

  const pad = new THREE.Mesh(geos.unitBox, mats.stoneTrim);
  pad.scale.set(0.32, 0.60, 0.32);
  pad.position.set(0, -0.10, 0);
  pad.receiveShadow = true;

  const post = new THREE.Mesh(geos.unitBox, mats.darkWood);
  post.scale.set(0.10, 2.25, 0.10);
  post.position.set(0, 1.05, 0);
  post.castShadow = true;
  sg.add(pad, post);

  boards.forEach((b, idx) => {
    const tex = createSignboardTexture(b.label || 'Trail', b.arrow || '');
    const boardMat = tex
      ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.88, metalness: 0.0 })
      : mats.plankLight;
    if (tex) {
      if (disposables) disposables.push(tex, boardMat);
    }
    const board = new THREE.Mesh(geos.unitBox, boardMat);
    board.scale.set(0.86, 0.21, 0.055);
    const y = 1.96 - idx * 0.26;
    const yaw = b.yaw || 0;
    board.position.set(Math.cos(yaw) * 0.22, y, -Math.sin(yaw) * 0.22);
    board.rotation.y = yaw;
    board.castShadow = true;
    sg.add(board);
  });

  parent.add(sg);
  recordSceneProp('signpost', x, z, 0.3);
  return sg;
}

/**
 * M2-0: short warning bollard marking a steep (non-stair) slab path registered as a slope
 * exemption (STEEP_SLAB_EXEMPTIONS in sceneGeometry.test.mjs). A 0.85m timber post with one
 * small "Steep!" board, grounded on the terrain, recorded as a prop for clearance assertions.
 */
export function createSteepPathWarning(parent, { x, z, mats, geos, disposables = null }) {
  const groundY = getIslandHeight(x, z);
  const g = new THREE.Group();
  g.position.set(x, groundY, z);
  const post = new THREE.Mesh(geos.unitBox, mats.darkWood);
  post.scale.set(0.09, 0.85, 0.09);
  post.position.set(0, 0.425, 0);
  post.castShadow = true;
  const tex = createSignboardTexture('Steep!', '');
  const boardMat = tex
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.88, metalness: 0.0 })
    : mats.plankLight;
  if (tex) {
    if (disposables) disposables.push(tex, boardMat);
  }
  const board = new THREE.Mesh(geos.unitBox, boardMat);
  board.scale.set(0.44, 0.18, 0.05);
  board.position.set(0, 0.72, 0.045);
  board.castShadow = true;
  g.add(post, board);
  parent.add(g);
  recordSceneProp('steep-warn', x, z, 0.3);
  return g;
}
