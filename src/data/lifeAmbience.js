/**
 * F5 living-ambience layout and pure motion logic for TideIsle.
 *
 * Single source of truth shared by the scene builder (`createLifeAmbience.js`) and the
 * headless unit tests: perch anchors, migratory-V schedule, meteor slots, tide-pool
 * ecology placements, fish-school orbits and the (default-off) dolphin leap curve.
 *
 * Everything here is deterministic (seeded RNG), allocation-free in the hot paths
 * (callers pass reusable `out` buffers) and derived from islandMath terrain queries
 * where a world height is needed.
 */
import {
  LANDMARKS,
  TIDE_POOLS,
  clamp,
  createRng,
  getIslandHeight,
  getSeaArchInfo,
  lerp,
  smoothstep,
} from './islandMath.js';

// ============================================================================
// 1. COUNTS & QUALITY SCALING
// ============================================================================

/**
 * Instance budgets per quality tier. High is the documented target; Low trims the
 * fish school to the plan's 20 (P2-01) and drops one perch. Every batch stays a
 * single InstancedMesh draw call at every tier.
 */
export const LIFE2_COUNTS = Object.freeze({
  high: Object.freeze({ perchedGulls: 6, migrationBirds: 11, anemones: 7, snails: 20, fish: 52 }),
  medium: Object.freeze({ perchedGulls: 6, migrationBirds: 11, anemones: 6, snails: 16, fish: 36 }),
  low: Object.freeze({ perchedGulls: 5, migrationBirds: 9, anemones: 6, snails: 12, fish: 20 }),
});

export function getLifeAmbienceCounts(tier = 'high') {
  return LIFE2_COUNTS[tier] || LIFE2_COUNTS.medium;
}

// ============================================================================
// 2. PERCHED SEAGULLS
// ============================================================================

/**
 * Jetty frame constants mirrored from createArchitecture (jetty section):
 * deck top 1.40, piling tops +0.42, pile pairs at ±1.14 across and zLocal spaced
 * along the deck. Kept here so the perch anchors are pure data (the architecture
 * module records the real deck rect in the geometry log and tests cross-check it).
 */
const JETTY_DECK_TOP = 1.40;
const JETTY_PILE_TOP = JETTY_DECK_TOP + 0.42;
const JETTY_PILE_SIDE = 1.14;
const JETTY_BAY_END = 1.6;

function jettyPerch(index) {
  const s = LANDMARKS.jettyStart;
  const e = LANDMARKS.jettyEnd;
  const dx = e.x - s.x;
  const dz = e.z - s.z;
  const len = Math.hypot(dx, dz);
  const yaw = Math.atan2(dx, dz);
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const zLocal = JETTY_BAY_END + 0.2 + (index / 5) * (len - 0.6 - JETTY_BAY_END - 0.2);
  const side = index % 2 === 0 ? 1.14 : -1.14;
  return {
    kind: 'piling',
    x: s.x + side * cos + zLocal * sin,
    y: JETTY_PILE_TOP,
    z: s.z - side * sin + zLocal * cos,
    yaw: yaw + Math.PI / 2 + (index % 2 === 0 ? 0.4 : -0.5),
  };
}

/**
 * Six static perch anchors across four structure families (plan P1-12):
 * 2 jetty piling tops, 1 keeper's-cottage roof ridge, 1 sea-arch crown,
 * 2 lighthouse gallery handrail. Heights mirror the owning architecture modules:
 * cottage ridge cap at local y 5.2 above `cotY - 0.12`; lighthouse gallery top ring
 * at tower-local 15.39 above `lhY - 0.55`; arch spine crown at `crownHeight`.
 */
export function buildPerchedGullPerches() {
  const arch = getSeaArchInfo();
  const cotY = getIslandHeight(LANDMARKS.cottage.x, LANDMARKS.cottage.z);
  const lhY = getIslandHeight(LANDMARKS.lighthouse.x, LANDMARKS.lighthouse.z);
  const railR = 2.36;
  const railY = lhY - 0.55 + 15.39;
  const perches = [
    jettyPerch(0),
    jettyPerch(4),
    { kind: 'roof-ridge', x: LANDMARKS.cottage.x, y: cotY - 0.12 + 5.2, z: LANDMARKS.cottage.z, yaw: -0.42 },
    { kind: 'arch-crown', x: arch.center.x, y: arch.crownHeight + 0.42, z: arch.center.z, yaw: arch.yaw },
    {
      kind: 'lighthouse-rail',
      x: LANDMARKS.lighthouse.x + railR * Math.cos(2.35),
      y: railY,
      z: LANDMARKS.lighthouse.z + railR * Math.sin(2.35),
      yaw: 2.35 + Math.PI / 2,
    },
    {
      kind: 'lighthouse-rail',
      x: LANDMARKS.lighthouse.x + railR * Math.cos(-1.15),
      y: railY,
      z: LANDMARKS.lighthouse.z + railR * Math.sin(-1.15),
      yaw: -1.15 + Math.PI / 2,
    },
  ];
  return Object.freeze(
    perches.map((p, i) =>
      Object.freeze({
        ...p,
        x: Math.round(p.x * 1000) / 1000,
        y: Math.round(p.y * 1000) / 1000,
        z: Math.round(p.z * 1000) / 1000,
        scale: 0.9 + (i % 3) * 0.06,
      }),
    ),
  );
}

export const PERCHED_GULL_PERCHES = buildPerchedGullPerches();

// ============================================================================
// 3. MIGRATORY V-FLOCK (dusk / dawn gated)
// ============================================================================

export const MIGRATION_CONFIG = Object.freeze({
  minInterval: 45,
  maxInterval: 70,
  crossingDuration: 26,
  birdCount: 11,
  minElevation: -0.24,
  maxElevation: 0.10,
  scheduleLength: 256,
  /** Quadratic-Bezier flight corridors high above the island (start / control / end). */
  paths: Object.freeze([
    Object.freeze({ from: Object.freeze([62, 44, -46]), ctrl: Object.freeze([10, 55, 12]), to: Object.freeze([-66, 42, 60]) }),
    Object.freeze({ from: Object.freeze([-58, 40, -50]), ctrl: Object.freeze([0, 52, 16]), to: Object.freeze([66, 46, 44]) }),
    Object.freeze({ from: Object.freeze([40, 46, 70]), ctrl: Object.freeze([-4, 50, 0]), to: Object.freeze([-52, 44, -52]) }),
  ]),
});

/**
 * Dusk/dawn gate: 1 through the twilight band around the horizon (sun elevation
 * -0.24..0.10, the same normalized elevation dayNight.js uses), fading to 0 in
 * daylight and true night. Migration never flies in the dark of night or at noon.
 */
export function getMigrationGate(sunElevation) {
  if (!Number.isFinite(sunElevation)) return 0;
  const dawnSide = smoothstep(MIGRATION_CONFIG.minElevation, -0.06, sunElevation);
  const duskSide = 1 - smoothstep(0.04, MIGRATION_CONFIG.maxElevation, sunElevation);
  return clamp(dawnSide * duskSide, 0, 1);
}

function buildMigrationSchedule() {
  const rng = createRng(88123);
  const n = MIGRATION_CONFIG.scheduleLength;
  const starts = new Float64Array(n);
  const paths = new Uint8Array(n);
  let t = 24;
  for (let i = 0; i < n; i += 1) {
    starts[i] = t;
    paths[i] = Math.floor(rng() * MIGRATION_CONFIG.paths.length) % MIGRATION_CONFIG.paths.length;
    t += lerp(MIGRATION_CONFIG.minInterval, MIGRATION_CONFIG.maxInterval, rng());
  }
  return Object.freeze({ starts, paths, span: t });
}

export const MIGRATION_SCHEDULE = buildMigrationSchedule();

/** Start time (s) of crossing `index` (wraps through the schedule loop). */
export function getMigrationStart(index) {
  const s = MIGRATION_SCHEDULE;
  const i = ((index % s.starts.length) + s.starts.length) % s.starts.length;
  const loops = Math.floor(index / s.starts.length);
  return s.starts[i] + loops * s.span;
}

export function createMigrationStateBuffer() {
  return { active: false, gate: 0, progress: 0, opacity: 0, crossing: -1, pathIndex: 0 };
}

/**
 * Migration state at `elapsedTime`, gated by the current sun elevation.
 * Allocation-free: writes into `out` (createMigrationStateBuffer()).
 */
export function getMigrationState(elapsedTime, sunElevation, out = createMigrationStateBuffer()) {
  const s = MIGRATION_SCHEDULE;
  const gate = getMigrationGate(sunElevation);
  const t = ((elapsedTime % s.span) + s.span) % s.span;

  // Binary search: last crossing that started at or before t.
  let lo = 0;
  let hi = s.starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (s.starts[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  const start = s.starts[lo];
  const progress = clamp((t - start) / MIGRATION_CONFIG.crossingDuration, 0, 1);
  const active = gate > 0.02 && progress > 0 && progress < 1;

  out.active = active;
  out.gate = gate;
  out.progress = progress;
  out.crossing = lo;
  out.pathIndex = s.paths[lo];
  out.opacity =
    gate *
    smoothstep(0, 0.1, progress) *
    (1 - smoothstep(0.82, 1, progress));
  return out;
}

/** Samples the chosen Bezier corridor: out.position[3] + out.tangent[3]. */
export function sampleMigrationPath(pathIndex, progress, out = { position: [0, 0, 0], tangent: [0, 0, 0] }) {
  const p = MIGRATION_CONFIG.paths[pathIndex % MIGRATION_CONFIG.paths.length];
  const t = clamp(progress, 0, 1);
  const it = 1 - t;
  for (let k = 0; k < 3; k += 1) {
    out.position[k] = it * it * p.from[k] + 2 * it * t * p.ctrl[k] + t * t * p.to[k];
    out.tangent[k] = 2 * it * (p.ctrl[k] - p.from[k]) + 2 * t * (p.to[k] - p.ctrl[k]);
  }
  return out;
}

/** V-formation slot offset for bird `index` (rank/side), in flock-local metres. */
export function getMigrationBirdSlot(index, out = [0, 0, 0]) {
  const rank = Math.floor((index + 1) / 2);
  const side = index === 0 ? 0 : index % 2 === 1 ? 1 : -1;
  out[0] = -rank * 1.5;
  out[1] = Math.sin(index * 1.7) * 0.35;
  out[2] = side * rank * 0.9;
  return out;
}

// ============================================================================
// 4. METEORS (night only, low probability, short trail)
// ============================================================================

export const METEOR_CONFIG = Object.freeze({
  slotLength: 26,
  window: 12,
  duration: 0.7,
  nightMin: 0.55,
  hourStart: 21,
  hourEnd: 3,
  chance: 0.72,
  trailAngle: 0.42,
});

/** Plan P1-14 window: meteors only between 21:00 and 03:00 (wraps midnight). */
export function isMeteorHour(hours) {
  const h = Number.isFinite(hours) ? ((hours % 24) + 24) % 24 : 0;
  return h >= METEOR_CONFIG.hourStart || h < METEOR_CONFIG.hourEnd;
}

function hash01(n) {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

export function createMeteorStateBuffer() {
  return { active: false, progress: 0, fade: 0, slot: -1, head: [0, 0, 0], tail: [0, 0, 0] };
}

/**
 * Deterministic meteor slot i -> { start, chance, azimuth, elevation, drift }.
 * Slot stride 26 s with a 0..12 s offset: gaps land in the plan's 14-38 s band.
 */
export function getMeteorSlot(index, out = {}) {
  const k = ((index % 4096) + 4096) % 4096;
  out.start = hash01(k * 1.37 + 0.11) * METEOR_CONFIG.window;
  out.roll = hash01(k * 7.13 + 3.7);
  out.azimuth = hash01(k * 2.71 + 9.2) * Math.PI * 2;
  out.elevation = lerp(0.5, 0.95, hash01(k * 5.19 + 17.4));
  out.drift = lerp(-0.5, 0.3, hash01(k * 3.31 + 23.8));
  return out;
}

const METEOR_SLOT_SCRATCH = {};
// Reused direction scratch so the active-meteor path never allocates.
const METEOR_START_DIR = [0, 0, 0];
const METEOR_TRAVEL = [0, 0, 0];

/**
 * Active meteor at `elapsedTime`: head/tail unit directions + fade, night-gated.
 * Allocation-free; writes into `out`.
 */
export function getMeteorState(elapsedTime, hours, nightFactor, out = createMeteorStateBuffer()) {
  const nightOn = nightFactor >= METEOR_CONFIG.nightMin && isMeteorHour(hours);
  const slotIndex = Math.floor(elapsedTime / METEOR_CONFIG.slotLength);
  const local = elapsedTime - slotIndex * METEOR_CONFIG.slotLength;

  getMeteorSlot(slotIndex, METEOR_SLOT_SCRATCH);
  const start = METEOR_SLOT_SCRATCH.start;
  const progress = (local - start) / METEOR_CONFIG.duration;
  const active =
    nightOn &&
    METEOR_SLOT_SCRATCH.roll < METEOR_CONFIG.chance &&
    progress >= 0 &&
    progress <= 1;

  if (!active) {
    out.active = false;
    out.fade = 0;
    out.slot = slotIndex;
    return out;
  }

  const az = METEOR_SLOT_SCRATCH.azimuth;
  const el = METEOR_SLOT_SCRATCH.elevation;
  const ce = Math.cos(el);
  const startDir = METEOR_START_DIR;
  startDir[0] = Math.cos(az) * ce;
  startDir[1] = Math.sin(el);
  startDir[2] = Math.sin(az) * ce;
  // Tangent travel: azimuth drift plus a downward slant.
  const travel = METEOR_TRAVEL;
  travel[0] = -Math.sin(az) + Math.cos(az) * METEOR_SLOT_SCRATCH.drift;
  travel[1] = -0.35;
  travel[2] = Math.cos(az) + Math.sin(az) * METEOR_SLOT_SCRATCH.drift;
  const tl = Math.hypot(travel[0], travel[1], travel[2]) || 1;
  travel[0] /= tl;
  travel[1] /= tl;
  travel[2] /= tl;
  // Re-orthogonalize against the start direction so the arc stays on the sky sphere.
  const dot = travel[0] * startDir[0] + travel[1] * startDir[1] + travel[2] * startDir[2];
  for (let k = 0; k < 3; k += 1) travel[k] -= startDir[k] * dot;
  const t2 = Math.hypot(travel[0], travel[1], travel[2]) || 1;
  for (let k = 0; k < 3; k += 1) travel[k] /= t2;

  const headAngle = progress * METEOR_CONFIG.trailAngle;
  const tailAngle = Math.max(0, progress - 0.62) * METEOR_CONFIG.trailAngle;
  const headRot = Math.cos(headAngle);
  const headSin = Math.sin(headAngle);
  const tailRot = Math.cos(tailAngle);
  const tailSin = Math.sin(tailAngle);
  for (let k = 0; k < 3; k += 1) {
    out.head[k] = startDir[k] * headRot + travel[k] * headSin;
    out.tail[k] = startDir[k] * tailRot + travel[k] * tailSin;
  }
  out.active = true;
  out.slot = slotIndex;
  out.progress = progress;
  out.fade = Math.sin(Math.PI * progress);
  return out;
}

// ============================================================================
// 5. TIDE-POOL ECOLOGY (anemones, snails)
// ============================================================================

function poolPoint(pool, fx, fz) {
  const x = pool.x + fx * pool.rx;
  const z = pool.z + fz * pool.rz;
  return { x, z };
}

function buildAnemonePlacements() {
  const rng = createRng(30771);
  const spots = [];
  for (let i = 0; i < 8; i += 1) {
    const pool = TIDE_POOLS[i % TIDE_POOLS.length];
    const a = (i / 8) * Math.PI * 2 + rng() * 0.6;
    // Intertidal rim ring: anemones cling to the wet rocks around the pool edge,
    // where they read clearly above the glassy water film.
    const r = lerp(0.98, 1.1, rng());
    const p = poolPoint(pool, Math.cos(a) * r, Math.sin(a) * r);
    spots.push(
      Object.freeze({
        pool: i % TIDE_POOLS.length,
        x: Math.round(p.x * 1000) / 1000,
        z: Math.round(p.z * 1000) / 1000,
        bedY: Math.round(Math.max(getIslandHeight(p.x, p.z), pool.waterY - 0.03) * 1000) / 1000,
        phase: Math.round(rng() * Math.PI * 2 * 1000) / 1000,
        scale: Math.round(lerp(1.5, 2.0, rng()) * 1000) / 1000,
      }),
    );
  }
  return Object.freeze(spots);
}

export const ANEMONE_PLACEMENTS = buildAnemonePlacements();

function buildSnailPlacements() {
  const rng = createRng(51733);
  const spots = [];
  for (let i = 0; i < 20; i += 1) {
    const pool = TIDE_POOLS[i % TIDE_POOLS.length];
    const a = rng() * Math.PI * 2;
    const rim = i % 3 === 0;
    const r = rim ? lerp(0.92, 1.12, rng()) : lerp(0.1, 0.7, rng());
    const x = pool.x + Math.cos(a) * pool.rx * r;
    const z = pool.z + Math.sin(a) * pool.rz * r;
    const groundY = getIslandHeight(x, z);
    const y = rim ? Math.max(groundY, pool.waterY - 0.05) + 0.03 : pool.waterY - pool.bedDepth + 0.05;
    spots.push(
      Object.freeze({
        x: Math.round(x * 1000) / 1000,
        y: Math.round(y * 1000) / 1000,
        z: Math.round(z * 1000) / 1000,
        yaw: Math.round(rng() * Math.PI * 2 * 1000) / 1000,
        scale: Math.round(lerp(0.75, 1.2, rng()) * 1000) / 1000,
      }),
    );
  }
  return Object.freeze(spots);
}

export const SNAIL_PLACEMENTS = buildSnailPlacements();

// ============================================================================
// 6. NEAR-SHORE FISH SCHOOLS
// ============================================================================

/**
 * Two shallow shelves where fish silhouettes read through the water. The plan
 * points (17.5,27.5) and (-18.5,31.5) are dry sand (+1.51) and deep water (-7.7)
 * in this terrain build, so the schools sit on the nearest shallow shelf of each
 * shoreline instead: the east spit shelf and the west tide-pool shelf.
 */
export const FISH_SCHOOLS = Object.freeze([
  Object.freeze({ id: 'spit-shelf', x: 22.4, z: 32.6, rx: 2.6, rz: 2.0 }),
  Object.freeze({ id: 'west-shelf', x: -17.5, z: 20.5, rx: 1.0, rz: 0.8 }),
]);

function buildFishOrbits(count) {
  const rng = createRng(90417);
  const orbits = [];
  for (let i = 0; i < count; i += 1) {
    orbits.push(
      Object.freeze({
        school: i % FISH_SCHOOLS.length,
        ax: lerp(0.6, 1.0, rng()),
        az: lerp(0.6, 1.0, rng()),
        ay: lerp(0.4, 1.0, rng()),
        sx: lerp(0.55, 1.05, rng()),
        sz: lerp(0.5, 0.95, rng()),
        sy: lerp(0.7, 1.4, rng()),
        phase: rng() * Math.PI * 2,
        phaseY: rng() * Math.PI * 2,
        scale: lerp(0.75, 1.15, rng()),
      }),
    );
  }
  return Object.freeze(orbits);
}

/** Pre-seeded Lissajous orbits for the whole High-tier school (Low uses the first 20). */
export const FISH_ORBITS = buildFishOrbits(LIFE2_COUNTS.high.fish);

/** Shallowest seabed of each school; fish hover 0.2-0.45 m above it, under the surface. */
export function getFishSchoolBedY(school = FISH_SCHOOLS[0]) {
  let min = Infinity;
  for (let k = 0; k < 8; k += 1) {
    const a = (k / 8) * Math.PI * 2;
    min = Math.min(min, getIslandHeight(school.x + Math.cos(a) * school.rx * 0.6, school.z + Math.sin(a) * school.rz * 0.6));
  }
  return min;
}

// ============================================================================
// 7. DOLPHIN LEAP (implemented, default OFF per plan P1-11)
// ============================================================================

export const DOLPHIN_CONFIG = Object.freeze({
  enabled: false,
  podSize: 3,
  leapDuration: 1.3,
  leapHeight: 1.9,
  cycle: 11.0,
  arcs: Object.freeze([
    Object.freeze({ from: Object.freeze([-24, 0, 44]), to: Object.freeze([-4, 0, 46]) }),
    Object.freeze({ from: Object.freeze([16, 0, 42]), to: Object.freeze([38, 0, 28]) }),
  ]),
});

export function isDolphinEnabled() {
  return DOLPHIN_CONFIG.enabled === true;
}

/**
 * Parabolic leap of one dolphin: out.position[3], out.pitch (rad, nose up on ascent),
 * out.visible. `t` in seconds; leaps repeat on the pod cycle with per-slot offsets.
 */
export function getDolphinLeapState(elapsedTime, slot, out = { position: [0, 0, 0], pitch: 0, visible: false }) {
  const cfg = DOLPHIN_CONFIG;
  const arc = cfg.arcs[slot % cfg.arcs.length];
  const offset = (slot / cfg.podSize) * 1.7;
  const cycleTime = ((elapsedTime + offset) % cfg.cycle + cfg.cycle) % cfg.cycle;
  const t = cycleTime / cfg.leapDuration;
  if (t < 0 || t > 1) {
    out.visible = false;
    out.pitch = 0;
    out.position[1] = 0;
    return out;
  }
  out.visible = true;
  out.position[0] = lerp(arc.from[0], arc.to[0], t);
  out.position[2] = lerp(arc.from[2], arc.to[2], t);
  out.position[1] = 4 * cfg.leapHeight * t * (1 - t);
  out.pitch = Math.atan2(4 * cfg.leapHeight * (1 - 2 * t), Math.hypot(arc.to[0] - arc.from[0], arc.to[2] - arc.from[2]));
  return out;
}
