# Question coverage inventory

Repository inventory dated 2026-12-07. Scope: first HURU-F05 inventory bullet only. HURU-F05 remains open: this records gaps and does not expand the banks or provide domain review.

The browser-safe `buildQuestionCoverage()` helper derives counts from the existing role packs and their generated catalog IDs. It returns counts and provenance metadata without question text, lessons, worked examples, answers or rubric anchors. It changes no frozen packet or historical item.

## Current bounded coverage

There are eight packs, 17 competencies and 34 original prompts. Every competency has two prompts. Domain-reviewed prompts: zero. All 34 require domain review. Original authorship and an Apache-2.0 declaration are provenance metadata, not expert validation or a verified rights audit.

- Frontend / Angular: two technical competencies, four prompts; state ownership/asynchronous UI and accessible interaction. Work samples offer restricted-container and browser-reported modes.
- Backend services: two technical competencies, four prompts; retries/idempotency and transaction boundaries. Work samples offer browser-reported and discussion modes.
- Platform and reliability: two technical competencies, four prompts; overload/failure budgets and rollout/recovery. Discussion mode only.
- Data / analytics: two technical competencies, four prompts; query correctness/performance and measurement validity. Discussion mode only; no SQL runtime.
- Quality engineering / test automation: two technical competencies, four prompts; risk-based test design and flaky-test diagnosis. Discussion mode only.
- Product decision making: two technical-stage competencies, four prompts; discovery/prioritization and experiment design. Discussion mode only. The technical stage label does not make this an engineering execution pack.
- Behavioral evidence: two behavioral competencies, four prompts; truthful contribution and constructive disagreement. Discussion mode only.
- Interview stages: three competencies, six prompts; recruiter screen, HR conversation and work-sample planning. Discussion mode only.

Stages contain 24 technical, four behavioral, two screen, two HR and two work-sample prompts. The inventory preserves HR independently; catalog search currently maps HR to screen. Work-sample *mode* and competency *stage* are separate dimensions: a technical competency may have an executable exercise without being a work-sample-stage prompt.

All packs list foundation, applied and senior as intended audiences. Every catalog question has unspecified difficulty. No level calibration or complete senior interview coverage is established.

## Review and provenance gaps

All packs record automated repository contract review with domain expert unassigned. The recorded repository review date must not be displayed as an expert approval date. All checklists mark original authorship, bounded stage coverage, versioned rubric and execution-limit disclosure true; source-link verification and expert validation are false. Each competency retains source URL/version, lesson-grounding-not-copied usage, original provenance and needs-domain-review status. URLs and source-version labels have not been verified by this inventory.

Next domain reviewers need to verify source links and applicable versions; review technical correctness, ambiguity, fairness and rubric anchors; record reviewer identity and scope; and calibrate levels with independent evidence. Automated tests do not satisfy these steps.

Prioritize depth in the five supported engineering packs (Frontend / Angular, Backend, Platform, Data and Quality engineering) before advertising broader roles. Each has only two competencies and four prompts; these are focused practice slices. Product, behavioral and stage packs add supporting coverage without proving role breadth. Company-process research is a worksheet with no employer facts and contributes no catalog prompts.

## Unseen assessment depth

A baseline, immediate check and delayed check require at least three distinct unseen items per competency. Two items leave a minimum shortage of one for every competency (17 missing items overall), even before practice exposure. Merely adding a third item would satisfy the count only: matched difficulty, independence, equivalence and domain review would still require evidence.

`buildQuestionCoverage({ exposedItemIds })` subtracts known catalog IDs already viewed from unseen counts. Repeated IDs count once; unknown/removed IDs do not count. Viewing is exposure, not an attempt, a score, mastery or evidence of learning. The caller must provide complete known exposures for its context; omitted IDs mean no *recorded* exposure, not proof an item was never seen. Each competency reports `threeCheckShortfall`, and the aggregate reports `competenciesWithInsufficientUnseenDepth`. No assessment scheduler or exposure persistence is introduced.

## Local verification

`node --import tsx --test tests/question-coverage.test.ts` covers exact current counts, every pack/stage, review honesty, empty/subset inventories, duplicate/unknown/all-item exposure, absence of prompt/lesson leakage and preservation of source banks.
