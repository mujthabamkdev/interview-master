import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore, encryptBackup, decryptBackup } from '../server/store.js';
import { browserTestVersions, createArtifactRevision, recordArtifactCheck } from '../server/practice.js';
import { defaultProfile } from '../shared/seed.js';
import type { Interview, ModelResult } from '../shared/types.js';
import type { GenerateTurnInput } from '../server/providers.js';

const reply = (): ModelResult => ({ question: 'Explain the decision in this revision.', done: false, assessment: { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'Discussion only; no supported assessment.' } });
const settings = { stage: 'work_sample', persona: 'neutral', pressure: 'standard' } as const;
async function fixture(generate?: AppOptions['generate']) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 48));
  const inputs: GenerateTurnInput[] = [];
  const app = await buildApp({ store, staticRoot: false, env: { NODE_ENV: 'test' }, generate: async input => { inputs.push(structuredClone({ ...input, signal: undefined })); return generate ? generate(input) : reply(); } });
  const login = (await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} })).json();
  const owner = login.user.id, headers = { authorization: `Bearer ${login.accessToken}` };
  store.put(owner, 'profile', 'main', { ...defaultProfile, name: 'Candidate', role: 'Backend Engineer', confirmed: true });
  const save = (code: string, targetOwner = owner) => createArtifactRevision(store, targetOwner, { taskId: 'signals', kind: 'code', content: { code } });
  const call = (method: 'GET'|'POST', url: string, payload?: unknown) => app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  const start = async (artifactId?: string, stage: typeof settings.stage|'technical' = 'work_sample') => {
    const response = await call('POST', '/api/interviews', { provider: 'codex', round: 'coding', mode: 'learn', durationMinutes: 30, settings: { ...settings, stage }, ...(artifactId ? { artifactId } : {}) });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  };
  return { app, store, owner, inputs, save, call, start, close: async () => { await app.close(); store.close(); } };
}

test('live workbench sharing preserves exact answer revisions through replacement and encrypted restore', async () => {
  const f = await fixture(), restored = await fixture();
  try {
    const first = f.save('return "first";'), second = f.save('return "second";');
    const session = await f.start(first.id), url = `/api/interviews/${session.id}/work-sample`;
    assert.equal(session.turns[0].questionWorkSampleReference.contentHash, first.contentHash);
    const answer = await f.call('POST', `/api/interviews/${session.id}/turn`, { answer: 'I used a stable reconciliation key.' });
    assert.equal(answer.statusCode, 200, answer.body);
    assert.equal(answer.json().interview.turns[0].workSample.contentHash, first.contentHash);
    assert.equal((await f.call('POST', url, { artifactId: second.id })).statusCode, 409, 'Existing sharing requires compare-and-swap.');
    assert.equal((await f.call('POST', url, { artifactId: second.id, expectedContentHash: '0'.repeat(64) })).statusCode, 409);
    const changed = await f.call('POST', url, { artifactId: second.id, expectedContentHash: first.contentHash });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal(changed.json().interview.workSample.contentHash, second.contentHash);
    assert.equal(changed.json().interview.turns[0].workSample.contentHash, first.contentHash);
    assert.equal(changed.json().interview.turns[1].questionWorkSampleReference.contentHash, first.contentHash, 'An already generated question keeps its original reference.');
    assert.deepEqual(changed.json().interview.workSample.checks, [], 'A revision never inherits old execution results.');
    const next = await f.call('POST', `/api/interviews/${session.id}/turn`, { answer: 'I changed the reconciliation boundary.' });
    assert.equal(next.statusCode, 200, next.body);
    assert.equal(f.inputs.at(-1)?.workSample?.contentHash, second.contentHash, 'The interviewer receives the explicitly shared current revision.');
    assert.equal(next.json().interview.turns[1].workSample.contentHash, second.contentHash);
    assert.equal(next.json().interview.turns[1].questionWorkSampleReference.contentHash, first.contentHash);
    assert.equal(next.json().interview.turns[2].questionWorkSampleReference.contentHash, second.contentHash);
    assert.equal(next.json().interview.turns[0].workSample.contentHash, first.contentHash);
    await f.call('POST', `/api/interviews/${session.id}/complete`, {});
    assert.equal((await f.call('POST', url, { artifactId: first.id, expectedContentHash: second.contentHash })).statusCode, 409);
    const passphrase = 'workbench revisions portable archive phrase';
    const backup = await f.call('POST', '/api/export', { passphrase });
    assert.equal(backup.statusCode, 200, backup.body);
    const imported = await restored.call('POST', '/api/import', { passphrase, backup: backup.json() });
    assert.equal(imported.statusCode, 200, imported.body);
    const copy = (await restored.call('GET', `/api/interviews/${session.id}`)).json();
    assert.deepEqual(copy.turns.map((turn: { workSample?: { contentHash: string } }) => turn.workSample?.contentHash), [first.contentHash, second.contentHash, undefined]);
    assert.deepEqual(copy.turns.map((turn: Interview['turns'][number]) => turn.questionWorkSampleReference?.contentHash), [first.contentHash, first.contentHash, second.contentHash]);
    assert.equal(copy.turns[1].answer, 'I changed the reconciliation boundary.');
  } finally { await f.close(); await restored.close(); }
});

test('live sharing enforces ownership, stage, artifact integrity and missing historical provenance', async () => {
  const f = await fixture();
  try {
    const own = f.save('return 1;'), foreign = f.save('return 2;', 'another-owner');
    const session = await f.start(), url = `/api/interviews/${session.id}/work-sample`;
    assert.equal((await f.app.inject({ method: 'POST', url, payload: { artifactId: own.id } })).statusCode, 401);
    assert.equal((await f.call('POST', '/api/interviews/foreign-session/work-sample', { artifactId: own.id })).statusCode, 404);
    assert.equal((await f.call('POST', url, { artifactId: foreign.id })).statusCode, 404);
    const regular = await f.start(undefined, 'technical');
    assert.equal((await f.call('POST', `/api/interviews/${regular.id}/work-sample`, { artifactId: own.id })).statusCode, 400);
    const attached = await f.call('POST', url, { artifactId: own.id });
    assert.equal(attached.statusCode, 200, attached.body);
    const next = f.save('return 3;');
    f.store.put(f.owner, 'artifacts', next.id, { ...next, contentHash: '0'.repeat(64) });
    assert.equal((await f.call('POST', url, { artifactId: next.id, expectedContentHash: own.contentHash })).statusCode, 409);
    const legacy = attached.json().interview;
    delete legacy.turns[0].questionWorkSampleReference;
    legacy.turns[0].answer = 'Saved before per-turn work samples.';
    legacy.turns.push({ id: 'legacy-next', question: 'What changed?', at: legacy.updatedAt });
    f.store.put(f.owner, 'interviews', legacy.id, legacy);
    f.store.put(f.owner, 'artifacts', next.id, next);
    const updated = await f.call('POST', url, { artifactId: next.id, expectedContentHash: own.contentHash });
    assert.equal(updated.statusCode, 200, updated.body);
    assert.equal(updated.json().interview.turns[0].workSample, undefined, 'Historical absence remains unknown, never backfilled from the current sample.');
    assert.equal(updated.json().interview.turns[0].questionWorkSampleReference, undefined);
  } finally { await f.close(); }
});

test('sharing cannot race generation or change the sample attached to a retryable answer', async () => {
  let entered!: () => void, finish!: (value: ModelResult) => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const pendingResult = new Promise<ModelResult>(resolve => { finish = resolve; });
  const f = await fixture(input => { if (!input.turns.length) return Promise.resolve(reply()); entered(); return pendingResult; });
  try {
    const first = f.save('return 1;'), second = f.save('return 2;'), session = await f.start(first.id);
    const pending = f.call('POST', `/api/interviews/${session.id}/turn`, { answer: 'This is my saved explanation.' }).then(value => value);
    await started;
    const update = { artifactId: second.id, expectedContentHash: first.contentHash }, url = `/api/interviews/${session.id}/work-sample`;
    assert.equal((await f.call('POST', url, update)).statusCode, 409);
    finish({ ...reply(), question: '' }); // Inconsistent provider output keeps the answer retryable.
    const failed = await pending;
    assert.ok(failed.json().recoverableError);
    assert.equal((await f.call('POST', url, update)).statusCode, 409);
    assert.equal((await f.call('GET', `/api/interviews/${session.id}`)).json().turns[0].workSample.contentHash, first.contentHash);
  } finally { finish(reply()); await f.close(); }
});

test('answers before the first shared sample remain unattached after later revision changes', async () => {
  const f = await fixture();
  try {
    const session = await f.start(), first = f.save('return 1;'), second = f.save('return 2;');
    assert.equal(session.turns[0].questionWorkSampleReference, null, 'New questions explicitly record that no artifact was attached.');
    const url = `/api/interviews/${session.id}/work-sample`;
    await f.call('POST', `/api/interviews/${session.id}/turn`, { answer: 'First I explained without sharing code.' });
    assert.equal((await f.call('POST', url, { artifactId: first.id })).statusCode, 200);
    await f.call('POST', `/api/interviews/${session.id}/turn`, { answer: 'Now I can explain the first code revision.' });
    const result = await f.call('POST', url, { artifactId: second.id, expectedContentHash: first.contentHash });
    assert.equal(result.statusCode, 200, result.body);
    assert.equal(result.json().interview.turns[0].workSample, undefined);
    assert.equal(result.json().interview.turns[1].workSample.contentHash, first.contentHash);
    assert.equal(result.json().interview.turns[1].questionWorkSampleReference, null);
    assert.equal(result.json().interview.workSample.contentHash, second.contentHash);
  } finally { await f.close(); }
});

test('question generation, answer snapshots and refreshed same-content checks remain distinct', async () => {
  const f = await fixture();
  try {
    const first = createArtifactRevision(f.store,f.owner,{taskId:'dedupe',kind:'code',content:{code:'return "original evidence";'}});
    const checked = recordArtifactCheck(f.store, f.owner, first.id, { testVersion:browserTestVersions().dedupe, environment:'browser-reported', results:[{name:'Synthetic candidate-reported assertion',passed:false}], error:'Synthetic browser check failure.' });
    const session = await f.start(checked.id), initial = session.turns[0].questionWorkSampleReference;
    assert.equal(initial.checks.length, 1);
    assert.equal(initial.checks[0].codeHash, checked.contentHash);
    const unshared = createArtifactRevision(f.store,f.owner,{taskId:'dedupe',kind:'code',content:{code:'return "saved but not shared";'}});
    assert.notEqual(unshared.contentHash, checked.contentHash);
    const resumed = (await f.call('GET', `/api/interviews/${session.id}`)).json();
    assert.equal(resumed.workSample.contentHash, checked.contentHash, 'Saving in the workbench does not share a revision.');
    assert.deepEqual(resumed.turns[0].questionWorkSampleReference, initial);
    const rechecked = recordArtifactCheck(f.store, f.owner, checked.id, { testVersion:browserTestVersions().dedupe, environment:'browser-reported', results:[{name:'Synthetic revised browser report',passed:true}] });
    assert.equal(rechecked.checks.length, 2);
    const url=`/api/interviews/${session.id}/work-sample`;
    const shared = await f.call('POST', url, {artifactId:checked.id,expectedContentHash:checked.contentHash});
    assert.equal(shared.statusCode, 200, shared.body);
    assert.equal(shared.json().interview.workSample.checks.length, 2);
    assert.deepEqual(shared.json().interview.turns[0].questionWorkSampleReference, initial, 'Explicit check refresh does not rewrite the question context.');
    const answered = await f.call('POST', `/api/interviews/${session.id}/turn`, {answer:'I treat the second result as a browser report only.'});
    assert.equal(answered.statusCode, 200, answered.body);
    const turns=answered.json().interview.turns;
    assert.deepEqual(turns[0].questionWorkSampleReference, initial);
    assert.equal(turns[0].workSample.checks.length, 2, 'The answer assessment pins the explicitly shared check set.');
    assert.equal(turns[1].questionWorkSampleReference.checks.length, 2);
    assert.equal(f.inputs.at(-1)?.turns[0].questionWorkSampleReference?.checks.length, 1);
    assert.equal(f.inputs.at(-1)?.turns[0].workSample?.checks.length, 2);
    assert.equal(f.inputs.at(-1)?.workSample?.checks.length, 2);
  } finally { await f.close(); }
});

test('encrypted import preserves unknown attribution and rejects forged question check references atomically', async () => {
  const f = await fixture(), restored=await fixture();
  try {
    const artifact=f.save('return "archive evidence";'), session=await f.start(artifact.id);
    const legacy=structuredClone(session);delete legacy.turns[0].questionWorkSampleReference;
    legacy.id='legacy-deep-dive';f.store.put(f.owner,'interviews',legacy.id,legacy);
    const passphrase='deep dive question provenance archive';
    const backup=await f.call('POST','/api/export',{passphrase});assert.equal(backup.statusCode,200,backup.body);
    const archive=await decryptBackup(backup.json(),passphrase) as {interviews:Interview[]};
    assert.equal((await restored.call('POST','/api/import',{passphrase,backup:backup.json()})).statusCode,200);
    assert.equal((await restored.call('GET',`/api/interviews/${legacy.id}`)).json().turns[0].questionWorkSampleReference,undefined);
    const forged=archive.interviews.find(item=>item.id===session.id)!.turns[0].questionWorkSampleReference!;
    forged.checks.push({codeHash:'0'.repeat(64),testVersion:browserTestVersions().dedupe,environment:'browser-reported'});
    const rejected=await restored.call('POST','/api/import',{passphrase,backup:await encryptBackup(archive,passphrase)});
    assert.equal(rejected.statusCode,400,rejected.body);
    assert.deepEqual((await restored.call('GET',`/api/interviews/${session.id}`)).json().turns[0].questionWorkSampleReference,session.turns[0].questionWorkSampleReference,'Invalid import must not replace the existing transcript.');
  } finally { await f.close(); await restored.close(); }
});
