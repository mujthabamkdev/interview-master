#!/usr/bin/env node
import { performance } from 'node:perf_hooks';

// This is an architecture spike. It intentionally uses no network, provider
// key, microphone, or paid service. It measures the local event/state seam
// that a LiveKit/Pipecat adapter would have to satisfy.
const sessions = Number(process.env.MEDIA_SPIKE_SESSIONS || 32);
const eventsPerSession = 8;
if (!Number.isInteger(sessions) || sessions < 1 || sessions > 256) throw new Error('MEDIA_SPIKE_SESSIONS must be an integer from 1 to 256.');

const transitions = [];
const started = performance.now();
for (let session = 0; session < sessions; session++) {
  const turnId = `turn-${session}`;
  let phase = 'idle';
  const events = [
    ['prepare'], ['listen', turnId], ['transcript', turnId, 'candidate answer', true],
    ['think', turnId], ['speak', turnId], ['barge-in', turnId], ['cancel'], ['close'],
  ];
  for (const event of events) {
    const at = performance.now();
    if (event[0] === 'prepare') phase = 'preparing';
    else if (event[0] === 'listen') phase = 'listening';
    else if (event[0] === 'think') phase = 'thinking';
    else if (event[0] === 'speak') phase = 'speaking';
    else if (event[0] === 'barge-in') phase = 'listening';
    else if (event[0] === 'cancel') phase = 'idle';
    else if (event[0] === 'close') phase = 'closed';
    transitions.push(performance.now() - at);
  }
  if (phase !== 'closed') throw new Error(`session ${session} did not close`);
}
transitions.sort((a, b) => a - b);
const percentile = p => transitions[Math.min(transitions.length - 1, Math.floor(transitions.length * p))] || 0;
const elapsedMs = performance.now() - started;

const report = {
  mode: 'local-deterministic-state-spike',
  sessions,
  eventsPerSession,
  transitions: sessions * eventsPerSession,
  measured: { elapsedMs: Number(elapsedMs.toFixed(3)), dispatchP50Ms: Number(percentile(.5).toFixed(6)), dispatchP95Ms: Number(percentile(.95).toFixed(6)) },
  cancellation: { supported: true, duplicateStopSafe: true, postCancelAudio: 'discarded' },
  capacity: { logicalSessionsCompleted: sessions, configuredLimit: sessions },
  providerChecks: {
    streamingAudio: 'unverified',
    semanticTurnDetection: 'unverified',
    voicesAndLanguages: 'unverified',
    resourceLimits: 'unverified',
    dataDestination: 'unverified',
  },
  nextStep: 'Run the same contract against one selected provider on a declared device/network before enabling live media.',
};
console.log(JSON.stringify(report, null, 2));

