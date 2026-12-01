# Independent learning comparison protocol v1

Status: protocol and private instrumentation only. No participant outcomes have been collected by this implementation. No faster-learning or superiority claim is supported.

## Question and design

Does the structured teaching loop improve performance on unseen questions more than generic chat when both use the same model and the same active practice time?

Before enrollment, freeze the role pack, intended level, model identifier/provider version, anchored rubric version, session budget, assessment item set and analysis plan. Use candidate consent separate from product access. Participants may decline or withdraw without losing interview/tutor access. Do not collect employer-confidential material.

Randomly assign consenting participants to the teaching loop or generic chat. Use the same model, language, task domain and allotted active practice minutes. Generic chat should receive the same source material and technical capabilities, without this app's scheduled teaching interventions. Record protocol deviations, interruptions and extra assistance in either condition.

## Assessments

1. Record an unassisted baseline before teaching. Keep the exact item ID and role-pack competency.
2. Record active practice time and assistance. Hints, worked examples and already-exposed items are assisted evidence.
3. Use a held-out, comparable question for an immediate independent assessment. A paraphrase of the practice item is exposed material, not transfer.
4. Use another held-out item for a delayed assessment. Decide the delay window before enrollment, align it with candidate availability, and report actual elapsed time.
5. Ask usefulness separately from performance. Product engagement and completion do not establish learning.

Do not reveal held-out answers or rubrics with answer keys during practice. Record the exact evaluator/model identity and rubric version, but do not assume model-selected scores are valid. Have human reviewers score de-identified answers in random order, blinded to arm and assessment time where feasible. Use an overlapping set for agreement analysis and adjudicate disagreements without learning arm assignment.

## Analysis and disclosure

The primary outcome is change in unassisted held-out performance relative to the baseline under a fixed time budget. Report the enrolled sample, arm sizes, baseline balance, actual practice time, assistance, missing follow-ups, withdrawal/attrition by arm, score distributions, uncertainty intervals and rubric agreement. Report delayed outcomes separately from immediate outcomes. Do not pool repeated-item success with novel-item performance.

Predeclare inclusion/exclusion rules, minimum sample rationale and uncertainty method. Small pilots establish feasibility and failure modes; they do not justify a marketing claim. Publish null and unfavorable results alongside favorable ones. Candidate self-reports in `/api/practice/outcomes` are not blinded or independently verified observations and must be labeled accordingly.

## Data controls

The app's outcome collection is off by default. `PUT /api/practice/consent` with `{ "enabled": true }` enables owner-scoped events for `learning-outcomes-v1`; disabling it prevents new events. Events include active minutes, assistance, phase, competency/item identity, optional score/evaluator/rubric, usefulness and protocol notes. They are candidate-reported, not automatic mastery updates. An idempotency key prevents duplicate events.

`GET /api/practice` retrieves the candidate's events. Encrypted portable backups include them and all practice provenance. Import retains records but disables research consent until the candidate chooses it again. `DELETE /api/practice/outcomes` removes events and consent. `DELETE /api/data` removes all owner records. No external transmission or study publication is implemented or authorized.

Real recruitment, time-matched sessions, blinded review and delayed follow-up remain required before MC-25 can be checked complete.
