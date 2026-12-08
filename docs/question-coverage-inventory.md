# Question coverage inventory

Repository inventory dated 2026-12-07. HURU-F05 remains open for independent domain review and validated assessment depth. The latest local slice adds item contracts and 17 original scenarios to the existing banks; it does not establish expert approval, calibrated difficulty or learning benefit.

## Current bounded coverage

Eight packs contain 17 competencies and **51 original prompts**, three per competency. All 51 await domain review. Existing first and second prompts retain their exact text and order, preserving their catalog and diagnostic item identities. The appended third scenario introduces another decision boundary rather than renaming an existing question.

- Frontend / Angular: six prompts for asynchronous state ownership and accessible interaction, including route/save races and disappearing dialog openers. Optional restricted-container and browser-reported exercises remain separately labelled.
- Backend services: six prompts for retry/idempotency and transaction boundaries, including concurrent shipment requests and inventory/payment reconciliation. Browser-reported and discussion exercises only.
- Platform and reliability: six prompts for overload and rollout/recovery, including tenant workload isolation and delayed regional signals. Discussion only.
- Data / analytics: six prompts for query correctness and measurement validity, including timestamp ties under concurrent inserts and changed subgroup composition. Discussion only; no SQL runtime.
- Quality engineering: six prompts for risk-based test design and flaky-test diagnosis, including upload access boundaries and timezone/clock hypotheses. Discussion only.
- Product decision making: six prompts for discovery and experiment design, including reversible archive/deletion discovery and clicks versus successful task completion. Discussion only.
- Behavioral evidence: six prompts for truthful ownership and constructive disagreement, including cross-team handoffs and scope/deadline decisions. Hypotheticals must be labelled and do not become candidate experience.
- Interview stages: nine prompts across screen, HR and work-sample planning, including missing experience, unknown working arrangements and revised requirements.

Stages contain 36 technical, six behavioral, three screen, three HR and three work-sample prompts. HR remains separate in the inventory; catalog search currently maps HR to screen. Competency stage and exercise execution mode are distinct dimensions.

## Item contracts and provenance

`Competency.questionItems` is an additive optional array aligned with `questionPrompts` by zero-based `promptIndex`. Every current item supplies `question-item-v1` metadata:

- Specific observable evidence and a safe question-grounded follow-up probe.
- Four author-proposed anchors (0–3) under `authored-item-v1`; these are separate from the existing `anchored-v1` competency rubric. No existing grading contract is silently replaced.
- Author-declared `applied` intent and explicit `not-calibrated` difficulty. All packs still list foundation, applied and senior as intended audiences; those broad labels do not prove level coverage.
- Original authorship, Apache-2.0 declaration, topic-reference URL/version and an authoring date. References ground the topic; questions are authored as original material. A [December 8 repository check](role-content-source-check.md) verified all 15 public reference URLs and recorded their identity/version limits. Independent content and license interpretation remain unverified.
- `needs-domain-review`, null reviewer and domain-review date, a separately named repository-check date, and limits concerning equivalence, execution and external validation.

The public catalog exposes only metadata version and difficulty intent/calibration summary. Expected evidence, probes and item anchors live in `server/question-items.ts` and stay outside the browser dependency graph, catalog and inventory results. Regenerate opaque public contract revisions with `node --import tsx scripts/update-question-item-revisions.ts`; unit parity checks prevent stale labels. Catalog revisions include the private contract revision, so editing it marks saved references changed without mutating their frozen text. Existing content snapshots hash complete pack/competency content and retain their saved competency rubric. New diagnostic/retrieval checks also freeze the selected item contract at `contentSnapshot.competency.questionItem` and pass that saved copy as assessment context. Existing competency anchors still determine scores; author-proposed item anchors are not substituted for validated equivalence. Public check responses always withhold item contracts, and unanswered responses also withhold competency anchors and the lesson attempt. Encrypted archives retain the complete snapshot; legacy checks are not retrofitted.

Domain reviewers still need to check technical correctness, ambiguity, fairness, anchors, source versions and level fit, then record reviewer identity/date/scope. Automated tests satisfy none of those review gates. No employer-specific process facts are added; the company-process worksheet remains a candidate research tool.

## Unseen assessment depth

A baseline, immediate check and delayed check require at least three distinct unseen items per competency. With no recorded exposure, the count-only shortfall is now zero. This is the smallest inventory, with no spare items after practice: exposing any one question leaves that competency short by one. Three items do not establish matched difficulty, equivalent assessment quality, genuine independence or domain review.

`buildQuestionCoverage({ exposedItemIds })` subtracts unique known viewed catalog IDs from unseen counts and reports each competency's `threeCheckShortfall`, `itemMetadataCount` and `assessmentEquivalence: 'not-validated'`. Unknown/removed IDs do not count. Viewing remains exposure, never an attempt or mastery. Omitted exposure is merely no *recorded* exposure, not proof a question was never seen. The existing diagnostic selector retains its own exposure checks; no parallel scheduler or exposure persistence is added.

## Local verification

`node --import tsx --test tests/question-coverage.test.ts tests/role-pack-coverage.test.ts tests/curated-content.test.ts tests/catalog-exposure.test.ts` verifies exact inventory, exposure exhaustion, unique scenarios, item evidence/review metadata, byte-identical legacy prompt order, metadata-sensitive catalog versions, absence of anchor/probe leakage, immutable saved content hashes/archives and existing catalog exposure behavior. Fixtures use injected evaluators and local storage; no model, provider, network or physical-device evidence is claimed.
