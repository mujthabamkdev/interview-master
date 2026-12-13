import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const [major, minor, patch] = process.versions.node.split('.').map(Number);
if (major !== 22 || minor < 22 || (minor === 22 && patch < 3)) {
  console.error('Install Node.js 22.22.3 or a newer 22.x release, then open this launcher again.');
  process.exit(1);
}
if (existsSync('.env')) process.loadEnvFile('.env');
const port = Number(process.env.PORT || 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT must be between 1024 and 65535.');
const url = `http://127.0.0.1:${port}`;
const env = { ...process.env, INTERVIEW_REMOTE_MODE: '0', INTERVIEW_DEPLOYMENT: 'local', INTERVIEW_API_BASE_URL: '' };
const npmCli = process.env.npm_execpath || join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const npmCommand = args => existsSync(npmCli) ? command(process.execPath, [npmCli, ...args]) : command('npm', args);

function command(binary, args, options = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(binary, args, { cwd: root, env, stdio: 'inherit', ...options });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolveRun() : reject(new Error(`${binary} exited (${code ?? 'signal'}).`)));
  });
}
function openBrowser() {
  const [binary, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  const child = spawn(binary, args, { stdio: 'ignore' });
  child.once('error', () => console.log(`Open ${url} in your browser.`));
}
async function ready() {
  try {
    const response = await fetch(`${url}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(1000) });
    if (!response.ok) return false;
    const body = await response.json();
    return body.ok === true && body.host === 'loopback' && body.deployment === 'local' && body.storage === 'AES-256-GCM / SQLite';
  } catch { return false; }
}

try {
  if (await ready()) {
    console.log(`Opening the existing local Interview Master at ${url}. Stop it before launching a newly built version.`);
    openBrowser();
  } else {
    if (!existsSync(join(root, 'node_modules', '.package-lock.json'))) await npmCommand(['ci']);
    console.log('Building Interview Master for this computer…');
    await npmCommand(['run', 'build']);
    if (process.platform !== 'darwin' && !env.INTERVIEW_VAULT_KEY) {
      const directory = resolve(env.INTERVIEW_DATA_DIR || '.data');
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const keyPath = join(directory, 'local-vault.key');
      try { env.INTERVIEW_VAULT_KEY = (await readFile(keyPath, 'utf8')).trim(); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const key = randomBytes(32).toString('hex');
        await writeFile(keyPath, key + '\n', { flag: 'wx', mode: 0o600 });
        env.INTERVIEW_VAULT_KEY = key;
      }
      if (!/^[a-f\d]{64}$/i.test(env.INTERVIEW_VAULT_KEY)) throw new Error('The local vault key is invalid. Restore its secure backup before continuing.');
    }
    console.log(`Starting ${url}. Keep this window open. Unlock the local workspace, then choose Settings → AI & voice. Use Codex or Antigravity with Piper; offline Ollama models are optional.`);
    const server = spawn(process.execPath, ['dist/server/server/index.js'], { cwd: root, env, stdio: 'inherit' });
    let exited = false;
    server.once('error', error => { exited = true; console.error(error.message); process.exitCode = 1; });
    server.once('exit', code => { exited = true; if (code) process.exitCode = code; });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.kill(signal));
    for (let attempt = 0; attempt < 60 && !exited; attempt++) {
      if (await ready()) { openBrowser(); break; }
      await new Promise(resolveWait => setTimeout(resolveWait, 500));
      if (attempt === 59) console.log(`The service is still starting. Open ${url} when it is ready.`);
    }
  }
} catch (error) {
  console.error(`Local startup failed: ${error.message}`);
  process.exitCode = 1;
}
