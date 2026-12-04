# Interview Master

A personal interview practice workspace built with Angular, TypeScript, and a local Fastify companion. Practice interview rounds, complete learning exercises, and review feedback tied to quotes from your answers.

## Requirements

- Node.js **22.22.3 or newer in the 22.x series** and npm (see `package.json` engines).
- macOS Keychain access, or a persistent `INTERVIEW_VAULT_KEY` in the companion environment. On other operating systems this key is required: use exactly 32 random bytes encoded as 64 hexadecimal characters or base64. Keep it outside source control and retain a secure backup.
- For AI assessments, one compatible, separately installed model CLI with supported authentication. No model is bundled.
- For a hosted deployment, a separately hosted companion API with persistent storage, Supabase GitHub OAuth, and a separately managed vault key. See [Hosted companion deployment](#hosted-companion-deployment).

## Install and develop

From this project directory:

```sh
npm ci
cp .env.example .env
npm run dev
```

Open <http://127.0.0.1:4200>. This runs Angular on port 4200 and the companion on `127.0.0.1:4317`; `proxy.conf.json` forwards `/api` to the companion. Both commands can also run separately with `npm run dev:web` and `npm run dev:server`.

The companion loads `.env` from the current working directory on startup. Environment changes require a restart. `PORT` changes the companion port (1024–65535); update `proxy.conf.json` too when developing. `INTERVIEW_DATA_DIR` changes the vault directory from `.data`; it does not change the default speech model path.

Use **Sign in** in the header, then choose **Sign in as local owner** in **Connections**. Review and confirm the profile before starting an interview. Open your account at the bottom of the sidebar and choose **Sign out** to lock the workspace and clear private data from the page while retaining the encrypted vault. Sign out is also available in the header and Connections. This personal workspace does not require registration. Local owner unlock is always available and has no password. This is a single-owner application for a trusted OS account, not a multi-user or remotely exposed service. Sessions last 12 hours and are lost when the companion restarts.

## Adaptive interview and tutor flow

New workspaces start with an empty profile and learning queue. In **Profile**, enter your experience, stack, projects, target role and goals, or open **Learning** to build the profile through a tutor conversation. AI profile suggestions remain proposals until you apply, review and save them.

A connected interview generates its opening question with the selected model using your confirmed profile and recent interview history. Follow-ups use your actual answers. Completing a round opens a saved report with answer-level feedback, supporting quotes, assessment coverage and next exercises. Insufficient evidence is recorded without inventing a score.

The **Learning** tutor uses your conversation, completed interviews and saved task work to explain concepts and adapt the next exercises. **Get tutor feedback** saves the current exercise and asks the tutor to review it. New tutor plans replace untouched tutor assignments while preserving completed tasks and saved work. The reference library is optional and is not automatically assigned as your personal plan.

Fixed browser practice is available only through its explicit button. An AI startup failure remains visible and does not silently switch to fixed questions. Browser practice has no AI scoring or durable vault storage.

## Build and run locally

```sh
npm run build
npm start
```

Open <http://127.0.0.1:4317>. The companion serves the compiled Angular application from `dist/web/browser` and the API on the loopback interface. Run these commands from the project root. This is the built application path; `npm run dev` uses Angular's development server instead. Local mode rejects non-loopback hosts and unapproved browser origins; remote hosting uses the separately documented remote mode.

## Vercel frontend deployment

The root `vercel.json` explicitly selects Angular, installs with `npm ci`, runs `npm run build:web`, and publishes only `dist/web/browser`. The Node engine is restricted to the tested 22.x release line so deployment does not silently move to a new major version. Keep the Vercel Root Directory set to the repository root. `npm run build` remains the complete local frontend-and-companion build.

This deploys the Angular frontend. Without an API base URL it remains a **frontend preview with temporary browser practice**: the hosted site does not connect to a visitor's localhost companion. To use the hosted API, set the Vercel build environment variable `INTERVIEW_API_BASE_URL` to the public API origin (for example, `https://api.example.com`, with no `/api` suffix), then redeploy. This URL is public frontend configuration; never put credentials or tokens in it. The API must be configured separately as described below.

For the frontend-only preview, keep any local companion on loopback. Do not upload a local vault, its encryption key, `.env`, or CLI authentication files to Vercel; `.vercelignore` excludes private data and generated files from CLI uploads. The hosted API requires its own dedicated key and persistent volume as described below.

Commit `vercel.json`, `.vercelignore`, `package.json`, and `package-lock.json` to the connected repository before redeploying through the Git integration. Existing dashboard overrides are superseded by the checked-in build and output settings. Check the actual deployment log after redeploying; a successful local build does not establish that a remote deployment succeeded.

After the Git integration reports a deployment, verify the deployed URL from a machine that can reach it:

```sh
npm run test:vercel -- https://your-deployment.vercel.app
```

The check follows redirects, requires a successful HTML response, and confirms that the Interview Master Angular shell was served. If Vercel Authentication redirects the request to its login page, the check reports that deployment protection blocked public verification; run it from an authorized session or use Vercel's approved protection-bypass flow. It does not sign in, unlock a vault, or prove companion-backed features. `VERCEL_DEPLOYMENT_URL` (or `VERCEL_URL`) can be used instead of the positional URL for scripts and release jobs. Keep the URL for the deployment you actually intend to publish; a local build and a Vercel dashboard success message do not replace exercising that URL.

### Hosted companion deployment

For the provisioned Oracle host, verified settings, Free Tier restrictions, and pending access/deployment work, see the [Oracle Cloud setup checkpoint](docs/oracle-setup.md).

The repository includes a production-shaped Docker image and Compose file for a separately hosted companion API. This mode uses Supabase GitHub access tokens for per-user authentication and stores the encrypted SQLite vault in a persistent `/data` volume. It is a starting point for a controlled deployment; verify provider CLIs, speech dependencies, backups, limits, and monitoring on the target host before calling it production-ready.

1. Copy the remote environment template to an untracked file and fill every required value:

   ```sh
   cp .env.remote.example .env.remote
   ```

   Set `INTERVIEW_REMOTE_MODE=1`, `SUPABASE_URL`, a public `SUPABASE_ANON_KEY`, `INTERVIEW_VAULT_KEY` (32 random bytes as 64 hex characters or base64), and `INTERVIEW_WEB_ORIGIN` to the exact frontend origin, including scheme and host but no trailing slash (for example, `https://interview.example.com`). Set `INTERVIEW_ALLOWED_EMAILS` when access should be limited to verified GitHub emails. Set `INTERVIEW_API_HOSTS` to the exact `Host` value accepted by the API (for example, `api.example.com` or `api.example.com:4317` when the port is present); this prevents requests sent to an unexpected host.

2. Start the API on a host with a persistent Docker volume and TLS/reverse proxy:

   ```sh
   docker compose -f docker-compose.remote.yml up --build -d
   ```

   The Compose file mounts the named `interview-master-vault` volume at `/data`, sets `INTERVIEW_DATA_DIR=/data`, and listens on port 4317. Back up the volume and vault key separately. Do not commit `.env.remote` or copy it into the image.

3. Configure the Vercel project with `INTERVIEW_API_BASE_URL` and redeploy the frontend. In Supabase, enable GitHub OAuth and allow the frontend origin and callback URL. Exercise the deployed frontend and API health endpoint through the public TLS origin; local build success does not prove the remote API is reachable or correctly authenticated.

The remote API does not turn provider CLIs, Whisper/ffmpeg, or native Docker labs into managed cloud services. Install and isolate those dependencies on the API host or keep those features disabled until their operational and security requirements are met. Keep the API behind TLS and a restricted network policy, and never expose the vault key, Supabase secrets, or CLI credentials to the browser.

To verify the static-host behavior locally after building, run `npm run test:preview`. It checks that an HTML fallback at an API URL is not mistaken for a connected companion, and that temporary browser practice remains usable. This uses Playwright Chromium and a disposable static server; it does not open the real vault or invoke AI providers.

## Optional GitHub sign-in

Configure GitHub as an OAuth provider in your own Supabase project, including the GitHub OAuth application's Supabase callback URL. Allow the app origin as a Supabase redirect URL: `http://127.0.0.1:4200` for development and/or `http://127.0.0.1:4317` for the built application (adjust the latter if `PORT` changes).

Set `SUPABASE_URL` and a public `SUPABASE_ANON_KEY` in the companion environment or untracked `.env`. The implementation accepts a Supabase publishable key or a JWT with the `anon` role; do not supply a service-role or other secret key. The public configuration is returned to the browser.

Optionally set `INTERVIEW_ALLOWED_EMAILS` to comma-separated email addresses. When present, GitHub sign-in requires a matching verified email. In local mode, the first accepted GitHub account binds to the existing local owner; later different accounts are refused, and local-owner unlock remains available. In hosted remote mode, GitHub identity maps to a separate vault owner, and local-owner unlock is disabled. Supabase/GitHub sign-in requires network access; interview data remains in the companion's SQLite vault, not synchronized to Supabase.

## Model connections

Install the CLI you intend to use and authenticate it outside the application, then check it in **Connections**. The companion searches these home-relative locations first and then `PATH`:

- **Codex:** `~/.local/bin/codex`, then `codex`. Requires the supported safe headless flags. For the default connection, use a readable `auth.json` under `CODEX_HOME` or `~/.codex` and run `codex login` outside the app; only this authentication file is linked into the isolated home. For a separately configured Responses endpoint, set both `INTERVIEW_CODEX_BASE_URL` and `INTERVIEW_CODEX_API_KEY` in the private companion environment; this explicit-key mode needs no saved CLI login. Neither readiness path makes an inference request.
- **Claude Code:** `~/.local/bin/claude`, then `claude`. Requires the supported safe headless flags and `ANTHROPIC_API_KEY`. Subscription OAuth credentials are intentionally not reused.
- **OpenCode:** `~/.opencode/bin/opencode`, then `opencode`. Requires the standalone headless options and either an environment key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, or `OPENCODE_API_KEY`) or authenticated metadata from `opencode auth list --format json --standalone`. Use `opencode auth login` outside the app when needed. Only its credential/state data directory is shared; project configuration and plugins are disabled.
- **Antigravity:** `~/.local/bin/agy`, then `agy`. Requires the supported headless options and `GEMINI_API_KEY`. The adapter uses Gemini API authentication; cached Google account sign-in is not used.

The capability/auth checks submit no inference prompts. A CLI lacking a required safe headless option is marked unavailable; update or choose a compatible CLI. Readiness does not verify key validity, model access, quota, cost, or successful generation. These are checked on an actual turn, which may incur provider charges. Compatibility with every CLI version is not guaranteed.

For a Codex API key intended for a custom Responses endpoint, explicitly set `INTERVIEW_CODEX_BASE_URL` and optionally `INTERVIEW_CODEX_MODEL` in the companion environment or untracked `.env`. If that endpoint has a different credential from your saved CLI login, set `INTERVIEW_CODEX_API_KEY` explicitly. The key is passed only in the isolated Codex child environment, never as a command argument. Optional `INTERVIEW_CODEX_USER_AGENT` and `INTERVIEW_CODEX_ORIGINATOR` support bounded client metadata when required by the endpoint. The endpoint must use HTTPS with no embedded credentials, query or fragment. Use the same endpoint intended for that key; these are server settings, never frontend runtime configuration. An explicit request model overrides the default. General user/project CLI configuration, plugins, hooks and unrelated endpoint variables remain isolated. Restart the companion after changing settings.

The adapters currently return an empty model catalog. Requests can supply an optional model identifier through the API, which is passed as one `--model` argument; otherwise `INTERVIEW_CODEX_MODEL` applies for Codex when configured, or the CLI's isolated default applies. Do not rely on a model configured in your normal user/project CLI configuration, which these adapters isolate or disable. Model identifiers must start with a letter or number and contain at most 120 letters, numbers, dots, underscores, colons, slashes, hashes, or hyphens.

The harness runs in a temporary workspace with tools denied/disabled by its launch configuration; custom API endpoints and unrelated environment secrets are not forwarded. This depends on the installed CLI honoring those options. Generation allows two concurrent requests and has a 90-second process timeout. Invalid or failed model results are not saved as assessments. Keep secrets out of profile text and answers: the profile snapshot and interview conversation are sent to the selected provider for assessment.

## Private data and backups

The default `.data/vault.sqlite` stores profile, interview, and learning-task payloads encrypted with AES-256-GCM. SQLite record identifiers and kinds are not encrypted; this is payload encryption, not full-disk encryption. The vault key is kept separately in macOS Keychain (service `Interview Master Local Vault`, account `vault-key-v1`) or supplied through `INTERVIEW_VAULT_KEY`. Keychain denial or locking prevents startup rather than creating a replacement key.

Protect the data directory with your OS account permissions and disk encryption. A raw vault copy requires its original key to reopen it. Stop the companion before copying the entire data directory, retain the key securely and separately, and test your backup process. Losing the key makes the raw vault unreadable; copying `.data` alone is not a recovery plan. Keep `.env`, private data, and keys outside source control.

The application's data controls export/import an encrypted JSON backup using a separate passphrase of at least 12 characters. Save the downloaded file and passphrase separately; there is no passphrase recovery. Portable backups include profile, interviews, and tasks, not CLI credentials, speech models, or the GitHub owner binding. Import updates matching records and adds archived ones; it does not remove existing records absent from the backup. Active exams must be completed before export, and portable backups have an 8 MB request-size limit. Larger vaults need a raw-directory/key backup.

## Optional speech

Install `whisper-cli` from whisper.cpp and `ffmpeg` on `PATH`, then download the approximately 75 MB English tiny model:

```sh
npm run setup:speech
```

The setup command requires network access and writes `.data/models/ggml-tiny.en.bin`. Set `WHISPER_MODEL` to use another readable local model file. Once ready, dictation sends audio only to the loopback companion for local English transcription; temporary audio is removed afterward. Browser microphone permission is required. Recording stops after one minute, with a 5 MB server upload limit.

If local speech is unavailable, the UI can use browser speech recognition where supported. That fallback may use the browser vendor's remote speech service, so do not assume it is private/local. Typing is always available.

## Optional Docker labs

Install Docker, start its daemon, and build the local image:

```sh
npm run setup:labs
```

The build downloads a Node base image and Angular/RxJS dependencies. The optional native runner currently provides Angular signal-state and RxJS request-cancellation fixtures. Each run uses a restricted, network-disabled container with no mounted host files and a 20-second limit. Browser sandbox exercises are also available without Docker. These practice checks are coaching evidence, not tamper-proof exams or proof of general correctness.

## Checks

See [TODO.md](TODO.md) for the current production-readiness findings and release gates.

```sh
npm test
npm run check
```

Pull requests and pushes to `main` run the same `npm ci`, `npm test`, and `npm run check` commands in GitHub Actions on Node 22.22.3. Protect the production branch by requiring the CI checks before deployment. A separate scheduled workflow runs `npm run audit:dependencies` on Mondays and whenever dependency manifests change; run it locally when reviewing dependency updates. The audit fails for high and critical advisories and requires npm registry access.

Automated tests use fake providers, fixtures, and mocked browser devices. Before a production release, exercise the deployed OAuth callback and allowlist with the real Supabase/GitHub project, complete a deliberate test turn for each provider CLI version you support, and test Whisper with the installed model and a real microphone. Those checks may require external credentials, network access, or incur provider cost. Rehearse both backup paths before storing valuable data: import an encrypted portable backup into a clean test workspace using its separate passphrase, and restore a stopped API's persistent volume together with its separate vault key into an isolated test deployment.

Unit/API tests use fixtures and do not require paid inference. `check` type-checks the server and builds Angular. Docker integration is skipped by default; after starting Docker and building the lab image, opt in with:

```sh
INTERVIEW_NATIVE_LABS_INTEGRATION=1 npm test
```

For the browser smoke test, build the app and install Playwright Chromium first:

```sh
npm run build
npx playwright install chromium
npm run test:e2e
```

The browser test starts its own loopback fixture companion with an in-memory vault and fake provider responses; it does not use real model credentials or prove live-provider compatibility. Browser installation requires network access when Chromium is not already cached. Screenshots go to `output/qa/`.

The adaptive browser regression uses a deterministic provider fixture and a disposable vault:

```sh
npm run test:adaptive
```

For a deliberate real-provider API check, including generation, a saved report and a tutor response, run:

```sh
npm run test:ai -- codex
```

This check uses a synthetic candidate and an in-memory vault, not your saved profile or interview data. It makes real model requests using the selected provider's configured credentials and quota. It is intentionally separate from the default fixture tests. Local verification does not deploy changes or establish hosted OAuth/provider readiness.

## Project layout

- `src/`: Angular application.
- `server/`: local API, vault, provider adapters, speech, and exercise runners.
- `shared/`: shared types, curriculum, and initial profile.
- `labs/`: Docker-based exercise runner.
- `scripts/`: setup helpers.
- `tests/`: automated tests and browser smoke fixtures.

## License

Apache License 2.0. See [LICENSE](LICENSE).

## Design acknowledgement

The interface refinement follows **Unslop**, created by **Damir Sokolovsky (@heydamir)** and licensed under **[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)**. The guidance was adapted to Interview Master’s existing Angular interface, with larger type, stronger contrast, simpler copy, and a responsive navigation menu. Source: https://github.com/heydamir/unslop . No Unslop runtime code or generated images are bundled.

## P2 rehearsal and reflection tools

After unlocking, open **Interviews → Panel practice** for bound stages and handoffs; **Learning → Library → Communication and reflection** for English self-review, reviewer access and post-interview goals; or a saved report for explicitly selected review packets. Records participate in encrypted backup and owner deletion; reviewer grants are excluded from backups and restored packets remain revoked. Service quality shows redacted process-local counters. See [P2 scope and remaining acceptance gates](docs/p2-continuation.md); actual language quality, real-user usefulness and hosted acceptance remain unverified.

P2 local workflows and verification: [panel/reviewer/goal controls and offline version gate](docs/p2-review-and-quality.md), [communication capture evaluation](docs/p2-communication-evaluation.md). Real-user and hosted acceptance remains open in TODO.md.
