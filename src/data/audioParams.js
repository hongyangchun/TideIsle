/**
 * Pure procedural audio synthesis and scheduling parameters for TideIsle.
 * Separates Web Audio DSP calculations from browser APIs so they can be unit tested.
 */

import { clamp, lerp } from './islandMath.js';

/**
 * Computes ocean surf & sea breeze synthesis parameters from time-of-day and user volume.
 */
export function getOceanSoundParams(dayFactor = 0.5, masterVolume = 0.7, muted = false) {
  const d = clamp(dayFactor, 0, 1);
  const vol = muted ? 0 : clamp(masterVolume, 0, 1);

  return {
    masterGain: vol * 0.72,
    deepSurfGain: lerp(0.42, 0.54, d),
    deepSurfCutoffHz: lerp(210, 290, d),
    deepLfoRateHz: 0.11, // ~9 second ocean swell cycle
    deepLfoDepthHz: 115,
    shoreWashGain: lerp(0.18, 0.28, d),
    shoreWashCutoffHz: lerp(720, 1150, d),
    shoreLfoRateHz: 0.17, // slightly asynchronous wave break rhythm
    shoreLfoDepthHz: 380,
    breezeGain: lerp(0.06, 0.11, d),
    breezeCutoffHz: lerp(420, 680, d),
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
