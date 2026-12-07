# Baseline validation — shared checkout, December 7 2026

These results describe a concurrently changing shared checkout and are not a final release gate. Other chats changed production sources and rebuilt/removed dist during verification. No provider, hosted, cloud or model inference was requested.

Commands actually run:

- `npm test > output/mc04-11/unit.log 2>&1`: exit 1; 487 tests, 480 pass, 3 fail, 4 skip. Failures: stale native-mode unit fixture; two nested macOS sandbox restrictions.
- `CI=true NG_CLI_ANALYTICS=false npm run check > output/mc04-11/check.log 2>&1`: exit 0; server TypeScript and Angular production build passed, initial bundle 1.10 MB exceeds 1 MB warning threshold (under 2 MB error budget).
- `node --import tsx --test tests/live-voice-worker.test.ts > output/mc04-11/live-voice-worker-retry.log 2>&1` outside restricted nested sandbox: exit 0, 13/13 pass. The two initial sandbox failures were environmental. Their own macOS sandbox still denied network.
- `node --import tsx --test tests/live-call-mode.test.ts`: initial exit 1, then current focused rerun 3 pass / 1 cancelled because the test waits for a mocked readiness call that current idempotent resume may bypass. Tests are being coordinated; do not treat them as passing.
- `node output/mc04-11/run-browsers.mjs > output/mc04-11/browser-runner.log 2>&1` outside socket-restricted sandbox: runner exit 0 means the batch completed, NOT that all suites passed. 28 individual suites, 9 pass / 19 fail. See browser-results.json and browser-baseline.txt for every outcome and per-suite logs. Runner passes only PATH, HOME, TMPDIR and NODE_ENV; AUTH_LOADING_PORT=4437 prevents overlap with text-drill's default 4337. Existing fixtures inject local generators; no .env is loaded.

The four intentional skips were: native Angular/RxJS container fixture (container not enabled), Windows process tree cleanup (macOS host), native browser recorder Whisper integration (opt-in disabled), and macOS sandbox speech integration (opt-in disabled).

Browser passes: auth-loading, deep-dive, frontend-regressions, MC06–07, MC08, P2 reviewer, sessions-style, spoken tutor, controls.

Browser failures must be interpreted individually. Many old voice suites assume unavailable native voice still selects the native call or that legacy readiness responses suffice; explicit participation/capability behavior changed before this run. Huru fixture could not listen on occupied port4353. Static-preview failed because dist/web/browser/index.html disappeared during another build; text-drill displayed a 404 page. Later results were therefore invalidated by shared build mutation. No test files were broadly changed to accommodate failures.

Native-call-browser.mjs was excluded from this deterministic batch: it requires installed local PersonaPlex assets, Apple Silicon/macOS, deny-network sandbox, FFmpeg and real offline model execution. Physical-device mic/speaker/video, Safari/WebKit/mobile-device behavior, hosted OAuth/provider/media and deployed revision validation remain untested here.

CI currently runs unit, check, build:web, and a Windows provider cleanup job. Browser suites have no aggregate package script or CI job. A safe deterministic runner must use a stable built checkout, in-memory fixture servers, distinct checked ports, stripped credentials/environment, and explicit external HTTP/WebSocket blocking. Preserve native media as a separately reported gate.
