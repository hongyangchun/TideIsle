/**
 * 100% Web Audio API procedural soundscape for TideIsle (M2-5 3-layer soundscape):
 *  1) Ocean layer — deep rolling surf + shoreline wash, modulated by tide level & wind
 *  2) Wind & foliage layer — sea breeze + leaf/foliage rustle linked to the wind.js field
 *  3) Life layer — daytime seagulls / forest songbirds, night cricket bed & chirps,
 *     plus waterfall/creek water fading in by camera distance (stereo panned).
 *
 * All persistent audio nodes are built once on first user gesture; per-frame updates
 * only retarget AudioParams (zero audio node allocation per frame). Life events share
 * a single injected timer chain. May be unavailable/blocked — degrades gracefully.
 */

import {
  SOUNDSCAPE_CONFIG,
  createSoundscapeMixBuffer,
  fillSoundscapeMix,
  generateCricketChirpSpec,
  generateSeagullCallSpec,
  generateSongbirdCallSpec,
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

  // ---- Persistent audio graph (created once on first enable) ----
  let masterGain = null;
  // Layer 1: ocean
  let deepFilter = null;
  let deepGain = null;
  let washFilter = null;
  let washGain = null;
  // Layer 2: wind & foliage
  let breezeFilter = null;
  let breezeGain = null;
  let leafFilter = null;
  let leafGain = null;
  // Layer 3: life & near-field water
  let gullBus = null;
  let cricketFilter = null;
  let cricketTrill = null;
  let cricketBedGain = null;
  let waterFilter = null;
  let waterGain = null;
  let waterPanner = null;

  let initialized = false;
  let disposed = false;
  let muted = true; // Starts muted until user gesture or explicit toggle
  let userExplicitlyMuted = false;
  let volume = 0.72;
  let currentDayFactor = 0.65;
  let currentTideLevel = 0;
  let currentWindStrength = 1;
  let currentWindGust = 0.4;
  let currentWaterfallDistance = 60;
  let currentWaterfallPan = 0;
  let gullTimerId = null;
  let lastLifeEvent = 'none';

  // Zero-allocation reusable mix buffers
  const mixBuffer = createSoundscapeMixBuffer();
  const mixInput = {
    dayFactor: currentDayFactor,
    masterVolume: volume,
    muted: true,
    tideLevel: 0,
    windStrength: 1,
    windGust: 0.4,
    waterfallDistance: 60,
    waterfallPan: 0,
  };

  // Serialized async state-transition queue to prevent enable()/mute() races
  let pendingOp = Promise.resolve();

  function enqueue(fn) {
    const next = pendingOp.then(fn, fn);
    pendingOp = next.catch(() => {});
    return next;
  }

  function computeMix(mutedFlag = muted) {
    mixInput.dayFactor = currentDayFactor;
    mixInput.masterVolume = volume;
    mixInput.muted = mutedFlag;
    mixInput.tideLevel = currentTideLevel;
    mixInput.windStrength = currentWindStrength;
    mixInput.windGust = currentWindGust;
    mixInput.waterfallDistance = currentWaterfallDistance;
    mixInput.waterfallPan = currentWaterfallPan;
    return fillSoundscapeMix(mixInput, mixBuffer);
  }

  function getState() {
    const mix = computeMix(muted || !initialized);
    return {
      supported,
      initialized,
      muted,
      userExplicitlyMuted,
      volume,
      contextState: ctx ? ctx.state : 'uninitialized',
      masterGainValue: masterGain ? Number(masterGain.gain.value.toFixed(4)) : 0,
      hasActiveGullTimer: gullTimerId !== null,
      activeLayerCount: SOUNDSCAPE_CONFIG.layerOrder.length,
      layers: {
        ocean: Number(mix.ocean.deepSurfGain.toFixed(4)),
        wind: Number(mix.wind.breezeGain.toFixed(4)),
        lifeWater: Number(mix.life.waterGain.toFixed(4)),
        cricket: Number(mix.life.cricketGain.toFixed(4)),
      },
      tideFactor: Number(mix.ocean.tideFactor.toFixed(3)),
      windPower: Number(mix.wind.windPower.toFixed(3)),
      lastLifeEvent,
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
    const params = computeMix(false);

    masterGain = ctx.createGain();
    masterGain.gain.value = 0.0001;
    masterGain.connect(ctx.destination);

    // ---- Layer 1: Ocean waves (deep surf + shoreline wash) ----
    const deepSrc = ctx.createBufferSource();
    deepSrc.buffer = noiseBuffer;
    deepSrc.loop = true;

    deepFilter = ctx.createBiquadFilter();
    deepFilter.type = 'lowpass';
    deepFilter.frequency.value = params.ocean.deepSurfCutoffHz;
    deepFilter.Q.value = 0.85;

    deepGain = ctx.createGain();
    deepGain.gain.value = params.ocean.deepSurfGain;

    const deepLfo = ctx.createOscillator();
    deepLfo.type = 'sine';
    deepLfo.frequency.value = params.ocean.deepLfoRateHz;
    const deepLfoFreqGain = ctx.createGain();
    deepLfoFreqGain.gain.value = params.ocean.deepLfoDepthHz;
    const deepLfoAmpGain = ctx.createGain();
    deepLfoAmpGain.gain.value = 0.14;

    deepLfo.connect(deepLfoFreqGain).connect(deepFilter.frequency);
    deepLfo.connect(deepLfoAmpGain).connect(deepGain.gain);
    deepSrc.connect(deepFilter).connect(deepGain).connect(masterGain);

    const washSrc = ctx.createBufferSource();
    washSrc.buffer = noiseBuffer;
    washSrc.loop = true;
    washSrc.playbackRate.value = 1.18;

    washFilter = ctx.createBiquadFilter();
    washFilter.type = 'bandpass';
    washFilter.frequency.value = params.ocean.shoreWashCutoffHz;
    washFilter.Q.value = 0.72;

    washGain = ctx.createGain();
    washGain.gain.value = params.ocean.shoreWashGain;

    const washLfo = ctx.createOscillator();
    washLfo.type = 'sine';
    washLfo.frequency.value = params.ocean.shoreLfoRateHz;
    const washLfoFreqGain = ctx.createGain();
    washLfoFreqGain.gain.value = params.ocean.shoreLfoDepthHz;
    const washLfoAmpGain = ctx.createGain();
    washLfoAmpGain.gain.value = 0.11;

    washLfo.connect(washLfoFreqGain).connect(washFilter.frequency);
    washLfo.connect(washLfoAmpGain).connect(washGain.gain);
    washSrc.connect(washFilter).connect(washGain).connect(masterGain);

    // ---- Layer 2: Wind & foliage (sea breeze + leaf rustle) ----
    const breezeSrc = ctx.createBufferSource();
    breezeSrc.buffer = noiseBuffer;
    breezeSrc.loop = true;
    breezeSrc.playbackRate.value = 0.85;

    breezeFilter = ctx.createBiquadFilter();
    breezeFilter.type = 'bandpass';
    breezeFilter.frequency.value = params.wind.breezeCutoffHz;
    breezeFilter.Q.value = 1.6;

    breezeGain = ctx.createGain();
    breezeGain.gain.value = params.wind.breezeGain;
    breezeSrc.connect(breezeFilter).connect(breezeGain).connect(masterGain);

    const leafSrc = ctx.createBufferSource();
    leafSrc.buffer = noiseBuffer;
    leafSrc.loop = true;
    leafSrc.playbackRate.value = 1.35;

    leafFilter = ctx.createBiquadFilter();
    leafFilter.type = 'bandpass';
    leafFilter.frequency.value = params.wind.leafCutoffHz;
    leafFilter.Q.value = 0.95;

    leafGain = ctx.createGain();
    leafGain.gain.value = params.wind.leafGain;

    // Slow flutter LFO over the foliage rustle bed
    const leafLfo = ctx.createOscillator();
    leafLfo.type = 'sine';
    leafLfo.frequency.value = 0.47;
    const leafLfoGain = ctx.createGain();
    leafLfoGain.gain.value = 0.35;
    leafLfo.connect(leafLfoGain).connect(leafGain.gain);

    leafSrc.connect(leafFilter).connect(leafGain).connect(masterGain);

    // ---- Layer 3: Life (gulls/birds, cricket bed, waterfall/creek water) ----
    gullBus = ctx.createGain();
    gullBus.gain.value = 0.9;
    gullBus.connect(masterGain);

    const cricketSrc = ctx.createBufferSource();
    cricketSrc.buffer = noiseBuffer;
    cricketSrc.loop = true;
    cricketSrc.playbackRate.value = 2.1;

    cricketFilter = ctx.createBiquadFilter();
    cricketFilter.type = 'bandpass';
    cricketFilter.frequency.value = 4300;
    cricketFilter.Q.value = 5.5;

    cricketTrill = ctx.createGain();
    cricketTrill.gain.value = 1.0;
    const cricketLfo = ctx.createOscillator();
    cricketLfo.type = 'sine';
    cricketLfo.frequency.value = 16;
    const cricketLfoGain = ctx.createGain();
    cricketLfoGain.gain.value = 0.45;
    cricketLfo.connect(cricketLfoGain).connect(cricketTrill.gain);

    cricketBedGain = ctx.createGain();
    cricketBedGain.gain.value = params.life.cricketGain;
    cricketSrc.connect(cricketFilter).connect(cricketTrill).connect(cricketBedGain).connect(masterGain);

    const waterSrc = ctx.createBufferSource();
    waterSrc.buffer = noiseBuffer;
    waterSrc.loop = true;
    waterSrc.playbackRate.value = 1.06;

    waterFilter = ctx.createBiquadFilter();
    waterFilter.type = 'bandpass';
    waterFilter.frequency.value = params.life.waterCutoffHz;
    waterFilter.Q.value = 0.85;

    waterGain = ctx.createGain();
    waterGain.gain.value = params.life.waterGain;

    if (typeof ctx.createStereoPanner === 'function') {
      waterPanner = ctx.createStereoPanner();
      waterPanner.pan.value = params.life.waterPan;
      waterSrc.connect(waterFilter).connect(waterGain).connect(waterPanner).connect(masterGain);
    } else {
      waterPanner = null;
      waterSrc.connect(waterFilter).connect(waterGain).connect(masterGain);
    }

    deepSrc.start();
    washSrc.start();
    breezeSrc.start();
    leafSrc.start();
    deepLfo.start();
    washLfo.start();
    leafLfo.start();
    cricketSrc.start();
    cricketLfo.start();
    waterSrc.start();

    initialized = true;
    return true;
  }

  /**
   * Two short synthetic "click" transients for the lighthouse lamp switch
   * (F6): a bright mechanical tick when lighting, a duller one when closing.
   * Zero nodes are created until the user actually toggles the lamp.
   */
  function playUiClick(kind = 'on') {
    if (!initialized || !ctx || muted || disposed || ctx.state !== 'running') return false;
    const now = ctx.currentTime;
    const isOn = kind !== 'off';

    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.setValueAtTime(isOn ? 920 : 640, now);
    osc.frequency.exponentialRampToValueAtTime(isOn ? 230 : 150, now + 0.05);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(isOn ? 2600 : 1750, now);
    filter.Q.value = 7;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(isOn ? 0.24 : 0.18, now + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);

    osc.connect(filter).connect(gain).connect(masterGain);
    osc.start(now);
    osc.stop(now + 0.08);
    return true;
  }

  function playSeagullCall() {    if (!initialized || !ctx || muted || disposed || ctx.state !== 'running') return;

    const spec = generateSeagullCallSpec(currentDayFactor);
    const lifeGain = Math.max(0.2, mixBuffer.life.gullGain);
    const now = ctx.currentTime;
    lastLifeEvent = 'seagull';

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
      const noteGain = spec.gain * lifeGain;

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
      env.gain.linearRampToValueAtTime(noteGain, t0 + note.durationSec * 0.18);
      env.gain.exponentialRampToValueAtTime(noteGain * 0.72, t0 + note.durationSec * 0.65);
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

  function playSongbirdCall() {
    if (!initialized || !ctx || muted || disposed || ctx.state !== 'running') return;
    const spec = generateSongbirdCallSpec(currentDayFactor);
    if (spec.gain <= 0.0005 || !spec.notes.length) return;
    const lifeGain = Math.max(0.05, mixBuffer.life.birdGain);
    const now = ctx.currentTime;
    lastLifeEvent = 'songbird';

    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(spec.pan, now);
      panner.connect(gullBus);
    }
    const targetOut = panner || gullBus;

    for (const note of spec.notes) {
      const t0 = now + note.offsetSec;
      const tEnd = t0 + note.durationSec;
      const noteGain = spec.gain * lifeGain;

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.startFreqHz, t0);
      osc.frequency.exponentialRampToValueAtTime(note.peakFreqHz, t0 + note.durationSec * 0.4);
      osc.frequency.exponentialRampToValueAtTime(note.endFreqHz, tEnd);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(noteGain, t0 + note.durationSec * 0.25);
      env.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(env).connect(targetOut);
      osc.start(t0);
      osc.stop(tEnd + 0.03);
    }
  }

  function playCricketChirp() {
    if (!initialized || !ctx || muted || disposed || ctx.state !== 'running') return;
    const spec = generateCricketChirpSpec();
    const now = ctx.currentTime;
    lastLifeEvent = 'cricket';

    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (panner) {
      panner.pan.setValueAtTime(spec.pan, now);
      panner.connect(gullBus);
    }
    const targetOut = panner || gullBus;

    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(spec.carrierHz, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    const pulsePeriod = 1 / spec.pulseHz;
    const pulseDur = pulsePeriod * 0.6;
    for (let i = 0; i < spec.pulses; i += 1) {
      const t0 = now + i * pulsePeriod;
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.linearRampToValueAtTime(spec.gain, t0 + pulseDur * 0.35);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + pulseDur);
    }

    osc.connect(env).connect(targetOut);
    osc.start(now);
    osc.stop(now + spec.durationSec + 0.05);
  }

  function playNextLifeEvent() {
    if (currentDayFactor < SOUNDSCAPE_CONFIG.life.nightThreshold) {
      if (Math.random() < 0.62) playCricketChirp();
      else playSeagullCall();
    } else if (Math.random() < 0.5) {
      playSongbirdCall();
    } else {
      playSeagullCall();
    }
  }

  function scheduleNextSeagull() {
    stopSeagullSchedule();
    if (disposed || muted || !initialized || !ctx || ctx.state !== 'running') return;
    const delayMs = getSeagullCallIntervalMs(currentDayFactor);
    gullTimerId = setTimer(() => {
      gullTimerId = null;
      if (disposed || muted || !ctx || ctx.state !== 'running') return;
      playNextLifeEvent();
      scheduleNextSeagull();
    }, delayMs);
  }

  function applyAudioParams(rampSec = 0.35) {
    if (!initialized || !ctx || !masterGain) return;
    const params = computeMix(muted);
    const now = ctx.currentTime;

    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(masterGain.gain.value, now);
    masterGain.gain.linearRampToValueAtTime(Math.max(0.0001, params.masterGain), now + rampSec);

    // Layer 1: ocean
    deepFilter.frequency.setTargetAtTime(params.ocean.deepSurfCutoffHz, now, 0.4);
    deepGain.gain.setTargetAtTime(params.ocean.deepSurfGain, now, 0.4);
    washFilter.frequency.setTargetAtTime(params.ocean.shoreWashCutoffHz, now, 0.4);
    washGain.gain.setTargetAtTime(params.ocean.shoreWashGain, now, 0.4);

    // Layer 2: wind & foliage
    breezeFilter.frequency.setTargetAtTime(params.wind.breezeCutoffHz, now, 0.4);
    breezeGain.gain.setTargetAtTime(params.wind.breezeGain, now, 0.4);
    leafFilter.frequency.setTargetAtTime(params.wind.leafCutoffHz, now, 0.4);
    leafGain.gain.setTargetAtTime(params.wind.leafGain, now, 0.4);

    // Layer 3: life & near-field water
    cricketBedGain.gain.setTargetAtTime(params.life.cricketGain, now, 0.5);
    waterFilter.frequency.setTargetAtTime(params.life.waterCutoffHz, now, 0.4);
    waterGain.gain.setTargetAtTime(params.life.waterGain, now, 0.4);
    if (waterPanner) {
      waterPanner.pan.setTargetAtTime(params.life.waterPan, now, 0.35);
    }
  }

  async function doEnable() {
    if (!supported || disposed) {
      emitState();
      return getState();
    }
    if (!initialized) {
      let ok = false;
      try {
        ok = buildGraph();
      } catch {
        ok = false;
      }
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

  /**
   * M2-5 soundscape update: links day/night, tide, unified wind field and camera
   * distance/pan to waterfall. Zero node creation — only AudioParam retargets.
   */
  function updateSoundscape(next = {}) {
    if (Number.isFinite(next.dayFactor)) currentDayFactor = clamp(next.dayFactor, 0, 1);
    if (Number.isFinite(next.tideLevel)) currentTideLevel = next.tideLevel;
    if (Number.isFinite(next.windStrength)) currentWindStrength = Math.max(0, next.windStrength);
    if (Number.isFinite(next.windGust)) currentWindGust = clamp(next.windGust, 0, 1);
    if (Number.isFinite(next.waterfallDistance)) currentWaterfallDistance = Math.max(0, next.waterfallDistance);
    if (Number.isFinite(next.waterfallPan)) currentWaterfallPan = clamp(next.waterfallPan, -1, 1);
    if (initialized && !muted && ctx && ctx.state === 'running') {
      applyAudioParams(0.25);
    }
  }

  function dispose() {
    disposed = true;
    stopSeagullSchedule();
    if (ctx && ctx.state !== 'closed' && typeof ctx.close === 'function') {
      try {
        const closing = ctx.close();
        if (closing && typeof closing.catch === 'function') closing.catch(() => {});
      } catch {
        // Ignore close errors on partially initialized / closed contexts
      }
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
    updateSoundscape,
    playUiClick,
    triggerSeagullNow: playSeagullCall,
    getState,
    dispose,
  };
}
