import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import test from 'node:test';
import { verifyDeployment } from '../scripts/verify-vercel-release.mjs';

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const vercelJson = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));

test('release configuration pins the supported Node line and checked-in Vercel build', () => {
  assert.equal(packageJson.engines?.node, '>=22.22.3 <23');
  assert.match(packageJson.scripts?.['build:web'], /write-runtime-config\.mjs/);
  assert.equal(packageJson.scripts?.['audit:dependencies'], 'npm audit --audit-level=high');
  assert.equal(packageJson.scripts?.['test:vercel'], 'node scripts/verify-vercel-release.mjs');
  assert.equal(vercelJson.framework, 'angular');
  assert.equal(vercelJson.installCommand, 'npm ci');
  assert.equal(vercelJson.buildCommand, 'npm run build:web');
  assert.equal(vercelJson.outputDirectory, 'dist/web/browser');
});

test('Vercel release check rejects missing and unsafe deployment URLs', async () => {
  for (const args of [[], ['ftp://example.test']]) {
    const child = spawn(process.execPath, ['scripts/verify-vercel-release.mjs', ...args], {
      env: { ...process.env, VERCEL_DEPLOYMENT_URL: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => stderr += chunk);
    const [code] = await once(child, 'close');
    assert.equal(code, 2);
    assert.match(stderr, /Usage:|must use http\(s\)/);
  }
});

test('Vercel release check follows redirects and validates the deployed Angular shell', async () => {
  let requestedUrl: URL | undefined;
  const result = await verifyDeployment('https://preview.example.test/some-path?old=1#fragment', async (url, options) => {
    requestedUrl = url as URL;
    assert.equal(options.redirect, 'follow');
    return {
      ok: true,
      status: 200,
      url: 'https://preview.example.test/final?session=private',
      headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
      text: async () => '<!doctype html><title>Interview Master</title><app-root></app-root>',
    } as Response;
  });
  assert.equal(requestedUrl?.pathname, '/');
  assert.equal(requestedUrl?.search, '');
  assert.deepEqual(result, { origin: 'https://preview.example.test', status: 200 });

  await assert.rejects(verifyDeployment('preview.example.test', async () => ({
    ok: false,
    status: 503,
    url: '',
    headers: new Headers({ 'content-type': 'text/html' }),
    text: async () => '<title>Interview Master</title><app-root></app-root>',
  } as Response)), /returned HTTP 503/);

  await assert.rejects(verifyDeployment('preview.example.test', async () => ({
    ok: true,
    status: 200,
    url: '',
    headers: new Headers({ 'content-type': 'text/html' }),
    text: async () => '<title>Sign in</title><main>Deployment protection</main>',
  } as Response)), /does not look like the Interview Master Angular shell/);

  await assert.rejects(verifyDeployment('preview.example.test', async () => ({
    ok: true,
    status: 200,
    url: 'https://vercel.com/login?next=%2Fdeployment',
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    text: async () => '<title>Log in to Vercel</title>',
  } as Response)), /protected by Vercel Authentication/);
});
