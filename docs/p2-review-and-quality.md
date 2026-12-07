# P2 review and quality controls

These features are implemented locally. The P2 acceptance boxes stay open until their real-device, candidate and hosted checks are demonstrated. No actual material was shared, account allowlist changed, model invoked or deployment made for these checks.

## Panel practice

Open Interviews → Panel practice and create a rehearsal. Prepare the expected stage, choose its settings and start. The server determines the stage and timeboxed pressure, freezes the role/goal/company context and saves one bound interview atomically. Repeated starts return that interview. Pause and resume retain its draft, clock and panel identity. A completed bound stage must be explicitly linked with the candidate’s fatigue and time-management reflection before the next stage starts.

The next interviewer receives bounded continuity metadata from current supported evidence, stage timing and candidate fatigue reports. Prior answers, questions, solutions and free-text reflections are omitted from that handoff. The final debrief links supported source evidence, repeated rubric dimensions, overtime and reported fatigue; it makes no hiring probability claim. This is a staged rehearsal with deliberate handoff confirmation, not proof of an uninterrupted multi-interviewer media call.

## Candidate and reviewer flow

1. The candidate opens a saved report, selects exactly one answer in the current UI and consents to a local packet. The API also accepts up to ten explicit answers or one artifact revision. Profile and unrelated answers are excluded.
2. The reviewer signs in to the same deployment using an account already allowed by its existing authentication policy, opens Learning → Communication and reflection → the reviewer portal, and displays their reviewer code. Local single-owner mode cannot supply a distinct reviewer account.
3. The candidate enters that code on the intended packet, selects 1–168 hours and explicitly grants access for that packet. Consent is separate for every packet. The generated reference contains identifiers only; possession does not authorize access. The app sends no invitation or message.
4. The designated reviewer pastes the reference and loads only the selected snapshot. Comments require an explicit consent action and rubric dimension. Display names are self-reported, human opinions are unverified and no competence score is derived from them.
5. The candidate can revoke an individual grant or clear/delete the packet. Reporting a reviewer comment also revokes its grant. Future reads and comments fail after expiry, revocation or deletion. Already viewed copies cannot be recalled. Access/comment/grant events are bounded in the owner’s packet audit.

Recipient views exclude profile, source identifiers, audit, access grants, other recipients’ comments and private assessment. All routes use existing authenticated account boundaries. Grants are omitted from encrypted archives, and restored packets remain revoked. The app does not expand an email allowlist to make this feature usable.

## Reflection goal review

Saving or correcting a reflection does not edit the profile. Use “Review profile goal change” to see the current and proposed goal, then explicitly confirm “Replace my profile goal.” The server applies the exact candidate-authored wording only while the reviewed reflection and current profile goal still match. Other profile fields remain unchanged. Practice proposal acceptance is a separate action and creates an unassessed task.

## Offline provider version comparison

Export the current production scenario prompts and collect/review captures using [the existing P1 evaluation procedure](p1-behavior-evaluation.md). Collection remains subject to verified free-provider access; these commands perform no inference:

```sh
npm run --silent evaluate:p1 -- --export > /private/tmp/p1-suite.json
npm run --silent evaluate:p2 -- /path/to/baseline.json /path/to/candidate.json
```

Each input is a regular local JSON file capped at 4 MiB. Both captures must match the current suite/prompt hashes, identify recorded responses and contain complete passing automated and human review criteria. The comparison emits hashed provider/model/version identities, redacted scenario outcomes and an explicit decision. Failed/pending reviews, fixtures and same-version replays cannot pass the version-change gate. Invalid input produces a generic error without echoing private payloads. The output never verifies operator provenance, billing eligibility, actual semantic quality outside reviewed cases or deployment authorization.

## Local verification

`npm test` covers API authorization, owner isolation, minimal recipient DTOs, consent, idempotency, expiry, revocation, reporting, deletion, restore behavior, stage binding, stale starts, goal review conflicts and offline gate decisions. `npm run check` validates server types and Angular templates. After a current web build, `npm run test:p2` exercises the panel workflow and authenticated reviewer flow with disposable loopback fixtures and blocked external requests. The speech regressions separately cover provisional captions while recording; these fixtures do not replace real microphone recognition measurements or candidate usability research.
