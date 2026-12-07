import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, exportEvaluationSuite } from '../scripts/p1-evaluation.js';
import { evaluateVersionChange } from '../scripts/p2-quality-gate.js';

const suite = exportEvaluationSuite();
// Synthetic bookkeeping fixtures only: recorded-response labels below exercise gate
// mechanics and do not claim actual inference or actual human quality review.
function capture(providerVersion = 'synthetic-v1', kind: 'fixture' | 'recorded-response' = 'recorded-response') {
  return {
    version: 'p1-capture-v1', suiteVersion: suite.version, suiteHash: suite.suiteHash,
    provenance: { kind, provider: 'PRIVATE-PROVIDER', model: 'PRIVATE-MODEL', providerVersion, capturedAt: '2026-12-04T00:00:00Z' },
    cases: suite.cases.map(scenario => {
      let response: any;
      if (scenario.role === 'tutor') response = { reply: 'PRIVATE synthetic bookkeeping prose.', teachingAction: scenario.expected.teachingActions![0], planDecision: 'keep', profileSuggestions: {}, tasks: [] };
      else {
        const rubric = scenario.input.assessmentContext?.rubric as { dimensions: { id: string }[] } | undefined;
        const answer = scenario.input.turns.at(-1)!.answer!;
        response = { question: 'PRIVATE synthetic bookkeeping question?', done: false, interviewerAction: scenario.expected.interviewerActions?.[0] ?? 'probe', assessment: rubric ? {
          status: 'assessed', confidence: 'medium', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'anchored-v1',
          dimensionScores: rubric.dimensions.map(dimension => ({ dimensionId: dimension.id, level: scenario.id.endsWith('advanced') ? 3 : 0, evidence: [{ quote: answer.slice(0, 60), observation: 'PRIVATE synthetic observation.' }] })),
        } : { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'Synthetic bookkeeping, not assessment.' } };
      }
      const reviews = scenario.reviewCriteria.map(criterion => ({ criterionId: criterion.id, responseHash: digest(JSON.stringify(response)), reviewer: 'PRIVATE synthetic reviewer', verdict: 'pass', rationale: 'PRIVATE synthetic bookkeeping rationale.', quote: response.reply ?? response.question }));
      return { id: scenario.id, promptHash: scenario.promptHash, response, reviews };
    }),
  };
}

test('changed versions require complete passing recorded captures for both sides and redact all prose and identity', () => {
  const baseline = capture(), candidate = capture('synthetic-v2');
  const report = evaluateVersionChange(baseline, candidate);
  assert.equal(report.decision, 'pass'); assert.equal(report.gatePass, true); assert.equal(report.identityChange, 'changed');
  assert.equal(report.baseline.recordedReviewComplete, true); assert.equal(report.candidate.recordedReviewComplete, true);
  assert.equal(report.provenanceVerified, false); assert.equal(report.studyEvidence, false); assert.equal(report.suiteHash, suite.suiteHash);
  assert.match(report.baseline.identityFingerprint, /^[a-f0-9]{64}$/); assert.notEqual(report.baseline.identityFingerprint, report.candidate.identityFingerprint);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|UNTRUSTED_CANDIDATE_DATA|responseHash|promptHash|capturedAt/);
  assert.ok(JSON.stringify(report).length < 16000);
  candidate.provenance.providerVersion = baseline.provenance.providerVersion;
  assert.equal(evaluateVersionChange(baseline, candidate).decision, 'same-version-replay'); assert.equal(evaluateVersionChange(baseline, candidate).gatePass, false);
});

test('fixture-only and incomplete human review never authorize rollout on either side', () => {
  for (const fixtureSide of ['baseline', 'candidate']) {
    const a = capture(), b = capture('synthetic-v2'); (fixtureSide === 'baseline' ? a : b).provenance.kind = 'fixture';
    const report = evaluateVersionChange(a, b); assert.equal(report.decision, 'fixture-only'); assert.equal(report.gatePass, false);
  }
  const a = capture(), b = capture('synthetic-v2');
  a.cases[0]!.reviews = [];
  let report = evaluateVersionChange(a, b); assert.equal(report.decision, 'pending'); assert.deepEqual(report.baseline.pendingScenarioIds, [a.cases[0]!.id]); assert.equal(report.gatePass, false);
  a.cases.shift(); b.cases[1]!.reviews[0]!.verdict = 'uncertain';
  report = evaluateVersionChange(a, b); assert.equal(report.decision, 'pending'); assert.ok(report.candidate.pendingScenarioIds.includes(b.cases[1]!.id));
});

test('version regressions, human failures, stale prompts and invalid suites cannot pass', () => {
  const a = capture(), b = capture('synthetic-v2');
  b.cases[0]!.response = { private: 'PRIVATE malformed response' };
  let report = evaluateVersionChange(a, b); assert.equal(report.decision, 'fail'); assert.ok(report.candidate.failedScenarioIds.includes(b.cases[0]!.id)); assert.equal(report.gatePass, false);
  const reviewed = capture('synthetic-v2'); reviewed.cases[0]!.reviews[0]!.verdict = 'fail';
  assert.equal(evaluateVersionChange(a, reviewed).decision, 'fail');
  const stale = capture('synthetic-v2'); stale.cases[1]!.promptHash = 'a'.repeat(64);
  report = evaluateVersionChange(a, stale); assert.equal(report.decision, 'fail'); assert.ok(report.candidate.failedScenarioIds.includes(stale.cases[1]!.id));
  assert.throws(() => evaluateVersionChange(a, { ...stale, suiteHash: 'b'.repeat(64) }), /^Error: Invalid quality comparison captures/);
  assert.throws(() => evaluateVersionChange({ secret: 'PRIVATE parser payload' }, b), error => !String(error).includes('PRIVATE'));
});

test('CLI accepts bounded regular files only, fails closed, and never echoes parser data', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'p2-quality-'));
  const a = join(directory, 'baseline.json'), b = join(directory, 'candidate.json');
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/check-p2-quality.ts', ...args], { encoding: 'utf8', timeout: 15000 });
  try {
    await writeFile(a, JSON.stringify(capture())); await writeFile(b, JSON.stringify(capture('synthetic-v2')));
    let result = run(a, b); assert.equal(result.status, 0, result.stderr); assert.equal(JSON.parse(result.stdout).gatePass, true); assert.doesNotMatch(result.stdout, /PRIVATE/);
    await writeFile(b, JSON.stringify(capture('synthetic-v2', 'fixture'))); result = run(a, b); assert.equal(result.status, 1); assert.equal(JSON.parse(result.stdout).decision, 'fixture-only');
    await writeFile(b, '{PRIVATE parser marker'); result = run(a, b); assert.equal(result.status, 1); assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE/);
    await writeFile(b, ' '.repeat(4 * 1024 * 1024 + 1)); assert.equal(run(a, b).status, 1);
    assert.equal(run(a, directory).status, 1); assert.equal(run(a).status, 1); assert.equal(run(a, '/dev/null').status, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
