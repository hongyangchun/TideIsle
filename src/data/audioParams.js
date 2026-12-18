/**
 * Pure procedural audio synthesis and scheduling parameters for TideIsle.
 * Separates Web Audio DSP calculations from browser APIs so they can be unit tested.
 *
 * M2-5 3-layer soundscape (procedural Web Audio only, zero audio files):
 *  1) Ocean layer   — deep surf + shoreline wash, modulated by tide level & wind
 *  2) Wind layer    — sea breeze + leaf/foliage rustle, driven by the shared wind.js field
 *  3) Life layer    — daytime seagulls / forest songbirds, night crickets, plus
 *                     waterfall/creek water fading in by camera distance.
 */

import { clamp, lerp } from './islandMath.js';
import { TIDE_CONFIG } from './tide.js';

export const SOUNDSCAPE_LAYERS = Object.freeze({
  ocean: Object.freeze({
    id: 'ocean',
    zh: '海浪层',
    en: 'Ocean surf',
    description: '深水涌浪与拍岸白沫，随潮位高低与风力调制',
  }),
  wind: Object.freeze({
    id: 'wind',
    zh: '风与植被层',
    en: 'Wind & foliage',
    description: '海风与叶片沙沙声，与统一风场 wind.js 联动',
  }),
  life: Object.freeze({
    id: 'life',
    zh: '生命层',
    en: 'Life & water',
    description: '白天海鸥/林鸟、夜晚虫鸣，瀑布与溪流水声按镜头距离淡入',
  }),
});

export const SOUNDSCAPE_CONFIG = Object.freeze({
  /** Overall master gain multiplier (before user volume). */
  masterGainMultiplier: 0.72,
  /** Ordered layer list — the three required layers. */
  layerOrder: Object.freeze(['ocean', 'wind', 'life']),

  ocean: Object.freeze({
    deepSurfGainDay: 0.54,
    deepSurfGainNight: 0.42,
    deepSurfCutoffDay: 290,
    deepSurfCutoffNight: 210,
    deepLfoRateHz: 0.11,
    deepLfoDepthHz: 115,
    shoreWashGainDay: 0.28,
    shoreWashGainNight: 0.18,
    shoreWashCutoffDay: 1150,
    shoreWashCutoffNight: 720,
    shoreLfoRateHz: 0.17,
    shoreLfoDepthHz: 380,
    /** Surf grows slightly with high tide and onshore wind. */
    tideModulation: 0.16,
    windModulation: 0.14,
  }),

  wind: Object.freeze({
    breezeGainDay: 0.11,
    breezeGainNight: 0.06,
    breezeCutoffDay: 680,
    breezeCutoffNight: 420,
    leafGainDay: 0.075,
    leafGainNight: 0.015,
    leafCutoffBaseHz: 2300,
    leafCutoffSwingHz: 1800,
    /** Minimum wind-floor so the layer never disappears completely. */
    idleFloor: 0.35,
  }),

  life: Object.freeze({
    gullGainDay: 1.0,
    gullGainNight: 0.35,
    birdGainDay: 0.55,
    birdGainNight: 0.0,
    cricketGainNight: 0.115,
    cricketGainDay: 0.0,
    /** Distance fade reference for waterfall/creek water: gain = (ref / (d + ref))^2. */
    waterRefDistance: 14,
    waterMaxGain: 0.5,
    waterBaseCutoffHz: 1350,
    waterCutoffRangeHz: 900,
    /** dayFactor below this threshold is treated as night for life scheduling. */
    nightThreshold: 0.35,
  }),
});

function createOceanLayerBuffer() {
  return {
    deepSurfGain: 0.48,
    deepSurfCutoffHz: 250,
    deepLfoRateHz: SOUNDSCAPE_CONFIG.ocean.deepLfoRateHz,
    deepLfoDepthHz: SOUNDSCAPE_CONFIG.ocean.deepLfoDepthHz,
    shoreWashGain: 0.23,
    shoreWashCutoffHz: 950,
    shoreLfoRateHz: SOUNDSCAPE_CONFIG.ocean.shoreLfoRateHz,
    shoreLfoDepthHz: SOUNDSCAPE_CONFIG.ocean.shoreLfoDepthHz,
    tideFactor: 0.5,
    windFactor: 0.5,
    surge: 1,
  };
}

export function createSoundscapeMixBuffer() {
  return {
    masterGain: 0,
    ocean: createOceanLayerBuffer(),
    wind: {
      breezeGain: 0.08,
      breezeCutoffHz: 550,
      leafGain: 0.04,
      leafCutoffHz: 2600,
      windPower: 0.5,
    },
    life: {
      gullGain: 1,
      birdGain: 0.5,
      cricketGain: 0,
      waterGain: 0,
      waterPan: 0,
      waterCutoffHz: 1350,
      waterfallDistance: 0,
      isNight: false,
    },
  };
}

/**
 * Proximity gain mapping for near-field water sources (waterfall/creek):
 * `(ref / (distance + ref))^2` — 1 at the source, monotonically fading with distance.
 */
export function computeProximityGain(distance, refDistance = SOUNDSCAPE_CONFIG.life.waterRefDistance) {
  const d = Number.isFinite(distance) ? Math.max(0, distance) : 0;
  const ref = Number.isFinite(refDistance) && refDistance > 0 ? refDistance : SOUNDSCAPE_CONFIG.life.waterRefDistance;
  const ratio = ref / (d + ref);
  return ratio * ratio;
}

/**
 * Stereo pan in [-1, 1] from the source offset in world XZ projected on the camera right vector.
 */
export function computeProximityPan(offsetX, offsetZ, rightX, rightZ, distance) {
  const dist = Number.isFinite(distance) && distance > 0.001 ? distance : 0.001;
  const pan = ((Number.isFinite(offsetX) ? offsetX : 0) * (Number.isFinite(rightX) ? rightX : 1) +
    (Number.isFinite(offsetZ) ? offsetZ : 0) * (Number.isFinite(rightZ) ? rightZ : 0)) / dist;
  return clamp(pan, -1, 1);
}

/**
 * Fills a caller-owned mix buffer with 3-layer soundscape gains/cutoffs.
 * Allocation-free in steady state (used by the audio engine's update loop).
 */
export function fillSoundscapeMix(input = {}, out = createSoundscapeMixBuffer()) {
  const day = clamp(Number.isFinite(input.dayFactor) ? input.dayFactor : 0.5, 0, 1);
  const volume = clamp(Number.isFinite(input.masterVolume) ? input.masterVolume : 0.72, 0, 1);
  const muted = Boolean(input.muted);
  const vol = muted ? 0 : volume;

  const tideRange = Math.max(TIDE_CONFIG.highLevel - TIDE_CONFIG.lowLevel, 1e-6);
  const tideLevel = Number.isFinite(input.tideLevel) ? input.tideLevel : 0;
  const tideFactor = clamp(0.5 + tideLevel / tideRange, 0, 1);
  const windStrength = Number.isFinite(input.windStrength) ? Math.max(0, input.windStrength) : 1;
  const windGust = clamp(Number.isFinite(input.windGust) ? input.windGust : 0.4, 0, 1);
  const windPower = clamp(windStrength * (SOUNDSCAPE_CONFIG.wind.idleFloor + (1 - SOUNDSCAPE_CONFIG.wind.idleFloor) * windGust), 0, 1.3);

  const oCfg = SOUNDSCAPE_CONFIG.ocean;
  const wCfg = SOUNDSCAPE_CONFIG.wind;
  const lCfg = SOUNDSCAPE_CONFIG.life;

  out.masterGain = vol * SOUNDSCAPE_CONFIG.masterGainMultiplier;

  // ---- Layer 1: Ocean waves (tide + wind modulated) ----
  const ocean = out.ocean;
  const surge = 1 + oCfg.tideModulation * (tideFactor - 0.5) + oCfg.windModulation * (windPower - 0.5);
  ocean.tideFactor = tideFactor;
  ocean.windFactor = windPower;
  ocean.surge = surge;
  ocean.deepSurfGain = lerp(oCfg.deepSurfGainNight, oCfg.deepSurfGainDay, day) * Math.max(0.72, surge);
  ocean.deepSurfCutoffHz = lerp(oCfg.deepSurfCutoffNight, oCfg.deepSurfCutoffDay, day) * (0.94 + 0.12 * tideFactor);
  ocean.deepLfoRateHz = oCfg.deepLfoRateHz;
  ocean.deepLfoDepthHz = oCfg.deepLfoDepthHz;
  ocean.shoreWashGain = lerp(oCfg.shoreWashGainNight, oCfg.shoreWashGainDay, day) * Math.max(0.7, surge);
  ocean.shoreWashCutoffHz = lerp(oCfg.shoreWashCutoffNight, oCfg.shoreWashCutoffDay, day) * (0.92 + 0.16 * tideFactor);
  ocean.shoreLfoRateHz = oCfg.shoreLfoRateHz;
  ocean.shoreLfoDepthHz = oCfg.shoreLfoDepthHz;

  // ---- Layer 2: Wind & foliage (shared wind.js field) ----
  const wind = out.wind;
  wind.windPower = windPower;
  const breezeBase = lerp(wCfg.breezeGainNight, wCfg.breezeGainDay, day);
  wind.breezeGain = breezeBase * (wCfg.idleFloor + 0.65 * windPower);
  wind.breezeCutoffHz = lerp(wCfg.breezeCutoffNight, wCfg.breezeCutoffDay, day) * (0.8 + 0.35 * windPower);
  wind.leafGain = lerp(wCfg.leafGainNight, wCfg.leafGainDay, day) * Math.pow(windPower, 1.35);
  wind.leafCutoffHz = wCfg.leafCutoffBaseHz + wCfg.leafCutoffSwingHz * clamp(windPower, 0, 1.35) + 420 * (windGust - 0.5);

  // ---- Layer 3: Life & near-field water ----
  const life = out.life;
  const isNight = day < lCfg.nightThreshold;
  const distance = Number.isFinite(input.waterfallDistance) ? Math.max(0, input.waterfallDistance) : 60;
  const proximity = computeProximityGain(distance, lCfg.waterRefDistance);
  life.isNight = isNight;
  life.gullGain = isNight
    ? lCfg.gullGainNight
    : lerp(lCfg.gullGainNight, lCfg.gullGainDay, clamp((day - lCfg.nightThreshold) / (1 - lCfg.nightThreshold), 0, 1));
  life.birdGain = lerp(lCfg.birdGainNight, lCfg.birdGainDay, day);
  life.cricketGain = lerp(lCfg.cricketGainNight, lCfg.cricketGainDay, day);
  life.waterGain = lCfg.waterMaxGain * proximity;
  life.waterPan = clamp(Number.isFinite(input.waterfallPan) ? input.waterfallPan : 0, -1, 1);
  life.waterCutoffHz = lCfg.waterBaseCutoffHz + lCfg.waterCutoffRangeHz * clamp(proximity * 1.6, 0, 1);
  life.waterfallDistance = distance;

  return out;
}

export function getSoundscapeMix(input = {}) {
  return fillSoundscapeMix(input, createSoundscapeMixBuffer());
}

/**
 * Computes ocean surf & sea breeze synthesis parameters from time-of-day and user volume.
 * Extended with optional scene state (tide/wind) for the M2-5 soundscape.
 */
export function getOceanSoundParams(dayFactor = 0.5, masterVolume = 0.7, muted = false, scene = {}) {
  const mix = getSoundscapeMix({
    ...scene,
    dayFactor,
    masterVolume,
    muted,
  });
  return {
    masterGain: mix.masterGain,
    deepSurfGain: mix.ocean.deepSurfGain,
    deepSurfCutoffHz: mix.ocean.deepSurfCutoffHz,
    deepLfoRateHz: mix.ocean.deepLfoRateHz,
    deepLfoDepthHz: mix.ocean.deepLfoDepthHz,
    shoreWashGain: mix.ocean.shoreWashGain,
    shoreWashCutoffHz: mix.ocean.shoreWashCutoffHz,
    shoreLfoRateHz: mix.ocean.shoreLfoRateHz,
    shoreLfoDepthHz: mix.ocean.shoreLfoDepthHz,
    breezeGain: mix.wind.breezeGain,
    breezeCutoffHz: mix.wind.breezeCutoffHz,
    leafGain: mix.wind.leafGain,
    leafCutoffHz: mix.wind.leafCutoffHz,
    waterGain: mix.life.waterGain,
    cricketGain: mix.life.cricketGain,
  };
}

/**
 * Computes the next seagull call interval in milliseconds.
 * Seagulls are lively during daytime / golden hour (3.5s–9.5s) and sparse at night (18s–38s).
 */
export function getSeagullCallIntervalMs(dayFactor, rand = Math.random) {
  const d = clamp(dayFactor, 0, 1);
  const r = clamp(typeof rand === 'function' ? rand() : 0.5, 0, 1);

  const minMs = lerp(18000, 3600, d);
  const maxMs = lerp(38000, 9600, d);
  return Math.round(lerp(minMs, maxMs, r));
}

/**
 * Generates an expressive procedural seagull call contour (multi-syllable FM/glide cry).
 */
export function generateSeagullCallSpec(dayFactor = 0.7, rand = Math.random) {
  const r = () => clamp(typeof rand === 'function' ? rand() : 0.5, 0, 1);
  const d = clamp(dayFactor, 0, 1);

  const syllables = r() > 0.42 ? 2 : 1;
  const baseFreq = lerp(1180, 1680, r());
  const pan = lerp(-0.82, 0.82, r());
  const distanceGain = lerp(0.045, 0.115, r()) * lerp(0.55, 1.0, d);

  const notes = [];
  let offset = 0;
  for (let i = 0; i < syllables; i += 1) {
    const duration = lerp(0.32, 0.56, r());
    const startFreq = baseFreq * lerp(0.92, 1.06, r());
    const peakFreq = startFreq * lerp(1.22, 1.38, r());
    const endFreq = startFreq * lerp(0.66, 0.78, r());
    notes.push({
      offsetSec: Number(offset.toFixed(3)),
      durationSec: Number(duration.toFixed(3)),
      startFreqHz: Math.round(startFreq),
      peakFreqHz: Math.round(peakFreq),
      endFreqHz: Math.round(endFreq),
      vibratoHz: Number(lerp(18, 28, r()).toFixed(1)),
      vibratoDepthHz: Math.round(lerp(22, 48, r())),
    });
    offset += duration + lerp(0.09, 0.18, r());
  }

  return {
    pan: Number(pan.toFixed(3)),
    gain: Number(distanceGain.toFixed(4)),
    notes,
  };
}

/**
 * Generates a daytime forest songbird chirp contour (short frequency-swept syllables).
 */
export function generateSongbirdCallSpec(dayFactor = 0.8, rand = Math.random) {
  const r = () => clamp(typeof rand === 'function' ? rand() : 0.5, 0, 1);
  const d = clamp(dayFactor, 0, 1);
  const syllables = 2 + Math.floor(r() * 3); // 2–4 chirps
  const baseFreq = lerp(2300, 3900, r());
  const pan = lerp(-0.7, 0.7, r());
  const gain = lerp(0.018, 0.05, r()) * d;

  const notes = [];
  let offset = 0;
  for (let i = 0; i < syllables; i += 1) {
    const duration = lerp(0.055, 0.14, r());
    const startFreq = baseFreq * lerp(0.85, 1.15, r());
    const peakFreq = startFreq * lerp(1.12, 1.45, r());
    const endFreq = startFreq * lerp(0.82, 1.05, r());
    notes.push({
      offsetSec: Number(offset.toFixed(3)),
      durationSec: Number(duration.toFixed(3)),
      startFreqHz: Math.round(startFreq),
      peakFreqHz: Math.round(peakFreq),
      endFreqHz: Math.round(endFreq),
    });
    offset += duration + lerp(0.04, 0.11, r());
  }

  return {
    pan: Number(pan.toFixed(3)),
    gain: Number(gain.toFixed(4)),
    notes,
  };
}

/**
 * Generates a night cricket chirp burst spec (rapid high-frequency pulses).
 */
export function generateCricketChirpSpec(rand = Math.random) {
  const r = () => clamp(typeof rand === 'function' ? rand() : 0.5, 0, 1);
  return {
    pan: Number(lerp(-0.75, 0.75, r()).toFixed(3)),
    carrierHz: Math.round(lerp(3700, 4700, r())),
    pulses: 3 + Math.floor(r() * 3), // 3–5 pulses
    pulseHz: Math.round(lerp(38, 52, r())),
    durationSec: Number(lerp(0.2, 0.36, r()).toFixed(3)),
    gain: Number(lerp(0.018, 0.036, r()).toFixed(4)),
  };
}
