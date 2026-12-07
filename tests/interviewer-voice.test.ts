import test from 'node:test';
import assert from 'node:assert/strict';
import { selectInterviewerVoice } from '../src/app/interviewer-voice.js';
const voice = (name: string, lang = 'en-US', localService = true) => ({ name, lang, localService, voiceURI: name });
test('default prefers a known female en-US voice over male and other locales', () => {
  const voices = [voice('Daniel Premium', 'en-GB'), voice('Alex Enhanced'), voice('Samantha'), voice('Ava Premium', 'en-IN')];
  assert.equal(selectInterviewerVoice(voices)?.name, 'Samantha');
  assert.equal(selectInterviewerVoice([...voices].reverse())?.name, 'Samantha');
});
test('en-US default locale outranks enhancement in other English locales', () => {
  assert.equal(selectInterviewerVoice([voice('Unknown'), voice('Natural Enhanced', 'en-IN')])?.name, 'Unknown');
});
test('explicit local English voice preferences win and remote or non-English voices never start', () => {
  const voices = [voice('Samantha'), voice('Daniel', 'en-GB'), voice('Remote', 'en-US', false), voice('French', 'fr-FR')];
  assert.equal(selectInterviewerVoice(voices, 'Daniel')?.name, 'Daniel');
  assert.equal(selectInterviewerVoice(voices, 'Remote')?.name, 'Samantha');
  assert.equal(selectInterviewerVoice(voices, 'missing')?.name, 'Samantha');
  assert.equal(selectInterviewerVoice(voices.slice(2)), undefined);
});
