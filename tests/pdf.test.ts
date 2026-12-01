import test from 'node:test';
import assert from 'node:assert/strict';
import { pdfTesting } from '../server/pdf.js';

test('PDF worker parser fails malformed input off the API thread', async () => {
  await assert.rejects(pdfTesting.parsePdfInWorker(Buffer.from('%PDF-1.4\ninvalid'), 3_000), /PDF parsing failed/);
});

test('PDF worker has a hard timeout and gets terminated', async () => {
  const workerSource = `const { parentPort } = require('node:worker_threads'); setInterval(() => parentPort.postMessage({ ok: true, text: 'late' }), 1000);`;
  await assert.rejects(pdfTesting.runWorker(workerSource, Buffer.alloc(0), 30), /took too long/);
});

test('PDF parser concurrency stays bounded and rejects excess queued work', async () => {
  const { withParserSlot, limits } = pdfTesting;
  let active = 0;
  let peak = 0;
  const slow = () => withParserSlot(async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 40));
    active--;
  });
  const requests = Array.from({ length: limits.maxParallel + 8 }, slow);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(pdfTesting.active(), limits.maxParallel);
  assert.equal(pdfTesting.queued(), 8);
  await assert.rejects(withParserSlot(async () => undefined), /busy/i);
  await Promise.all(requests);
  assert.equal(peak, limits.maxParallel);
  assert.equal(pdfTesting.active(), 0);
  assert.equal(pdfTesting.queued(), 0);
});
