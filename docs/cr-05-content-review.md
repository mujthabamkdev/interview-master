# CR-05 — Curated content implementation and review checklist

## Current state

The December 7 local implementation expands role and interview-stage coverage, adds a candidate-owned behavioral story workflow, and freezes role content used by assessments. It is ready for independent review, but it is not domain-approved. All new pack metadata is marked `needs-domain-review`. A [December 8 reference check](role-content-source-check.md) verified reachability and identity of all 15 public source URLs; independent content, version and license review remains open.

## Added content

- **Quality Engineering:** original discussion competencies for risk-based test design and flaky-test investigation. Exercises explicitly say they are discussion-only and do not imply access to a browser, CI system, or test runner.
- **Interview stages:** original recruiter-screen, HR-conversation, and work-sample competencies. Prompts cover role fit, motivation and constraints, task clarification, and distinguishing a proposed test plan from executed evidence.
- **Company-process worksheet:** an original process-mapping guide that asks the candidate to use official employer sources, save the URL and checked date, preserve supporting excerpts, and leave missing or conflicting facts unknown. The guide includes no company-specific process claims.
- **Behavioral story bank:** candidate-authored stories record situation, task/responsibility, personal action, ownership, trade-offs, outcome, competency tags, and an exact source statement. Candidates must confirm the story and separately opt in before tutor practice receives it.

## Implementation details

- `shared/role-packs.ts` defines original-authorship/license and source/version metadata, intended levels, stage, rubric version, review status/checklist, limitations, and execution boundaries for role content. New material is authored as original prompts; citations are topic references whose reachability and identity have been checked, with content and rights review still pending.
- `selectRolePacks` makes the added Quality Engineering content available from a matching confirmed role and includes shared behavioral and interview-stage coverage. `/api/role-packs` returns the role catalog and company-process worksheet with the candidate's selected packs.
- The story form lets the candidate create, inspect, edit/reconfirm, rehearse, and delete stories. The server validates bounded fields and source-quote grounding. Only confirmed stories explicitly opted into practice are sent to the tutor; assistant-generated suggestions are not promoted into confirmed candidate history. Owner isolation and encrypted export/restore are covered.
- Interview and diagnostic assessment records retain the pack and competency versions, content hashes, and rubric snapshot used at the time. Later content edits affect new assessments and do not silently rewrite the meaning of saved results.

## Local verification

`npm run check` passed on December 7, including TypeScript and the Angular build. The initial bundle is about 1.08 MB against the 1 MB warning threshold. The focused content and adjacent role-pack, learning, practice, and interview test selection passed 137 tests with no failures. These checks verify contracts, persistence, opt-in behavior, and snapshot stability; they do not validate subject-matter quality or prove cited URLs remain current.

## Independent acceptance checklist

- [ ] A qualified reviewer independently checks each new pack's factual accuracy, candidate usefulness, level/stage fit, rubric anchors, question clarity, and limits.
- [ ] A completed checklist and named reviewer/date are saved with each pack; do not replace `needs-domain-review` until review is complete.
- [x] Repository check, December 8: all 15 source URLs resolve to the intended authoritative source; checked versions, moving aliases, redirect and index-only limits are [recorded separately](role-content-source-check.md).
- [ ] Independently review the supporting source sections/versions and confirm that any reused material has a compatible license and required attribution. The repository link check does not complete the pack-level review checklist.
- [ ] Confirm original prompts are distinguishable from source material and that examples do not imply an employer-specific process or candidate achievement.
- [ ] Verify company research notes keep source excerpts separate from inference, expose dates and uncertainty, and mark unsupported or contradictory details unknown.
- [ ] Review story-source validation, edit/reconfirmation, deletion, owner isolation, backup/restore, and tutor opt-in behavior. Ensure an unconfirmed or opted-out story never enters coach context.
- [ ] Confirm strict practice does not expose coaching hints through new questions or lessons, and a discussion exercise is never represented as code or tests that were executed.
- [ ] Recheck historical content snapshots after a pack/rubric update and ensure old assessment interpretation remains stable.

CR-05 remains open until this review is completed. No external review or outreach has been performed.
