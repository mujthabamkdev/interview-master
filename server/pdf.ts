import { Worker } from 'node:worker_threads';

const MAX_PARALLEL_PDF_PARSERS = 2;
const MAX_QUEUED_PDF_PARSERS = 8;
const PDF_TIMEOUT_MS = 5_000;
const MAX_TEXT_BYTES = 512 * 1024;

class PdfBusyError extends Error {
  readonly statusCode = 503;
  constructor() {
    super('PDF parsing is busy. Try again shortly.');
    this.name = 'PdfBusyError';
  }
}

class PdfTimeoutError extends Error {
  readonly statusCode = 400;
  constructor() {
    super('The PDF took too long to parse. Use a text-based PDF or paste your resume.');
    this.name = 'PdfTimeoutError';
  }
}

type Waiter = () => void;
let activeParsers = 0;
const waiting: Waiter[] = [];

/** Keep expensive PDF work out of the API event loop and cap parser concurrency. */
async function withParserSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeParsers >= MAX_PARALLEL_PDF_PARSERS) {
    if (waiting.length >= MAX_QUEUED_PDF_PARSERS) throw new PdfBusyError();
    await new Promise<void>(resolve => waiting.push(resolve));
  }
  activeParsers++;
  try { return await task(); }
  finally {
    activeParsers--;
    waiting.shift()?.();
  }
}

/**
 * Worker source intentionally has no access to request objects or application state.
 * Resource limits bound the worker heap and stack; the parent enforces a hard wall clock
 * timeout and terminates the worker on timeout or parser failure.
 */
const workerSource = `
  const { parentPort, workerData } = require('node:worker_threads');
  (async () => {
    let parser;
    try {
      const { PDFParse } = await import('pdf-parse');
      parser = new PDFParse({ data: Buffer.from(workerData) });
      const result = await parser.getText({ first: 20 });
      const text = typeof result?.text === 'string' ? result.text.slice(0, ${MAX_TEXT_BYTES}) : '';
      parentPort.postMessage({ ok: true, text });
    } catch {
      parentPort.postMessage({ ok: false });
    } finally {
      try { await parser?.destroy(); } catch { /* Worker is disposable. */ }
    }
  })();
`;

function runWorker(source: string, workerData: Buffer, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(source, {
      eval: true,
      workerData,
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
    });
    let settled = false;
    const finish = (error?: Error, text = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error); else resolve(text);
      void worker.terminate();
    };
    const timer = setTimeout(() => finish(new PdfTimeoutError()), timeoutMs);
    timer.unref();
    worker.once('message', (message: { ok?: boolean; text?: string }) => {
      if (message.ok !== true) finish(new Error('PDF parsing failed.'));
      else finish(undefined, message.text ?? '');
    });
    worker.once('error', () => finish(new Error('PDF parsing failed.')));
    worker.once('exit', code => {
      if (!settled && code !== 0) finish(new Error('PDF parsing failed.'));
    });
  });
}

async function parsePdfInWorker(data: Buffer, timeoutMs = PDF_TIMEOUT_MS): Promise<string> {
  return runWorker(workerSource, data, timeoutMs);
}

export async function parseResumePdf(data: Buffer): Promise<string> {
  return withParserSlot(() => parsePdfInWorker(data));
}

/** Small test seam; does not expose parser internals to the application. */
export const pdfTesting = {
  active: () => activeParsers,
  queued: () => waiting.length,
  withParserSlot,
  runWorker,
  parsePdfInWorker,
  limits: { maxParallel: MAX_PARALLEL_PDF_PARSERS, timeoutMs: PDF_TIMEOUT_MS },
};
