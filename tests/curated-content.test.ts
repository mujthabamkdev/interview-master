import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildApp, type AppOptions } from '../server/index.js';
import { VaultStore } from '../server/store.js';
import { rolePacks } from '../server/role-packs.js';
import type { Interview } from '../shared/types.js';

const opening = async () => ({
  question: 'What risk would you test first, and what would pass look like?',
  done: false as const,
  assessment: {
    status: 'not_assessed' as const,
    strengths: [],
    improvements: [],
    evidence: [],
    nextExercise: '',
    rubricVersion: 'interview-v1',
    reason: 'No answer has been submitted.',
  },
});

async function fixture(options: Partial<AppOptions> = {}) {
  const store = new VaultStore(':memory:', Buffer.alloc(32, 71));
  const app = await buildApp({ store, env: { NODE_ENV: 'test' }, staticRoot: false, generate: opening, ...options });
  const login = await app.inject({ method: 'POST', url: '/api/auth/local', payload: {} });
  const headers = { authorization: `Bearer ${login.json().accessToken}` };
  const owner = login.json().user.id as string;
  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  const confirmProfile = async (role = 'QA Engineer') => {
    const current = (await call('GET', '/api/profile')).json();
    const response = await call('PUT', '/api/profile', {
      ...current,
      name: 'Curated Content Candidate',
      role,
      targetDate: '2027-04-01',
      weeklyHours: 5,
      confirmed: true,
    });
    assert.equal(response.statusCode, 200, response.body);
  };
  return { app, store, owner, headers, call, confirmProfile, close: async () => { await app.close(); store.close(); } };
}

const storyPayload = (overrides: Record<string, unknown> = {}) => ({
  title: 'Nightly regression investigation',
  situation: 'The nightly regression failed.',
  task: 'I compared the failing trace with the last passing run.',
  action: 'I added a deterministic clock fixture.',
  ownership: 'I maintained the test suite.',
  tradeoffs: 'The fixture avoids adding a real delay.',
  competencies: ['behavioral.ownership.v1'],
  sourceQuote: 'The nightly regression failed. I compared the failing trace with the last passing run. I added a deterministic clock fixture. I maintained the test suite. The fixture avoids adding a real delay.',
  confirmed: false,
  ...overrides,
});

test('role-pack API selects QA content and guided interviews retain immutable role-content snapshots', async () => {
  const source = await fixture();
  const target = await fixture();
  const qaPack = rolePacks.find(pack => pack.id === 'quality-engineering')!;
  const flakeCompetency = qaPack.competencies.find(item => item.id === 'quality.flakiness.v1')!;
  const originalReviewedAt = qaPack.reviewedAt;
  const originalTitle = flakeCompetency.title;
  const originalItemEvidence = flakeCompetency.questionItems![0]!.expectedObservableEvidence[0]!;
  try {
    await source.confirmProfile();
    const catalog = await source.call('GET', '/api/role-packs');
    assert.equal(catalog.statusCode, 200, catalog.body);
    assert.ok(catalog.json().selected.some((pack: { id: string }) => pack.id === 'quality-engineering'));
    const returnedFlake = catalog.json().packs.find((pack: { id: string }) => pack.id === 'quality-engineering')
      .competencies.find((item: { id: string }) => item.id === 'quality.flakiness.v1');
    assert.equal(returnedFlake.stage, 'technical');
    assert.equal(returnedFlake.provenance.kind, 'original');
    assert.ok(returnedFlake.provenance.sourceUrl);
    assert.equal(catalog.json().companyProcessGuides[0].id, 'company-process-research.v1');
    assert.equal(catalog.json().companyProcessGuides[0].provenance.companyFactsIncluded, false);

    const created = await source.call('POST', '/api/interviews', {
      provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30,
    });
    assert.equal(created.statusCode, 200, created.body);
    const saved = created.json() as Interview;
    const originalSnapshot = structuredClone(saved.contentSnapshot);
    assert.equal(originalSnapshot?.version, 'role-content-snapshot-v1');
    const snapshottedPack = originalSnapshot?.packs.find(pack => pack.id === 'quality-engineering');
    const snapshottedCompetency = snapshottedPack?.competencies.find(item => item.id === 'quality.flakiness.v1');
    assert.ok(snapshottedPack?.contentHash.match(/^[a-f0-9]{64}$/));
    assert.equal(snapshottedCompetency?.stage, 'technical');
    assert.equal(snapshottedCompetency?.rubric.dimensions[0]?.label, flakeCompetency.rubric.dimensions[0]?.label);

    const passphrase = 'curated-content archive phrase';
    const backup = await source.call('POST', '/api/export', { passphrase });
    assert.equal(backup.statusCode, 200, backup.body);

    // New item metadata changes the content identity for future sessions only.
    flakeCompetency.questionItems![0]!.expectedObservableEvidence[0] += ' Name the distinguishing trace.';
    const metadataRevision = await source.call('POST', '/api/interviews', {
      provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30,
    });
    assert.equal(metadataRevision.statusCode, 200, metadataRevision.body);
    const metadataPack = metadataRevision.json().contentSnapshot.packs.find((pack: {id:string})=>pack.id==='quality-engineering');
    assert.notEqual(metadataPack.contentHash, snapshottedPack?.contentHash);
    assert.deepEqual((await source.call('GET', `/api/interviews/${saved.id}`)).json().contentSnapshot, originalSnapshot);

    // A later catalog edit affects future sessions but must not rewrite the saved snapshot.
    qaPack.reviewedAt = '2026-12-08';
    flakeCompetency.title = `${originalTitle} revised`;
    const unchanged = (await source.call('GET', `/api/interviews/${saved.id}`)).json() as Interview;
    assert.deepEqual(unchanged.contentSnapshot, originalSnapshot);

    const imported = await target.call('POST', '/api/import', { passphrase, backup: backup.json() });
    assert.equal(imported.statusCode, 200, imported.body);
    const restored = (await target.call('GET', `/api/interviews/${saved.id}`)).json() as Interview;
    assert.deepEqual(restored.contentSnapshot, originalSnapshot, 'Encrypted archive restore retains the interview snapshot.');

    const next = await source.call('POST', '/api/interviews', {
      provider: 'codex', round: 'technical', mode: 'learn', durationMinutes: 30,
    });
    assert.equal(next.statusCode, 200, next.body);
    const laterPack = next.json().contentSnapshot.packs.find((pack: { id: string }) => pack.id === 'quality-engineering');
    assert.notEqual(laterPack.contentHash, snapshottedPack?.contentHash, 'New sessions capture the updated catalog.');
  } finally {
    qaPack.reviewedAt = originalReviewedAt;
    flakeCompetency.title = originalTitle;
    flakeCompetency.questionItems![0]!.expectedObservableEvidence[0] = originalItemEvidence;
    await source.close();
    await target.close();
  }
});

test('story task evidence, defaults, opt-in coaching, owner isolation, edits and encrypted restore', async () => {
  const capturedStories: unknown[][] = [];
  const source = await fixture({
    coach: async input => {
      capturedStories.push(structuredClone(input.stories ?? []));
      return { reply: 'I reviewed the saved evidence.', profileSuggestions: {}, tasks: [], planDecision: 'keep', planReason: 'No queue change requested.' };
    },
  });
  const target = await fixture();
  try {
    await source.confirmProfile();

    const legacy = await source.call('PUT', '/api/practice/stories', storyPayload({ task: undefined }));
    assert.equal(legacy.statusCode, 200, legacy.body);
    assert.equal(legacy.json().task, '', 'Stories saved without the newly optional task field remain valid.');
    assert.equal(legacy.json().useInPractice, false, 'Practice use is opt-in by default.');

    const task = 'I compared the failing trace with the last passing run.';
    const missingTaskQuote = String(storyPayload().sourceQuote).replace(`${task} `, '');
    const rejected = await source.call('PUT', '/api/practice/stories', storyPayload({ task, sourceQuote: missingTaskQuote }));
    assert.equal(rejected.statusCode, 400, 'Task must be grounded by the exact candidate-provided wording.');

    const unconfirmed = await source.call('PUT', '/api/practice/stories', storyPayload({ useInPractice: true }));
    assert.equal(unconfirmed.statusCode, 200, unconfirmed.body);
    assert.equal(unconfirmed.json().useInPractice, true);
    let coached = await source.call('POST', '/api/coach', { provider: 'codex', message: 'Review my saved notes.', requestId: 'curated-unconfirmed' });
    assert.equal(coached.statusCode, 200, coached.body);
    assert.deepEqual(capturedStories.at(-1), [], 'An unconfirmed story is withheld even when opted in.');

    const confirmedOptOut = await source.call('PUT', '/api/practice/stories', storyPayload({ id: unconfirmed.json().id, confirmed: true }));
    assert.equal(confirmedOptOut.statusCode, 200, confirmedOptOut.body);
    assert.equal(confirmedOptOut.json().task, task);
    assert.equal(confirmedOptOut.json().useInPractice, false);
    coached = await source.call('POST', '/api/coach', { provider: 'codex', message: 'Review my saved notes.', requestId: 'curated-opted-out' });
    assert.equal(coached.statusCode, 200, coached.body);
    assert.deepEqual(capturedStories.at(-1), [], 'A confirmed story remains private to the coach unless opted in.');

    const optedIn = await source.call('PUT', '/api/practice/stories', storyPayload({ id: unconfirmed.json().id, confirmed: true, useInPractice: true }));
    assert.equal(optedIn.statusCode, 200, optedIn.body);
    assert.equal(optedIn.json().task, task);
    assert.equal(optedIn.json().useInPractice, true);
    assert.ok(optedIn.json().sourceQuote.includes(optedIn.json().task));
    coached = await source.call('POST', '/api/coach', { provider: 'codex', message: 'Review my saved notes.', requestId: 'curated-confirmed-opted-in' });
    assert.equal(coached.statusCode, 200, coached.body);
    assert.equal(capturedStories.at(-1)?.length, 1);
    assert.equal((capturedStories.at(-1)?.[0] as { task: string }).task, task);

    const revisedSourceQuote = 'The nightly regression failed. I compared the failing trace with the last passing run. I added an isolated retry-state assertion. I maintained the test suite. The assertion costs one small fixture.';
    const edited = await source.call('PUT', '/api/practice/stories', storyPayload({
      id: unconfirmed.json().id,
      title: 'Nightly regression, revised',
      action: 'I added an isolated retry-state assertion.',
      tradeoffs: 'The assertion costs one small fixture.',
      sourceQuote: revisedSourceQuote,
      confirmed: true,
      useInPractice: true,
    }));
    assert.equal(edited.statusCode, 200, edited.body);
    assert.equal(edited.json().task, task);
    assert.equal(edited.json().useInPractice, true);
    assert.equal(edited.json().sourceQuote, revisedSourceQuote);

    const inaccessiblePrompts = await target.call('GET', `/api/practice/stories/${edited.json().id}/prompts`);
    assert.equal(inaccessiblePrompts.statusCode, 409);
    await target.call('DELETE', `/api/practice/stories/${edited.json().id}`);
    assert.deepEqual((await target.call('GET', '/api/practice')).json().stories, []);
    assert.equal((await source.call('GET', '/api/practice')).json().stories.find((item: { id: string }) => item.id === edited.json().id).task, task,
      'A different owner cannot edit or delete the source owner’s story.');

    const passphrase = 'curated-story backup phrase';
    const encrypted = await source.call('POST', '/api/export', { passphrase });
    assert.equal(encrypted.statusCode, 200, encrypted.body);
    assert.equal(JSON.stringify(encrypted.json()).includes(task), false, 'Plaintext story evidence is not exposed in the encrypted envelope.');
    const restored = await target.call('POST', '/api/import', { passphrase, backup: encrypted.json() });
    assert.equal(restored.statusCode, 200, restored.body);
    const copied = (await target.call('GET', '/api/practice')).json().stories.find((item: { id: string }) => item.id === edited.json().id);
    assert.equal(copied.task, task);
    assert.equal(copied.useInPractice, true);
    assert.equal(copied.confirmed, true);
    assert.equal(copied.sourceQuote, revisedSourceQuote);
    assert.equal(copied.title, 'Nightly regression, revised');
    await target.call('DELETE', `/api/practice/stories/${edited.json().id}`);
    assert.deepEqual((await target.call('GET', '/api/practice')).json().stories, []);
    assert.equal((await source.call('GET', '/api/practice')).json().stories.some((item: { id: string }) => item.id === edited.json().id), true,
      'Deleting the restored copy does not change the exporting owner’s vault.');
  } finally {
    await source.close();
    await target.close();
  }
});
