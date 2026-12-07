import test from 'node:test';
import assert from 'node:assert/strict';
import { deviceVoiceId, naturalInterviewerVoices, selectInterviewerVoice } from '../src/app/interviewer-voice.js';
const voice = (name: string, lang = 'en-US', localService = true) => ({ name, lang, localService, voiceURI: name });

test('natural English choices are stable and the default prefers US English', () => {
  const voices = [voice('Daniel Premium', 'en-GB'), voice('Samantha Enhanced'), voice('Ava Premium', 'en-IN')];
  assert.equal(selectInterviewerVoice(voices)?.name, 'Samantha Enhanced');
  assert.deepEqual(naturalInterviewerVoices(voices), naturalInterviewerVoices([...voices].reverse()));
  assert.equal(selectInterviewerVoice([...voices].reverse())?.name, 'Samantha Enhanced');
});

test('every explicit eligible voice is selectable without changing locale or identity', () => {
  const voices = [voice('Samantha Enhanced'), voice('Daniel Premium', 'en-GB'), voice('Ava Neural', 'en-IN'), voice('Natural English', 'en_US')];
  for (const chosen of voices) assert.equal(selectInterviewerVoice(voices, chosen.voiceURI), chosen);
  assert.equal(deviceVoiceId({ name: 'Natural English', lang: 'en-GB', localService: true }), 'en-GB:Natural English');
});

test('unmarked, basic, robotic, novelty, remote and non-English voices are excluded even when selected', () => {
  const rejected = [voice('Samantha'), voice('Natural Basic'), voice('Premium Compact'), voice('Robot Neural'), voice('Zarvox Enhanced'), voice('Bubbles Premium'), voice('Natural Remote', 'en-US', false), voice('French Enhanced', 'fr-FR')];
  const allowed = voice('Natural English', 'en-IN');
  assert.deepEqual(naturalInterviewerVoices([...rejected, allowed]), [allowed]);
  for (const chosen of rejected) assert.equal(selectInterviewerVoice([...rejected, allowed], chosen.voiceURI), undefined, chosen.name);
  assert.equal(selectInterviewerVoice(rejected), undefined);
});

test('an explicitly missing voice never silently falls back to another natural voice', () => {
  assert.equal(selectInterviewerVoice([voice('Samantha Enhanced')], 'missing'), undefined);
});
