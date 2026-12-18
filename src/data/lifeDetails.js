/**
 * F4 living-detail layout for TideIsle: fishing-village work yard, sand-spit camp,
 * creek stepping stones, the low sand-spit boardwalk and the waterfall listening perch.
 *
 * Every entry is plain data (or a pure derivation over islandMath terrain queries) so the
 * scene builder and the geometry unit tests share one source of truth: the builder places
 * the meshes exactly where the tests sweep them for step height, tread, landing and
 * building-clearance compliance.
 */
import { getCreekProximity, getIslandHeight } from './islandMath.js';

export const LIFE_METRICS = Object.freeze({
  boardwalkWidth: 1.1,
  boardwalkPlankThickness: 0.08,
  boardwalkRopeHeight: 0.52,
  boardwalkPileEmbed: 0.55,
  boardwalkMaxRampDeg: 24.0,
  fishCount: 18,
  fishRackLength: 1.9,
  fishRackPostHeight: 1.72,
  netTableWidth: 1.35,
  netTableDepth: 0.72,
  netTableTop: 0.76,
  tentPeakHeight: 1.78,
  tentLength: 2.3,
  tentWidth: 1.7,
  tentSkiffClearance: 3.0,
  lowStructureHeight: 2.4,
  steppingStoneGapMax: 0.46,
  benchSeatHeight: 0.45,
});

/**
 * Fishing-village work yard on the flat beach south of the main path (terrain 2.1-2.3).
 * The plan's netRack-relative spots (-7.8,18.4) / (-8.2,17.6) lie in the creek lagoon below
 * sea level, so the yard is shifted onto the nearest dry, flat clear-zone sand south of the
 * path and keeps the netRack/jetty as its visual anchor.
 */
export const VILLAGE_WORK_YARD = Object.freeze({
  fishRack: Object.freeze({ x: 4.85, z: 23.55, yaw: -0.55 }),
  netTable: Object.freeze({ x: 4.25, z: 22.75, yaw: 0.42 }),
  bench: Object.freeze({ x: 4.7, z: 24.2, yaw: 1.12 }),
  crate: Object.freeze({ x: 3.95, z: 24.35 }),
  basket: Object.freeze({ x: 5.5, z: 24.25 }),
  ropeCoil: Object.freeze({ x: 5.35, z: 23.55 }),
  stonePile: Object.freeze({ x: 3.55, z: 23.6 }),
  lanePatch: Object.freeze({ x: 4.5, z: 23.6, width: 3.4, depth: 2.3, yaw: -0.24 }),
});

/**
 * Sand-spit camp: canvas ridge tent, two facing deck chairs and a buoy string.
 * The plan's tent spot (19.6,22.6) is 1.8 m from the beached skiff (the plan itself demands
 * >= 3 units), so the tent is nudged to (18.4,21.2) where it keeps 3.47 m clearance and
 * still frames with the chairs at their planned coordinates. No swing (F decision).
 */
export const SPIT_CAMP = Object.freeze({
  tent: Object.freeze({ x: 18.4, z: 21.2, yaw: 0.62 }),
  chairA: Object.freeze({ x: 17.2, z: 23.4, yaw: Math.PI / 4 }),
  chairB: Object.freeze({ x: 18.0, z: 24.2, yaw: Math.PI / 4 + 0.15 }),
  buoyString: Object.freeze({
    from: Object.freeze({ x: 16.25, z: 24.75 }),
    to: Object.freeze({ x: 19.25, z: 25.15 }),
    floats: 7,
  }),
});

/**
 * Low sand-spit boardwalk between the village beach and the spit camp. The deck is a
 * smoothed terrain profile (never below ground + 0.20) riding the dune on short piles;
 * the two stone end flights are ordinary registered stair flights so the shared stair
 * module validates riser, tread, landing and clearance.
 */
const BOARDWALK_ROUTE = Object.freeze([
  Object.freeze({ x: 8.0, z: 22.5 }),
  Object.freeze({ x: 8.8, z: 23.0 }),
  Object.freeze({ x: 9.8, z: 23.3 }),
  Object.freeze({ x: 10.8, z: 23.5 }),
  Object.freeze({ x: 11.8, z: 23.5 }),
  Object.freeze({ x: 12.6, z: 23.25 }),
  Object.freeze({ x: 13.4, z: 22.6 }),
]);

function buildBoardwalkDeck() {
  const raw = BOARDWALK_ROUTE.map((p) => getIslandHeight(p.x, p.z) + 0.30);
  // Two smoothing passes (endpoints pinned), then clamp so planks always clear the sand.
  let smooth = raw.slice();
  for (let pass = 0; pass < 2; pass += 1) {
    const next = smooth.slice();
    for (let i = 1; i < smooth.length - 1; i += 1) {
      next[i] = smooth[i - 1] * 0.25 + smooth[i] * 0.5 + smooth[i + 1] * 0.25;
    }
    smooth = next;
  }
  return BOARDWALK_ROUTE.map((p, i) =>
    Math.round(Math.max(smooth[i], getIslandHeight(p.x, p.z) + 0.2) * 1000) / 1000,
  );
}

const BOARDWALK_DECK_Y = Object.freeze(buildBoardwalkDeck());

export const SPIT_BOARDWALK = Object.freeze({
  route: BOARDWALK_ROUTE,
  deckY: BOARDWALK_DECK_Y,
  width: LIFE_METRICS.boardwalkWidth,
});

/**
 * Derives both end flights of the boardwalk by continuing the walkway direction at each
 * end: foot point at ground level (the beach is the landing apron) climbing to the deck
 * edge. Tests feed these through planStairFlight to prove every entry satisfies the stair
 * module, and the flight is aligned with the deck so its top tread never crosses it.
 */
export function computeBoardwalkFlights() {
  const one = (deckIndex, footDirection) => {
    const deck = {
      x: SPIT_BOARDWALK.route[deckIndex].x,
      z: SPIT_BOARDWALK.route[deckIndex].z,
      y: SPIT_BOARDWALK.deckY[deckIndex],
    };
    const foot = {
      x: deck.x + footDirection.x * 1.3,
      z: deck.z + footDirection.z * 1.3,
    };
    const footGround = getIslandHeight(foot.x, foot.z);
    const startY = Math.round((footGround + 0.03) * 1000) / 1000;
    return Object.freeze({
      foot: Object.freeze({ x: foot.x, z: foot.z, groundY: Math.round(footGround * 1000) / 1000 }),
      startX: foot.x,
      startZ: foot.z,
      startY,
      endX: deck.x,
      endZ: deck.z,
      endY: deck.y,
      run: Math.hypot(deck.x - foot.x, deck.z - foot.z),
    });
  };
  const n = SPIT_BOARDWALK.route.length;
  const startDir = {
    x: SPIT_BOARDWALK.route[0].x - SPIT_BOARDWALK.route[1].x,
    z: SPIT_BOARDWALK.route[0].z - SPIT_BOARDWALK.route[1].z,
  };
  const endDir = {
    x: SPIT_BOARDWALK.route[n - 1].x - SPIT_BOARDWALK.route[n - 2].x,
    z: SPIT_BOARDWALK.route[n - 1].z - SPIT_BOARDWALK.route[n - 2].z,
  };
  for (const d of [startDir, endDir]) {
    const len = Math.hypot(d.x, d.z);
    d.x /= len;
    d.z /= len;
  }
  return Object.freeze({
    start: one(0, startDir),
    end: one(n - 1, endDir),
  });
}

/**
 * Seven flat stepping stones across the creek just upstream of the low bridge. The plan
 * line (-9.3,21.3)->(-6.1,20.05) runs under the relocated bridge deck and over the deep
 * creek mouth, so the crossing is placed at z ~17.8 where both banks are dry, the bed is
 * shallow and the stones form a real shortcut between the jetty beach and the village slope.
 */
const STEPPING_LINE = Object.freeze([
  Object.freeze({ x: -8.85, z: 17.9 }),
  Object.freeze({ x: -4.95, z: 17.72 }),
]);

function buildSteppingStones() {
  const stones = [];
  const n = 7;
  for (let i = 0; i < n; i += 1) {
    const t = i / (n - 1);
    const x = STEPPING_LINE[0].x + (STEPPING_LINE[1].x - STEPPING_LINE[0].x) * t;
    const z =
      STEPPING_LINE[0].z +
      (STEPPING_LINE[1].z - STEPPING_LINE[0].z) * t +
      Math.sin(t * Math.PI) * 0.12 +
      (i % 2 === 0 ? 0.08 : -0.08);
    const bedY = getIslandHeight(x, z);
    const creek = getCreekProximity(x, z);
    const radius = 0.26 + (i % 4) * 0.025;
    stones.push(
      Object.freeze({
        x: Math.round(x * 1000) / 1000,
        z: Math.round(z * 1000) / 1000,
        radius: Math.round(radius * 1000) / 1000,
        bedY: Math.round(bedY * 1000) / 1000,
        waterY: Math.round(creek.waterY * 1000) / 1000,
        topY: Math.round(Math.max(creek.waterY + 0.2, bedY + 0.16) * 1000) / 1000,
        embed: 0.15,
      }),
    );
  }
  return Object.freeze(stones);
}

export const CREEK_STEPPING_STONES = buildSteppingStones();

/**
 * Waterfall listening perch on the east rock wall of the plunge pool. The plan point
 * (0.6,5.2) is at the waterline (terrain 2.97 vs pool water ~3.1); the perch sits just
 * east of it: three masonry steps up the wall to a small ledge with a log bench, rope
 * handrail and a low stone lantern, every footing sampled from getIslandHeight.
 */
export const WATERFALL_LISTEN_PERCH = Object.freeze({
  stepFlight: Object.freeze({
    name: 'waterfall-listen-3',
    startX: 0.0,
    startZ: 4.9,
    startY: 3.33,
    endX: 0.84,
    endZ: 4.9,
    endY: 3.75,
    width: 0.8,
  }),
  ledge: Object.freeze({ x: 0.99, z: 4.9, width: 0.3, depth: 1.0, topY: 3.75 }),
  bench: Object.freeze({ x: 1.02, z: 4.9, yaw: Math.PI / 2, length: 0.9, seatY: 4.2 }),
  rail: Object.freeze({
    from: Object.freeze({ x: 0.14, z: 5.3, topY: 4.42 }),
    to: Object.freeze({ x: 0.7, z: 5.3, topY: 4.7 }),
  }),
  lantern: Object.freeze({ x: 1.25, z: 4.25, baseY: getIslandHeight(1.25, 4.25), height: 0.58 }),
});

/** Boardwalk deck slope per segment (deg); the maximum is asserted by tests. */
export function boardwalkSegmentSlopes() {
  const out = [];
  for (let i = 0; i < SPIT_BOARDWALK.route.length - 1; i += 1) {
    const a = SPIT_BOARDWALK.route[i];
    const b = SPIT_BOARDWALK.route[i + 1];
    const run = Math.hypot(b.x - a.x, b.z - a.z);
    const rise = SPIT_BOARDWALK.deckY[i + 1] - SPIT_BOARDWALK.deckY[i];
    out.push((Math.atan2(Math.abs(rise), run) * 180) / Math.PI);
  }
  return out;
}
