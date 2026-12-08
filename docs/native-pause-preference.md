# Native response pause preference — December 8, 2026

Native calls previously used the same 1,440 ms minimum quiet wait for every candidate, even though guided voice already exposed adjustable silence timing. Native setup now offers standard (1.44 seconds), 3 seconds or 6 seconds before the interviewer responds. The UI explains that this is a minimum quiet wait after detected speech and that an incomplete answer can need longer. Explicit Thinking time remains available throughout the call.

## Saved contract

`Interview.nativeCandidatePauseMs` accepts only the numeric presets `1440`, `3000` and `6000`. Native creation saves the explicit standard default when no value is supplied; guided/text creation rejects an explicit native pause. This preference belongs to the saved round, is read-only during the call, and is not taken from a socket query. Opening a new round resets the selector to standard. Resuming a saved round restores its value; older rounds without the optional field remain valid and use the standard default.

The transport passes the saved choice to `LiveVoiceEngine.open` and its initial worker packet. Python validates an exact integer preset, rejects booleans/floats/unsupported values, and creates a fresh turn boundary with that choice. The response boundary uses the larger of the selected minimum and the existing 3,520 ms incomplete-answer guard. No detected speech, an explicit hold, or an already-started response retains its existing behavior. Reconnection keeps the same call's preference; starting another call cannot inherit a previous longer wait.

Typing recovery and explicit return to voice preserve the preference and transcript. Encrypted export/import preserves presets and permits legacy absence. Unsupported imported values reject before profile/interview mutation. The preference changes response timing only; it does not alter evaluation, evidence or competence scores.

## Verification scope

Deterministic tests exercise preset/default timing, the longer incomplete-answer wait, holding/no-speech behavior, worker parsing and fresh-call reset. Engine and transport fixtures verify saved-round handoff, reconnect and query independence. API tests cover accepted and rejected creation values, owner-authenticated reads, typing/voice recovery, encrypted export/delete/import, legacy compatibility and invalid-import preservation. Client method tests cover native-only payloads, restore/reset and setup-only controls.

`node tests/native-pause-browser.mjs` passes with the current built Angular app at 320px and 390px. It checks keyboard access and clipped viewport visibility, selects 3/6 seconds, verifies the actual API request and stored response, reloads/restores the read-only room value, pauses/resumes, opens a fresh standard-default round and excludes the native selector from guided/text choices. The fixture uses synthetic readiness and denied synthetic microphone permission; external requests, media sockets and provider execution remain unused. Viewport captures are written to ignored `output/qa/native-pause/`.

It does not acquire a physical microphone or start a native model. Real recognition, incomplete-answer semantics, audibility, echo, device/browser recovery, screen readers and intended-user timing/accessibility acceptance remain under MC-03/MC-09/MC-11. No provider, cloud service, download or inference is required for these checks.

`INTERVIEW_NATIVE_LABS_INTEGRATION=0 npm test` passes **673 of 684 tests**, with **11 skips and zero failures**. `INTERVIEW_API_BASE_URL= npm run build` passes frontend/server compilation; the existing initial-bundle warning is **302.44 kB** over its 1 MB budget. `npm run test:preview` passes against the resulting static build. Independent source review found no actionable defects in the preference contract, recovery/import tests or offline token-count harness. The broader backlog remains **20 MC / 5 CR** open items.
