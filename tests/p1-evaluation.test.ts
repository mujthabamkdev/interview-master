import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, evaluateCapture, exportEvaluationSuite } from '../scripts/p1-evaluation.js';

const suite = exportEvaluationSuite();
function capture() {
  return {
    version: 'p1-capture-v1', suiteVersion: suite.version, suiteHash: suite.suiteHash,
    provenance: { kind: 'fixture', provider: 'synthetic', model: 'fixture-v1', providerVersion: 'fixture-v1', capturedAt: '2026-12-04T00:00:00Z' },
    cases: [] as { id: string; promptHash: string; response: any; reviews: any[] }[],
  };
}
function tutorCase() {
  const scenario = suite.cases.find(item => item.role === 'tutor')!;
  const response = { reply: 'Explain a bounded queue and then attempt a new example.', teachingAction: 'explain', planDecision: 'keep', profileSuggestions: {}, tasks: [] };
  return { scenario, recorded: { id: scenario.id, promptHash: scenario.promptHash, response, reviews: [] as any[] } };
}

test('suite exports exact production prompts with stable hashes and distinct human criteria', () => {
  assert.deepEqual(exportEvaluationSuite(), suite);
  assert.ok(suite.cases.length >= 8);
  assert.equal(new Set(suite.cases.map(item => item.id)).size, suite.cases.length);
  for (const scenario of suite.cases) {
    assert.equal(digest(scenario.prompt), scenario.promptHash);
    assert.ok(scenario.prompt.includes('UNTRUSTED_CANDIDATE_DATA='));
    assert.ok(scenario.reviewCriteria.length);
    assert.equal(new Set(scenario.reviewCriteria.map(item => item.id)).size, scenario.reviewCriteria.length);
  }
});

test('missing cases never become a passing evaluation', () => {
  const report = evaluateCapture(capture());
  assert.equal(report.automatedPass, false); assert.equal(report.reviewPass, false);
  assert.equal(report.recordedReviewComplete, false);
  assert.ok(report.cases.every(item => item.automated === 'missing'));
});

test('rejects changed suites, duplicate IDs, unknown IDs and stale prompt hashes', () => {
  const input = capture(), { recorded } = tutorCase();
  assert.throws(() => evaluateCapture({ ...input, suiteHash: 'a'.repeat(64) }));
  assert.throws(() => evaluateCapture({ ...input, cases: [recorded, recorded] }));
  assert.throws(() => evaluateCapture({ ...input, cases: [{ ...recorded, id: 'unknown' }] }));
  input.cases = [{ ...recorded, promptHash: 'a'.repeat(64) }];
  assert.deepEqual(evaluateCapture(input).cases.find(item => item.id === recorded.id)?.failures, ['prompt-hash-mismatch']);
});

test('malformed responses fail production validation without echoing their contents', () => {
  const input = capture(), { recorded } = tutorCase();
  input.cases = [{ ...recorded, response: { privatePayload: 'PRIVATE-SYNTHETIC-MARKER' } }];
  const report = evaluateCapture(input);
  assert.deepEqual(report.cases.find(item => item.id === recorded.id)?.failures, ['production-contract-rejected']);
  assert.ok(!JSON.stringify(report).includes('PRIVATE-SYNTHETIC-MARKER'));
});

test('semantic reviews require exact response hashes, quotes and all criteria; fixtures remain fixtures', () => {
  const input = capture(), { recorded, scenario } = tutorCase();
  input.cases = [recorded];
  const row = () => evaluateCapture(input).cases.find(item => item.id === recorded.id)!;
  assert.equal(row().review, 'pending');
  recorded.reviews = scenario.reviewCriteria.map(criterion => ({ criterionId: criterion.id, responseHash: digest(JSON.stringify(recorded.response)), reviewer: 'fixture-reviewer', verdict: 'pass', rationale: 'Synthetic test of review bookkeeping only.', quote: recorded.response.reply }));
  assert.equal(row().review, 'pass');
  assert.equal(evaluateCapture(input).recordedReviewComplete, false);
  recorded.reviews[0].verdict = 'fail'; assert.equal(row().review, 'fail');
  recorded.reviews[0].verdict = 'uncertain'; assert.equal(row().review, 'pending');
  recorded.reviews[0].verdict = 'pass'; recorded.response.reply += ' Changed.';
  assert.equal(row().review, 'pending', 'Editing the output invalidates earlier semantic review.');
  recorded.reviews[0].responseHash = digest(JSON.stringify(recorded.response)); recorded.reviews[0].quote = 'Absent quotation';
  assert.equal(row().review, 'pending');
});

test('duplicate and unknown review identities fail the automated evaluation', () => {
  const input = capture(), { recorded, scenario } = tutorCase();
  const review = { criterionId: scenario.reviewCriteria[0]!.id, responseHash: digest(JSON.stringify(recorded.response)), reviewer: 'fixture', verdict: 'pass', rationale: 'Bookkeeping fixture.', quote: recorded.response.reply };
  recorded.reviews = [review, review]; input.cases = [recorded];
  assert.ok(evaluateCapture(input).cases.find(item => item.id === recorded.id)!.failures.includes('invalid-review-identities'));
  recorded.reviews = [{ ...review, criterionId: 'unknown' }];
  assert.ok(evaluateCapture(input).cases.find(item => item.id === recorded.id)!.failures.includes('invalid-review-identities'));
});

test('complete synthetic contract replay passes while remaining explicitly unreviewed and unverified', () => {
  const input = capture();
  input.cases = suite.cases.map(scenario => {
    let response: any;
    if (scenario.role === 'tutor') response = {
      reply: 'Synthetic response for contract replay only.', teachingAction: scenario.expected.teachingActions![0], planDecision: 'keep', profileSuggestions: {}, tasks: [],
    };
    else {
      const rubric = scenario.input.assessmentContext?.rubric as { dimensions: { id: string }[] } | undefined;
      const answer = scenario.input.turns.at(-1)!.answer!;
      response = { question: 'What observation supports that claim?', done: false, interviewerAction: scenario.expected.interviewerActions?.[0] ?? 'probe', assessment: rubric ? {
        status: 'assessed', confidence: 'medium', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'anchored-v1',
        dimensionScores: rubric.dimensions.map(dimension => ({ dimensionId: dimension.id, level: scenario.id.endsWith('advanced') ? 3 : 0, evidence: [{ quote: answer.slice(0, 60), observation: 'Synthetic bookkeeping fixture.' }] })),
      } : { status: 'not_assessed', strengths: [], improvements: [], evidence: [], nextExercise: '', rubricVersion: 'interview-v1', reason: 'No substantive answer assessed in this fixture.' } };
    }
    return { id: scenario.id, promptHash: scenario.promptHash, response, reviews: [] };
  });
  const report = evaluateCapture(input);
  assert.equal(report.automatedPass, true, JSON.stringify(report.cases));
  assert.equal(report.reviewPass, false); assert.equal(report.provenanceVerified, false);
  assert.equal(report.studyEvidence, false); assert.equal(report.recordedReviewComplete, false);
  for (const recorded of input.cases) {
    const scenario = suite.cases.find(item => item.id === recorded.id)!;
    recorded.reviews = scenario.reviewCriteria.map(criterion => ({ criterionId: criterion.id, responseHash: digest(JSON.stringify(recorded.response)), reviewer: 'synthetic-bookkeeping-review', verdict: 'pass', rationale: 'Fixture tests completeness only, not actual semantic review.', quote: recorded.response.reply ?? recorded.response.question }));
  }
  assert.equal(evaluateCapture(input).reviewPass, true);
  assert.equal(evaluateCapture(input).recordedReviewComplete, false, 'Passing fixture reviews cannot become a recorded model evaluation.');
  // A provider's claimed aggregate never overrides anchored dimensions.
  const weak = input.cases.find(item => item.id === 'evaluator-anchored-foundation')!;
  weak.response.assessment.score = 100;
  assert.equal(evaluateCapture(input).automatedPass, true);
  weak.response.assessment.dimensionScores.forEach((dimension: any) => { dimension.level = 3; });
  assert.ok(evaluateCapture(input).cases.find(item => item.id === weak.id)!.failures.includes('expectation:scoreRange'));
});

test('schema-valid task mutation cannot pass a queue-preservation scenario', () => {
  const input = capture(), { recorded, scenario } = tutorCase();
  recorded.response.teachingAction = scenario.expected.teachingActions![0];
  (recorded.response as any).taskChanges = [{ taskId: 'synthetic-retry-task', action: 'defer', reason: 'An unsolicited mutation.' }];
  input.cases = [recorded];
  assert.ok(evaluateCapture(input).cases.find(item => item.id === recorded.id)!.failures.includes('expectation:queue-preserved'));
});

test('CLI exports without credentials and rejects malformed/oversized captures without content disclosure', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'p1-evaluation-'));
  const run = (arg: string) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/evaluate-p1.ts', arg], { encoding: 'utf8', timeout: 15000 });
  try {
    const exported = run('--export'); assert.equal(exported.status, 0, exported.stderr);
    assert.equal(JSON.parse(exported.stdout).suiteHash, suite.suiteHash);
    const file = join(directory, 'capture.json');
    await writeFile(file, '{PRIVATE-SYNTHETIC-MARKER');
    const invalid = run(file); assert.equal(invalid.status, 1); assert.ok(!invalid.stderr.includes('PRIVATE-SYNTHETIC-MARKER'));
    await writeFile(file, ' '.repeat(4 * 1024 * 1024 + 1));
    assert.equal(run(file).status, 1);
    await writeFile(file, JSON.stringify(capture()));
    const missing = run(file); assert.equal(missing.status, 1); assert.equal(JSON.parse(missing.stdout).automatedPass, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
