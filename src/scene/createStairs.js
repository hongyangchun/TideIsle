import * as THREE from 'three';
import { getIslandHeight, lerp } from '../data/islandMath.js';
import {
  ARCH_METRICS,
  computePilingMetrics,
  computeRailingPostCount,
  computeStairFlight,
} from '../data/architectureMetrics.js';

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
 * Builds a solidly grounded rectangular stone or timber landing platform centered at world (x, z)
 * with top surface at `topY` and foundation skirt extending below surrounding terrain (zero float).
 */
export function createLandingPad(
  parent,
  {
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
  let minGround = getIslandHeight(x, z);
  for (const sx of [-hw, hw]) {
    for (const sz of [-hd, hd]) {
      const wx = x + sx * cosY + sz * sinY;
      const wz = z - sx * sinY + sz * cosY;
      const gh = getIslandHeight(wx, wz);
      if (gh < minGround) minGround = gh;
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
    startX,
    startZ,
    startY,
    endX,
    endZ,
    endY,
    width = 1.35,
    stepCount = null,
    mats,
    geos,
    stepMat = null,
    baseMat = null,
    railMat = null,
    sideWalls = true,
    railLeft = false,
    railRight = false,
    embed = 0.65,
  },
) {
  const dx = endX - startX;
  const dz = endZ - startZ;
  const runDist = Math.hypot(dx, dz);
  const rise = endY - startY;
  if (runDist < 0.25) return null;

  const flight = computeStairFlight(rise);
  const count = stepCount || Math.max(2, flight.stepCount || Math.round(runDist / ARCH_METRICS.TREAD));
  const yaw = Math.atan2(dx, dz);
  const stepRun = runDist / count;
  const stepRise = rise / count;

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

  for (let i = 0; i < count; i += 1) {
    const tMid = (i + 0.5) / count;
    const cx = startX + dx * tMid;
    const cz = startZ + dz * tMid;
    // Step top sits cleanly at the higher edge of each step slice
    const topY = rise >= 0 ? startY + (i + 1) * stepRise : startY + i * stepRise;

    // Sample left, center, right terrain so step foundation always buries deeply into downhill side
    const gC = getIslandHeight(cx, cz);
    const gL = getIslandHeight(cx - rx * (width * 0.55), cz - rz * (width * 0.55));
    const gR = getIslandHeight(cx + rx * (width * 0.55), cz + rz * (width * 0.55));
    const minG = Math.min(gC, gL, gR);
    const bottomY = Math.min(minG - embed, topY - Math.abs(stepRise) - 0.28);
    const blockH = Math.max(0.24, topY - bottomY);

    // Solid grounded riser/skirt block
    const block = new THREE.Mesh(geos.unitBox, skirtMat);
    block.scale.set(width, blockH, stepRun + 0.08);
    block.position.set(cx, bottomY + blockH * 0.5, cz);
    block.rotation.y = yaw;
    block.castShadow = true;
    block.receiveShadow = true;
    stairGroup.add(block);

    // Subtle stone nosing tread cap (0.04m overhang for crisp architectural shadow line)
    const tread = new THREE.Mesh(geos.unitBox, treadMat);
    tread.scale.set(width + 0.06, 0.075, stepRun + 0.09);
    tread.position.set(cx, topY - 0.035, cz);
    tread.rotation.y = yaw;
    tread.castShadow = true;
    tread.receiveShadow = true;
    stairGroup.add(tread);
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
  }
  if (railRight) {
    const p0 = new THREE.Vector3(startX + rx * railSideOffset, startY + 0.08, startZ + rz * railSideOffset);
    const p1 = new THREE.Vector3(endX + rx * railSideOffset, endY + 0.08, endZ + rz * railSideOffset);
    createRailingRun(stairGroup, p0, p1, {
      height: ARCH_METRICS.RAIL_HEIGHT,
      mat: effectiveRailMat,
      geos,
    });
  }

  parent.add(stairGroup);
  return { group: stairGroup, stepCount: count, yaw, cosY, sinY };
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
  return lg;
}

/**
 * Builds a grounded wooden coastal directional signpost at a trail junction.
 */
export function createWoodenSignpost(parent, { x, z, boards = [], mats, geos }) {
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
    const board = new THREE.Mesh(geos.unitBox, mats.plankLight);
    board.scale.set(0.78, 0.18, 0.045);
    const y = 1.96 - idx * 0.26;
    const yaw = b.yaw || 0;
    board.position.set(Math.cos(yaw) * 0.22, y, -Math.sin(yaw) * 0.22);
    board.rotation.y = yaw;
    board.castShadow = true;
    sg.add(board);
  });

  parent.add(sg);
  return sg;
}
