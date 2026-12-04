import { digest, evaluateCapture, exportEvaluationSuite } from './p1-evaluation.js';

/** Offline comparison only. All identities and verdicts remain operator supplied. */
export function evaluateVersionChange(baselineRaw: unknown, candidateRaw: unknown) {
  let baselineEvaluation: ReturnType<typeof evaluateCapture>, candidateEvaluation: ReturnType<typeof evaluateCapture>;
  try {
    baselineEvaluation = evaluateCapture(baselineRaw);
    candidateEvaluation = evaluateCapture(candidateRaw);
  } catch {
    // Zod and JSON errors may otherwise include private capture excerpts.
    throw new Error('Invalid quality comparison captures. Supply captures for the current evaluation suite.');
  }
  const suite = exportEvaluationSuite();
  const summarize = (evaluation: ReturnType<typeof evaluateCapture>) => {
    const failedScenarioIds = evaluation.cases.filter(row => row.automated === 'fail' || row.review === 'fail').map(row => row.id);
    const pendingScenarioIds = evaluation.cases.filter(row => row.automated === 'missing' || row.review === 'pending').map(row => row.id);
    const status = failedScenarioIds.length ? 'fail' as const
      : evaluation.provenance.kind === 'fixture' ? 'fixture-only' as const
      : !evaluation.recordedReviewComplete ? 'pending' as const : 'pass' as const;
    const { provider, model, providerVersion } = evaluation.provenance;
    return {
      identityFingerprint: digest(JSON.stringify([provider, model, providerVersion])),
      kind: evaluation.provenance.kind, status,
      automatedPass: evaluation.automatedPass, humanReviewPass: evaluation.reviewPass,
      recordedReviewComplete: evaluation.recordedReviewComplete,
      failedScenarioIds, pendingScenarioIds,
    };
  };
  const baseline = summarize(baselineEvaluation), candidate = summarize(candidateEvaluation);
  const identityChange = baseline.identityFingerprint === candidate.identityFingerprint ? 'same-version-replay' as const : 'changed' as const;
  const decision = baseline.status === 'fail' || candidate.status === 'fail' ? 'fail' as const
    : baseline.kind === 'fixture' || candidate.kind === 'fixture' ? 'fixture-only' as const
    : baseline.status === 'pending' || candidate.status === 'pending' ? 'pending' as const
    : identityChange === 'same-version-replay' ? 'same-version-replay' as const : 'pass' as const;
  return {
    version: 'p2-quality-gate-v1', suiteVersion: suite.version, suiteHash: suite.suiteHash,
    identityChange, baseline, candidate, decision, gatePass: decision === 'pass',
    provenanceVerified: false, studyEvidence: false,
    note: 'Offline comparison only. Provider identities, recorded-response provenance and human verdicts are operator supplied and unverified. Passing this gate does not establish real-world quality, learning benefit, billing eligibility or deployment authorization. Fixtures and same-version replays cannot authorize a version rollout.',
  };
}
