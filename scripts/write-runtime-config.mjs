import { mkdir, writeFile } from 'node:fs/promises';

const value = (process.env.INTERVIEW_API_BASE_URL || '').trim().replace(/\/$/, '');
if (value && !/^https?:\/\/[^\s/]+(?:\/[^\s]*)?$/.test(value)) throw new Error('INTERVIEW_API_BASE_URL must be an absolute http(s) URL.');
const output = 'dist/web/browser/runtime-config.js';
await mkdir('dist/web/browser', { recursive: true });
await writeFile(output, `window.__INTERVIEW_API_BASE__ = ${JSON.stringify(value)};\n`, 'utf8');
console.log(`Wrote ${output} for ${value ? 'remote API' : 'loopback/proxy API'}.`);
