/**
 * M2-3: cloud-sheet drift driven by the unified world wind field (wind.js).
 *
 * Pure, deterministic, allocation-free helpers shared by the sky dome and the
 * ocean reflection so both layers drift with the *same* wind. Offsets are uv
 * units on the tiling cloud noise texture; they wrap into a bounded window to
 * keep float precision stable after hours of runtime.
 */
export const CLOUD_CONFIG = Object.freeze({
  /** Cloud coverage in the plan band 0.35–0.55 (plan P0-06 ②). */
  coverage: 0.44,
  /** Cumulus drift speed in uv-tiles/s at full day wind strength. */
  driftSpeed: 0.02,
  /** High cirrus drifts faster than the cumulus sheet. */
  cirrusSpeed: 0.031,
  /** Fraction of the drift speed modulated by the wind gust envelope. */
  gustGain: 0.45,
  /** Wrap window for the uv offsets (float precision after hours of runtime). */
  offsetWrap: 64,
});

/** Creates a reusable offset state buffer {x, y} (uv units). */
export function createCloudOffsetState() {
  return { x: 0, y: 0 };
}

const wrapOffset = (v, wrap) => ((v % wrap) + wrap) % wrap;

/**
 * Advances a cloud offset along the wind for `dt` seconds. Writes into `out`
 * (defaults to `offset`, in-place) and returns it. Deterministic: identical
 * inputs always produce identical outputs.
 */
export function advanceCloudOffset(offset, wind, dt, out = offset, speedScale = 1) {
  const speed = CLOUD_CONFIG.driftSpeed * speedScale
    * wind.strength
    * (1 - CLOUD_CONFIG.gustGain + CLOUD_CONFIG.gustGain * wind.gust);
  const step = speed * dt;
  out.x = wrapOffset(offset.x + wind.dirX * step, CLOUD_CONFIG.offsetWrap);
  out.y = wrapOffset(offset.y + wind.dirZ * step, CLOUD_CONFIG.offsetWrap);
  return out;
}
