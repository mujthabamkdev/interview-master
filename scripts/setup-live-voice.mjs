import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  console.error('Live voice setup requires an Apple Silicon Mac.');
  process.exit(1);
}

const root = resolve(process.env.INTERVIEW_DATA_DIR || '.data', 'live-voice');
const voiceSource = 'https://huggingface.co/samttran/personaplex-7b-v1-mlx-q4/resolve/0ecfa74df501193a20e32660b3baf46fd73fb982';
const voiceFiles = [
  ['model.q4.safetensors', '8ad8d5f0d6f1d181198e249ccd31931c64859ffa90006a85ade426a1128bb8bf'],
  ['tokenizer-e351c8d8-checkpoint125.safetensors', '09b782f0629851a271227fb9d36db65c041790365f11bbe5d3d59369cf863f50'],
  ['tokenizer_spm_32k_3.model', '78d4336533ddc26f9acf7250d7fb83492152196c6ea4212c841df76933f18d2d'],
  ['voices/NATM1.npz', '0b3aee752192554374e0bf23f55ac3e9c5173e6a7f75935cb0393c01a0057f99'],
  ['voices/NATF1.npz', 'b94e9ba4b754f1d2ef8fd9a417b3e136fcd80819bd02eb6c43ec3c0bcc75d4bb'],
  ['LICENSE-NVIDIA-Open-Model-License.txt', '408bdb73cb840c08e85d59ecc3c13a45abd88ef88096e6e96c96307e2e3c6987'],
  ['NOTICE', '7a4c9f54ad3ceb61827633015a140043cd28d878ac8d4cc412ee57fe82445c11'],
];
const captionModel = 'sherpa-onnx-nemo-streaming-fast-conformer-ctc-en-80ms-int8';
const captionFiles = [
  [`${captionModel}/model.int8.onnx`, 'bf402c371a293707e90413c5df85484c8bc3aaa7081289c0007aab5ee8ac8e22'],
  [`${captionModel}/tokens.txt`, '618dc110fc2213886b52e063ff42329bbdf37a266ca7705184090fa5f39f3131'],
];

async function verified(path, expected) {
  const hash = createHash('sha256');
  try {
    for await (const chunk of createReadStream(path)) hash.update(chunk);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  return hash.digest('hex') === expected;
}

async function installFile(file, expected, url) {
  const path = resolve(root, file);
  if (await verified(path, expected)) return;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const partial = `${path}.${process.pid}.part`;
  try {
    console.log(`Downloading ${file}`);
    execFileSync('/usr/bin/curl', ['-fLsS', '--retry', '2', '-o', partial, url], { stdio: 'inherit' });
    if (!await verified(partial, expected)) throw new Error(`Checksum mismatch: ${file}`);
    await rename(partial, path);
  } finally {
    await unlink(partial).catch(() => {});
  }
}

try {
  process.umask(0o077);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const venv = resolve(root, 'venv');
  const python = resolve(venv, 'bin/python');
  const runUv = args => execFileSync('uv', ['--no-config', ...args], { stdio: 'inherit' });
  runUv(['venv', '--allow-existing', '--python', '3.12', '--no-python-downloads', venv]);
  const pip = ['pip', 'install', '--python', python, '--index-url', 'https://pypi.org/simple'];
  runUv([...pip, '--no-deps', 'personaplex-mlx @ https://github.com/mu-hashmi/personaplex-mlx/archive/7b29cfc4d9110f6b9d831b141e62f3d16f0bbe77.tar.gz']);
  runUv([...pip, 'mlx==0.26.5', 'numpy==2.2.6', 'huggingface-hub==0.36.0', 'rustymimi==0.4.1', 'safetensors==0.6.2', 'sentencepiece==0.2.0', 'sherpa-onnx==2.0.3', 'onnxruntime==1.23.2', 'transformers==4.57.3']);

  console.log('Checking local voice and streaming caption models (about 5.5 GB on first install).');
  for (const [file, hash] of voiceFiles) await installFile(file, hash, `${voiceSource}/${file}?download=true`);
  const captionsReady = await Promise.all(captionFiles.map(([file, hash]) => verified(resolve(root, file), hash)));
  if (!captionsReady.every(Boolean)) {
    const archive = `${captionModel}.tar.bz2`;
    await installFile(archive, '479759fbd5c69c909e7175d7773105a1bfabf82fa533de68c546c89d85f234e8', `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${archive}?download=local`);
    execFileSync('/usr/bin/tar', ['-xjf', resolve(root, archive), '-C', root, ...captionFiles.map(([file]) => `${captionModel}/${file.split('/').at(-1)}`)], { stdio: 'inherit' });
  }
  await installFile('silero_vad.onnx', '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6', 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx');
  await installFile('smart-turn-v3.2-cpu.onnx', '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f', 'https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx');
  await writeFile(resolve(root, 'LICENSE-smart-turn.txt'), await readFile(new URL('../docs/licenses/smart-turn-BSD-2-Clause.txt', import.meta.url)), { mode: 0o600 });
  execFileSync(python, ['-I', '-c', 'from personaplex_mlx import models; import rustymimi, sherpa_onnx, onnxruntime; from transformers import WhisperFeatureExtractor'], { stdio: 'inherit' });
  await writeFile(resolve(root, 'installed'), 'personaplex-natf1-streaming-captions-smart-turn-v3.2\n', { mode: 0o600 });
  console.log('Live voice installed. Restart the local companion.');
} catch (error) {
  console.error(error.code === 'ENOENT' ? 'Install uv and Python 3.12 before running live voice setup.' : error.message);
  process.exitCode = 1;
}
