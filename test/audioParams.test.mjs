import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateSeagullCallSpec,
  getOceanSoundParams,
  getSeagullCallIntervalMs,
} from '../src/data/audioParams.js';

test('getOceanSoundParams respects mute flag and scales masterGain with volume', () => {
  const mutedParams = getOceanSoundParams(0.8, 0.9, true);
  assert.equal(mutedParams.masterGain, 0);

  const quiet = getOceanSoundParams(0.5, 0.2, false);
  const loud = getOceanSoundParams(0.5, 0.9, false);
  assert.ok(loud.masterGain > quiet.masterGain);
  assert.ok(loud.deepLfoRateHz > 0 && loud.shoreLfoRateHz > 0);
});

test('getSeagullCallIntervalMs schedules more frequent calls during day than night', () => {
  const dayInterval = getSeagullCallIntervalMs(1.0, () => 0.5);
  const nightInterval = getSeagullCallIntervalMs(0.0, () => 0.5);
  assert.ok(dayInterval < nightInterval * 0.4, `expected day (${dayInterval}ms) << night (${nightInterval}ms)`);
});

test('generateSeagullCallSpec creates valid pitch-gliding notes and stereo pan', () => {
  const spec = generateSeagullCallSpec(0.8, () => 0.6);
  assert.ok(spec.pan >= -1 && spec.pan <= 1);
  assert.ok(spec.gain > 0);
  assert.ok(spec.notes.length >= 1);

  for (const note of spec.notes) {
    assert.ok(note.durationSec > 0.2);
    assert.ok(note.peakFreqHz > note.startFreqHz, 'gull cry should rise to peak');
    assert.ok(note.endFreqHz < note.peakFreqHz, 'gull cry should glide down at end');
  }
});
