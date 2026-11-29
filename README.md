# Interview Master

A local interview practice workspace built with Angular, TypeScript, and a Fastify companion server. Practice interview rounds, complete learning exercises, and review feedback backed by quotes from your answers.

## Requirements

- Node.js 22.22.3 or newer and npm.
- macOS uses Keychain to manage the local vault key automatically. On other operating systems, set `INTERVIEW_VAULT_KEY` in the server environment to a persistent 32-byte key encoded as 64 hexadecimal characters or base64. Keep that key secure; the same key is required to reopen the vault.
- A compatible local model CLI and its authentication are needed for AI interview feedback. The Connections screen checks provider availability.

## Local development

```sh
git clone https://github.com/mujthabamkdev/interview-master.git
cd interview-master
npm ci
cp .env.example .env
npm run dev
```

Open <http://127.0.0.1:4200>. The development server forwards `/api` requests to the companion at `127.0.0.1:4317`.

In Connections, choose **Continue as local owner** when optional GitHub sign-in is not configured. Review and confirm your profile before starting an interview.

The companion loads `.env` automatically. See `.env.example` for optional Supabase GitHub sign-in, allowed email addresses, and port configuration. If you change `PORT`, update `proxy.conf.json` to match.

## Model connections

The application includes adapters for Codex, Claude Code, OpenCode, and Antigravity. Install and authenticate the CLI you intend to use, then check it in Connections. CLI compatibility, model availability, credentials, and quota determine whether an adapter can generate feedback.

Claude Code requires `ANTHROPIC_API_KEY` in the companion environment; its subscription OAuth credentials are not reused. The Antigravity adapter requires `GEMINI_API_KEY`. Keep provider secrets in the process environment and out of tracked files.

Interview answers are sent to the selected model provider for assessment. Profiles, saved interviews, and learning tasks are stored locally in an encrypted SQLite vault under `.data/` by default. Set `INTERVIEW_DATA_DIR` to use another local directory, and keep that directory outside version control.

## Build and run

```sh
npm run build
npm start
```

Open <http://127.0.0.1:4317>. The companion serves the compiled application and API on the loopback interface.

## Checks

```sh
npm test
npm run check
```

The browser smoke test uses a fixture provider and an in-memory vault, so it does not require real model credentials:

```sh
npm run build
npx playwright install chromium
npm run test:e2e
```

Browser test screenshots are written to `output/qa/`, which is ignored by Git.

## Optional local features

For dictation, install `whisper-cli` from whisper.cpp and `ffmpeg` on your `PATH`, then download the English speech model:

```sh
npm run setup:speech
```

The model is stored under `.data/models/`. Set `WHISPER_MODEL` to use another local model file. Transcription runs locally.

For isolated Angular and RxJS exercises, start Docker and build the lab image:

```sh
npm run setup:labs
```

To include the optional Docker integration test:

```sh
INTERVIEW_NATIVE_LABS_INTEGRATION=1 npm test
```

## Project layout

- `src/`: Angular application.
- `server/`: local API, vault, model adapters, speech, and exercise runners.
- `shared/`: shared types, curriculum, and initial profile.
- `labs/`: Docker-based exercise runner.
- `scripts/`: local setup helpers.
- `tests/`: automated tests and browser smoke fixtures.

## License

Apache License 2.0. See [LICENSE](LICENSE).
