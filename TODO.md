# Production readiness TODO

Last checked: 2026-12-01

## Implemented and locally verified

- [x] **P1 — Add a separately authenticated hosted API.** Remote mode verifies Supabase GitHub access tokens, isolates encrypted vault data by user, restricts frontend origins and API hosts, and uses persistent Docker storage. Deployment templates and recovery guidance are in the repository. The API has not yet been provisioned for this Vercel project.
- [x] **P2 — Add CI and dependency scanning.** GitHub Actions runs Node 22 tests and builds on pushes and pull requests; a scheduled and manifest-triggered workflow runs `npm audit --audit-level=high`. Configure repository branch protection to require these checks before merging.
- [x] **P2 — Fix delayed camera permission cleanup.** Camera streams resolved after a round closes are stopped; browser regression coverage passes.
- [x] **P2 — Preserve sessions after transient service failures.** Non-auth hydration failures preserve the active session and show a recoverable status; confirmed auth failures still clear it. Browser regressions cover required and optional requests.
- [x] **P2 — Roll back incomplete sign-in hydration.** A newly issued token and partially loaded state are cleared when first vault hydration fails; browser regression coverage passes.
- [x] **P2 — Scope task completion state to the vault.** Completion dates no longer live in origin-wide localStorage and are removed on lock; browser coverage verifies reload and relock behavior.
- [x] **P2 — Bound provider readiness checks.** Concurrent checks are capped and coalesced through a short-lived result cache; unit tests pass.
- [x] **P2 — Isolate PDF and audio parsing.** PDF parsing uses a bounded worker with a hard timeout; audio parsing uses restricted subprocess options, isolated temporary storage, timeouts, and cleanup. Tests pass.
- [x] **P2 — Clean up Windows provider process trees.** Windows termination uses process-tree cleanup and has a Windows CI job; it remains to run on that platform.
- [x] **P2 — Add release checks and deployment guidance.** The public URL checker validates the Angular shell and now reports Vercel SSO redirects explicitly. Deployment, OAuth, backup, and release instructions are documented.
- [x] **P2 — Rehearse portable encrypted backup recovery.** Automated tests restore profile, interview, and task records into a clean vault using the portable encrypted backup path.

Local verification: `npm test` passed (54 passed, 2 platform/opt-in tests skipped); `npm run check`, `npm run test:frontend`, `npm run test:e2e`, `npm run test:speech`, `npm run test:preview`, and release-config tests passed. `git diff --check` passed. The Vercel deployment build log reports 0 dependency vulnerabilities. A local `npm audit` could not reach the npm registry due to DNS/network restrictions.

## Remaining release and environment work

- [ ] **P1 — Provision the hosted API and connect Vercel.** Supply or configure a supported API host with TLS and persistent `/data` storage, a Supabase project with GitHub OAuth enabled, its project URL and public anon/publishable key, the exact frontend origin and API host header, and a separate 32-byte `INTERVIEW_VAULT_KEY`. Then set Vercel Production `INTERVIEW_API_BASE_URL` to the API origin and redeploy. Do not put secrets in Vercel frontend variables.
- [ ] **P2 — Publish and verify the current changes.** The latest Production deployment is Ready and its build completed, but it predates the uncommitted workspace changes. The Vercel project root is `.`, with Angular selected; the project-level Node setting currently reports 26.x while this repo pins Node 22.x. Vercel Authentication protects the deployment URL, so an unauthenticated check is redirected to Vercel login. After publishing these changes, align the project Node setting to 22.x, confirm `INTERVIEW_API_BASE_URL`, and verify the deployment from an authorized session.
- [ ] **P2 — Require CI on protected branches.** The workflows are checked in locally; configure GitHub branch protection or rulesets to require the CI status checks before merge.
- [ ] **P2 — Run the native Docker integration.** Docker is installed but its daemon socket denied access in this environment. Start Docker, build `interview-master-lab:local`, and run `INTERVIEW_NATIVE_LABS_INTEGRATION=1 npm test`.
- [ ] **P2 — Verify real model CLI turns.** Complete a deliberate test turn for each supported provider/version with the intended credentials, and verify quota, cost, denial, failure, timeout, and cancellation behavior. This can incur provider charges.
- [ ] **P2 — Verify live microphone and OAuth.** Test Whisper/ffmpeg with the installed model and a real microphone, then test GitHub/Supabase callbacks and the email allowlist with the configured project.
- [ ] **P2 — Rehearse remote volume recovery.** Restore a stopped API's persistent volume together with its separately stored vault key into an isolated deployment and verify user records.
- [x] **P2 — Authorize the Vercel MCP connection.** The global Codex MCP entry is configured and the CLI confirmed successful OAuth login.
