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
  structures: [],
};

export function resetSceneGeometryLog() {
  sceneGeometryLog.stairs.length = 0;
  sceneGeometryLog.pads.length = 0;
  sceneGeometryLog.railings.length = 0;
  sceneGeometryLog.props.length = 0;
  sceneGeometryLog.structures.length = 0;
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
 * Records an architectural solid/deck/plinth footprint for scene-level obstacle clearance checks.
 */
export function recordSceneStructure(name, spec) {
  sceneGeometryLog.structures.push({ name, ...spec });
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
 * Resolves exact flight endpoints from pad faces or edge rays, nudging outward along travel
 * only if an angled entry tread would otherwise clip a pad corner.
 */
export function resolvePadAnchoredEndpoints(aSpec, bSpec, stairWidth, { margin = 0.015 } = {}) {
  let ax = aSpec.x;
  let az = aSpec.z;
  let ay = aSpec.y;
  let bx = bSpec.x;
  let bz = bSpec.z;
  let by = bSpec.y;
  if (aSpec.pad) {
    const pt = aSpec.side
      ? getPadFacePoint(aSpec.pad, aSpec.side, aSpec.along ?? 0)
      : getPadEdgePoint(aSpec.pad, bx, bz);
    ax = pt.x;
    az = pt.z;
    ay = pt.y;
  }
  if (bSpec.pad) {
    const pt = bSpec.side
      ? getPadFacePoint(bSpec.pad, bSpec.side, bSpec.along ?? 0)
      : getPadEdgePoint(bSpec.pad, ax, az);
    bx = pt.x;
    bz = pt.z;
    by = pt.y;
  }
  for (let iter = 0; iter < 12; iter += 1) {
    const dx = bx - ax;
    const dz = bz - az;
    const run = Math.hypot(dx, dz);
    if (run < 1e-4) break;
    const plan = planStairFlight(ay, by, run);
    if (!plan.feasible) break;
    const ux = dx / run;
    const uz = dz / run;
    const ovA = aSpec.pad ? maxFlightPadOverlap({ x: ax, z: az, y: ay }, { x: bx, z: bz, y: by }, stairWidth, aSpec.pad) : 0;
    const ovB = bSpec.pad ? maxFlightPadOverlap({ x: ax, z: az, y: ay }, { x: bx, z: bz, y: by }, stairWidth, bSpec.pad) : 0;
    if (ovA <= 0.005 && ovB <= 0.005) break;
    const pushA = ovA > 0.005 ? Math.min(ovA + margin, 0.25) : 0;
    const pushB = ovB > 0.005 ? Math.min(ovB + margin, 0.25) : 0;
    if (run - pushA - pushB < (plan.requiredRun || 0.28)) break;
    ax += ux * pushA;
    az += uz * pushA;
    bx -= ux * pushB;
    bz -= uz * pushB;
  }
  return { startX: ax, startZ: az, startY: ay, endX: bx, endZ: bz, endY: by };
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
