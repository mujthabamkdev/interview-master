import { open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { evaluateVersionChange } from './p2-quality-gate.js';

async function readCapture(path: string): Promise<unknown> {
  // Nonblocking open lets us reject FIFOs before reading, instead of waiting for a writer.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error('Invalid capture file.');
    const bytes = Buffer.alloc(4 * 1024 * 1024 + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = await file.read(bytes, count, bytes.length - count, null);
      if (!read.bytesRead) break;
      count += read.bytesRead;
    }
    if (count === bytes.length) throw new Error('Capture too large.');
    return JSON.parse(bytes.subarray(0, count).toString('utf8'));
  } finally { await file.close(); }
}

try {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args.some(arg => arg.startsWith('-'))) throw new Error('Two local files required.');
  const baseline = await readCapture(args[0]!), candidate = await readCapture(args[1]!);
  const report = evaluateVersionChange(baseline, candidate);
  console.log(JSON.stringify(report, null, 2));
  if (!report.gatePass) process.exitCode = 1;
} catch {
  console.error('Quality comparison failed. Supply two regular local JSON capture files, each at most 4 MiB, for the current evaluation suite. No provider was invoked.');
  process.exitCode = 1;
}
