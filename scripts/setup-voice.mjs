import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const directory = resolve(process.env.INTERVIEW_DATA_DIR || '.data', 'models');
const source = 'https://huggingface.co/rhasspy/piper-voices/resolve/a6a610ca99eea18a5730d7db5b46ad129b80d5ac/en/en_US/lessac/medium/';
const files = [
  ['en_US-lessac-medium.onnx.json', 'efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0'],
  ['en_US-lessac-medium.onnx', '5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f'],
];

await mkdir(directory, { recursive: true, mode: 0o700 });
const staging = await mkdtemp(join(directory, '.piper-'));
try {
  console.log('Downloading the 63 MB Lessac female en-US voice model. Interviewer speech will be synthesized on this computer.');
  for (const [name, checksum] of files) {
    const response = await fetch(source + name, { signal: AbortSignal.timeout(90_000) });
    if (!response.ok) throw new Error(`Download failed for ${name} (${response.status}).`);
    const data = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(data).digest('hex') !== checksum) throw new Error(`Checksum mismatch for ${name}.`);
    await writeFile(join(staging, name), data, { mode: 0o600 });
  }
  for (const [name] of files) await rename(join(staging, name), join(directory, name));
  console.log('Lessac female en-US voice installed. Check connection in Interview Master to refresh voice availability.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await rm(staging, { recursive: true, force: true });
}
