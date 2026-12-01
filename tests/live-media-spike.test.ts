import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { initialMediaState, reduceMediaEvent, validateMediaCapabilities, type MediaCapabilities } from '../shared/media-contract.js';

const exec = promisify(execFile);

test('media capability contract rejects false streaming claims', () => {
  const capabilities: MediaCapabilities = {
    provider: 'fixture', transport: 'http-batch', streamingAudioIn: true, streamingAudioOut: false, streamingTranscript: false,
    semanticTurnDetection: true, bargeIn: true, cancellation: false, reconnect: false, languages: ['en'], voices: ['fixture'],
    maxSessionSeconds: 60, maxConcurrentSessions: 1, audioDestination: 'companion', transcriptDestination: 'companion', recording: 'disabled',
  };
  assert.deepEqual(validateMediaCapabilities(capabilities), [
    'http-batch cannot claim streaming media', 'barge-in requires streaming audio out and cancellation', 'semantic turn detection requires streaming transcripts',
  ]);
});

test('media reducer preserves turn identity and makes cancellation terminal for the current turn', () => {
  let state = initialMediaState();
  state = reduceMediaEvent(state, { type: 'prepare' });
  state = reduceMediaEvent(state, { type: 'listen', turnId: 'one' });
  state = reduceMediaEvent(state, { type: 'transcript', turnId: 'other', text: 'stale', final: true });
  assert.equal(state.transcript, '');
  state = reduceMediaEvent(state, { type: 'transcript', turnId: 'one', text: 'answer', final: true });
  state = reduceMediaEvent(state, { type: 'think', turnId: 'one' });
  state = reduceMediaEvent(state, { type: 'speak', turnId: 'one' });
  state = reduceMediaEvent(state, { type: 'barge-in', turnId: 'one' });
  assert.equal(state.phase, 'listening');
  state = reduceMediaEvent(state, { type: 'cancel', reason: 'candidate stopped' });
  assert.equal(state.cancelled, true);
  assert.equal(reduceMediaEvent(state, { type: 'speak', turnId: 'one' }).phase, 'idle');
});

test('no-credential media spike reports measured local dispatch and unverified provider capabilities', async () => {
  const { stdout } = await exec(process.execPath, ['scripts/live-media-spike.mjs'], { cwd: process.cwd(), env: { ...process.env, MEDIA_SPIKE_SESSIONS: '4' } });
  const report = JSON.parse(stdout);
  assert.equal(report.mode, 'local-deterministic-state-spike');
  assert.equal(report.sessions, 4);
  assert.equal(report.transitions, 32);
  assert.ok(report.measured.elapsedMs >= 0);
  assert.equal(report.providerChecks.streamingAudio, 'unverified');
  assert.equal(report.cancellation.postCancelAudio, 'discarded');
});

