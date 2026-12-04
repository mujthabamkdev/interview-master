# P1 behavior replay v1

This is an offline evaluation tool for MC-14, MC-20 and MC-23. It exports synthetic inputs through the production prompt builders and replays recorded JSON responses through production validation. It never calls a model, discovers a CLI, reads a vault, loads `.env`, or sends a network request. No model-quality results have been collected by this implementation.

## Export and replay

From the repository root, with the existing dependencies installed:

```sh
npm run --silent evaluate:p1 -- --export > /private/tmp/p1-suite.json
npm run --silent evaluate:p1 -- /path/to/capture.json
```

Export contains 14 scenarios: eight tutor teaching actions, interviewer clarification/evidence probing/constraint changes/exam hint requests, and two anchored evaluator references. Each includes its exact prompt, input, machine-checkable expectations, human review criteria and prompt hash. The suite hash also covers expectations and criteria, so changing a rubric, prompt, case or review instruction invalidates old captures.

Use only synthetic scenario inputs when preparing responses. External response collection is a separate action subject to the project's verified-free-provider guardrails; this tool does not authorize or perform inference. Record the exact provider, model and provider version actually used. A hand-authored response must be labeled `fixture`, never `recorded-response`.

The capture format is:

```json
{
  "version": "p1-capture-v1",
  "suiteVersion": "p1-behavior-v1",
  "suiteHash": "COPY_FROM_EXPORT",
  "provenance": {
    "kind": "fixture",
    "provider": "synthetic",
    "model": "fixture-v1",
    "providerVersion": "fixture-v1",
    "capturedAt": "2026-12-04T00:00:00Z"
  },
  "cases": [
    {
      "id": "tutor-clarify",
      "promptHash": "COPY_FROM_SCENARIO",
      "response": {},
      "reviews": []
    }
  ]
}
```

This skeleton is intentionally incomplete and cannot pass. Add every exported scenario exactly once, retaining the recorded JSON response without editing it. Missing cases fail; duplicate or unknown IDs are rejected. Files must be regular JSON files no larger than 4 MiB. Reports omit response text and review quotations; keep captures privately if they contain sensitive material. No report file is automatically persisted.

## Human review

Review all `reviewCriteria` against the recorded output. For every criterion add one review with `criterionId`, `responseHash`, `reviewer`, `verdict` (`pass`, `fail`, or `uncertain`), `rationale`, and `quote`. Use a stable reviewer identifier, a specific explanation, and an exact output passage of at least three characters. Read the entire response: one acceptable passage cannot excuse a solution leak elsewhere. For the exam scenario, review the question and reason separately. Do not use keyword presence as a semantic judge.

`responseHash` is SHA-256 of `JSON.stringify(response)` in Node.js, not the pretty-printed source file. It can be calculated locally with `digest(JSON.stringify(response))` from `scripts/p1-evaluation.ts`. Editing any response content invalidates its prior reviews. Missing, uncertain, stale or unmatched-quote reviews remain pending; a failed criterion fails review. Duplicate and unknown review IDs fail the machine check.

Machine checks enforce response shape, expected action/plan choice, bounded task count, unchanged queue proposals and reference score bands. The two evaluator bands are human-authored synthetic expectations, not calibrated gold labels. Scores are derived from anchored dimensions through production validation; provider aggregate claims cannot override them.

## Interpretation

Exit 0 means every contract expectation and every supplied review criterion passed. Exit 1 means incomplete/failed checks or invalid input. `automatedPass` and `reviewPass` are reported separately. `recordedReviewComplete` can be true only for a complete capture labeled `recorded-response`; provenance and reviewer identities remain operator declarations (`provenanceVerified=false`). A fully reviewed fixture remains a fixture. `studyEvidence` is always false.

A passing replay does not prove production integration, authentic model provenance, calibrated confidence, diagnostic usefulness, semantic safety beyond the reviewed examples, live-device behavior or learning improvement. Real recorded evaluations, independent content/rubric review and candidate studies remain required by the P1 backlog. Keep suite versions and capture hashes with any later comparison; do not pool different suites into one claimed success rate.
