/**
 * 100% Web Audio API procedural soundscape for TideIsle:
 * 1) Multi-layered ocean surf + shoreline wash + soft coastal breeze (seamless crossfaded loop)
 * 2) Expressive FM/glide synthesized seagull calls with stereo drift & day/night pacing
 * Respects browser & iOS Safari autoplay rules, serializes state transitions, and degrades gracefully.
 */

import {
  generateSeagullCallSpec,
  getOceanSoundParams,
  getSeagullCallIntervalMs,
} from '../data/audioParams.js';
import { clamp } from '../data/islandMath.js';

/**
 * Generates a truly seamless stereo pink-noise buffer using equal-power overlap-add
 * crossfading (no zero-volume dips at loop boundaries).
 */
function createSeamlessStereoPinkNoiseBuffer(ctx, durationSec = 5) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(2048, Math.floor(sampleRate * durationSec));
  const xfade = Math.min(4096, Math.floor(length * 0.1));
  const totalGen = length + xfade;
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch += 1) {
    const raw = new Float32Array(totalGen);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    for (let i = 0; i < totalGen; i += 1) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.055;
      b6 = white * 0.115926;
      raw[i] = clamp(pink, -1, 1);
    }

    const out = buffer.getChannelData(ch);
    for (let i = 0; i < length; i += 1) {
      if (i < xfade) {
        // Equal-power blend of tail [length..length+xfade) into head [0..xfade)
        const t = i / xfade;
        const headGain = Math.sin(t * Math.PI * 0.5);
        const tailGain = Math.cos(t * Math.PI * 0.5);
        out[i] = clamp(raw[i] * headGain + raw[length + i] * tailGain, -1, 1);
      } else {
        out[i] = raw[i];
      }
    }
  }
  return buffer;
}

export function createSoundEngine(onStateChange, deps = {}) {
  const AudioCtx =
    deps.AudioContextCtor !== undefined
      ? deps.AudioContextCtor
      : typeof window !== 'undefined'
        ? window.AudioContext || window.webkitAudioContext
        : null;
  const setTimer = deps.setTimeoutFn || setTimeout;
  const clearTimer = deps.clearTimeoutFn || clearTimeout;

  const supported = Boolean(AudioCtx);
  let ctx = null;
  let masterGain = null;
  let deepFilter = null;
  let deepGain = null;
  let washFilter = null;
  let washGain = null;
  let breezeFilter = null;
  let breezeGain = null;
  let gullBus = null;

  let initialized = false;
  let disposed = false;
  let muted = true; // Starts muted until user gesture or explicit toggle
  let userExplicitlyMuted = false;
  let volume = 0.72;
  let currentDayFactor = 0.65;
  let gullTimerId = null;

  // Serialized async state-transition queue to prevent enable()/mute() races
  let pendingOp = Promise.resolve();

  function enqueue(fn) {
    const next = pendingOp.then(fn, fn);
    pendingOp = next.catch(() => {});
    return next;
  }

  function getState() {
    return {
      supported,
      initialized,
      muted,
      userExplicitlyMuted,
      volume,
      contextState: ctx ? ctx.state : 'uninitialized',
      masterGainValue: masterGain ? Number(masterGain.gain.value.toFixed(4)) : 0,
      hasActiveGullTimer: gullTimerId !== null,
    };
  }

  function emitState() {
    if (typeof onStateChange === 'function') {
      onStateChange(getState());
    }
  }

  function stopSeagullSchedule() {
    if (gullTimerId !== null) {
      clearTimer(gullTimerId);
      gullTimerId = null;
    }
  }

  function buildGraph() {
    if (!supported || initialized || disposed) return initialized;
    try {
      ctx = new AudioCtx();
    } catch {
      return false;
    }

    const noiseBuffer = createSeamlessStereoPinkNoiseBuffer(ctx, 5);
    const params = getOceanSoundParams(currentDayFactor, volume, false);

    masterGain = ctx.createGain();
    masterGain.gain.value = 0.0001;
    masterGain.connect(ctx.destination);

    // ---- Layer 1: Deep Rolling Ocean Surf ----
    const deepSrc = ctx.createBufferSource();
    deepSrc.buffer = noiseBuffer;
    deepSrc.loop = true;

    deepFilter = ctx.createBiquadFilter();
    deepFilter.type = 'lowpass';
    deepFilter.frequency.value = params.deepSurfCutoffHz;
    deepFilter.Q.value = 0.85;

    deepGain = ctx.createGain();
    deepGain.gain.value = params.deepSurfGain;

    const deepLfo = ctx.createOscillator();
    deepLfo.type = 'sine';
    deepLfo.frequency.value = params.deepLfoRateHz;
    const deepLfoFreqGain = ctx.createGain();
    deepLfoFreqGain.gain.value = params.deepLfoDepthHz;
    const deepLfoAmpGain = ctx.createGain();
    deepLfoAmpGain.gain.value = 0.14;

    deepLfo.connect(deepLfoFreqGain).connect(deepFilter.frequency);
    deepLfo.connect(deepLfoAmpGain).connect(deepGain.gain);
    deepSrc.connect(deepFilter).connect(deepGain).connect(masterGain);

    // ---- Layer 2: Foaming Shoreline Wash ----
    const washSrc = ctx.createBufferSource();
    washSrc.buffer = noiseBuffer;
    washSrc.loop = true;
    washSrc.playbackRate.value = 1.18;

    washFilter = ctx.createBiquadFilter();
    washFilter.type = 'bandpass';
    washFilter.frequency.value = params.shoreWashCutoffHz;
    washFilter.Q.value = 0.72;

    washGain = ctx.createGain();
    washGain.gain.value = params.shoreWashGain;

    const washLfo = ctx.createOscillator();
    washLfo.type = 'sine';
    washLfo.frequency.value = params.shoreLfoRateHz;
    const washLfoFreqGain = ctx.createGain();
    washLfoFreqGain.gain.value = params.shoreLfoDepthHz;
    const washLfoAmpGain = ctx.createGain();
    washLfoAmpGain.gain.value = 0.11;

    washLfo.connect(washLfoFreqGain).connect(washFilter.frequency);
    washLfo.connect(washLfoAmpGain).connect(washGain.gain);
    washSrc.connect(washFilter).connect(washGain).connect(masterGain);

    // ---- Layer 3: Gentle Sea Breeze ----
    const breezeSrc = ctx.createBufferSource();
    breezeSrc.buffer = noiseBuffer;
    breezeSrc.loop = true;
    breezeSrc.playbackRate.value = 0.85;

    breezeFilter = ctx.createBiquadFilter();
    breezeFilter.type = 'bandpass';
    breezeFilter.frequency.value = params.breezeCutoffHz;
    breezeFilter.Q.value = 1.6;

    breezeGain = ctx.createGain();
    breezeGain.gain.value = params.breezeGain;
    breezeSrc.connect(breezeFilter).connect(breezeGain).connect(masterGain);

    // ---- Seagull Synth Bus ----
    gullBus = ctx.createGain();
    gullBus.gain.value = 0.9;
    gullBus.connect(masterGain);

    deepSrc.start();
    washSrc.start();
    breezeSrc.start();
    deepLfo.start();
    washLfo.start();

    initialized = true;
    return true;
  }

  function playSeagullCall() {
    if (!initialized || !ctx || muted || disposed || ctx.state !== 'running') return;

    const spec = generateSeagullCallSpec(currentDayFactor);
    const now = ctx.currentTime;

    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(spec.pan, now);
      panner.pan.linearRampToValueAtTime(clamp(spec.pan * -0.4, -0.9, 0.9), now + 1.1);
      panner.connect(gullBus);
    }
    const targetOut = panner || gullBus;

    for (const note of spec.notes) {
      const t0 = now + note.offsetSec;
      const tPeak = t0 + note.durationSec * 0.34;
      const tEnd = t0 + note.durationSec;

      const osc1 = ctx.createOscillator();
      osc1.type = 'triangle';
      osc1.frequency.setValueAtTime(note.startFreqHz, t0);
      osc1.frequency.exponentialRampToValueAtTime(note.peakFreqHz, tPeak);
      osc1.frequency.exponentialRampToValueAtTime(note.endFreqHz, tEnd);

      const osc2 = ctx.createOscillator();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(note.startFreqHz * 1.98, t0);
      osc2.frequency.exponentialRampToValueAtTime(note.peakFreqHz * 1.98, tPeak);
      osc2.frequency.exponentialRampToValueAtTime(note.endFreqHz * 1.95, tEnd);

      const vib = ctx.createOscillator();
      vib.type = 'sine';
      vib.frequency.value = note.vibratoHz;
      const vibGain = ctx.createGain();
      vibGain.gain.value = note.vibratoDepthHz;
      vib.connect(vibGain).connect(osc1.frequency);

      const formant = ctx.createBiquadFilter();
      formant.type = 'bandpass';
      formant.frequency.setValueAtTime(note.peakFreqHz * 1.15, t0);
      formant.Q.value = 1.9;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(spec.gain, t0 + note.durationSec * 0.18);
      env.gain.exponentialRampToValueAtTime(spec.gain * 0.72, t0 + note.durationSec * 0.65);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      const harmonicGain = ctx.createGain();
      harmonicGain.gain.value = 0.28;

      osc1.connect(formant);
      osc2.connect(harmonicGain).connect(formant);
      formant.connect(env).connect(targetOut);

      osc1.start(t0);
      osc2.start(t0);
      vib.start(t0);
      osc1.stop(tEnd + 0.04);
      osc2.stop(tEnd + 0.04);
      vib.stop(tEnd + 0.04);
    }
  }

  function scheduleNextSeagull() {
    stopSeagullSchedule();
    if (disposed || muted || !initialized || !ctx || ctx.state !== 'running') return;
    const delayMs = getSeagullCallIntervalMs(currentDayFactor);
    gullTimerId = setTimer(() => {
      gullTimerId = null;
      if (disposed || muted || !ctx || ctx.state !== 'running') return;
      playSeagullCall();
      scheduleNextSeagull();
    }, delayMs);
  }

  function applyAudioParams(rampSec = 0.35) {
    if (!initialized || !ctx || !masterGain) return;
    const params = getOceanSoundParams(currentDayFactor, volume, muted);
    const now = ctx.currentTime;

    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(masterGain.gain.value, now);
    masterGain.gain.linearRampToValueAtTime(Math.max(0.0001, params.masterGain), now + rampSec);

    deepFilter.frequency.setTargetAtTime(params.deepSurfCutoffHz, now, 0.4);
    deepGain.gain.setTargetAtTime(params.deepSurfGain, now, 0.4);
    washFilter.frequency.setTargetAtTime(params.shoreWashCutoffHz, now, 0.4);
    washGain.gain.setTargetAtTime(params.shoreWashGain, now, 0.4);
    breezeFilter.frequency.setTargetAtTime(params.breezeCutoffHz, now, 0.4);
    breezeGain.gain.setTargetAtTime(params.breezeGain, now, 0.4);
  }

  async function doEnable() {
    if (!supported || disposed) {
      emitState();
      return getState();
    }
    if (!initialized) {
      const ok = buildGraph();
      if (!ok) {
        emitState();
        return getState();
      }
    }

    try {
      if (ctx.state !== 'running') {
        await ctx.resume();
      }
    } catch {
      // Autoplay blocked or resume rejected: keep muted = true so state matches real AudioContext
    }

    if (disposed) return getState();

    if (ctx.state === 'running') {
      muted = false;
      userExplicitlyMuted = false;
      applyAudioParams(0.55);
      scheduleNextSeagull();
    } else {
      muted = true;
      stopSeagullSchedule();
    }

    emitState();
    return getState();
  }

  async function doMute() {
    muted = true;
    userExplicitlyMuted = true;
    stopSeagullSchedule();

    if (initialized && ctx && !disposed) {
      applyAudioParams(0.16);
      try {
        if (ctx.state === 'running') {
          await ctx.suspend();
        }
      } catch {
        // Ignore suspend errors
      }
    }

    emitState();
    return getState();
  }

  function enable() {
    return enqueue(doEnable);
  }

  function mute() {
    return enqueue(doMute);
  }

  function toggleMute() {
    return enqueue(async () => {
      if (muted || !initialized || (ctx && ctx.state !== 'running')) {
        return doEnable();
      }
      return doMute();
    });
  }

  function handleFirstUserGesture() {
    return enqueue(async () => {
      if (!supported || disposed || userExplicitlyMuted) {
        return getState();
      }
      if (!muted && initialized && ctx && ctx.state === 'running') {
        return getState();
      }
      return doEnable();
    });
  }

  function setVolume(nextVol) {
    volume = clamp(Number(nextVol), 0, 1);
    if (!muted && initialized) {
      applyAudioParams(0.12);
    }
    emitState();
  }

  function updateAtmosphere(dayFactor) {
    currentDayFactor = clamp(dayFactor, 0, 1);
    if (initialized && !muted && ctx && ctx.state === 'running') {
      applyAudioParams(0.6);
    }
  }

  function dispose() {
    disposed = true;
    stopSeagullSchedule();
    if (ctx && ctx.state !== 'closed' && typeof ctx.close === 'function') {
      ctx.close().catch(() => {});
    }
  }

  return {
    supported,
    enable,
    mute,
    toggleMute,
    handleFirstUserGesture,
    setVolume,
    updateAtmosphere,
    triggerSeagullNow: playSeagullCall,
    getState,
    dispose,
  };
}
