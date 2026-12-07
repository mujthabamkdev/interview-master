# Huru → Interview Master: feature and UI review

Research date: December 6, 2026. Live Chrome interview, debrief and replay-control review: December 7, 2026. Local source: `13c8f35 + existing working-tree changes; source anchors refreshed December 7, 2026`.

**Recommendation:** finish the native voice-to-feedback loop, expose the existing strengths clearly, then add job targets and question discovery. A broad visual rebrand is not the priority.

**Status:** Authenticated walkthrough, live Chrome interview, generated debrief and replay controls reviewed. The user conducted the free five-minute audio-only call; the agent observed the room and reviewed the generated results. No résumé was supplied.

## Evidence and scope

Observed means controls or content actually seen in the authenticated browser. Published means Huru’s own public description. Source verified means inspected code, not exercised runtime behavior. Proposed benefits and acceptance criteria are hypotheses, not measured user outcomes. The working tree already had unrelated changes; application files were not edited for this review.

- **Sign-in and onboarding — Observed:** No résumé used. Selected Software and IT only; no invented work history or skill claims.
- **Mock interview catalog — Observed:** 29 loaded categories, role metadata, search and category detail. No 15-minute role session started.
- **Custom Interviews — Observed:** Required title/JD fields, 2,000-character JD counter, five-question manual builder and extension link. No generated custom interview submitted.
- **Results — Observed before and after interview:** Initial empty-state/type/date controls and the generated conversational report were inspected. Account-wide history persistence after reload was not retested.
- **Interview Skills Agent — Observed before assessment:** Five-answer initial assessment, five skill areas, adaptive-plan explanation and optional personalization fields. Ten-minute assessment not started.
- **Résumé tools — Controls observed only:** Generated/Uploaded tabs and the three-step creation entry were seen. No upload or generation; uploaded-library access was blocked and not retried.
- **Jobs — Region-limited:** The account showed not available in your region, with a US-first message. No alert subscription or region change.
- **Account menu — Observed controls only:** Job profile and sign-out actions. Private profile details and identifiers are excluded from this report.
- **Live interview preflight — Observed:** Problem-Solving, five minutes, Maya, Standard, audio-only. Five minutes available; 10/15/20-minute lengths locked to contributions.
- **Live interview and generated debrief — Observed in Chrome:** User conducted the authorized five-minute audio-only interview. Observed adaptive follow-ups, live captions and recording state; inspected the generated overview, insights, key moments and both answer groups. Tested answer-to-replay navigation and pause. No second interview, camera test, metric calibration or audio-fidelity assessment.

The local test sign-in was opened against the existing synthetic in-memory fixture. Local UI findings below are primarily code based; no current real-device, full-product accessibility or production-readiness claim is made. No paid services, new cloud resources or billing changes were used.

## Existing capabilities to preserve

- JD/CV personalization, confirmation of candidate facts and per-interview profile snapshots.
- Direct quick text drills, saved target snapshots and restoration of frozen profile/settings.
- Guided and strict rounds; existing pause/resume, saved drafts, retry and source-linked feedback.
- Behavioral stories, panel rehearsal, work samples and selected reviewer packets.
- Tutor plans, prerequisite-aware scheduling, diagnostics and independent retests.
- Honest unscored states, transcript-correction provenance and cautious comparable-score rules.
- Guest practice, encrypted storage/backups, owner isolation and explicit audio consent/retention.
- The calm visual identity, four primary destinations, responsive drawer, focus styles and reduced-motion support.

Do not describe JD/CV personalization, mock interviews, progress, stories, tutoring, plans or independent retests as missing. Guest practice intentionally has five fixed questions without AI scoring. Native voice and guided voice have different assessment behavior.

## Prioritized feature and workflow gaps

P0 = fix the core journey first; P1 = next product slice; P2 = expansion; P3 = defer until demand is established. These priorities do not rename existing project backlog phases. Effort is relative: F01/F02 require backend/frontend contracts; F03/F04 are new saved workflows; F08/F09 have substantial validation requirements.

### F01 · P0 · Complete the native call → feedback → practice journey
**Current state — Incomplete:** An all-native voice call saves question/answer turns without assessments. Completion summarizes existing assessments; with none, it returns not_assessed. A manually requested, provider-specific recap is available, so coaching is not wholly absent.

**Suggested change:** Add an explicit post-call review with separate transcript, recording and assessment states, safe retry and cancellation. Generate only evidence-grounded feedback through a verified local/free connection. Offer transcript-only completion when assessment is unavailable; never fabricate a score or candidate experience.

**Acceptance:** A completed native call either has supported answer feedback and one linked drill, or clearly says Transcript saved — assessment unavailable, with a safe retry. State which main-answer and follow-up turns were assessed. Reload never duplicates assessment. Rewrites use confirmed facts or visibly labelled hypothetical placeholders.

**Local evidence:** [server/live-interview.ts:16](../server/live-interview.ts#L16), [server/live-interview.ts:99](../server/live-interview.ts#L99), [server/index.ts:750](../server/index.ts#L750), [server/scoring.ts:8](../server/scoring.ts#L8), [server/index.ts:460](../server/index.ts#L460).

**Huru reference:** Observed after the completed Chrome call: transcript/recording readiness, asynchronous scoring, a generated overall score with answer/conversation weighting, per-answer dimensions, timestamped coaching and explicit Not assessed. Metric accuracy and scoring validity were not independently established. [Source](https://appv2.huru.ai/results).

### F02 · P0 · Choose voice mode from actual device capabilities
**Current state — Incomplete:** Selected voice interviews outside panel/work-sample rounds choose native voice without a readiness check; the engine requires Apple Silicon macOS. Quick text drill already provides a direct intentional typing path and bypasses native voice. Capability-based voice selection and a deliberate guided-voice alternative remain incomplete.

**Suggested change:** Distinguish Live voice, Guided voice and Type. Label Supported, Warming up and Unavailable from real checks. Keep voice as the recommended path when ready and provide direct alternatives. Separate system-owned Connecting, Reconnecting and Microphone off states from interviewer dialogue; existing transport phases should drive recovery actions.

**Acceptance:** An unsupported platform never enters a doomed native startup. A warm-up is distinguishable from unsupported hardware. Switching modes preserves transcribed drafts and requires a choice for unsent audio.

**Local evidence:** [src/app/app.component.ts:600](../src/app/app.component.ts#L600), [server/live-voice-engine.ts:31](../server/live-voice-engine.ts#L31), [server/index.ts:432](../server/index.ts#L432), [src/app/app.component.html:1220](../src/app/app.component.html#L1220), [src/app/live-interview-call.ts:93](../src/app/live-interview-call.ts#L93), [src/app/app.component.html:1174](../src/app/app.component.html#L1174).

**Huru reference:** Setup made format and recording choice visible. The live room exposed recording, turn state and controls. An interviewer caption mentioned a dropped line; that dialogue alone does not establish a real network failure. [Source](https://appv2.huru.ai/conversational-interview/setup).

### F03 · P1 · Save several target jobs and switch between them
**Current state — Partial:** Quick text drills already select saved target snapshots, display role/company/JD/CV and restore earlier frozen profile/settings. The remaining gap is a named target-job workspace shared across voice interviews, stories and plans; the main profile still holds one company/JD/CV.

**Suggested change:** Extend the existing snapshot selector into named job targets with company, role, pasted JD and source URL. Reuse frozen snapshots across voice interviews, stories and plans. Preserve the working quick-text selector; start with paste/import rather than job aggregation.

**Acceptance:** Two target jobs retain different JDs and histories. Switching the active job never changes old session context or silently rewrites the candidate profile.

**Local evidence:** [shared/types.ts:3](../shared/types.ts#L3), [shared/types.ts:45](../shared/types.ts#L45), [server/index.ts:262](../server/index.ts#L262), [src/app/app.component.html:967](../src/app/app.component.html#L967), [src/app/app.component.html:1175](../src/app/app.component.html#L1175), [src/app/app.component.ts:493](../src/app/app.component.ts#L493), [server/index.ts:394](../server/index.ts#L394), [server/index.ts:400](../server/index.ts#L400).

**Huru reference:** Custom interviews separate job-title/JD entry from broad role practice; the resume area organizes generated versions per application. [Source](https://appv2.huru.ai/custom).

### F04 · P1 · Search, save and assemble practice questions
**Current state — Missing workflow:** The library exposes role packs, lessons and exercises. It is not a searchable question catalog with favorites and candidate-created sets.

**Suggested change:** Search across questions, roles, skills and synonyms. Add filters for round, difficulty and completion; save questions and make a short custom set. Preserve authored item IDs, versions and exposure tracking.

**Acceptance:** Searching software finds Software Developer material even when its category is Information Technology. A saved custom set can be resumed; a repeated item is never labeled a novel independent check.

**Local evidence:** [src/app/app.component.html:666](../src/app/app.component.html#L666), [shared/role-packs.ts:35](../shared/role-packs.ts#L35), [server/diagnostics.ts:46](../server/diagnostics.ts#L46).

**Huru reference:** Huru exposes categories, search, grid/list controls and manual interviews of up to five questions. Its category search returned no result for Software despite a Software Developer role deeper in IT. [Source](https://appv2.huru.ai/custom).

### F05 · P1 · Deepen reviewed role and question coverage
**Current state — Limited coverage:** There are eight technology-oriented role packs and seventeen competencies, including Quality engineering and Screen/HR/work-sample coverage. A deeper reviewed bank for independent checks remains useful; adaptive generation does not establish that depth.

**Suggested change:** Deepen existing engineering roles first: levels, follow-up probes, failures, trade-offs and rubrics. Expand into other professions only if the intended audience needs them.

**Acceptance:** Each supported role has reviewed variants with provenance and enough unseen items for the promised checks. UI lists actual coverage and limitations rather than implying universal expertise. Verify that a follow-up probes evidence in the preceding candidate answer; adaptation already exists and is not a new missing feature.

**Local evidence:** [shared/role-packs.ts:35](../shared/role-packs.ts#L35), [tests/role-pack-coverage.test.ts:7](../tests/role-pack-coverage.test.ts#L7), [server/diagnostics.ts:46](../server/diagnostics.ts#L46), [server/interviewer-context.ts:51](../server/interviewer-context.ts#L51), [shared/role-packs.ts:60](../shared/role-packs.ts#L60), [shared/role-packs.ts:64](../shared/role-packs.ts#L64), [shared/role-packs.ts:27](../shared/role-packs.ts#L27).

**Huru reference:** The catalog displayed 29 categories. In the observed live call, Maya referenced the preceding customer-service answer, requested a concrete incident, then changed angle when the candidate could not recall one. This establishes an example of adaptation, not broad quality or coverage. [Source](https://appv2.huru.ai/).

### F06 · P1 · Compare a revised answer with its earlier attempt
**Current state — Partial:** Supported answer feedback, a correction drill, transcript provenance and conservative trends already exist. They do not form one obvious saved original → retry → comparison flow for every question.

**Suggested change:** Add a question-level Retry this answer action with attempt history and a clear rubric comparison when comparable. Keep coached retries distinct from independent checks and from correcting a misheard transcript.

**Acceptance:** A candidate can find the original, retry and changed evidence together. Edited transcripts invalidate affected scores. A coached retry never increases independent mastery by itself.

**Local evidence:** [src/app/app.component.ts:2046](../src/app/app.component.ts#L2046), [src/app/app.component.ts:2090](../src/app/app.component.ts#L2090), [src/app/app.component.ts:2104](../src/app/app.component.ts#L2104), [server/learning.ts:41](../server/learning.ts#L41).

**Huru reference:** The generated report offered whole-interview practice again and expandable answer coaching. A second attempt and a before/after comparison were not exercised; today’s free live interview was marked used. [Source](https://appv2.huru.ai/results).

### F07 · P2 · Add measured speech-delivery feedback
**Current state — Not a validated capability:** Communication review and optional transcript-structure coaching are present. They do not establish validated measurements of pace, pauses, fillers, interruptions or pronunciation.

**Suggested change:** Start with observable, timestamp-backed metrics and exact examples. Explain what is measured and what is unavailable. Keep delivery separate from technical correctness and avoid personality, emotion or accent grading. Distinguish measured speech time from elapsed wait or connection time, disclose estimates and avoid universal confidence claims from pace alone.

**Acceptance:** Every shown metric has a defined denominator and adequate timing/recognition evidence. Missing or unreliable audio produces unavailable, not a zero. Candidate testing checks different speaking styles. Verify chronological speaker segmentation, exclude connection/wait artifacts, and expose uncertainty before interpreting the result.

**Local evidence:** [server/communication.ts:6](../server/communication.ts#L6), [server/communication.ts:8](../server/communication.ts#L8), [src/app/app.component.html:1431](../src/app/app.component.html#L1431), [shared/types.ts:27](../shared/types.ts#L27).

**Huru reference:** The generated Insights section displayed talk-time split, pace, response latency, fillers, hedging, interruptions, pauses and I/we usage, plus a STAR matrix. These outputs were seen, not independently validated against the recording. Displayed transcript timestamps were not strictly chronological near the close. [Source](https://appv2.huru.ai/results).

### F08 · P2 · Opt-in synchronized recording and replay
**Current state — Deliberate scope gap:** Video is not retained. Optional candidate audio clips live only in the tab, with bounded retention; saved reports therefore do not offer durable synchronized conversation replay.

**Suggested change:** If candidates need replay, prototype local-only opt-in recording with transcript timestamps, retention controls and deletion. Evaluate browser storage before proposing any hosted media.

**Acceptance:** Recording is off by default. The candidate knows what is retained, where, for how long, and how to delete it. Seeking a transcript moment reaches the matching audio. Camera-off participation stays fully valid.

**Local evidence:** [src/app/app.component.html:1515](../src/app/app.component.html#L1515), [src/app/app.component.html:1519](../src/app/app.component.html#L1519).

**Huru reference:** The completed audio-only call exposed Listen back, timestamped transcript and question markers. Jump to answer moved replay near the selected answer; the elapsed time advanced and Pause returned the player to Play. Audio fidelity and exact word-level synchronization were not evaluated. [Source](https://appv2.huru.ai/results).

### F09 · P2 · Explicit language support and localization
**Current state — Unsupported beyond English:** A free-text profile language exists, but communication storage allows only English and explicitly marks other languages and code switching as unverified.

**Suggested change:** Show the actual supported language per voice, transcription and evaluator. Add one tested language at a time, including mixed-language and terminology checks; do not promise support from a free-text field.

**Acceptance:** Unsupported languages are explained before microphone use. Question generation, recognition, captions, playback and feedback are verified for each advertised language.

**Local evidence:** [shared/types.ts:6](../shared/types.ts#L6), [server/communication.ts:6](../server/communication.ts#L6), [server/communication.ts:8](../server/communication.ts#L8).

**Huru reference:** Huru publicly advertises five languages. This review did not conduct a multilingual interview. [Source](https://huru.ai/english-interview-practice/).

### F10 · P2 · Local-time practice planning and optional reminders
**Current state — Partial:** Daily/weekly budgets, study days, deadlines and prerequisites already shape the plan. Scheduling is explicitly UTC; calendar export and reminders were not found in the reviewed UI/routes.

**Suggested change:** Add a candidate timezone, show the next due activity in local time, and offer an opt-in calendar file before considering external calendar integrations or email.

**Acceptance:** A Kuala Lumpur candidate sees the intended local study day across UTC midnight. Changing timezone does not erase tasks. No notification or paid service is enabled implicitly.

**Local evidence:** [server/learning.ts:48](../server/learning.ts#L48), [server/learning.ts:65](../server/learning.ts#L65), [shared/types.ts:6](../shared/types.ts#L6).

**Huru reference:** The useful principle is to make the next practice action explicit; external calendar integrations were not verified in Huru.

### F11 · P2 / optional · Job-specific résumé editor and export
**Current state — Missing adjacent product:** CV extraction and interview personalization exist. A structured resume editor, per-job generated version library and export workflow are not surfaced.

**Suggested change:** Treat tailoring as an adjacent feature after the rehearsal loop works. Use confirmed facts only, a visible review/diff and a simple readable export. Do not label a proprietary score as an employer decision.

**Acceptance:** Every rewritten fact can be traced to candidate-provided evidence. No employers, dates, skills or metrics are invented. The base resume remains unchanged.

**Local evidence:** [src/app/app.component.html:974](../src/app/app.component.html#L974), [server/index.ts:831](../server/index.ts#L831), [shared/types.ts:3](../shared/types.ts#L3).

**Huru reference:** The observed resume area separates generated and uploaded versions and opens a three-step creation wizard. The public page describes editing and export; private resumes were not inspected. [Source](https://huru.ai/ai-resume-builder/).

### F12 · P3 / optional · Capture jobs from the browser without rebuilding a job board
**Current state — Missing distribution feature:** No browser extension or job URL capture workflow was found. Hosted authentication exists, but an extension, native iOS app and broad hosted parity are separate deliverables.

**Suggested change:** First support a source URL plus pasted JD. Consider an extension only when frequent users need it. Keep a full job board, enterprise administration and a native app out of the first improvement slice.

**Acceptance:** Only deliberately selected job text is imported. The candidate reviews extracted content. No browsing history, unrelated page data or private documents are collected.

**Local evidence:** [src/app/app.component.html:967](../src/app/app.component.html#L967), [shared/types.ts:3](../shared/types.ts#L3), [README.md:1](../README.md#L1).

**Huru reference:** Custom Interviews links a Chrome extension. Jobs showed a regional-unavailable state in this account; its job-to-practice flow was not verified. [Source](https://appv2.huru.ai/custom).

## Best UI direction

**A focused rehearsal workspace:** one obvious next action, a compact editable setup summary with target role and skill focus, the complete current question above a scrollable transcript, persistent call controls and a quote-led debrief. Use a smaller activity indicator and retain the current typography/palette.

- **Minimal onboarding:** Skip résumé, select a broad role, then get a useful first-practice CTA. **Apply:** Keep the existing guest flow; request optional details after a useful first experience.
- **Task-based entry:** Role library, pasted JD, own questions and behavioral quick starts are separate visible paths. **Apply:** Use Practice a role, Practice for a job and Drill a skill; reuse existing APIs.
- **Compact setup choices:** Interviewer, pressure, duration and audio/video each have a short explanation. **Apply:** Show relevant existing settings together and explain their effect.
- **Persistent start summary:** The setup footer displays five minutes, interviewer, style and recording mode beside Join. **Apply:** Use a sticky summary only after verifying focus, keyboard and small-screen behavior.
- **Expectation setting:** Preflight explains greetings, follow-ups, asking for a repeat and the final debrief. **Apply:** Tell candidates what happens and what will be saved before capture begins.
- **Evidence followed by action:** The generated debrief separated overview, insights, key moments and answer detail, with expandable coaching and timestamped replay. **Apply:** Lead with a supported quote and next drill; preserve uncertainty, fact confirmation and independent-check distinctions.
- **Unified result organization:** Results separates all, mock, custom and conversational sessions, plus a date filter. **Apply:** Unify existing session types and add findability without fragmenting the main navigation.
- **Visible call controls:** The observed room kept Captions/End, recording state and Mute/Repeat visible. The large orb left little room for the current caption. **Apply:** Keep the controls and make the complete question the primary reading surface.
- **Transparent result states:** Transcript and recording became ready before scoring; the completed report showed score weighting and a Not assessed dimension. **Apply:** Model each artifact separately, explain coverage, and never turn unavailable evidence into zero.

These patterns were observed in the authenticated walkthrough and completed Chrome interview report. Their presence does not validate assessment accuracy or user outcomes.

## Concrete UI change list

- **U01 · P1 · Show Speak and Type as direct choices:** In spoken onboarding, expose Type alongside Speak as an ordinary participation choice; typing there is currently reached through Voice isn’t working or known unavailability. Interview setup already offers Voice interview and Quick text drill directly. Preserve those controls and the confirmation step. Evidence: [src/app/app.component.html:90](../src/app/app.component.html#L90), [src/app/app.component.html:1174](../src/app/app.component.html#L1174).
- **U02 · P1 · Make the selected setup visible:** Keep the existing direct Voice interview/Quick text drill choice and visible text-drill target/context controls. For voice setup, show target role, skill focus, round, duration, style, persona and pressure in one editable summary. openSession starts at check; round/style/pressure remain behind Interview options. Distinguish a job title from a competency such as Problem-Solving. Evidence: [src/app/app.component.ts:1526](../src/app/app.component.ts#L1526), [src/app/app.component.html:1174](../src/app/app.component.html#L1174), [src/app/app.component.html:1175](../src/app/app.component.html#L1175), [src/app/app.component.html:1217](../src/app/app.component.html#L1217).
- **U03 · P1 · Separate service readiness from device readiness:** Reuse existing microphone/speaker checks in preflight and show what was checked. Explain blocked access with browser-specific recovery and Type instead. Drive Connecting/Reconnecting from transport state, not conversational claims. Native ticks already require a connected call: verify no elapsed-time increase during initial connection or reconnection. Huru’s timer was visible while the interviewer was still joining; this does not prove how allowance is charged. Evidence: [src/app/app.component.ts:1437](../src/app/app.component.ts#L1437), [src/app/app.component.ts:1228](../src/app/app.component.ts#L1228), [src/app/live-interview-call.ts:93](../src/app/live-interview-call.ts#L93), [src/app/app.component.ts:1465](../src/app/app.component.ts#L1465).
- **U04 · P1 · Keep safe call actions visible:** Keep labelled microphone state, Captions, Repeat question, Pause, Type instead and End reachable without overflow; show pending/disabled states. Preserve the complete current interviewer question above a scrollable transcript and use a smaller activity orb. Native captions currently retain only the trailing 600 characters: preserve access to the beginning and end at narrow widths and enlarged text. Evidence: [src/app/app.component.html:1303](../src/app/app.component.html#L1303), [src/app/live-interview-call.ts:143](../src/app/live-interview-call.ts#L143).
- **U05 · P1 · Make every answer in a report navigable:** Turn passive answer-result rows into named links/buttons to their evidence, corrections and attempts. A targeted correction-editor jump already exists; generalize that behavior rather than rebuilding it. If optional replay is added, link each answer and highlighted quote to its timestamp; visibly confirm seek/play state and retain keyboard focus. Evidence: [src/app/round-report-visuals.component.html:27](../src/app/round-report-visuals.component.html#L27), [src/app/app.component.ts:707](../src/app/app.component.ts#L707).
- **U06 · P1 · Lead a debrief with one useful correction:** Show one supported strength, one priority improvement, its quote and a practice action. Make answer detail expandable with the full main-answer/follow-up evidence, rubric and assessment scope. Explain score weighting and exclude Not assessed dimensions. Keep hypothetical examples labelled and require confirmation of missing facts. Native calls need F01; layout changes alone do not create assessments. Evidence: [src/app/app.component.ts:2050](../src/app/app.component.ts#L2050).
- **U07 · P2 · Search and filter interview history:** Filter by role/target, round, date, mode and assessment state. Use a focused report detail with an obvious back action; the current report is rendered below the complete session list. Evidence: [src/app/app.component.html:212](../src/app/app.component.html#L212).
- **U08 · P2 · Make Today’s recommendation concrete:** Keep the existing main action. Name the resumable round and show the last supported correction or due independent check before secondary activity charts. Recommendation logic already exists. Evidence: [src/app/app.component.ts:592](../src/app/app.component.ts#L592).
- **U09 · P2 · Label job context where practice starts:** Make the selected role, company, JD and CV equally clear in voice setup and across workflows. Quick text drill already displays and lets candidates review its frozen target snapshot before starting; preserve that behavior. A shared named-target workspace requires F03. Evidence: [src/app/app.component.html:967](../src/app/app.component.html#L967), [src/app/app.component.html:1175](../src/app/app.component.html#L1175), [src/app/app.component.html:1405](../src/app/app.component.html#L1405).
- **U10 · P2 · Make progress understandable without the chart:** Keep activity distinct from assessed evidence. Add an accessible data list/summary for activity images; do not present completion percentages as mastery or average incomparable rubrics. Evidence: [src/app/app.component.html:138](../src/app/app.component.html#L138).
- **U11 · P2 · Let guests retain their own work:** Offer Copy answers or a local text export before exiting/restarting. An explicit reviewed account-transfer flow can follow. Keep the truthful no-AI-assessment label. Evidence: [src/app/guest-practice.component.html:44](../src/app/guest-practice.component.html#L44), [src/app/guest-practice.component.html:62](../src/app/guest-practice.component.html#L62).
- **U12 · P3 · Consolidate styling after the flow fixes:** Preserve the current restrained identity and four primary navigation destinations. Ten root stylesheet layers create maintenance risk; consolidate ownership incrementally, without a global rebrand. Evidence: [src/app/app.component.ts:25](../src/app/app.component.ts#L25).

## Huru patterns to improve upon

- Do not copy every visual treatment: colorful promotional cards, gradients and a supporter pitch can compete with the candidate’s current task.
- Keep four named primary destinations and clear compact navigation. Huru’s desktop Chrome sidebar was labelled; an earlier narrower view was icon-only. Treat width-specific observations as such.
- Search roles as well as categories. The observed Software search missed a role that existed inside Information Technology.
- Avoid showing 0 categories or 0K interviews while data is merely loading. Use loading states that cannot be mistaken for real totals.
- Make permission language match the chosen mode. The audio-only setup still said camera and microphone would be requested.
- Use in-app allowance checks as authority. The public free-everything message did not describe the paid locks on 10/15/20-minute live sessions.
- Do not add hiring predictions, personality/emotion scores, unsupported readiness verdicts or unconsented media retention to imitate a competitor.
- Keep the target role and practice competency distinct. In the observed call the candidate asked which job the interview was for, and the interviewer described a Problem-Solving role.
- Do not let a decorative orb displace the full question or start an unexplained countdown while the interviewer is joining. Verify the existing connected-only timer behavior in our project.
- Do not present invented incident details as Your answer, improved. The inspected example supplied an outage/update/rollback story not established in the displayed candidate answer; use labelled hypotheticals or ask for missing facts.
- Disclose metric definitions and uncertainty. The observed results showed a pace value and response-latency estimate without independently verified timing; transcript order near the close was not strictly chronological.
- Review the complete answer group. Q2’s expanded What you said showed the initial response, while a substantial follow-up answer appeared separately in the transcript. Do not infer from this UI alone which turns the evaluator used.
- Use one source of list numbering. The expanded structure guide visibly repeated numbers (for example, 1. 1.).

## Suggested sequence and verification

1. **Core reliability:** F01 + F02. Agree on post-call assessment states and actual voice-capability responses before changing the UI. Verify using injected fixtures, then separately validate real devices and verified no-charge model access.
2. **Make existing value visible:** U01–U06, U08–U09. Reuse confirmed profiles, debrief helpers, correction drills and existing route/state behavior.
3. **Improve repeat use:** F03–F06 plus U07/U10/U11. Add job targets, richer reviewed content, question search and comparable attempt review.
4. **Expand deliberately:** language, measured delivery, local recording, résumé tailoring and browser capture only after demand and validation. Job aggregation, enterprise administration and a native app are optional, not prerequisites.

For every changed flow, verify keyboard operation, focus restoration, clear save/capture/error states, 320/390 CSS-pixel widths and enlarged text, no lost drafts, sign-out cleanup, owner isolation and truthful assessment labels. These are acceptance requirements, not checks performed by this research. Never call a provider in a test unless its no-charge access and remaining allowance are verified.

## Live Chrome interview and results — observed December 7, 2026

Setup: **Problem-Solving · 5 minutes · Maya · Standard · audio-only**. The user supplied spoken responses; no résumé was supplied. Earlier browser access interruptions were superseded by successful direct Chrome observation.

- Audio-only room with Intro → Questions, live interviewer/candidate captions, recording badge, timer, Captions/End and Mute/Repeat controls.
- A follow-up referenced the preceding answer; the interviewer changed angle when the candidate requested a more specific prompt.
- User screenshot showed 4:53 remaining while interviewer joining. A later line-dropped caption is dialogue, not verified transport evidence.
- Processing confirmed recording saved, transcript stored and handed over for scoring. Transcript/recording were ready while answer scores and written debrief were still pending; the report then populated.
- Generated report: overall score and visible answer/conversation weighting; explicit Not assessed; overview, insights, key moments and two expandable answer groups.
- Per-answer detail: follow-up prompts, candidate text, five rubric dimensions, what worked, next improvement, improved-answer example and structure guidance.
- Jump to answer changed playback to near the selected answer, elapsed time advanced, and Pause returned the player to Play. Replay was left paused.
- Whole-interview practice again was visible; today’s free live interview was explicitly marked used. No contribution or second interview was started.

**Limits of this test:**

- No independent validation of scoring, timing metrics, voice quality, recognition accuracy or exact replay synchronization.
- Live control visibility was observed; Captions, Mute, Repeat and End were not individually exercised by the agent during the user’s call.
- No camera/video, multilingual session, repeated-attempt comparison, persistence-after-reload or network-failure injection.
- No résumé supplied or opened, no generation/upload, no account/billing changes and no paid follow-up.

**Most useful product lessons:** finish F01’s native-call assessment journey; refine F02/U03 readiness and connection states; make U04 question-led; link U05 evidence to replay; preserve U06 factual provenance; validate F07 metrics before making claims.

## Deliverables

- [Portable interactive review](../output/huru-review/index.html)
- [Structured review data](../output/huru-review/review-data.json)
- [Canvas-compatible source](../output/huru-review/huru-project-review.canvas.tsx). This source is not registered as a live managed canvas. The portable HTML is the primary visual deliverable.

Public references: [Huru](https://huru.ai/), [scoring](https://huru.ai/how-huru-scores-answers/), [résumé builder](https://huru.ai/ai-resume-builder/), [language practice](https://huru.ai/english-interview-practice/). Public claims are vendor descriptions; authenticated allowance/availability controls take precedence.
