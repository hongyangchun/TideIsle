import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SOUNDSCAPE_CONFIG,
  SOUNDSCAPE_LAYERS,
  computeProximityGain,
  computeProximityPan,
  createSoundscapeMixBuffer,
  fillSoundscapeMix,
  generateCricketChirpSpec,
  generateSongbirdCallSpec,
  getOceanSoundParams,
  getSoundscapeMix,
} from '../src/data/audioParams.js';
import { createSoundEngine } from '../src/audio/soundEngine.js';

test('M2-5 soundscape: exactly three configured layers (ocean / wind / life)', () => {
  assert.deepEqual(SOUNDSCAPE_CONFIG.layerOrder, ['ocean', 'wind', 'life']);
  assert.deepEqual(Object.keys(SOUNDSCAPE_LAYERS), ['ocean', 'wind', 'life']);
  for (const id of SOUNDSCAPE_CONFIG.layerOrder) {
    const layer = SOUNDSCAPE_LAYERS[id];
    assert.equal(layer.id, id);
    assert.ok(layer.zh.length > 0 && layer.en.length > 0 && layer.description.length > 0);
  }
  assert.ok(SOUNDSCAPE_LAYERS.ocean.description.includes('潮位'));
  assert.ok(SOUNDSCAPE_LAYERS.wind.description.includes('wind.js'));
  assert.ok(SOUNDSCAPE_LAYERS.life.description.includes('虫鸣'));
});

test('M2-5 soundscape: gain mapping scales with volume/mute and modulates ocean by tide & wind', () => {
  const muted = getSoundscapeMix({ masterVolume: 0.9, muted: true, dayFactor: 0.8 });
  assert.equal(muted.masterGain, 0);
  const quiet = getSoundscapeMix({ masterVolume: 0.2, muted: false, dayFactor: 0.8 });
  const loud = getSoundscapeMix({ masterVolume: 0.9, muted: false, dayFactor: 0.8 });
  assert.ok(loud.masterGain > quiet.masterGain * 4);
  assert.ok(loud.ocean.deepSurfGain > 0 && loud.wind.breezeGain > 0);

  const lowTide = getSoundscapeMix({ dayFactor: 0.8, tideLevel: -0.32, windStrength: 1, windGust: 0.5 });
  const highTide = getSoundscapeMix({ dayFactor: 0.8, tideLevel: 0.32, windStrength: 1, windGust: 0.5 });
  assert.ok(highTide.ocean.deepSurfGain > lowTide.ocean.deepSurfGain, 'high tide raises ocean layer gain');
  assert.ok(highTide.ocean.shoreWashGain > lowTide.ocean.shoreWashGain);
  assert.ok(highTide.ocean.tideFactor > lowTide.ocean.tideFactor);

  const calm = getSoundscapeMix({ dayFactor: 0.8, tideLevel: 0, windStrength: 0.3, windGust: 0.3 });
  const windy = getSoundscapeMix({ dayFactor: 0.8, tideLevel: 0, windStrength: 1.0, windGust: 0.9 });
  assert.ok(windy.ocean.deepSurfGain > calm.ocean.deepSurfGain, 'wind raises ocean layer gain');
  assert.ok(windy.wind.leafGain > calm.wind.leafGain, 'wind raises foliage layer gain');
  assert.ok(windy.wind.leafCutoffHz > calm.wind.leafCutoffHz);
  assert.ok(windy.wind.breezeGain > calm.wind.breezeGain);

  // Legacy getOceanSoundParams contract preserved with extended scene modulation.
  const legacyQuiet = getOceanSoundParams(0.5, 0.2, false);
  const legacyLoud = getOceanSoundParams(0.5, 0.9, false);
  assert.equal(getOceanSoundParams(0.8, 0.9, true).masterGain, 0);
  assert.ok(legacyLoud.masterGain > legacyQuiet.masterGain);
  assert.ok(legacyLoud.deepLfoRateHz > 0 && legacyLoud.shoreLfoRateHz > 0);
});

test('M2-5 soundscape: life layer switches day birds/gulls to night crickets and fades water by distance', () => {
  const day = getSoundscapeMix({ dayFactor: 1, waterfallDistance: 10 });
  const night = getSoundscapeMix({ dayFactor: 0, waterfallDistance: 10 });
  assert.ok(day.life.birdGain > 0, 'daytime songbirds active');
  assert.equal(night.life.birdGain, 0, 'songbirds silent at night');
  assert.ok(day.life.gullGain > night.life.gullGain, 'gulls livelier by day');
  assert.equal(day.life.cricketGain, 0, 'crickets silent by day');
  assert.ok(night.life.cricketGain > 0, 'night crickets active');
  assert.equal(day.life.isNight, false);
  assert.equal(night.life.isNight, true);

  assert.equal(computeProximityGain(0), 1);
  assert.ok(computeProximityGain(15) < computeProximityGain(5));
  assert.ok(computeProximityGain(80) < computeProximityGain(20));
  const near = getSoundscapeMix({ dayFactor: 0.8, waterfallDistance: 4 });
  const far = getSoundscapeMix({ dayFactor: 0.8, waterfallDistance: 90 });
  assert.ok(near.life.waterGain > far.life.waterGain * 4, 'waterfall/creek water fades in with proximity');
  assert.ok(near.life.waterCutoffHz > far.life.waterCutoffHz);
  assert.ok(near.life.waterGain <= SOUNDSCAPE_CONFIG.life.waterMaxGain + 1e-9);

  assert.equal(computeProximityPan(10, 0, 1, 0, 10), 1);
  assert.equal(computeProximityPan(10, 0, -1, 0, 10), -1);
  assert.equal(computeProximityPan(0, 0, 1, 0, 0), 0);

  // Reusable mix buffer contract (zero-allocation path).
  const buffer = createSoundscapeMixBuffer();
  const returned = fillSoundscapeMix({ dayFactor: 0.5, masterVolume: 0.5, muted: false }, buffer);
  assert.equal(returned, buffer);
  assert.ok(Number.isFinite(buffer.ocean.deepSurfGain));
  assert.ok(Number.isFinite(buffer.wind.leafGain));
  assert.ok(Number.isFinite(buffer.life.waterGain));
});

test('M2-5 soundscape: songbird and cricket event specs are valid procedural shapes', () => {
  const bird = generateSongbirdCallSpec(0.9, () => 0.6);
  assert.ok(bird.notes.length >= 2 && bird.notes.length <= 4);
  assert.ok(bird.gain > 0);
  assert.ok(Math.abs(bird.pan) <= 1);
  for (const note of bird.notes) {
    assert.ok(note.durationSec > 0.04 && note.durationSec < 0.2);
    assert.ok(note.peakFreqHz > note.startFreqHz && note.endFreqHz <= note.peakFreqHz);
  }
  assert.equal(generateSongbirdCallSpec(0, () => 0.6).gain, 0);

  const cricket = generateCricketChirpSpec(() => 0.5);
  assert.ok(cricket.carrierHz >= 3700 && cricket.carrierHz <= 4700);
  assert.ok(cricket.pulses >= 3 && cricket.pulses <= 5);
  assert.ok(cricket.pulseHz >= 38 && cricket.pulseHz <= 52);
  assert.ok(cricket.gain > 0 && cricket.durationSec > 0.18);
});

function createCountingAudioContext() {
  const state = { createdNodes: 0, lastInstance: null };
  class CountingAudioContext {
    constructor() {
      this.state = 'suspended';
      this.sampleRate = 8000;
      this.currentTime = 0;
      this.destination = {};
      state.lastInstance = this;
    }
    createBuffer(channels, length) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { getChannelData: (ch) => data[ch] };
    }
    createGain() {
      state.createdNodes += 1;
      return { gain: makeParam(1), connect(dest) { return dest; } };
    }
    createBiquadFilter() {
      state.createdNodes += 1;
      return { type: 'lowpass', frequency: makeParam(400), Q: makeParam(1), connect(dest) { return dest; } };
    }
    createBufferSource() {
      state.createdNodes += 1;
      return { buffer: null, loop: false, playbackRate: makeParam(1), connect(dest) { return dest; }, start() {}, stop() {} };
    }
    createOscillator() {
      state.createdNodes += 1;
      return { type: 'sine', frequency: makeParam(440), connect(dest) { return dest; }, start() {}, stop() {} };
    }
    createStereoPanner() {
      state.createdNodes += 1;
      return { pan: makeParam(0), connect(dest) { return dest; } };
    }
    async resume() { this.state = 'running'; }
    async suspend() { this.state = 'suspended'; }
    async close() { this.state = 'closed'; }
  }
  return { Ctor: CountingAudioContext, state };
}

function makeParam(initial = 0) {
  return {
    value: initial,
    cancelScheduledValues() {},
    setValueAtTime(v) { this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
    setTargetAtTime(v) { this.value = v; },
  };
}

test('M2-5 soundEngine: 3-layer graph allocates zero nodes per update and keeps a single timer', async () => {
  const activeTimers = new Set();
  let nextId = 1;
  const { Ctor, state } = createCountingAudioContext();
  const engine = createSoundEngine(null, {
    AudioContextCtor: Ctor,
    setTimeoutFn: () => {
      const id = nextId;
      nextId += 1;
      activeTimers.add(id);
      return id;
    },
    clearTimeoutFn: (id) => activeTimers.delete(id),
  });

  // Updating before enable / without support must never throw.
  engine.updateSoundscape({ dayFactor: 0.5, tideLevel: 0.2 });
  assert.equal(engine.getState().muted, true);

  const enabled = await engine.enable();
  assert.equal(enabled.muted, false);
  assert.equal(enabled.activeLayerCount, 3);
  assert.equal(activeTimers.size, 1, 'single life-event timer chain');
  const nodesAfterBuild = state.createdNodes;
  assert.ok(nodesAfterBuild > 10, 'persistent layer nodes built once');

  // Simulate 120 update ticks (wind/tide/distance changes) with zero new audio nodes.
  for (let i = 0; i < 120; i += 1) {
    engine.updateSoundscape({
      dayFactor: (i % 10) / 10,
      tideLevel: Math.sin(i * 0.2) * 0.32,
      windStrength: 0.4 + (i % 5) * 0.15,
      windGust: (i % 7) / 7,
      waterfallDistance: 10 + i,
      waterfallPan: (i % 3) - 1,
    });
  }
  assert.equal(state.createdNodes, nodesAfterBuild, 'zero audio node allocation in update path');

  engine.updateSoundscape({ dayFactor: 1, waterfallDistance: 8, windStrength: 1, windGust: 0.9 });
  const dayState = engine.getState();
  assert.ok(dayState.layers.wind > 0);
  assert.ok(dayState.layers.lifeWater > 0);
  assert.equal(dayState.layers.cricket, 0);

  engine.updateSoundscape({ dayFactor: 0, waterfallDistance: 80, windStrength: 0.38, windGust: 0.4 });
  const nightState = engine.getState();
  assert.ok(nightState.layers.cricket > 0, 'night cricket bed gains');
  assert.ok(nightState.layers.lifeWater < dayState.layers.lifeWater, 'water fades when camera moves away');

  const muted = await engine.mute();
  assert.equal(muted.muted, true);
  assert.equal(muted.hasActiveGullTimer, false);
  assert.equal(activeTimers.size, 0);
  engine.dispose();
});

test('M2-5 soundEngine: unsupported audio degrades silently with soundscape updates', async () => {
  const engine = createSoundEngine(null, { AudioContextCtor: null });
  assert.equal(engine.supported, false);
  engine.updateSoundscape({ dayFactor: 0.2, tideLevel: -0.3, windStrength: 0.5, windGust: 0.2, waterfallDistance: 12 });
  const st = await engine.toggleMute();
  assert.equal(st.supported, false);
  assert.equal(st.contextState, 'uninitialized');
  engine.dispose();
});
