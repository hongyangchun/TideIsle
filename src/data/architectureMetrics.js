/**
 * Standardized human-scale architectural metrics & pure stair/railing/piling calculations
 * for TideIsle (1 world unit = 1 meter).
 *
 * Ensures consistent stair geometry, safe railing heights, grounded pilings,
 * and realistic doors/benches/lamps across all island structures.
 */

export const ARCH_METRICS = Object.freeze({
  RISER: 0.17,           // Target step riser height (m)
  RISER_MIN: 0.14,       // Minimum ergonomic riser height (m)
  RISER_MAX: 0.19,       // Maximum ergonomic riser height (m)
  TREAD: 0.28,           // Target step tread depth (m)
  TREAD_MIN: 0.28,       // Minimum valid stair tread depth (m)
  MIN_STAIR_WIDTH: 1.15, // Minimum comfortable single/passable stair width (m)
  MIN_LANDING_DEPTH: 1.0,// Minimum stair landing depth (m)
  RAIL_HEIGHT: 1.05,     // Guardrail / handrail top height above deck or tread nose (m)
  MID_RAIL_HEIGHT: 0.54, // Guardrail mid-rail height (m)
  KICKBOARD_HEIGHT: 0.10,// Toe-kickboard height on bridges & elevated galleries (m)
  BALUSTER_MAX_GAP: 0.28,// Visual baluster spacing (m)
  DOOR_HEIGHT: 2.0,      // Standard residential/lighthouse door height (m)
  DOOR_WIDTH: 0.95,      // Standard door leaf width (m)
  BENCH_SEAT_HEIGHT: 0.45,// Bench seat top above deck/ground (m)
  SCOPE_EYE_HEIGHT: 1.50,// Spyglass optical axis height above deck (m)
  PATH_LAMP_HEIGHT: 2.50,// Standard trail lamp post height (m)
  STEEP_PATH_DEG: 16.0,  // Path slope threshold above which explicit stone stairs are built
  PILING_EMBED_DEPTH: 1.3,// Minimum piling burial depth below seabed/terrain (m)
});

/**
 * Computes ergonomic stair flight parameters for a vertical height delta (rise).
 * Automatically clamps step count >= 1 and computes exact per-step riser & total run.
 *
 * @param {number} rise - Vertical elevation change in meters (signed or positive)
 * @param {object} [opts]
 * @param {number} [opts.targetRiser=ARCH_METRICS.RISER]
 * @param {number} [opts.tread=ARCH_METRICS.TREAD]
 * @param {number} [opts.minSteps=1]
 * @param {number} [opts.maxSteps=40]
 */
export function computeStairFlight(
  rise,
  {
    targetRiser = ARCH_METRICS.RISER,
    tread = ARCH_METRICS.TREAD,
    minSteps = 1,
    maxSteps = 40,
  } = {},
) {
  const absRise = Math.abs(Number.isFinite(rise) ? rise : 0);
  if (absRise < 0.05) {
    return { stepCount: 0, riser: 0, tread, totalRun: 0, slopeDeg: 0 };
  }
  const rawSteps = Math.max(minSteps, Math.round(absRise / Math.max(0.08, targetRiser)));
  const stepCount = Math.min(maxSteps, rawSteps);
  const riser = absRise / stepCount;
  const totalRun = stepCount * tread;
  const slopeDeg = (Math.atan2(absRise, Math.max(totalRun, 1e-4)) * 180) / Math.PI;
  return { stepCount, riser, tread, totalRun, slopeDeg };
}

/**
 * Plans a straight stair flight from real geometry (vertical rise + horizontal run).
 * Step count is derived automatically so that every riser stays within
 * [RISER_MIN, RISER_MAX] and every tread is >= TREAD_MIN.
 * Returns { feasible: false, reason } when the run is too short for the rise
 * (i.e. the segment is too steep and must be re-routed or split with a landing).
 */
export function planStairFlight(
  startY,
  endY,
  runDist,
  {
    targetRiser = ARCH_METRICS.RISER,
    treadMin = ARCH_METRICS.TREAD_MIN,
    riserMin = ARCH_METRICS.RISER_MIN,
    riserMax = ARCH_METRICS.RISER_MAX,
    maxSteps = 40,
  } = {},
) {
  const rise = Math.abs((Number.isFinite(endY) ? endY : 0) - (Number.isFinite(startY) ? startY : 0));
  const run = Math.hypot(Number.isFinite(runDist) ? runDist : 0, 0);
  if (rise < 0.05) {
    return { feasible: true, stepCount: 0, stepRise: 0, stepRun: run, totalRun: 0, slopeDeg: 0, rise };
  }
  if (!(run > 0)) {
    return { feasible: false, reason: 'zero-run', rise, run, stepCount: 0, stepRise: 0, stepRun: 0, slopeDeg: 90 };
  }
  const minStepsByRiser = Math.max(1, Math.ceil((rise - 1e-6) / riserMax));
  const maxStepsByRiser = Math.floor((rise + 1e-6) / riserMin);
  const maxStepsByRun = Math.floor((run + 1e-4) / treadMin);
  const maxAllowed = Math.min(maxSteps, maxStepsByRiser, maxStepsByRun);
  if (minStepsByRiser > maxAllowed) {
    const reason = maxStepsByRun < minStepsByRiser ? 'run-too-short-for-riser' : 'rise-out-of-ergonomic-range';
    const requiredRun = minStepsByRiser * treadMin;
    return {
      feasible: false,
      reason,
      rise,
      run,
      requiredRun,
      minSteps: minStepsByRiser,
      maxStepsByRun,
      slopeDeg: (Math.atan2(rise, run) * 180) / Math.PI,
    };
  }

  // Choose the step count in the valid window whose riser is closest to targetRiser.
  let stepCount = minStepsByRiser;
  let bestErr = Infinity;
  for (let n = minStepsByRiser; n <= maxAllowed; n += 1) {
    const err = Math.abs(rise / n - targetRiser);
    if (err < bestErr - 1e-9) {
      bestErr = err;
      stepCount = n;
    }
  }
  const stepRise = rise / stepCount;
  const stepRun = run / stepCount;
  return {
    feasible: true,
    stepCount,
    stepRise,
    stepRun,
    totalRun: run,
    slopeDeg: (Math.atan2(rise, run) * 180) / Math.PI,
    rise,
    run,
  };
}

/**
 * Computes exact piling length and vertical center so every jetty/wharf piling
 * extends firmly from above/under deck level down into the seabed/terrain by `embedDepth`.
 *
 * @param {number} topY - Top world Y of piling
 * @param {number} groundY - Terrain/seabed world Y at piling (x, z)
 * @param {number} [embedDepth=ARCH_METRICS.PILING_EMBED_DEPTH]
 */
export function computePilingMetrics(topY, groundY, embedDepth = ARCH_METRICS.PILING_EMBED_DEPTH) {
  const bottomY = Math.min(groundY - embedDepth, topY - 0.8);
  const length = Math.max(0.8, topY - bottomY);
  const centerY = bottomY + length * 0.5;
  return { topY, bottomY, length, centerY, grounded: bottomY <= groundY - embedDepth + 1e-6 };
}

/**
 * Computes number of guardrail posts along a run of `length` meters (including both ends).
 */
export function computeRailingPostCount(length, maxSpacing = 1.25) {
  const safeLen = Math.max(0, Number.isFinite(length) ? length : 0);
  if (safeLen < 0.2) return 2;
  return Math.max(2, Math.ceil(safeLen / Math.max(0.35, maxSpacing)) + 1);
}

/**
 * Plans a staggered shingle grid over one roof slope (F3 tiled roofs).
 *
 * Rows run downhill with a fixed overlap (`tileLength - pitch`), columns run
 * across the slope, and every other row is offset by half a tile for a
 * fish-scale bond. Pure arithmetic so the layout is unit-testable without a
 * renderer; `createArchitecture` turns the result into InstancedMesh tiles.
 *
 * @param {object} opts
 * @param {number} opts.acrossLen - Slope width across the eave/ridge direction (m)
 * @param {number} opts.slopeLen - Slope length from ridge to eave (m)
 * @param {number} [opts.tileWidth=0.34] - Nominal tile width (m)
 * @param {number} [opts.rowPitch=0.28] - Row-to-row spacing (m); must be < tileLength
 * @param {number} [opts.tileLength=0.42] - Tile length along the slope (m)
 * @param {number} [opts.margin=0.06] - Edge inset so tiles never overhang the bargeboard (m)
 */
export function planShingleGrid({
  acrossLen,
  slopeLen,
  tileWidth = 0.34,
  rowPitch = 0.28,
  tileLength = 0.42,
  margin = 0.06,
} = {}) {
  const usableAcross = Math.max(0, (Number(acrossLen) || 0) - margin * 2);
  const usableSlope = Math.max(0, (Number(slopeLen) || 0) - margin * 2);
  const cols = Math.max(1, Math.ceil(usableAcross / Math.max(0.08, tileWidth)));
  const stepX = usableAcross / cols;
  const rows = Math.max(1, Math.ceil(Math.max(0, usableSlope - tileLength) / Math.max(0.06, rowPitch)) + 1);
  const pitch = rows > 1 ? (usableSlope - tileLength) / (rows - 1) : 0;
  const overlap = Math.max(0, tileLength - pitch);
  return {
    cols,
    rows,
    stepX,
    pitch,
    stagger: 0.5,
    tileLength,
    overlap,
    tiles: cols * rows,
    spanAcross: usableAcross,
    spanSlope: usableSlope,
  };
}

/**
 * Classifies a footpath segment by slope angle into 'flat', 'gentle', or 'stairs'.
 */
export function classifyPathSlope(horizontalDist, elevationDelta, steepDeg = ARCH_METRICS.STEEP_PATH_DEG) {
  const dist = Math.max(horizontalDist, 1e-4);
  const deg = (Math.atan2(Math.abs(elevationDelta), dist) * 180) / Math.PI;
  if (deg >= steepDeg) return { mode: 'stairs', slopeDeg: deg };
  if (deg >= 7.0) return { mode: 'gentle', slopeDeg: deg };
  return { mode: 'flat', slopeDeg: deg };
}
