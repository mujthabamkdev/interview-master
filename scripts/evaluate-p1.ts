import { open } from 'node:fs/promises';
import { evaluateCapture, exportEvaluationSuite } from './p1-evaluation.js';

try {
  const args = process.argv.slice(2);
  if (args.length !== 1) throw new Error('Usage: npm run evaluate:p1 -- --export | capture.json');
  if (args[0] === '--export') console.log(JSON.stringify(exportEvaluationSuite(), null, 2));
  else {
    const file = await open(args[0]!, 'r');
    let bytes: Buffer;
    try {
      if (!(await file.stat()).isFile()) throw new Error('Capture must be a regular JSON file.');
      // Bounded read even if the file grows after opening.
      bytes = Buffer.alloc(4 * 1024 * 1024 + 1);
      let count = 0;
      while (count < bytes.length) {
        const read = await file.read(bytes, count, bytes.length - count, null);
        if (!read.bytesRead) break;
        count += read.bytesRead;
      }
      if (count === bytes.length) throw new Error('Capture exceeds the 4 MiB limit.');
      bytes = bytes.subarray(0, count);
    } finally { await file.close(); }
    const report = evaluateCapture(JSON.parse(bytes.toString('utf8')));
    console.log(JSON.stringify(report, null, 2));
    if (!report.automatedPass || !report.reviewPass) process.exitCode = 1;
  }
} catch {
  // Never echo candidate/provider payloads or parser excerpts on failure.
  console.error('Evaluation failed. Use --export for the current suite; supply a valid, bounded p1-capture-v1 file with matching suite and prompt hashes. No provider was invoked.');
  process.exitCode = 1;
}
