const MAX_FILES = 400;
const MAX_STATUS_BYTES = 1024 * 1024;
const MAX_DIFF_BYTES = 256 * 1024;
const COMMAND_TIMEOUT_MS = 10_000;
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;

function outputOf(handle, stream) {
  return handle.collected[stream]?.readFrom(0) ?? { text: '', nextOffset: 0, lossy: false };
}

/** Run Git as an argv-only, bounded, read-only subprocess. */
async function runGit(subprocess, executable, cwd, args, maxBytes = MAX_STATUS_BYTES, acceptedExitCodes = [0], callerSignal) {
  const timeoutSignal = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal;
  let handle;
  try {
    handle = subprocess.spawn({
      argv: [
        executable,
        '--no-pager',
        '-c', 'core.fsmonitor=false',
        '-c', 'core.quotepath=false',
        ...args,
      ],
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes },
        stderr: { maxBytes: 16 * 1024 },
      },
      graceMs: 750,
      signal,
    });
    const outcome = await handle.done;
    const stdout = outputOf(handle, 'stdout');
    const stderr = outputOf(handle, 'stderr').text;
    if (!acceptedExitCodes.includes(outcome.exitCode)) {
      return { ok: false, exitCode: outcome.exitCode, stdout, stderr };
    }
    return { ok: true, exitCode: outcome.exitCode, stdout, stderr };
  } catch (error) {
    if (callerSignal?.aborted) throw error;
    const message = timeoutSignal.aborted
      ? 'Git did not finish within the local command limit.'
      : error instanceof Error ? error.message : String(error);
    throw new Error(message);
  }
}

/** Parse `git status --porcelain=v1 -z`, including its NUL-terminated branch header. */
export function parsePorcelainStatus(text) {
  const records = text.split('\0').filter(Boolean);
  let header = '';
  if (records[0]?.startsWith('## ')) {
    const firstRecord = records.shift();
    const newline = firstRecord.indexOf('\n');
    header = newline < 0 ? firstRecord : firstRecord.slice(0, newline);
    if (newline >= 0 && firstRecord.slice(newline + 1)) records.unshift(firstRecord.slice(newline + 1));
  }
  const entries = records.map(record => ({
    code: record.slice(0, 2),
    path: record.slice(3),
  })).filter(entry => entry.path.length > 0);
  return { header, entries };
}

/** Parse the NUL-delimited output of `git diff --name-status --no-renames -z`. */
export function parseNameStatus(text) {
  const fields = text.split('\0');
  const changes = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const status = fields[index];
    const path = fields[index + 1];
    if (!status || !path) continue;
    changes.push({ path, status: status[0], untracked: false });
  }
  return changes;
}

function statusFromPorcelain(code) {
  if (code.includes('A')) return 'A';
  if (code.includes('D')) return 'D';
  if (code.includes('T')) return 'T';
  if (code.includes('U')) return 'U';
  if (code.includes('M')) return 'M';
  return 'M';
}

/** Merge the upstream diff with the working-tree-only untracked/conflict records. */
export function mergeFileChanges(diffChanges, statusEntries) {
  const byPath = new Map(diffChanges.map(change => [change.path, change]));
  for (const entry of statusEntries) {
    if (entry.code === '??') {
      byPath.set(entry.path, { path: entry.path, status: '?', untracked: true });
    } else if (!byPath.has(entry.path) && /U|A|D|M|T/.test(entry.code)) {
      byPath.set(entry.path, {
        path: entry.path,
        status: statusFromPorcelain(entry.code),
        untracked: false,
      });
    }
  }
  return [...byPath.values()].sort((left, right) =>
    left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' }));
}

function unavailable(reason) {
  return { status: 'unavailable', reason };
}

/** Read a Session's current repository using only its local Git database and cached refs. */
export async function readGitSnapshot({ sessionId, sessions, workingDirectory, subprocess, signal }) {
  const session = sessions.get(sessionId);
  if (session === undefined) return unavailable('session-closed');

  let directory;
  try {
    directory = workingDirectory.get(session);
  } catch {
    return unavailable('workspace-unavailable');
  }

  let executable;
  try {
    const resolveSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(3000)])
      : AbortSignal.timeout(3000);
    executable = await subprocess.resolveExecutable('git', undefined, resolveSignal);
  } catch {
    if (signal?.aborted) throw new Error('Git request was cancelled.');
    return unavailable('git-unavailable');
  }
  const run = (cwd, args, maxBytes = MAX_STATUS_BYTES, acceptedExitCodes = [0]) =>
    runGit(subprocess, executable, cwd, args, maxBytes, acceptedExitCodes, signal);

  const rootResult = await run(directory, ['rev-parse', '--show-toplevel'], 4096);
  if (!rootResult.ok) return { status: 'not-git', directory };
  const repositoryRoot = rootResult.stdout.text.trim();
  if (!repositoryRoot) return { status: 'not-git', directory };

  const [statusResult, branchResult, upstreamResult] = await Promise.all([
    run(repositoryRoot, ['status', '--porcelain=v1', '--branch', '--untracked-files=all', '--no-renames', '-z']),
    run(repositoryRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD'], 4096, [0, 1]),
    run(repositoryRoot, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], 4096, [0, 128]),
  ]);

  if (!statusResult.ok || statusResult.stdout.lossy) {
    return unavailable('status-too-large');
  }

  let base = upstreamResult.ok ? upstreamResult.stdout.text.trim() : '';
  let baseKind = base ? 'upstream' : 'head';
  if (!base) {
    const originHead = await run(repositoryRoot,
      ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], 4096, [0, 1]);
    if (originHead.ok) {
      base = originHead.stdout.text.trim();
      if (base) baseKind = 'origin-head';
    }
  }

  let baseObject = 'HEAD';
  if (base) {
    const resolved = await run(repositoryRoot,
      ['rev-parse', '--verify', '--quiet', '--end-of-options', `${base}^{commit}`], 4096, [0, 1, 128]);
    const candidate = resolved.ok ? resolved.stdout.text.trim() : '';
    if (OBJECT_ID.test(candidate)) baseObject = candidate;
    else {
      base = '';
      baseKind = 'head';
    }
  }

  const diffResult = await run(repositoryRoot, [
    'diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', baseObject, '--',
  ]);
  if (!diffResult.ok || diffResult.stdout.lossy) return unavailable('diff-too-large');

  const status = parsePorcelainStatus(statusResult.stdout.text);
  const changes = mergeFileChanges(parseNameStatus(diffResult.stdout.text), status.entries);
  const branch = branchResult.ok ? branchResult.stdout.text.trim() : '';

  return {
    status: 'ready',
    repositoryRoot,
    branch: branch || '(detached HEAD)',
    base: base || 'HEAD',
    baseKind,
    files: changes.slice(0, MAX_FILES),
    totalFiles: changes.length,
    truncated: changes.length > MAX_FILES,
    baseObject,
  };
}

/** Return one text diff after rechecking that the requested path is still changed. */
export async function readGitDiff({ sessionId, path, sessions, workingDirectory, subprocess, signal }) {
  if (typeof path !== 'string' || path.length === 0 || path.includes('\0') || path.startsWith('/')) {
    throw new Error('Choose a relative path from the changed-files list.');
  }
  if (path.split('/').some(part => part === '..')) {
    throw new Error('The requested path is outside the repository.');
  }

  const snapshot = await readGitSnapshot({ sessionId, sessions, workingDirectory, subprocess, signal });
  if (snapshot.status !== 'ready') throw new Error('The repository is no longer available. Refresh the file list.');
  const change = snapshot.files.find(file => file.path === path);
  if (change === undefined) throw new Error('That file is no longer in the changed-files list. Refresh and try again.');

  const resolveSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(3000)])
    : AbortSignal.timeout(3000);
  const executable = await subprocess.resolveExecutable('git', undefined, resolveSignal);
  const args = change.untracked
    ? ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', '--', '/dev/null', path]
    : ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3', snapshot.baseObject, '--', path];
  const result = await runGit(subprocess, executable, snapshot.repositoryRoot, args, MAX_DIFF_BYTES, [0, 1], signal);
  if (!result.ok) throw new Error('Git could not read this file diff. Refresh the list and try again.');

  return {
    path,
    text: result.stdout.text || (result.stderr ? 'No text diff is available for this file.' : ''),
    truncated: result.stdout.lossy,
  };
}
