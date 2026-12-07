# AI interview masterclass: research and product gap audit

Research date: **December 1, 2026**. Scope: candidate preparation through spoken interviews, a visible AI interviewer, personalized teaching, and demonstrated improvement. This is a product and engineering backlog, not a claim that these capabilities have shipped.

## Product decision

Build a **personal interview coach that remembers evidence and proves improvement**, with audio/video as the primary experience. The useful unit of progress is a weakness the candidate can now handle independently in a new interview situation, not a completed chat, a generated lesson, or a higher score on a repeated question.

The central loop should be:

**Understand the candidate → diagnose by interviewing → identify a supported gap → teach briefly → rehearse aloud or in a workbench → retry → retest a new problem later → adapt the plan.**

Every interaction may inform the next action, but it must not automatically become a personal fact or a mastery claim. Keep assessment standards and verified content stable while adapting examples, depth, assistance, timing, and the route through prerequisites. A curated question or lesson library can support this; a compulsory fixed sequence cannot be the personal plan.

## Research method and limits

- Reviewed current official pages for four relevant products, two public interview projects, two media frameworks, and primary research/standards listed below. Product features are vendor claims, not independently verified performance. No competitor account sessions or paid subscriptions were used.
- Inspected the current working tree, including the uncommitted adaptive implementation. Separate read-only media and learner-model audits supplied source references. Existing targeted learning, scoring, and adaptive API tests passed **22/22** during the audit. Two additional pure-function/provider-validation reproductions exposed the trend and negation issues below; they are not yet permanent regression tests.
- Some publisher pages were unavailable. Dunlosky, Bastani, and Koenecke findings were checked against publisher-deposited abstracts through Crossref; claims here stay within those abstracts. Other cited pages were retrieved directly. This is a focused product investigation, not a systematic literature review.
- No new real microphone/video acceptance session, hosted OAuth test, or deployed release verification was performed in this research pass. Earlier local text-flow verification remains useful but does not establish real-time audio/video quality or learning efficacy.
- No application code, credentials, deployment, infrastructure, or Oracle account settings were changed. These benchmarks are not recommendations to buy services.

## What comparable products and projects suggest

### Product benchmarks

- **Yoodli [S01]:** scenario roleplay and scenario-specific feedback show why a speaking coach should respond to a concrete situation and observable behavior. Borrow configurable practice objectives and actionable feedback. Its broader workplace-training claims do not prove interview-preparation outcomes for this product.
- **Big Interview [S02]:** combines expert lessons, video interview practice, feedback, and an answer builder. Borrow the connected learn/practice/review experience and structured story preparation. Personal routing should be adaptive rather than copying its preset pathways.
- **Huru [S03]:** currently advertises conversational follow-ups, role/job-description practice, adjustable pressure, captions, audio-only or video, and a detailed debrief. These are relevant interaction benchmarks. Its facial/delivery scoring and readiness labels are not evidence that those measurements are valid; do not copy them uncritically.
- **Aced, formerly Exponent [S04]:** combines role-specific courses, spoken AI mocks with rubrics, peer practice, and expert coaching. Borrow authentic role work and a route to human feedback when automated assessment is uncertain. Its current official site redirects from `tryexponent.com` to `aced.io`.

Audio, an avatar, and a long report are therefore useful foundations rather than sufficient differentiation. The stronger product promise is that the same candidate's diagnostic evidence, lessons, practice artifacts, and later independent performance remain connected and inspectable.

### Open-source references and reuse limits

- **DeepInterview [S05], Apache-2.0:** its README separates preparation, a lean live voice loop, and post-call scoring/coaching, with provider adapters and role/language packs. That separation is a useful design reference. The README explicitly describes an early build, offline mock adapters, provider keys needed for live voice, and avatars still in progress. It was not run or independently validated in this audit.
- **interview-practice [S06], MIT:** offers role/persona selection, adaptive probes, job-description preparation, a behavioral story bank, and reports. It explicitly uses a turn-based state machine with browser speech. Borrow story-bank and workflow ideas; this is not proof of a continuous audio/video implementation or calibrated scoring.
- Inspect exact files, pin revisions, retain notices, and review transitive asset/model/voice licenses before any reuse. Repository license metadata alone does not authorize every avatar, recording, question bank, or third-party service. No code was copied.

### Media architecture references

**LiveKit [S07]** documents semantic turn detection, voice activity detection, interruption handling, and distinguishing interruptions from short acknowledgements. **Pipecat [S08]** documents provider-independent multimodal pipelines and transports. These identify engineering problems the existing batch dictation path does not solve; neither has been selected or integrated.

Compare a minimal transport integration against a framework spike using the existing Angular/TypeScript/Fastify stack. A new Python service or agent framework needs a measured benefit. An open-source framework does not make its hosting, inference, video generation, or network traffic free.

## What learning evidence supports

- **Retrieval and spacing [S09]:** the Dunlosky review rates practice testing and distributed practice highly across the conditions it reviewed. Make the candidate retrieve an explanation, solve a task, or answer aloud before seeing a solution, then schedule a later recall attempt. It does not establish one universal review interval or guarantee interview success. Use self-explanation/interleaving where appropriate, with more caution than the strongest findings.
- **Designed tutoring can help [S10]:** Kestin and colleagues' randomized college-physics study found stronger immediate learning with its purpose-built tutor than the compared active-learning lessons. The implementation used pedagogical structure, targeted feedback, and self-pacing. This is evidence to test those design choices, not evidence that any chat model teaches better or that the result transfers to hiring outcomes.
- **Assisted success can conceal dependency [S11]:** Bastani and colleagues' high-school mathematics experiment distinguishes performance with AI available from later independent performance; unrestricted assistance could harm the latter, while tutoring safeguards mitigated the effect. Separate teaching, hints, practice, and unassisted assessment. Never count a polished AI-written answer as candidate mastery.
- **Structured learner signals can matter more than more chat [S12]:** Khan Academy's May 2026 product report describes improvements from concise practice-history and prerequisite signals, while hard-to-parse context did not help. It also reports latency improvements from shorter outputs and selective calls. This is an organization-reported product experiment, not an independent interview study. Test compact relevant evidence instead of putting the entire history into every prompt.
- **Stable assessment standards [S13]:** OPM's structured-interview guidance uses job-related competencies and consistent rating standards. Adapt that principle into versioned preparation rubrics with anchored examples. Adaptive practice is not identical to a standardized hiring interview, and this product should not claim to be a validated hiring selection instrument.
- **Video and speech measurements need restraint [S14–S15]:** Barrett and colleagues caution against treating facial movements as diagnostic emotion signals; Koenecke and colleagues documented disparities in the speech systems and populations they studied. Do not infer honesty, personality, hireability, or mental state from a face, accent, silence, gaze, or filler count. Validate the selected current transcription stack with intended users and let candidates correct transcription errors.
- **Access is foundational [S16]:** captions, keyboard operation, visible states, and adjustable timing belong in the core media experience. Audio/video remains the default product direction while text and camera-off participation remain usable accommodations without a skill-score penalty.

## Current implementation: useful core and remaining gaps

The adaptive changes are real: blank onboarding, confirmed profiles, profile-conditioned openings, answer-dependent follow-ups, evidence quotations, saved reports, a persistent tutor, and generated tasks are useful foundations. Preserve encrypted owner-scoped storage, exam feedback withholding, explicit browser-practice labeling, and answer recovery.

The code still falls short of the proposed product in the following specific ways:

1. **Speech is dictation into a text answer.** `src/app/app.component.ts:345–392` records a clip and uploads after stop; `:254–262` submits text. The interview template at `src/app/app.component.html:76` retains separate dictation and Send actions. There is no continuous conversational media contract in `shared/types.ts:13–28`.
2. **Video is a self-preview.** `src/app/app.component.ts:276–281` attaches the candidate's camera to `cameraPreview`; the template says it is not recorded or analysed. There is no AI interviewer video participant. Do not describe this as a face-to-face AI video interview.
3. **Four media trust defects need regression coverage.** Local-speech readiness failure can start browser recognition (`app.component.ts:293–305`); pause/finish can discard audio still being recorded/transcribed (`:239–240`, `:265–267`, `:398–405`); question playback can overlap dictation (`:449–450`); hosted transcription can still be described as staying on the user's computer (`server/speech.ts:40`, `:139–152`).
4. **Personalization is recent text, not a durable evidence model.** `shared/types.ts:3–25` has no competency-linked observations, assessed practice attempts, or assistance history. `server/learning.ts:4–24` rebuilds seven broad round buckets. A misconception found in an exercise is not a first-class target available to every later interview.
5. **A trend can imply more than the evidence supports.** An audit reproduction fed one exam with unrelated TLS, garbage-collection, and SQL answers scored 20/50/80 into the current plan builder. It reported three independent attempts and an improving trend. These are not comparable independent retests or retained progress (`server/learning.ts:7–24`).
6. **Profile suggestions mishandle negation.** A validation reproduction accepted Rust/backend suggestions from “I have never used Rust. I do not want a backend role.” Suggestions still require review, which mitigates harm, but substring grounding is insufficient (`server/providers.ts:286–301`).
7. **Completion is not demonstrated learning.** Next exercises are unstructured, assigned 20 minutes, and mapped to a round's first skill (`server/index.ts:97–105`). A task can be completed without an assessed attempt (`:276–288`). There is no linked correction/novel-retest chain.
8. **The tutor must assign tasks on every reply.** `server/providers.ts:59–79`, `:278–279` require 1–4 tasks; `server/index.ts:141–146` replaces pristine tutor tasks after every successful message. A clarification or explanation should be allowed without rerolling the queue. The schedule does not enforce the reported weekly budget (`server/learning.ts:26–31`).
9. **Technical work is not durable assessment evidence.** Existing lab execution is useful, but native results are transient; code/diagram work is saved as a task-answer string and tutor context is truncated (`server/native-labs.ts:50–65`; `app.component.ts:447`, `:454–455`; `server/providers.ts:271`). Tests must be tied to the exact artifact revision.
10. **Coverage and proof are narrower than the product ambition.** Generated prompts accept different profiles, but fixtures/library/round language retain frontend/Angular assumptions. Speech browser tests mock capture/transcription and do not prove intelligibility, natural timing, interviewer video, or synchronization. Passing them is necessary, not sufficient.

These findings are recorded as open work in `TODO.md` with acceptance conditions; the prior adaptive-core completion items remain intact.

## Intended candidate experience

1. **Talk through setup:** collect role, level, interview date/stages, actual background, job description, available time, preferred language, and accommodations. Confirm a concise profile; distinguish past experience, aspirations, and observed ability. Do not ask again for facts already confirmed.
2. **Take a short diagnostic call:** show the AI interviewer, captions, device status, and a clear recording choice. Ask a few high-information questions and request clarification rather than guessing the candidate's level.
3. **Receive a small priority set:** explain the most consequential supported gaps, their evidence, and why the next activity is worth the available time. Avoid an overwhelming generic syllabus.
4. **Learn actively:** a brief explanation or worked example leads to a candidate attempt, targeted feedback, and reduced assistance. Offer voice teaching and a workbench when code, diagrams, or calculations are the actual skill.
5. **Rehearse the difficult moment:** replay an optional consented clip, redo the answer, then handle a new follow-up. Preserve genuine candidate experiences; do not invent achievements or numbers.
6. **Prove transfer:** an unseen comparable question is assessed without hints. Revisit the competency later and distinguish retention, exposure, difficulty, and evaluator changes.
7. **Prepare for the actual loop:** rehearse the relevant recruiter, technical, behavioral, work-sample, or panel stages with realistic clarification and time pressure. Camera-off/accessibility choices do not reduce content scores.
8. **Keep control:** inspect/correct learner memory, change goals or time budget, defer a task, and understand why the plan changed. No silent task churn or hidden personal inference.

## Architecture that helps agents personalize quickly

### Shared contracts, not separate agent biographies

Extend the existing vault with versioned records:

- `CandidateFact`: confirmed value, current/desired distinction, source, confirmation, and supersession.
- `LearningObservation`: competency, observed claim, source answer/artifact/time range, uncertainty, assistance, and rubric/evaluator version.
- `PracticeAttempt`: objective, artifact revision, result, help received, feedback, and remediation/retest relationships.
- `LearnerState`: derived competency estimates, unresolved misconceptions, confidence, recent successes, and next reviews. Rebuild idempotently from observations; retain “unknown.”
- `SessionEvent` and optional `MediaAsset`: stable event IDs/timestamps, speaker/turn, corrected transcript lineage, explicit recording consent, retention, and encrypted media reference. Never turn generated interviewer text into candidate evidence.
- `PlanDecision`: keep/add/modify/defer/remove actions with objective, prerequisites, reason, budget, and supporting observations. Existing saved work survives changes.

Use deterministic relevance selection by target competency, unresolved gap, prerequisite, recency, and interview deadline. Supply compact summaries with source IDs; fetch the underlying evidence only when needed. Test retrieval against older unresolved gaps before adding a vector database.

### Keep the live path lean

Prepare the job/profile brief, competency targets, and safe follow-up options before the call. Stream listening and speaking on a dedicated session path. Run expensive rubric evaluation and plan updates after a turn or after the session, without blocking the interviewer or leaking exam feedback. Distinguish speech recognition confidence from knowledge confidence.

Define narrow validated actions for reading evidence, requesting clarification, selecting a question, assessing an attempt, proposing a profile change, and revising a plan. Use idempotency, authorization, evidence checks, bounded context, and cancellation. These are logical responsibilities; they do not require autonomous agents or one process per role.

### Choose media providers by measured capability

Probe the configured provider for streaming text/audio, supported language/voices, cancellation, transport, and limits. A working text CLI/custom endpoint does not establish live speech capability. Compare self-hosted/open-source options within the actual resource envelope before selecting any new dependency. Keep unsupported modes explicit.

For video, evaluate a clearly disclosed original/licensed rendered interviewer synchronized with speech before assuming photorealistic generated video is required. An idle stock loop or candidate preview cannot count as a functioning interviewer. Asset, voice, and likeness rights must be verified.

No Oracle change is authorized by this research. Any future Oracle work must remain on the **non-upgraded Free Tier**, verify exact Always Free eligibility and remaining limits, and stop or defer when capacity is unavailable. Do not enable billing or use a paid fallback to meet a media target.

## How to establish that it actually helps

Track baseline-to-novel-retest performance, delayed retention, active practice minutes, assistance level, and human-rubric agreement. Record evaluator identity/version and source coverage. Separate user confidence from demonstrated skill. Completion counts, conversation length, repeated-item gains, or an AI “hire” verdict are not sufficient outcome measures.

Before saying “faster than normal LLM chat,” run a consented, time-matched prospective comparison against the same underlying model in a generic chat workflow. Use unseen tasks, blinded human review where feasible, and delayed checks; report sample size, uncertainty, attrition, and limitations. No such superiority has been established here.

For media, measure end-of-turn to first audible response, interruption stop time, false turn endings, intelligibility, caption corrections, disconnect recovery, and A/V synchronization on named devices/networks. Set provisional latency targets during the spike and publish measured results; do not substitute a provider's marketing latency or mock timing.

## Delivery sequence and release boundary

1. **Correct trust defects and agree contracts:** TODO MC-01, MC-05–MC-08. Reuse current persistence and tests.
2. **Prove one complete live vertical slice:** MC-02–MC-04, MC-09–MC-11, on one supported provider/device configuration. It must include a visible interviewer, spoken follow-up, supported report, targeted exercise, and an independent retest.
3. **Make the teaching loop useful:** MC-12–MC-25. Expand only after the first slice is reviewable and measured.
4. **Expand formats and support:** MC-26–MC-30 after outcome and capacity evidence.

For later implementation, assign one owner to shared contracts and `server/index.ts`; separate ownership for media client/transport, learner-state/policy, and evaluation/tests. Integration must use agreed contracts. Do not merge concurrent edits to the same Angular component or API file without coordination.

A release must pass fresh-owner and returning-owner journeys, sign-in/profile consistency, actual audio/video tests, report persistence, evidence-linked remediation, cross-owner isolation, cancellation, privacy deletion, and hosted verification. The existing release/environment items in `TODO.md` remain binding. Research completion is not implementation or deployment completion.

## Sources

All accessed December 1, 2026. Vendor and repository pages can change.

- **S01 — Yoodli:** [official product overview](https://yoodli.ai/). Vendor feature descriptions only.
- **S02 — Big Interview:** [official product overview](https://www.biginterview.com/). Vendor feature descriptions only.
- **S03 — Huru:** [official product and conversational interview overview](https://huru.ai/). Vendor feature descriptions only; scoring claims are not independently validated here.
- **S04 — Aced:** [official product overview](https://www.aced.io/), reached through the former Exponent domain. Vendor feature descriptions only.
- **S05 — DeepInterview:** [repository and status/architecture README](https://github.com/ngoanpv/DeepInterview). README inspected; GitHub metadata identifies Apache-2.0. Not executed.
- **S06 — interview-practice:** [repository and feature/implementation README](https://github.com/dguywhoknows/interview-practice). README inspected; GitHub metadata identifies MIT. Not executed.
- **S07 — LiveKit:** [turn detection and interruptions](https://docs.livekit.io/agents/logic/turns/). Official engineering documentation, not an integration result.
- **S08 — Pipecat:** [ecosystem introduction](https://docs.pipecat.ai/overview/introduction). Official engineering documentation; distinguishes open-source framework from managed hosting.
- **S09 — Dunlosky et al. (2013):** [Improving Students' Learning With Effective Learning Techniques](https://doi.org/10.1177/1529100612453266). Review; [publisher-deposited abstract inspected](https://api.crossref.org/works/10.1177/1529100612453266).
- **S10 — Kestin et al. (2025):** [AI tutoring outperforms in-class active learning: an RCT introducing a novel research-based design in an authentic educational setting](https://www.nature.com/articles/s41598-025-97652-6). Primary experiment; full article inspected.
- **S11 — Bastani et al. (2025):** [Generative AI without guardrails can harm learning: Evidence from high school mathematics](https://doi.org/10.1073/pnas.2422633122). Primary experiment; [publisher-deposited abstract inspected](https://api.crossref.org/works/10.1073/pnas.2422633122).
- **S12 — Khan Academy (May 2026):** [How Khan Academy Is Building a Better AI Tutor: Our Most Recent Learnings](https://blog.khanacademy.org/how-khan-academy-is-building-a-better-ai-tutor-our-most-recent-learnings/). Organization-reported product experiments; not independent interview efficacy evidence.
- **S13 — U.S. OPM:** [structured interviews](https://www.opm.gov/policy-data-oversight/assessment-and-selection/structured-interviews/). Official competency/rating guidance, used as a design reference.
- **S14 — Barrett et al. (2019):** [Emotional Expressions Reconsidered: Challenges to Inferring Emotion From Human Facial Movements](https://pmc.ncbi.nlm.nih.gov/articles/PMC6640856/). Evidence review; full article inspected, including its linked correction notice.
- **S15 — Koenecke et al. (2020):** [Racial disparities in automated speech recognition](https://doi.org/10.1073/pnas.1915768117). Primary study of the systems/populations at that time; [publisher-deposited abstract inspected](https://api.crossref.org/works/10.1073/pnas.1915768117). Not a measurement of this app's current providers.
- **S16 — W3C:** [Web Content Accessibility Guidelines 2.2](https://www.w3.org/TR/WCAG22/). Official standard, including media captions, keyboard operation, and timing controls. This audit is not a conformance certification.
