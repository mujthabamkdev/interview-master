# Interview Master

A voice-first AI interview practice app built with Angular, TypeScript, and a local Fastify companion. Hear one question at a time, answer aloud, receive a follow-up after a quiet pause, and review feedback grounded in your answers. Choose **Quick text drill** for an intentional written interview, or use typing recovery when voice is unavailable.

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

Choose **Continue as guest** on the sign-in screen to try five fixed interview questions. Enter your name, target role and experience; answers stay only in the current tab and are cleared on exit or reload. Guest practice has no AI assessment, provider setup, saved history or private workspace access.

Choose **Unlock local workspace** to open this computer’s private workspace, or **Sign in with GitHub** when configured. Review and confirm your profile before starting a personalized interview. **Sign out** in the header locks the workspace while retaining its encrypted vault. Local owner access has no password; this mode is for a trusted, single-owner OS account. Sessions last 12 hours and are lost when the companion restarts.

Choose Codex, Antigravity (agy) or Claude Code during interview setup or in **Settings → AI & voice → Interview AI**. Sign in with the CLI on the service computer, then select **Check selected AI**. Open **More AI options** for OpenCode or local models. That choice applies to the tutor and new interviews and is kept for the current browser tab. Resumed interviews retain their original provider.

Completed rounds show a visual summary of saved scores, answer coverage and rubric levels when available. Examples, assessment evidence and transcript corrections remain available in expandable sections. Unscored answers are labeled rather than assigned a score.

Choose **Quick text drill** in interview setup to practise without microphone or camera access. It defaults to five questions and allows one to ten before starting. The drill saves the confirmed target context and its version with the round; later profile edits do not rewrite it. Guided practice shows supported answer feedback and separately labeled coaching examples after submission or a skip. Strict mock withholds feedback and examples until you finish. After the selected questions, return to skipped questions or finish and open the usual saved report and linked correction. Drafts, pending answer retries and pauses survive reopening the saved session. AI failures retain answers without inventing a score.

Before starting, create or select a named **reviewed target packet** with the role, company, date, resume/JD context, selected stages and saved work sample. Keep up to twenty editable, ordered questions and choose adaptive, candidate-authored or mixed practice. Each session/report retains its exact packet version and question source; later edits or deletion do not rewrite older sessions. Custom questions use guided/text practice and do not establish validated competency comparability. Earlier saved targets can also be reused.

During a round, **Optional local candidate rehearsal** offers explicit camera recording with microphone inclusion chosen separately. Replay stays in the current tab, with five-minute/50 MiB limits; delete, pause or exit clears it. It is never uploaded or included in a report, backup or assessment. See [CR implementation and validation limits](docs/cr-implementation.md).

Choose **Work sample discussion** to attach an exact saved code, written or diagram revision. Preview its content, hash and checks before starting, then explicitly save/share edits or select another saved revision during the interview. Unsaved edits stay private. Questions retain their original revision reference, while each answer preserves the saved artifact and checks used for its assessment, including after resume and encrypted restore. Browser reports, stale checks and restricted-container results are labeled separately. See [work sample deep dive](docs/work-sample-deep-dive.md).

## Local model setup

Download or clone this project and install Node.js **22.22.3 or newer in the 22.x series**. Double-click **Start Interview Master.command** on Mac or **Start Interview Master.cmd** on Windows. Linux and terminal users can run:

```sh
npm run start:local
```

The launcher installs project dependencies if missing, builds the application, starts its companion on loopback, and opens the browser. Keep its terminal window open while practicing. It uses macOS Keychain for the encrypted vault; on other systems, when no vault key is configured, it creates a private `.data/local-vault.key`. Back up that file securely with the vault; losing the key makes the saved data unreadable. An existing local service is opened as-is; stop it first when you need the new build.

Unlock the local workspace, then open **Settings → AI & voice**. Select your existing **Codex** or **Antigravity** provider for interview questions and keep **Piper** for speech. This path needs no Ollama model or large language-model download. Whisper handles microphone transcription separately. Starting the app does not load Ollama or the experimental native conversational model.

For the optional offline AI path, first install [Ollama](https://ollama.com/download). No Ollama account or API key is needed:

1. Choose **Use an installed model** to reuse a local Ollama model. Refresh after starting an existing Ollama service.
2. Or select **Download Qwen3 8B** for experimental use. **This model failed the interview-quality evaluation and is not an accepted interview model.** This starts the installed Ollama runtime, checks memory and free disk space, and downloads about **5.2 GB**. Allow at least **12 GB RAM** and about **11 GB free disk space**. The download shows progress and supports cancellation and retry. Ollama verifies the downloaded layers before the app offers the model.
3. Confirm your profile and start a guided interview. The chosen local model supplies interview questions, answer feedback and tutor replies. Installed availability and assessment quality are separate: model output still passes the app's response and evidence checks, and no downloaded model is automatically certified as accurate.

Ollama runs as a separate process on the service computer, using that machine’s RAM; it does not run inside the browser. The project starts its managed runtime only after an explicit setup action, and stops that owned runtime when the companion closes. Existing independently started Ollama services are left under the user’s control.

The managed runtime has Ollama cloud features disabled and listens only on loopback. Discovery uses fixed local Ollama addresses and excludes cloud-backed models; there is no cloud inference fallback. Downloads require internet access, while local inference runs on this computer. Qwen3 8B is distributed under Apache 2.0; see its [official model page](https://ollama.com/library/qwen3:8b) and Ollama's [local-only configuration](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features).

Microphone input also needs the separately documented [local speech setup](#optional-speech-for-guided-rounds). You can type while those dependencies are unavailable; interviewer readback uses an available local voice. The experimental native conversational voice model is not a substitute for a verified interview model.

A hosted browser page cannot install or use software on a visitor's computer. Its local setup link leads to this launcher workflow; interviews using local models run from the companion's local browser address, not from the hosted workspace.

## Voice provider and voice selection

In **Settings → AI & voice → Guided voice**, choose **Piper**, **Browser on-device**, or **Deepgram**, then choose one of that provider’s available voices. This choice is independent of Codex/Antigravity/Ollama question generation. Piper reuses the installed local voice; browser choices depend on the device. Whisper continues to transcribe microphone input.

For Deepgram, enter the API key in the password field in the local or authenticated hosted setup panel. The companion stores it encrypted for the signed-in owner and never returns it to the browser. It is excluded from portable backups. Alternatively, a service owner can configure `DEEPGRAM_API_KEY` privately in the companion environment. Use **Load available voices** to retrieve the current Deepgram TTS catalog. Saving a key or selecting the provider does not synthesize speech.

Deepgram sends the text being read to an external service. Enable the text-sharing consent before playback. Under this project’s no-charge policy, synthesis is disabled by default: the service owner must verify an eligible no-charge allowance, billing state and remaining limits before setting `INTERVIEW_DEEPGRAM_NO_CHARGE_VERIFIED=1` in private configuration. An API key alone does not establish this eligibility. No live Deepgram call is included in automated tests, and setup does not change a provider plan, billing or payment method. See the official [voice catalog API](https://developers.deepgram.com/reference/get-models) and [speech API](https://developers.deepgram.com/reference/text-to-speech-api/speak).

## Adaptive interview and tutor flow

New workspaces start with an empty profile and learning queue. **Today** begins with a spoken introduction for your name, role, target date and practice time. Review and confirm these details before starting a round. Additional experience, stack and projects can be added in **Settings → Profile** or discussed with the voice tutor. AI profile suggestions remain proposals until you apply, review and save them.

On an Apple Silicon Mac with [local live voice](#optional-live-voice-on-mac) installed, standalone spoken rounds open a call with Maya. Speak at any time, even while Maya is talking. English captions update as you speak. Ending the call saves its transcript for review. Guided rounds still use the selected AI provider for questions and answer assessments. Both paths share Maya’s interviewer persona, with a recruiter, practitioner or hiring-manager approach for the selected stage and a separate focus for each round. Live calls receive a bounded brief of the confirmed profile, relevant prior sessions, learner evidence and current conversation; guided follow-ups retain that history and panel continuity. Historical claims and assisted answers do not establish independent mastery, and exam prompts omit prior answer excerpts.

Choose **Start voice tutor** in **Learning → Ask tutor** for a continuous spoken conversation. A quiet pause submits your message and the reply plays through an on-device English voice. The tutor uses your conversation, completed interviews and saved task work to explain concepts and adapt the next exercises. **Get tutor feedback** saves the current exercise and asks the tutor to review it. New tutor plans replace untouched tutor assignments while preserving completed tasks and saved work. The reference library is optional and is not automatically assigned as your personal plan.

Independent practice checks also support spoken answers. They read back the transcript and require explicit confirmation before assessment; saving uncertain wording does not turn it into assessed knowledge. Completed voice rounds read a short debrief from supported saved feedback, and reports include **Hear your debrief**. Readback never requests a microphone. An AI startup failure remains visible and does not silently switch to fixed questions.

Guided voice requires microphone permission and a ready Whisper companion. Pausing retains the draft; failed untranscribed audio must be retried or explicitly discarded before switching to typing. Hosted audio transfer additionally requires explicit consent, and withdrawing consent stops capture.

## Build and run locally

```sh
npm run build
npm start
```

Open <http://127.0.0.1:4317>. The companion serves the compiled Angular application from `dist/web/browser` and the API on the loopback interface. Run these commands from the project root. This is the built application path; `npm run dev` uses Angular's development server instead. Local mode rejects non-loopback hosts and unapproved browser origins; remote hosting uses the separately documented remote mode.

## Vercel frontend deployment

The root `vercel.json` explicitly selects Angular, installs with `npm ci`, runs `npm run build:web`, and publishes only `dist/web/browser`. The Node engine is restricted to the tested 22.x release line so deployment does not silently move to a new major version. Keep the Vercel Root Directory set to the repository root. `npm run build` remains the complete local frontend-and-companion build.

This deploys the Angular frontend. Without an API base URL it remains a **sign-in preview without a connected workspace**: the hosted site does not connect to a visitor's localhost companion. To use the hosted API, set the Vercel build environment variable `INTERVIEW_API_BASE_URL` to the public API origin (for example, `https://api.example.com`, with no `/api` suffix), then redeploy. This URL is public frontend configuration; never put credentials or tokens in it. The API must be configured separately as described below.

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

Install the CLI you intend to use and authenticate it outside the application, then check it in **Settings → AI & voice**. The companion searches these home-relative locations first and then `PATH`:

- **Codex:** `~/.local/bin/codex`, then `codex`. Requires the supported safe headless flags. For the default connection, use a readable `auth.json` under `CODEX_HOME` or `~/.codex` and run `codex login` outside the app; only this authentication file is linked into the isolated home. For a separately configured Responses endpoint, set its URL and model explicitly in the private companion environment; endpoint authentication can use a dedicated API key, saved Codex login, or be disabled for an unauthenticated local proxy. Neither readiness path makes an inference request.
- **Claude Code:** `~/.local/bin/claude`, then `claude`. The companion uses the CLI's existing local sign-in when available, or `ANTHROPIC_API_KEY`. Interview requests run with tools, hooks, plugins and MCP disabled; user/project settings are not loaded.
- **OpenCode:** `~/.opencode/bin/opencode`, then `opencode`. Requires the standalone headless options and either an environment key (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, or `OPENCODE_API_KEY`) or authenticated metadata from `opencode auth list --format json --standalone`. Use `opencode auth login` outside the app when needed. Only its credential/state data directory is shared; project configuration and plugins are disabled.
- **Antigravity:** `~/.local/bin/agy`, then `agy`. To use the CLI's signed-in account and included quota, leave `GEMINI_API_KEY` unset. On macOS the temporary home links the login Keychain without loading your CLI settings. AI credit overages are disabled for interview requests, which use a temporary working directory and deny CLI tools and MCP.

The capability/auth checks submit no inference prompts. A CLI lacking a required safe headless option is marked unavailable; update or choose a compatible CLI. Readiness does not verify credential validity, model access, quota, cost, or successful generation. These are checked on an actual turn, which may incur provider charges. Compatibility with every CLI version is not guaranteed.

For a Codex custom Responses endpoint, set `INTERVIEW_CODEX_BASE_URL` and optionally `INTERVIEW_CODEX_MODEL` in the companion environment or untracked `.env`. HTTPS is supported; HTTP is allowed only for loopback addresses (`127.0.0.1`, `localhost`, or `[::1]`). If the endpoint needs a dedicated credential, set `INTERVIEW_CODEX_API_KEY`; it is passed only in the isolated Codex child environment, never as a command argument. For an unauthenticated local proxy, set `INTERVIEW_CODEX_REQUIRES_AUTH=false`; this also prevents the server's default OpenAI key or saved Codex auth from being sent to that endpoint. Otherwise, a saved Codex login is used when required. Optional `INTERVIEW_CODEX_USER_AGENT` and `INTERVIEW_CODEX_ORIGINATOR` support bounded client metadata. Do not put credentials in endpoint URLs. If that same endpoint also requires an `x-openai-actor-authorization` header, set `INTERVIEW_CODEX_ACTOR_AUTHORIZATION` to its complete existing header value in private companion configuration. The adapter forwards it through a dedicated child environment variable, never a command argument or browser response. User CLI headers are not imported automatically. These are server settings, never frontend runtime configuration. An explicit request model overrides the default. General user/project CLI configuration, plugins, hooks and unrelated endpoint variables remain isolated. Restart the companion after changing settings.

For a custom Codex model catalog, set `INTERVIEW_CODEX_MODEL_CATALOG_URL` to the provider's `/models` URL on the same origin as `INTERVIEW_CODEX_BASE_URL`. The isolated CLI receives this explicit catalog setting. When copying an existing Codex setup, use its effective provider credential: `experimental_bearer_token`, when present, overrides the key in the saved login file. Put that token only in the private `INTERVIEW_CODEX_API_KEY` setting. The app does not import user CLI configuration automatically.

The adapters currently return an empty model catalog to the app. Requests can supply an optional model identifier through the API, which is passed as one `--model` argument. Otherwise the companion uses `INTERVIEW_CODEX_MODEL` for Codex or `INTERVIEW_ANTIGRAVITY_MODEL` for Antigravity when configured, and the CLI's isolated default when unset. To pin Gemini Hydrogen, choose a slug shown by `agy models`, set `INTERVIEW_ANTIGRAVITY_MODEL` in the private companion environment, and restart the companion. Do not rely on a model configured in your normal user/project CLI configuration, which these adapters isolate or disable. Model identifiers must start with a letter or number and contain at most 120 letters, numbers, dots, underscores, colons, slashes, hashes, or hyphens.

The harness runs in a temporary workspace with tools denied/disabled by its launch configuration; custom API endpoints and unrelated environment secrets are not forwarded. This depends on the installed CLI honoring those options. Generation allows two concurrent requests and has a 90-second process timeout. Invalid or failed model results are not saved as assessments. Keep secrets out of profile text and answers: the profile snapshot and interview conversation are sent to the selected provider for assessment.

## Private data and backups

The default `.data/vault.sqlite` stores profile, interview, and learning-task payloads encrypted with AES-256-GCM. SQLite record identifiers and kinds are not encrypted; this is payload encryption, not full-disk encryption. The vault key is kept separately in macOS Keychain (service `Interview Master Local Vault`, account `vault-key-v1`) or supplied through `INTERVIEW_VAULT_KEY`. Keychain denial or locking prevents startup rather than creating a replacement key.

Protect the data directory with your OS account permissions and disk encryption. A raw vault copy requires its original key to reopen it. Stop the companion before copying the entire data directory, retain the key securely and separately, and test your backup process. Losing the key makes the raw vault unreadable; copying `.data` alone is not a recovery plan. Keep `.env`, private data, and keys outside source control.

The application's data controls export/import an encrypted JSON backup using a separate passphrase of at least 12 characters. Save the downloaded file and passphrase separately; there is no passphrase recovery. Portable backups include profile, interviews, and tasks, not CLI credentials, speech models, or the GitHub owner binding. Import updates matching records and adds archived ones; it does not remove existing records absent from the backup. Active exams must be completed before export, and portable backups have an 8 MB request-size limit. Larger vaults need a raw-directory/key backup.

## Optional live voice on Mac

With `uv` and Python 3.12 installed on Apple Silicon, run `npm run setup:live-voice`, then restart the companion. Setup downloads about 5.5 GB of verified model files into `.data/live-voice` (or `INTERVIEW_DATA_DIR/live-voice`). Calls offer natural female (NATF1) and male (NATM1) voices, with local English speech recognition. Voice selection changes the sound; Maya remains the interviewer. Choose a **Live call voice** in **Settings → AI & voice** or the interview setup; that choice stays fixed while reconnecting a call. No cloud model runs during the call, and only the transcript is saved. Use the labelled controls to mute, repeat the current question, take thinking time, pause, switch to typing, or end and save. The complete current question remains readable above scrollable history. Panels and work-sample discussions use guided voice.

Existing installations must rerun setup for the local Smart Turn v3.2 end-of-turn detector (an additional 8.7 MB); incomplete or older installations stay unavailable until updated. The detector and caption rules allow extra time for unfinished thoughts. **Thinking time** holds the interviewer until you resume speaking or choose **Keep going**. See [continuous-call behavior and measured limits](docs/mc03-continuous-voice.md).

Choose **Guided voice** to practise with your selected AI, **Live voice** for an interruptible local call on a supported Mac, or **Quick text drill** to type. Choose the local call voice under **Settings → AI & voice → Live voice**. **Start interview** wakes the installed local model on demand. If setup is incomplete, the button takes you to the missing step. Expand **Test microphone, speakers or camera** for optional device checks. Text drills request no media. Unsupported hardware, missing assets, warming and busy services have distinct recovery states.

After a native call, the saved report offers an explicit **Review saved transcript** action with status, cancellation and safe retry. Supported feedback cites exact saved answers and opens source-linked correction practice. Recording availability is labelled separately. Transcript corrections supersede prior assessment while preserving saved work. See [the core implementation, tests and remaining device/calibration limits](docs/huru-core-implementation.md).

## Optional speech for guided rounds

Install `whisper-cli` from whisper.cpp and `ffmpeg` on `PATH`, then download the approximately 75 MB English tiny model:

```sh
npm run setup:speech
```

The setup command requires network access and writes `.data/models/ggml-tiny.en.bin`. Set `WHISPER_MODEL` to use another readable local model file. Once ready, dictation sends audio only to the loopback companion for local English transcription; temporary audio is removed afterward. Browser microphone permission is required. Recording stops after one minute, with a 5 MB server upload limit.

For natural local speech, install Piper 1.8 (`piper-tts`) on the companion’s `PATH` and run `npm run setup:voice` to install the verified Lessac and Joe voice models (about 126 MB combined). Select **Check connection** to refresh availability, then choose **Interviewer & tutor voice** and **Preview voice** in **Settings → AI & voice** or interview setup. That selection applies to introductions, guided questions, tutoring and read-aloud, and is remembered on the device. Preview never requests a microphone. Only installed verified neural models and explicitly marked enhanced, premium, natural or neural local English device voices are offered; basic, novelty and robotic voices are excluded. If a selected voice fails or is removed, playback stops and asks you to retry or choose another voice. It never substitutes a basic voice.

`INTERVIEW_PIPER_MODEL` can select an installed curated Lessac or Joe model as the default; the exact model and config checksums must match. `INTERVIEW_LIVE_VOICE` sets the live default to an installed natural PersonaPlex voice ID (`NATF0`–`NATF3` or `NATM0`–`NATM3`). The user can select another installed voice before a call. Restart the companion after changing environment settings. See [voice sources and licensing](docs/voice-models.md).

Guided voice uses companion Whisper transcription. With a hosted companion, explicitly allow audio transcription in the introduction or interview setup before starting the microphone. Audio clips are transferred to that authenticated companion; temporary audio is removed after transcription. Withdrawing permission stops capture. If voice is unavailable, choose **Voice isn’t working** to recover by typing.

## Optional Docker labs

Install Docker, start its daemon, and build the local image:

```sh
npm run setup:labs
```

The build downloads a Node base image and Angular/RxJS dependencies. The optional native runner currently provides Angular signal-state and RxJS request-cancellation fixtures. Each run uses a restricted, network-disabled container with no mounted host files and a 20-second limit. Browser sandbox exercises are also available without Docker. These practice checks are coaching evidence, not tamper-proof exams or proof of general correctness.

## Checks

See [voice-first acceptance](docs/voice-first-acceptance.md) for the current voice-first implementation and verification checkpoint, and [TODO.md](TODO.md) for broader production-readiness findings and release gates.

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

After verifying no-charge provider access, `npm run test:voice:live` checks the built browser voice loop on macOS with the configured Codex provider and installed local Whisper/ffmpeg. It feeds generated speech through native Chromium recording, waits for automatic submission, and checks a live AI follow-up. Speech playback is simulated and the microphone input is synthetic; actual speaker audibility and physical microphone accuracy still require a device test. It uses an in-memory vault and does not change your saved workspace. Build first with `npm run build`.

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
