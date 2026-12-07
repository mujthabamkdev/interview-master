# Competitive follow-up implementation — December 7, 2026

The CR feature implementation uses the existing encrypted owner workspace, confirmed profile, assessment contract and correction/retest flow. All verification here uses local fixtures. No deployment, live model call, cloud change, participant contact or paid service was used.

## Reusable targets (CR-01)

Interview setup supports named, explicitly reviewed target packets with role/company/date, reviewed resume and job-description text, selected stages, an exact saved work sample and at most twenty ordered custom questions. Questions can be edited, disabled, reordered or removed. Creation pins the confirmed profile; editing a packet retains that base until the candidate deliberately creates another packet. Current-profile drafts are separate from the packet editor. Profile, manual and saved-session sources are labeled.

The API uses optimistic version checks and bounded owner-scoped storage. Each new session saves the complete packet version, content hash and resolved profile snapshot. Deleting or editing a packet leaves previous sessions intact. Reports show the version and each question's source. Export/import preserves snapshots, sources and question identities. Native voice currently supports adaptive questions only; custom and mixed question modes require guided/text practice and fail before capture when unsupported.

Candidate-authored questions remain untrusted topics. They do not supply system instructions or establish validated competency difficulty/comparability. Their assessments retain an explicitly unvalidated target, repeated exposure and unknown assistance. Adaptive questions continue to use the existing evidence contract.

## Local candidate rehearsal (CR-03)

Optional video rehearsal starts only after explicit camera selection and Start. Microphone inclusion is a separate choice. It uses MediaRecorder in the current tab, with five-minute and 50 MiB bounds, replay and explicit deletion. It never enters API requests, reports, backups, analytics or provider context. The interview remains usable with the camera off and retains its existing transcript/caption path.

Stop releases capture before preparing the object URL. Discard, pause, exit, finish, sign-out, page exit, device loss and recorder errors release tracks and discard media. Late permission results are stopped; a recorder that fails to send its stop event has a bounded cleanup watchdog. Recording uses monotonic elapsed time. Unsupported/denied capture has a recoverable message. No appearance, affect, accent or employability grading is added. Physical-device, assistive-technology and real recording-quality acceptance remains under MC-09/MC-11.

## Content, corrections and optional feedback (CR-05–CR-09)

- CR-05 adds original Quality Engineering and interview-stage content, a company-process research worksheet, confirmed/opted-in candidate story records and immutable assessed content/rubric identities. Every pack exposes its review status and limitations. Independent expert review and authoritative source/license checks remain open; see [the content checklist](cr-05-content-review.md). Source lookup was unavailable during this pass, so no link verification is claimed.
- CR-06 reuses the exact-answer-evidence debrief, invalidation after transcript correction, saved linked revision practice and a distinct unseen no-help retest. Native transcript review is explicit and retryable; unassessed or unsupported answers receive no fabricated score. Candidate usability and evaluator/transfer quality remain open; see [MC-06–MC-08](mc06-08-implementation.md) and [the native review slice](huru-core-implementation.md).
- CR-07 saves delivery notes only after the candidate selects them, confirms adequate recognition and supplies an exact corrected-transcript quote. Organization, self-reported interruption and requested playback cues are separate from competence. Where audio timing is absent, the UI says so. Notes can be corrected or deleted. They do not change competency scores or comparable progress. Intended-user clarity/usefulness validation remains open.
- CR-08 has a strict offline metadata readiness evaluator, identity-bound calibration rows, predeclared subgroups, uncertainty bounds, matched-time immediate/delayed outcomes, consent/withdrawal and attrition gates. Even passing synthetic inputs report claims withheld and unverified provenance. Real blinded trained-human calibration and a separately authorized consented candidate study remain open. Run `npm run evaluate:cr08 -- /absolute/path/evidence.json`; see [the evidence protocol](cr08-evaluation.md).
- CR-09 lets candidates select an exact answer excerpt and saved artifact revision, inspect disclosure/recipient/expiry, then grant authenticated access. Reviewer notes may cite an exact selected quote. Usefulness and dispute are independent candidate judgments. Access is isolated, audited, bounded by rate limits, revocable and removed on deletion; imported packets do not reactivate access. Workspace changes clear previous-owner data and drafts before refreshing. No invitations are sent. Candidate/reviewer consent-comprehension studies remain open.

## Content-free quality signals (CR-10)

`POST /api/operations/events` accepts only one strict enum, with authenticated owner isolation. It accepts no text, identifiers, timings, arbitrary dimensions, prompts, media or study outcomes. Signals record setup confirmation, first question reached, completion/resume, permission/transcription failure, answer retry, correction start and retest attempt. Existing bounded operational buckets measure inference latency and failures. Existing research records retain their separate consent, export and deletion controls; operational signals do not enable outcome-study collection.

Counters represent reported occurrences, including repeat visits and retries, rather than unique people or verified outcomes. They live only in bounded process memory, expire after a fixed 24 hours (earlier eviction is allowed), and are cleared by owner data deletion or process restart. A single expiry timer removes inactive entries even without another request. Active inference retains its capacity slot until the underlying operation exits.

The browser reporter is best effort, times out after three seconds, stops after any failed delivery or more than 120 signals per minute, and never blocks practice. A new sign-in resets that stop state. There is no external analytics service, persistence, alert dispatch, price estimate or cloud provisioning.

## Verification and limits

Focused tests cover packet version/source immutability and archive validation, untrusted custom questions, recorder cleanup/late permission/size/watchdog, delivery evidence, reviewer isolation and independent judgments, metadata-only counters/expiry, workspace switching and offline claim gates. The CR browser fixture checks reviewed packet create/edit/delete, default-off capture, explicit denial recovery and 320 px reflow without a live provider.

Final full-suite and browser results are recorded in TODO.md. Synthetic tests prove code contracts; they do not prove physical audio/video quality, expert content approval, grading accuracy, learning benefit or hosted release readiness. CR-05–CR-09 retain their explicit human/expert acceptance gates.
