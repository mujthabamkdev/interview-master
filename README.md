# Interview Master

A personal interview practice workspace built with Angular, TypeScript, and a local Fastify companion. Practice interview rounds, complete learning exercises, and review feedback tied to quotes from your answers.

## Requirements

- Node.js **22.22.3 or newer in the 22.x series** and npm (see `package.json` engines).
- macOS Keychain access, or a persistent `INTERVIEW_VAULT_KEY` in the companion environment. On other operating systems this key is required: use exactly 32 random bytes encoded as 64 hexadecimal characters or base64. Keep it outside source control and retain a secure backup.
- For AI assessments, one compatible, separately installed model CLI with supported authentication. No model is bundled.

## Install and develop

From this project directory:

```sh
npm ci
cp .env.example .env
npm run dev
```

Open <http://127.0.0.1:4200>. This runs Angular on port 4200 and the companion on `127.0.0.1:4317`; `proxy.conf.json` forwards `/api` to the companion. Both commands can also run separately with `npm run dev:web` and `npm run dev:server`.

The companion loads `.env` from the current working directory on startup. Environment changes require a restart. `PORT` changes the companion port (1024–65535); update `proxy.conf.json` too when developing. `INTERVIEW_DATA_DIR` changes the vault directory from `.data`; it does not change the default speech model path.

Use **Sign in** in the header, then choose **Sign in as local owner** in **Connections**. Review and confirm the profile before starting an interview. **Sign out** in the header or Connections locks the workspace and clears private data from the page while retaining the encrypted vault. This personal workspace does not require registration. Local owner unlock is always available and has no password. This is a single-owner application for a trusted OS account, not a multi-user or remotely exposed service. Sessions last 12 hours and are lost when the companion restarts.

## Build and run locally

```sh
npm run build
npm start
```

Open <http://127.0.0.1:4317>. The companion serves the compiled Angular application from `dist/web/browser` and the API on the loopback interface. Run these commands from the project root. This is the built application path; `npm run dev` uses Angular's development server instead. The companion rejects non-loopback hosts and unapproved browser origins; remote hosting and LAN access are not supported.

## Vercel frontend deployment

The root `vercel.json` explicitly selects Angular, installs with `npm ci`, runs `npm run build:web`, and publishes only `dist/web/browser`. The Node engine is restricted to the tested 22.x release line so deployment does not silently move to a new major version. Keep the Vercel Root Directory set to the repository root. `npm run build` remains the complete local frontend-and-companion build.

This deploys a **frontend preview with temporary browser practice**. The current companion is local-only: hosted account sign-in, encrypted-vault persistence, AI harness calls, CV extraction, code preparation, Docker labs, and Whisper processing are not provided by this static deployment. The UI reports the companion as unavailable and labels browser practice as temporary. Publishing the frontend does not connect it to a visitor's localhost companion.

Keep the companion on loopback. Do not upload the vault, its encryption key, `.env`, or CLI authentication files to make the hosted preview work. `.vercelignore` excludes private data and generated files from CLI uploads. A fully hosted backend requires a separate authenticated API and persistent storage design; it is not created by these deployment settings.

Commit `vercel.json`, `.vercelignore`, `package.json`, and `package-lock.json` to the connected repository before redeploying through the Git integration. Existing dashboard overrides are superseded by the checked-in build and output settings. Check the actual deployment log after redeploying; a successful local build does not establish that a remote deployment succeeded.

To verify the static-host behavior locally after building, run `npm run test:preview`. It checks that an HTML fallback at an API URL is not mistaken for a connected companion, and that temporary browser practice remains usable. This uses Playwright Chromium and a disposable static server; it does not open the real vault or invoke AI providers.

## Optional GitHub sign-in

Configure GitHub as an OAuth provider in your own Supabase project, including the GitHub OAuth application's Supabase callback URL. Allow the app origin as a Supabase redirect URL: `http://127.0.0.1:4200` for development and/or `http://127.0.0.1:4317` for the built application (adjust the latter if `PORT` changes).

Set `SUPABASE_URL` and a public `SUPABASE_ANON_KEY` in the companion environment or untracked `.env`. The implementation accepts a Supabase publishable key or a JWT with the `anon` role; do not supply a service-role or other secret key. The public configuration is returned to the browser.

Optionally set `INTERVIEW_ALLOWED_EMAILS` to comma-separated email addresses. When present, GitHub sign-in requires a matching verified email. The first accepted GitHub account binds to the existing local owner; later different accounts are refused. This does not create another workspace or disable local-owner unlock. Supabase/GitHub sign-in requires network access; interview data is stored in the local vault, not synchronized to Supabase.

## Model connections

Install the CLI you intend to use and authenticate it outside the application, then check it in **Connections**. The companion searches these home-relative locations first and then `PATH`:

- **Codex:** `~/.local/bin/codex`, then `codex`. Requires the supported safe headless flags and a readable `auth.json` under `CODEX_HOME` or `~/.codex`. Run `codex login` outside the app. The adapter links only this authentication file into an isolated temporary home and checks `codex login status`; an environment API key alone does not satisfy this readiness check.
- **Claude Code:** `~/.local/bin/claude`, then `claude`. Requires the supported safe headless flags and `ANTHROPIC_API_KEY`. Subscription OAuth credentials are intentionally not reused.
- **OpenCode:** `~/.opencode/bin/opencode`, then `opencode`. Requires the standalone headless options and either an environment key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, or `OPENCODE_API_KEY`) or authenticated metadata from `opencode auth list --format json --standalone`. Use `opencode auth login` outside the app when needed. Only its credential/state data directory is shared; project configuration and plugins are disabled.
- **Antigravity:** `~/.local/bin/agy`, then `agy`. Requires the supported headless options and `GEMINI_API_KEY`. The adapter uses Gemini API authentication; cached Google account sign-in is not used.

The capability/auth checks submit no inference prompts. A CLI lacking a required safe headless option is marked unavailable; update or choose a compatible CLI. Readiness does not verify key validity, model access, quota, cost, or successful generation. These are checked on an actual turn, which may incur provider charges. Compatibility with every CLI version is not guaranteed.

The adapters currently return an empty model catalog. Requests can supply an optional model identifier through the API, which is passed as one `--model` argument; otherwise the CLI's isolated default applies. Do not rely on a model configured in your normal user/project CLI configuration, which these adapters isolate or disable. Model identifiers must start with a letter or number and contain at most 120 letters, numbers, dots, underscores, colons, slashes, hashes, or hyphens.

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

```sh
npm test
npm run check
```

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
