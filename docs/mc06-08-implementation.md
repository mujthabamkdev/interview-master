# MC-06–MC-08 implementation

Implementation closed after browser review and fixes on December 7, 2026. These changes use the existing owner-scoped encrypted vault, interview reports, practice workbench and diagnostic routes. No live model request, deployment or provider configuration change was made. Human evaluation remains tracked under CR-08/MC-25 in TODO.md.

## Grounded profile suggestions — MC-06

Suggestions require positive candidate evidence relevant to the proposed field. The latest relevant statement supersedes older intent, including implicit changes such as “I want to prepare for frontend engineering.” Negated or uncertain intent, desired learning, self-identified gaps and another person's stack cannot be promoted to confirmed experience. Token boundaries prevent incidental matches such as Rust in “trust.” Relevant date and availability changes invalidate their older values without replacing unrelated career intent.

Accepted suggestions carry bounded citations to candidate statements. They remain proposals until applied to a draft and explicitly confirmed; confirmed profile values and unrelated fields are preserved. Self-reports do not become observed proficiency.

Browser review found that “I am targeting a Frontend engineer role. I want to prepare for frontend engineering” lost the explicit role proposal. A consistent preparation goal now preserves that exact role evidence; conflicting or uncertain intent remains rejected. The browser flow verifies negation rejection, citations after reload, draft-only application and explicit confirmation while preserving employer, stack and projects.

## Comparable assessment — MC-07

Anchored rubric dimensions require exact candidate quotations. Assessment provenance records competency, item, difficulty, assistance, exposure, rubric, evaluator and resolved model when available. Provider adapters derive model identity from recognized CLI result metadata; a requested alias or generated JSON claim cannot supply a resolved identity. Missing metadata remains unresolved.

Independent trends require comparable competency/difficulty/evaluator/model/rubric identities, distinct sessions and novel items, no assistance, high confidence and no unreviewed spoken timestamps. Repeated questions, incompatible cohorts, multiple answers within one session and uncertain transcripts remain activity without establishing improvement. Sparse evidence reads “insufficient evidence.” Durable mastery additionally requires distinct independent items across assessment groups; saving, completing or improving assisted work cannot award it.

Today counts unique competencies with independent supporting evidence. Weak assessment rows and multiple difficulty rows for one competency cannot inflate that count. Candidate-facing progress, correction and retrieval screens use readable competency names.

## Report → correction → retest — MC-08

A supported report weakness opens its exact practice task with the candidate source quote. Assessing an immutable saved revision updates that same task's latest correction attempt while retaining the original gap and saved work. Task completion remains separate from demonstrated competence.

The next independent check links the original observation and latest assessed correction. Difficulty is inherited from the original evidence through correction and retest, including direct report-gap retests. Novelty checks compare both item identities and normalized prior interview/recall prompts. Exhausted banks return an explicit recovery message; an exposed item cannot serve as a novel transfer check. Independent checks reject hints and solution reveals.

A qualifying independent success resolves only its original gap, preserves the full history, and exposes “Review independent check” for the exact saved response. One success does not establish mastery. A new correction or later weak eligible retest reopens the gap. Saved source chronology selects corrections across artifact kinds; reviewing older work later cannot replace the task’s current correction. Both review buttons and their action enforce the active-exam restriction.

Interview assessment snapshots, source observations, artifact hashes, attempts and retest links persist through reload and encrypted export/import. Older content snapshots without rubric details still restore. An older targeted interview whose original rubric is unavailable saves its answer unassessed and requests a fresh interview before evaluation; it cannot silently use a changed catalog.

## Verification

- `INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test`: 477 passed, 4 intentional skips, zero failures (481 tests). The run used execution outside the outer sandbox so existing local voice tests could launch their own network-denied sandbox. Native container integration, Windows-only cancellation and two speech integration checks were skipped.
- `INTERVIEW_API_BASE_URL= npm run check`: TypeScript and Angular production build passed. Angular retains an initial bundle warning at about 1.08 MB against its 1 MB warning budget.
- `node tests/mc06-07-browser.mjs`: passed on desktop and at 320px. Verified grounded cited proposals, rejection of negated/invented facts, reload, draft application, explicit confirmation, preservation of unrelated confirmed fields, zero false competency support and no unrelated improving trend.
- `node tests/mc08-browser.mjs`: passed against a disposable in-memory vault and deterministic provider. Verified exact report/source/task handoff, saved revision assessment, task-completion separation, reload, answered novel no-help retest, inherited difficulty, linked resolved state, exact result review, strict exam feedback withholding and encrypted export/delete/import. An injected evaluator outage preserves the answer; retry assesses that same response. External requests and hardware/media access are blocked.
- `npm run test:frontend`: passed the existing frontend regression suite, including evidence handoff and task persistence after lock/reload.
- Diagnostic API regressions submit and assess the retest, verify inherited difficulty and correction links, and restore the encrypted chain. Additional cases cover direct report-gap retests, exhausted/repeated prompts and legacy rubric snapshots.
- Independent source review found no unresolved defects after follow-up fixes. Regressions cover gap resolution/reopening, stale correction reviews, cross-kind chronology, exam guards and unique competency counts. `git diff --check` passed.

Browser captures in `/private/tmp/mc06-08-review/` include profile suggestions/draft, progress, original report/correction, assessed retest, checked correction, outage recovery and exam withholding. Desktop and 320px views were visually inspected; mobile captures use viewport screenshots to avoid fixed-header stitching artifacts.

## Separate human validation follow-up

MC-06–MC-08 implementation checkboxes are closed. CR-08/MC-25 retain broader ambiguous-language/citation review, human-reviewed grading benchmarks, and candidate evaluation of difficulty equivalence and transfer quality. Synthetic fixtures prove application behavior and provenance; they do not establish assessment accuracy or learning benefit. No candidate study or human calibration is represented as completed.
