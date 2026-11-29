import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { registerSpeechRoutes, speechStatus } from '../server/speech.js';

test('speech reserves its busy gate before checking readiness and releases it on failure', async () => {
  const app = Fastify();
  let started!: () => void;
  const checking = new Promise<void>(resolve => { started = resolve; });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let checks = 0;
  const unavailable: Awaited<ReturnType<typeof speechStatus>> = { ready: false, engine: 'whisper.cpp', message: 'Test speech is unavailable.', model: '/test/model', whisper: undefined, ffmpeg: undefined };
  await registerSpeechRoutes(app, async () => {
    checks++;
    started();
    await blocked;
    return unavailable;
  });
  const request = { method: 'POST' as const, url: '/api/speech/transcribe', payload: { base64: 'YWJj' } };
  const first = app.inject(request).then(response => response);
  try {
    await checking;
    const overlapping = await app.inject(request);
    assert.equal(overlapping.statusCode, 409);
    assert.equal(checks, 1, 'The second request must not start another readiness check.');
    release();
    assert.equal((await first).statusCode, 503);
    assert.equal((await app.inject(request)).statusCode, 503);
    assert.equal(checks, 2, 'An unavailable speech engine must release the busy gate.');
  } finally {
    release();
    await first;
    await app.close();
  }
});
