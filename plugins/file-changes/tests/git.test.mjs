import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mergeFileChanges,
  parseNameStatus,
  parsePorcelainStatus,
  readGitDiff,
  readGitSnapshot,
} from '../git.js';

const BASE_OBJECT = '0123456789abcdef0123456789abcdef01234567';

function fakeSubprocess({ upstream = 'origin/main', originHead = 'origin/main' } = {}) {
  const calls = [];
  const subprocess = {
    async resolveExecutable(command) {
      assert.equal(command, 'git');
      return '/local/git';
    },
    spawn(spec) {
      calls.push(spec.argv);
      const args = spec.argv;
      const commandIndex = args.findIndex(value => ['rev-parse', 'symbolic-ref', 'status', 'diff'].includes(value));
      const command = args[commandIndex];
      const tail = args.slice(commandIndex + 1);
      let text = '';
      let exitCode = 0;

      if (command === 'rev-parse' && tail.includes('--show-toplevel')) text = '/repo';
      else if (command === 'rev-parse' && tail.includes('--symbolic-full-name')) {
        if (upstream === null) exitCode = 128;
        else text = upstream;
      } else if (command === 'rev-parse' && tail.includes('--verify')) text = BASE_OBJECT;
      else if (command === 'symbolic-ref' && tail.includes('refs/remotes/origin/HEAD')) {
        if (originHead === null) exitCode = 1;
        else text = originHead;
      } else if (command === 'symbolic-ref' && tail.includes('HEAD')) text = 'feature/review';
      else if (command === 'status') text = '## feature/review...origin/main [ahead 1]\0 M src/app.ts\0?? new file.txt\0';
      else if (command === 'diff' && tail.includes('--name-status')) text = 'M\0src/app.ts\0';
      else if (command === 'diff' && tail.includes('--no-index')) {
        text = 'diff --git a/new file.txt b/new file.txt\nnew file mode 100644\n+fresh\n';
        exitCode = 1;
      } else if (command === 'diff') text = 'diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n';
      else throw new Error(`Unexpected Git command: ${args.join(' ')}`);

      const reader = value => ({
        text: value,
        nextOffset: Buffer.byteLength(value),
        lossy: false,
      });
      return {
        collected: { stdout: { readFrom: () => reader(text) }, stderr: { readFrom: () => reader('') } },
        done: Promise.resolve({ exitCode, signal: null }),
        terminate() {},
        async waitForExit() { return true; },
      };
    },
  };
  return { subprocess, calls };
}

const services = subprocess => ({
  sessionId: 'session-test',
  sessions: { get: id => id === 'session-test' ? { id } : undefined },
  workingDirectory: { get: () => '/repo/subdir' },
  subprocess,
});

test('parses NUL-delimited status header and paths containing whitespace', () => {
  const parsed = parsePorcelainStatus('## main...origin/main\0 M src/space name.js\0?? new\tfile.txt\0');
  assert.equal(parsed.header, '## main...origin/main');
  assert.deepEqual(parsed.entries, [
    { code: ' M', path: 'src/space name.js' },
    { code: '??', path: 'new\tfile.txt' },
  ]);
});

test('parses name-status changes and merges untracked files', () => {
  const diff = parseNameStatus('M\0src/a.js\0D\0old.txt\0');
  assert.deepEqual(mergeFileChanges(diff, [{ code: '??', path: 'new file.txt' }]), [
    { path: 'new file.txt', status: '?', untracked: true },
    { path: 'old.txt', status: 'D', untracked: false },
    { path: 'src/a.js', status: 'M', untracked: false },
  ]);
});

test('reads tracked and untracked changes against the cached upstream without fetching', async () => {
  const { subprocess, calls } = fakeSubprocess();
  const snapshot = await readGitSnapshot(services(subprocess));
  assert.equal(snapshot.status, 'ready');
  assert.equal(snapshot.repositoryRoot, '/repo');
  assert.equal(snapshot.branch, 'feature/review');
  assert.equal(snapshot.base, 'origin/main');
  assert.equal(snapshot.baseKind, 'upstream');
  assert.deepEqual(snapshot.files.map(file => [file.path, file.status, file.untracked]), [
    ['new file.txt', '?', true],
    ['src/app.ts', 'M', false],
  ]);
  assert.equal(calls.some(argv => argv.includes('fetch') || argv.includes('pull')), false);
});

test('uses cached origin/HEAD when no branch upstream is configured', async () => {
  const { subprocess, calls } = fakeSubprocess({ upstream: null, originHead: 'origin/primary' });
  const snapshot = await readGitSnapshot(services(subprocess));

  assert.equal(snapshot.status, 'ready');
  assert.equal(snapshot.base, 'origin/primary');
  assert.equal(snapshot.baseKind, 'origin-head');
  assert.ok(calls.some(argv => argv.includes('refs/remotes/origin/HEAD')));
});

test('falls back to HEAD when neither cached upstream nor origin/HEAD is available', async () => {
  const { subprocess } = fakeSubprocess({ upstream: null, originHead: null });
  const snapshot = await readGitSnapshot(services(subprocess));

  assert.equal(snapshot.status, 'ready');
  assert.equal(snapshot.base, 'HEAD');
  assert.equal(snapshot.baseKind, 'head');
});

test('returns one verified per-file patch', async () => {
  const { subprocess } = fakeSubprocess();
  const patch = await readGitDiff({ ...services(subprocess), path: 'new file.txt' });
  assert.equal(patch.path, 'new file.txt');
  assert.match(patch.text, /^diff --git/m);
  assert.equal(patch.truncated, false);
});

test('rejects a path outside the repository before spawning Git', async () => {
  const { subprocess, calls } = fakeSubprocess();
  await assert.rejects(readGitDiff({ ...services(subprocess), path: '../outside.txt' }), /outside the repository/);
  assert.equal(calls.length, 0);
});
