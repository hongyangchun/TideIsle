import test from 'node:test';
import assert from 'node:assert/strict';
import { createSoundEngine } from '../src/audio/soundEngine.js';

function createMockParam(initial = 0) {
  return {
    value: initial,
    cancelScheduledValues() {},
    setValueAtTime(v) { this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
    setTargetAtTime(v) { this.value = v; },
  };
}

function createMockAudioContextClass({ failResume = false, resumeDelayMs = 0 } = {}) {
  return class MockAudioContext {
    constructor() {
      this.state = 'suspended';
      this.sampleRate = 8000;
      this.currentTime = 0;
      this.destination = {};
      this.resumeCount = 0;
      this.suspendCount = 0;
    }

    createBuffer(channels, length) {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { getChannelData: (ch) => data[ch] };
    }

    createGain() {
      return { gain: createMockParam(1), connect(dest) { return dest; } };
    }

    createBiquadFilter() {
      return { type: 'lowpass', frequency: createMockParam(400), Q: createMockParam(1), connect(dest) { return dest; } };
    }

    createBufferSource() {
      return {
        buffer: null,
        loop: false,
        playbackRate: createMockParam(1),
        connect(dest) { return dest; },
        start() {},
        stop() {},
      };
    }

    createOscillator() {
      return {
        type: 'sine',
        frequency: createMockParam(440),
        connect(dest) { return dest; },
        start() {},
        stop() {},
      };
    }

    createStereoPanner() {
      return { pan: createMockParam(0), connect(dest) { return dest; } };
    }

    async resume() {
      this.resumeCount += 1;
      if (resumeDelayMs > 0) {
        await new Promise((r) => setTimeout(r, resumeDelayMs));
      }
      if (failResume) {
        throw new Error('NotAllowedError');
      }
      this.state = 'running';
    }

    async suspend() {
      this.suspendCount += 1;
      this.state = 'suspended';
    }

    async close() {
      this.state = 'closed';
    }
  };
}

test('createSoundEngine degrades gracefully when AudioContext is unsupported', async () => {
  const states = [];
  const engine = createSoundEngine((s) => states.push(s), { AudioContextCtor: null });
  assert.equal(engine.supported, false);
  const st = await engine.toggleMute();
  assert.equal(st.supported, false);
  assert.equal(st.contextState, 'uninitialized');
  engine.dispose();
});

test('createSoundEngine transitions cleanly between running and suspended and stops gull timer on mute', async () => {
  const activeTimers = new Set();
  let nextId = 1;
  const engine = createSoundEngine(null, {
    AudioContextCtor: createMockAudioContextClass(),
    setTimeoutFn: () => {
      const id = nextId;
      nextId += 1;
      activeTimers.add(id);
      return id;
    },
    clearTimeoutFn: (id) => {
      activeTimers.delete(id);
    },
  });

  const s1 = await engine.enable();
  assert.equal(s1.contextState, 'running');
  assert.equal(s1.muted, false);
  assert.equal(s1.hasActiveGullTimer, true);
  assert.equal(activeTimers.size, 1);

  const s2 = await engine.mute();
  assert.equal(s2.contextState, 'suspended');
  assert.equal(s2.muted, true);
  assert.equal(s2.hasActiveGullTimer, false);
  assert.equal(activeTimers.size, 0);

  engine.dispose();
});

test('createSoundEngine keeps muted=true when AudioContext.resume fails (e.g. blocked autoplay)', async () => {
  const engine = createSoundEngine(null, {
    AudioContextCtor: createMockAudioContextClass({ failResume: true }),
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
  });

  const st = await engine.handleFirstUserGesture();
  assert.equal(st.contextState, 'suspended');
  assert.equal(st.muted, true);
  assert.equal(st.hasActiveGullTimer, false);
  engine.dispose();
});

test('createSoundEngine serializes concurrent enable/toggleMute calls without races', async () => {
  const engine = createSoundEngine(null, {
    AudioContextCtor: createMockAudioContextClass({ resumeDelayMs: 8 }),
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
  });

  const [r1, r2] = await Promise.all([engine.enable(), engine.toggleMute()]);
  assert.equal(r1.contextState, 'running');
  assert.equal(r1.muted, false);
  assert.equal(r2.contextState, 'suspended');
  assert.equal(r2.muted, true);
  engine.dispose();
});
