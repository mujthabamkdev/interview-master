/** Offline payload measurement only. Never invokes an inference/provider adapter. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { isAbsolute } from 'node:path';
import { buildLearnerMemory } from '../server/learning.js';
import { goalFingerprint } from '../server/learner-identity.js';
import { defaultProfile } from '../shared/seed.js';
import { learnerEvidenceBackupSchema } from '../shared/evidence-contract.js';
import type { Profile } from '../shared/types.js';

const profile: Profile = { ...defaultProfile, role: 'Backend engineer', goal: 'Explain retry boundaries', stack: ['Node.js'], confirmed: true };
const at = '2026-12-01T00:00:00.000Z';
type Check = NonNullable<Parameters<typeof buildLearnerMemory>[3]>[number];
function check(index: number, unicode = false): Check {
  const id = `synthetic-${index}`;
  const answer = unicode ? `Candidate ${index}: ${'界'.repeat(1000)}` : `Candidate ${index}: I reuse a durable operation key after a timeout and reconcile an unknown result before retrying.`;
  return { id, competencyId: index % 2 ? 'backend.transactions.v1' : 'backend.idempotency.v1', goalFingerprint: goalFingerprint(profile), answer, status: 'assessed', assistance: 'none', transcriptionQuality: 'clear', attemptedAt: at, purpose: 'retrieval', evaluator: 'synthetic-fixture:v1', assessment: { status: 'assessed', score: 55, confidence: 'medium', strengths: [], improvements: [unicode ? '界'.repeat(600) : index % 2 ? 'Explain transaction reconciliation.' : 'Explain durable retry identity.'], evidence: [{ quote: answer, observation: unicode ? '界'.repeat(600) : 'Candidate describes a retry boundary but has an unresolved synthetic gap.' }], nextExercise: '', rubricVersion: 'diagnostic-v1' } };
}
const ordinary = Array.from({ length: 6 }, (_, index) => check(index));
const heavy = Array.from({ length: 400 }, (_, index) => check(index));
const durableChecks = heavy.map(item => ({ ...item, learnerObservationId: `observation-${item.id}`, learnerAttemptId: `attempt-${item.id}` }));
const records = durableChecks.map(item => ({ id: item.learnerObservationId, idempotencyKey: item.id, assessmentGroupId: item.id, payloadHash: '0'.repeat(64), identity: { competencyId: item.competencyId, itemId: item.id, difficultyId: 'intermediate' }, sourceKind: 'candidate-answer', sourceIds: [item.id], candidateResponse: item.answer, candidateQuote: item.answer, assistance: 'none', exposure: 'novel', uncertainty: 'high', evaluation: { status: 'assessed', outcome: 'not-demonstrated', evaluator: 'synthetic-fixture', modelVersion: 'v1', rubricVersion: 'diagnostic-v1' }, at }));
const durable = learnerEvidenceBackupSchema.parse({ version: 'learner-evidence-backup-v1', observations: records.map(record => ({ ...record, version: 'learner-observation-v1', attemptId: `attempt-${record.id.replace('observation-', '')}` })), attempts: records.map(record => ({ ...record, id: `attempt-${record.id.replace('observation-', '')}`, version: 'learner-attempt-v1' })) });
const fixtures = [
  { name: 'empty', inputs: 0, memory: buildLearnerMemory(profile, [], 24) },
  { name: 'ordinary', inputs: ordinary.length, memory: buildLearnerMemory(profile, [], 24, ordinary) },
  { name: 'prerequisite-heavy', inputs: heavy.length, memory: buildLearnerMemory(profile, [], 24, heavy) },
  { name: 'durable-evidence', inputs: durableChecks.length, memory: buildLearnerMemory(profile, [], 24, durableChecks, durable) },
  { name: 'Unicode-heavy', inputs: 30, memory: buildLearnerMemory(profile, [], 24, Array.from({ length: 30 }, (_, index) => check(index, true))) },
];
async function hashFile(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
try {
  const [tokenizer, model, modelLabel] = process.argv.slice(2);
  if (process.argv.length !== 5 || !tokenizer || !model || !modelLabel || !isAbsolute(tokenizer) || !isAbsolute(model)) throw new Error('Usage: node --import tsx scripts/measure-memory-tokens.ts /absolute/llama-tokenize /absolute/installed-model.gguf model-label');
  await access(tokenizer, constants.X_OK);
  if (!(await stat(model)).isFile()) throw new Error('Model must be an existing local regular file; no downloads are supported.');
  const run = (args: string[], input?: string) => {
    // Empty child environment: no credentials, endpoint settings, HF tokens or CLI defaults.
    const result = spawnSync(tokenizer, args, { input, env: {}, encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error('Local tokenizer failed; check the installed llama-tokenize version and local model.');
    return result.stdout + result.stderr;
  };
  const version = run(['--version']).trim();
  const flags = ['--offline', '-m', model, '--stdin', '--no-bos', '--no-parse-special', '--no-escape', '--show-count'];
  const results = fixtures.map(({ name, inputs, memory }) => {
    const payload = JSON.stringify(memory), bytes = Buffer.byteLength(payload, 'utf8');
    assert.ok(bytes <= 32_000 && memory.observations.length <= 24);
    assert.equal(memory.context.estimatedCharacters, payload.length);
    assert.ok(memory.unresolved.every(gap => memory.observations.some(item => item.id === gap.sourceId)));
    if (name === 'durable-evidence') assert.ok(memory.observations.every(item => item.source.observationId && item.source.attemptId));
    if (name === 'Unicode-heavy') assert.ok(memory.context.omitted > 0);
    const output = run(flags, payload);
    const counts = [...output.matchAll(/^Total number of tokens: (\d+)\s*$/gm)];
    if (counts.length !== 1) throw new Error('Tokenizer did not return one unambiguous token count.');
    return { name, inputChecks: inputs, payloadSha256: createHash('sha256').update(payload).digest('hex'), bytes, utf16Characters: payload.length, observations: memory.observations.length, omitted: memory.context.omitted, unresolved: memory.unresolved.length, tokens: Number(counts[0]![1]) };
  });
  console.log(JSON.stringify({ version: 'memory-payload-tokens-v1', scope: 'Synthetic serialized buildLearnerMemory payloads only; not complete prompts, actual provider usage or quality evidence.', modelLabel, modelSha256: await hashFile(model), modelBytes: (await stat(model)).size, tokenizerVersion: version, tokenizerSha256: await hashFile(tokenizer), flags: flags.map(value => value === model ? '<local-model>' : value), results }, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Offline memory measurement failed.');
  process.exitCode = 1;
}
