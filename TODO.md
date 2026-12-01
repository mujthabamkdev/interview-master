# Production readiness TODO

Last checked: 2026-12-01

## Implemented and locally verified

- [x] **P1 — Add a separately authenticated hosted API.** Remote mode verifies Supabase GitHub access tokens, isolates encrypted vault data by user, restricts frontend origins and API hosts, and supports persistent storage. The API is deployed privately on the Oracle VM; public ingress and Vercel integration remain below.
- [x] **P2 — Add CI and dependency scanning.** GitHub Actions runs Node 22 tests and builds on pushes and pull requests; a scheduled and manifest-triggered workflow runs `npm audit --audit-level=high`. Configure repository branch protection to require these checks before merging.
- [x] **P2 — Fix delayed camera permission cleanup.** Camera streams resolved after a round closes are stopped; browser regression coverage passes.
- [x] **P2 — Preserve sessions after transient service failures.** Non-auth hydration failures preserve the active session and show a recoverable status; confirmed auth failures still clear it. Browser regressions cover required and optional requests.
- [x] **P2 — Roll back incomplete sign-in hydration.** A newly issued token and partially loaded state are cleared when first vault hydration fails; browser regression coverage passes.
- [x] **P2 — Scope task completion state to the vault.** Completion dates no longer live in origin-wide localStorage and are removed on lock; browser coverage verifies reload and relock behavior.
- [x] **P2 — Bound provider readiness checks.** Concurrent checks are capped and coalesced through a short-lived result cache; unit tests pass.
- [x] **P2 — Isolate PDF and audio parsing.** PDF parsing uses a bounded worker with a hard timeout; audio parsing uses restricted subprocess options, isolated temporary storage, timeouts, and cleanup. Tests pass.
- [x] **P2 — Clean up Windows provider process trees.** Windows termination uses process-tree cleanup. The Windows provider process cleanup job passed in GitHub Actions run 46543460882 after fixing a platform-specific test path assertion.
- [x] **P2 — Add release checks and deployment guidance.** The public URL checker validates the Angular shell and now reports Vercel SSO redirects explicitly. Deployment, OAuth, backup, and release instructions are documented.
- [x] **P2 — Rehearse portable encrypted backup recovery.** Automated tests restore profile, interview, and task records into a clean vault using the portable encrypted backup path.

Local verification: `npm test` passed (54 passed, 2 platform/opt-in tests skipped); `npm run check`, `npm run test:frontend`, `npm run test:e2e`, `npm run test:speech`, `npm run test:preview`, and release-config tests passed. `git diff --check` passed. The Vercel deployment build log reports 0 dependency vulnerabilities. A local `npm audit` could not reach the npm registry due to DNS/network restrictions.

## Remaining release and environment work

- [ ] **P1 — Finish the hosted API and connect Vercel.** The Oracle API is publicly reachable over verified HTTPS, Supabase GitHub sign-in is enabled, exact production redirect settings are saved, and Vercel Production is connected and redeployed. Public health, access boundaries, CORS, frontend shell, and runtime configuration pass. The remaining release gate is GitHub account consent followed by authenticated callback, verified-email allowlist, and vault-persistence checks. Port 4317 remains private. Do not put secrets in Vercel frontend variables.
- [x] **P2 — Publish and verify the current changes.** Changes are pushed to `codex/ignore-sensitive-files` in PR #1. Vercel Production is Ready at https://interview-master-six.vercel.app with Node 22.x and `INTERVIEW_API_BASE_URL=https://interview-master.129.154.40.71.sslip.io`. The stable production shell and runtime configuration pass public checks. Temporary verification access was revoked.
- [x] **P2 — Require CI on protected branches.** Protect `main` with strict required GitHub Actions checks: `Node 22 checks`, `Windows provider process cleanup`, and `npm audit (high and critical)`. Apply protection to administrators, prevent force pushes and deletion, and require pull requests for future changes.
- [x] **P2 — Run the native Docker integration.** Rebuilt `interview-master-lab:local` and ran `INTERVIEW_NATIVE_LABS_INTEGRATION=1 node --import tsx --test tests/native-labs.test.ts`: all 3 tests passed, including real Angular and RxJS fixtures through the API's isolated container arguments. The Docker socket requires sandbox escalation; the daemon itself works.
- [ ] **P2 — Verify real model CLI turns.** Complete a deliberate test turn for each supported provider/version with the intended credentials, and verify quota, cost, denial, failure, timeout, and cancellation behavior. This can incur provider charges.
- [ ] **P2 — Verify live microphone and OAuth.** Test Whisper/ffmpeg with the installed model and a real microphone, then test GitHub/Supabase callbacks and the email allowlist with the configured project.
- [ ] **P2 — Rehearse remote volume recovery.** Restore a stopped API's persistent volume together with its separately stored vault key into an isolated deployment and verify user records.
- [x] **P2 — Authorize the Vercel MCP connection.** The global Codex MCP entry is configured and the CLI confirmed successful OAuth login.

## Release evidence — 2026-12-01

- CI (Node 22 and Windows): https://github.com/mujthabamkdev/interview-master/actions/runs/46543460882 — passed.
- Dependency audit on `6fde1a1`: https://github.com/mujthabamkdev/interview-master/actions/runs/46543616256 — passed.
- Oracle API deployment, stopped-copy recovery checks, and public HTTPS verification passed. Guest and cloud TCP 80/443 rules are saved. Caddy obtained a trusted Let’s Encrypt certificate; the backend still binds only to `127.0.0.1:4317`. No account upgrade or paid resource was enabled.
- Required Node 22, Windows provider cleanup, high/critical dependency audit, and Vercel Preview checks all passed on `2e60894`. Main remains protected; no direct main push or merge was performed.
- Vercel CLI access works; the MCP connection still lacks this team grant, so project changes and protected deployment checks used the authenticated CLI credentials without printing them.

### Follow-up verification

- After explicit destination-specific confirmation, the OAuth client secret was saved directly in Supabase and GitHub was verified enabled through both the dashboard and the public Auth settings endpoint. No secret is stored in this repository.
- Supabase Site URL and its single exact redirect allowlist entry are `https://interview-master-six.vercel.app`. The GitHub app callback remains `https://moqbbljirnvsnflwdggo.supabase.co/auth/v1/callback`; users without an email remain disallowed.
- Public API checks passed: health 200; profile without a token or with an invalid token 401; local-owner sign-in 404; hostile origin 403; expected frontend CORS allowed; non-API root 404; configuration exposes only public Auth configuration.
- Vercel production deployment `dpl_AYGosisGvoUdQich24AF66qBrZAY` is Ready and assigned to the stable production domain. `npm run test:vercel -- https://interview-master-six.vercel.app` and an exact runtime API URL assertion both pass after removing the temporary CLI-created bypass secret. No active shareable links were present.
- The browser reports the hosted API Connected. GitHub OAuth reaches the expected Interview Master consent page, requesting only read-only email addresses. Account consent is pending; authenticated callback, live allowlist acceptance, and vault persistence are not yet claimed as verified. The VM's configured allowlist was separately checked against the one approved email address.
- `.git` has normal ownership and directory permissions. Its read-only restriction comes from the Codex sandbox mount; authorized Git writes use sandbox escalation rather than changing permissions.
