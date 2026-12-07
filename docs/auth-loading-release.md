# Production login loading release

Verified December 2, 2026 (Asia/Kuala_Lumpur).

## Outcome

The user confirmed production login works. This follow-up fixes the delay between authentication and opening the private workspace: show an accessible spinner and progress message, hide sign-in/retry controls while automatic work is pending, and keep the workspace gated until hydration settles. Recoverable failures expose usable retry controls. Duplicate connection checks and stale token hydration are guarded.

Production alias: `https://personalinterviewer.vercel.app`.

- Deployment: `dpl_FKAfanpeg3VuRGArVvYZ3z8h1Y6y`, state `READY`, alias assignment verified.
- Deployment URL: `https://interview-master-fjg4gmnp3-mujthabamkdev-6339s-projects.vercel.app`.
- Release base: the previous production commit `755caf449685d3845384cd1f9d89bf46351f26b7`.
- Scoped patch SHA256: `f84731fdd2f0ef59b5f960865de6eacf6bd765d61b156b8b5477b1f6a978d966`.
- Published bundle: `main-6RD5VNIJ.js`.
- Only the authentication changes in `src/app/app.component.ts`, `.html`, and `.css` were applied to the isolated production base. Unrelated working-tree feature changes were excluded. No commit or push was made.

## Verification

- Working-checkout Angular build and frontend regression suite passed.
- `node tests/auth-loading.mjs`: all seven focused scenarios passed against both the working build and isolated production build. They cover delayed desktop/mobile startup, primary and optional hydration, cached sessions/retry, rollback after hydration failure, configuration failure/retry, mocked Supabase callback without control flashes, and outbound OAuth wait state.
- All seven files served by the stable production alias matched the release manifest SHA256 hashes exactly, including `runtime-config.js` and its unchanged production API origin.
- Hosted desktop/mobile browser checks passed with API responses mocked: visible accessible loader, no sign-in-control flash, no premature workspace exposure, no horizontal overflow, and failure/retry recovery. The mobile screenshot was visually inspected.
- Public API health returned 200. Both approved origins received GET 200 and preflight 204 with the matching CORS header. A hostile origin received 403, and unauthenticated protected access received 401.
- No real OAuth login, model inference, or paid-provider test was invoked for this release. Automated live OAuth and authenticated vault persistence were not re-exercised; the user's earlier successful production login is separate evidence.

## Free-tier guardrails

The initial publication attempt was rejected by automatic approval review for insufficient current billing/quota evidence. Publication proceeded only after read-only checks confirmed the exact Vercel team's `billing.plan=hobby`, `billing.status=active`, and `trial=null`, plus complete deployment history showing zero deployments in the preceding 24 hours. Official Hobby/limits documentation confirmed a free 100-deployments-per-day hard limit and a 100 MB upload limit.

The verified prebuilt release contained seven static files totaling 828,147 bytes, with no functions or remote application build. It was published to the existing project. No Oracle changes, cloud-resource provisioning, account upgrade, payment-setting change, paid feature, or billing-setting change occurred. Existing provider plans and capacity were preserved.

Detailed temporary evidence is under `/private/tmp/interview-master-auth-release-h53y94fm/`: `release-manifest.json`, `production-verification.json`, `auth-loading.patch`, and `output/qa/auth-loading-live-*.png`.
