# CR08 offline readiness gate

Status: no real human calibration or learning study has been supplied. Claims remain withheld. This extends the operator-supplied P1 capture checks and P2 version gate; it does not replace them. Follow `docs/p1-outcome-study.md` for consent, randomization, independent assessment and withdrawal handling.

Run only against an explicitly prepared local metadata file:

```
node --import tsx scripts/check-cr08.ts /absolute/path/evidence.json
node --import tsx --test tests/cr08-evaluation.test.ts
```

The command never invokes inference, discovers providers, reads the vault, contacts participants, or uses cloud services. It prints aggregate metadata and returns nonzero when readiness fails. It always reports `claims: withheld` and unverified provenance, even for passing inputs. Synthetic tests demonstrate gate behavior only.

## Input contract

`evaluateCR08` in `scripts/cr08-evaluation.ts` exports the reusable evaluator. Its strict `cr08-evidence-v1` schema is the executable contract. Provide `plan`, `calibration` and `outcomes`; arrays can be empty to get a withheld report. Use pseudonymous IDs and hashes only. Do not include question/answer text, credentials, media, raw prompts, demographics or confidential profile data. Subgroups are predeclared pseudonymous analysis labels; maintain any sensitive mapping separately under explicit study consent.

Freeze and register the plan before collecting any included data. Bind immutable source files through rubric, held-out item set, model identity/version and analysis hashes. Predeclare subgroup coverage, minimum samples and rationale, agreement tolerance, minimum agreement/support/uncertainty accuracy, maximum attrition, minimum meaningful gain, fixed practice minutes and delayed window. Preserve the frozen analysis document and source hashes for independent audit. Registration dates, hashes, adjudication and source identity are supplied assertions, not authenticated by this tool.

Calibration rows bind a unique held-out case and exact response hash to at least two distinct human reviewer pseudonyms, their rubric scores and the model score. Blind response source identity (human/model), model/version and condition from human raters; randomize review order and retain the concealed mapping outside the ratings file. Record evidence-support review, whether abstention was warranted and whether the model abstained. Disagreements require adjudication without unblinding. The tool checks declared blinding and agreement; an independent reviewer must verify actual concealment and source records.

Outcome rows represent every enrolled participant once, including missing follow-ups as null scores. Compare randomized teaching-loop and generic-chat arms with the same model, rubric and active practice time. Baseline, immediate and delayed scores must be independently human reviewed, unassisted and based on distinct comparable held-out items. Do not supply withdrawn or nonconsenting participant records: withdraw them from the research dataset and rerun the gate; the plan must address withdrawal and missingness without retaining prohibited personal data. Report recruitment denominators and withdrawal/attrition by arm separately in the audited analysis. Candidate usefulness and engagement cannot substitute for performance.

## Calculations and stop conditions

Every predeclared subgroup must pass separately. Calibration uses the 95% Wilson lower bound for model/human agreement within tolerance, evidence support and correct uncertainty/abstention decisions; missing groups and unresolved human disagreement fail. Human scores and model score use a common 0–100 scale. The implementation treats each case as one independent observation; correlated cases require an externally reviewed analysis and cannot be represented as additional independent cases.

Learning compares mean baseline-to-follow-up gains between arms separately for immediate and delayed follow-up in each subgroup. Missing or out-of-window delayed observations count toward attrition. Both arms require their predeclared minimum complete samples and acceptable attrition. A conservative distribution-free Hoeffding lower bound for gain differences (gains in −100 to 100) must exceed the predeclared meaningful gain. The bound uses log(40), providing at least 95% coverage for each individual phase contrast under independent participant sampling. This is not a multiplicity-adjusted population or causal-effect claim; predeclare multiplicity and sensitivity analyses externally. Passing every gate still requires independent protocol and provenance review before any claim.

Stop on absent approval/consent, mismatched identity, exposed assessment items, unblinding, inadequate coverage, high attrition, uncertainty, null/unfavorable results or noisy telemetry. Do not relax thresholds after seeing results. Store the local report with its plan hash, publish unfavorable findings under the agreed study protocol, and never infer hiring probability or readiness. No recruitment, outreach, paid testing, deployment or provider change is authorized by this harness.
