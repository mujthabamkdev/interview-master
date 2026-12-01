#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const usage = 'Usage: npm run test:vercel -- https://your-deployment.vercel.app\nOr set VERCEL_DEPLOYMENT_URL (VERCEL_URL is also supported).';

export async function verifyDeployment(candidate, fetchImpl = fetch) {
  if (!candidate) throw Object.assign(new Error(usage), { exitCode: 2 });

  const value = /^[a-z][a-z\d+.-]*:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
  let target;
  try {
    target = new URL(value);
  } catch {
    throw Object.assign(new Error(`Invalid deployment URL: ${candidate}`), { exitCode: 2 });
  }

  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
    throw Object.assign(new Error('Deployment URL must use http(s) and must not contain credentials.'), { exitCode: 2 });
  }

  target.hash = '';
  target.pathname = '/';
  target.search = '';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetchImpl(target, { redirect: 'follow', signal: controller.signal });
    const contentType = response.headers.get('content-type') || '';
    const html = await response.text();

    if (!response.ok) throw new Error(`returned HTTP ${response.status}`);
    if (!contentType.toLowerCase().includes('text/html')) throw new Error(`returned ${contentType || 'an unknown content type'}, not HTML`);

    const finalUrl = new URL(response.url || target.href);
    if (finalUrl.hostname === 'vercel.com' && /^\/login(?:\/|$)/.test(finalUrl.pathname)) {
      throw new Error('deployment is protected by Vercel Authentication; check it from an authorized session or provide an approved protection-bypass flow');
    }
    if (!/<app-root\b/i.test(html) || !/<title>\s*Interview Master\s*<\/title>/i.test(html)) {
      throw new Error('HTML does not look like the Interview Master Angular shell');
    }

    return { origin: finalUrl.origin, status: response.status };
  } catch (error) {
    const message = error?.name === 'AbortError' ? 'timed out after 15 seconds' : error?.message || String(error);
    throw new Error(`Vercel release verification failed for ${target.origin}: ${message}`, { cause: error });
  } finally {
    clearTimeout(timeout);
  }
}

async function main() {
  const candidate = process.argv[2] || process.env.VERCEL_DEPLOYMENT_URL || process.env.VERCEL_URL;
  try {
    const result = await verifyDeployment(candidate);
    console.log(`Vercel release verified on ${result.origin} (${result.status})`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.exitCode || 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
