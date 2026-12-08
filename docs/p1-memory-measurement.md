# Learner memory measurement — December 4, 2026

Memory now ranks an observed prerequisite gap before the harder observed gap it blocks, using the existing role-pack prerequisite graph. It retains source links and uncertainty. Derived memory is limited to 24 observations and 32,000 bytes of serialized UTF-8 JSON; linked gaps are removed when their source observation is omitted. `context.estimatedCharacters` measures the final JSON character count. Bytes and characters are not provider token counts.

## Local cache experiment

A temporary in-process cache used an owner key, a SHA-256 fingerprint of all memory inputs, cloned return values, an eight-owner LRU bound, and a 15-second expiration. No provider, network, cloud or candidate data was used. The experiment was removed after measurement; source memory continues to rebuild on each request.

The synthetic fixture contained 400 assessed recall checks split between backend retry identity and transaction competencies, each with an exact candidate quote and unresolved finding. Ten uncached builds warmed the runtime. `performance.now()` measured 100 sequential uncached builds and 100 cache requests; cache requests produced one miss and 99 hits. A second fixture added 400 matching durable source observations.

- Without durable records: uncached **36.85 ms**, cached **45.98 ms**; fingerprinting alone **42.59 ms**.
- With durable records: uncached **65.03 ms**, cached **60.84 ms**; fingerprinting alone **57.41 ms**.
- Retained context was **7,905 bytes** and **8,919 bytes**, respectively.

This single local microbenchmark showed overhead on the lighter fixture and only a small benefit on the durable fixture. It does not establish a repeatable application-level improvement. Full-source invalidation is necessary to preserve corrections, changed goals and owner isolation; the measured hashing cost does not justify retaining the cache now. Reconsider caching only with representative repeated profiling showing a meaningful benefit and lifecycle/deletion coverage.

## Verification and limits

`node --import tsx --test tests/learning.test.ts tests/p1-learning.test.ts` passed 23 tests, including prerequisite ordering, resolved-gap handling, source linkage and a Unicode-heavy byte-budget regression. `npx tsc --noEmit -p tsconfig.server.json` and focused `git diff --check` passed.

The measurements exclude SQLite/decryption, provider prompt formatting, network latency, model tokenization and real-candidate learning outcomes. Exact provider token usage and prerequisite relevance still require evaluation; this does not close MC-22 or establish a learning benefit.

## Offline Qwen3 payload token measurement — December 8, 2026

`scripts/measure-memory-tokens.ts` now supplies a reproducible tokenizer-only measurement of the actual `buildLearnerMemory` JSON. It uses synthetic backend retry/transaction evidence, fixed IDs and timestamps, and the existing prerequisite graph. The fixtures cover no evidence, six ordinary recall checks, 400 prerequisite-linked checks, the same 400 checks with schema-validated durable observations/attempts, and 30 Unicode-heavy checks. These are representative structural stress cases, not a sampled candidate population. Each build requests the 24-observation limit; the harness asserts the byte bound, character accounting and source-link integrity, including retained durable links and Unicode omissions.

The declared measurement model is the already installed local Ollama **qwen3:8b** Q4_K_M GGUF. Its model SHA-256 was independently streamed from the file and matched the installed manifest digest `a3de86cd1c132c822487ededd47a324c50491393e6565cd14bafa40d0b8e686f` (5,225,374,496 bytes). `llama-tokenize` version 0.6.0, build 11429, commit d81235049, read the tokenizer embedded in that exact GGUF. The complete result, tokenizer binary hash and payload hashes are retained in [memory-token-measurement.json](memory-token-measurement.json).

Observed payload counts:

- Empty: **100 tokens**, 222 bytes / 222 UTF-16 characters, 0 observations / 0 omitted.
- Ordinary: **1,178 tokens**, 4,037 bytes / 4,037 characters, 6 observations / 0 omitted.
- Prerequisite-heavy: **4,610 tokens**, 15,530 bytes / 15,530 characters, 24 observations / 376 omitted.
- Durable evidence: **5,626 tokens**, 19,115 bytes / 19,115 characters, 24 observations / 376 omitted.
- Unicode-heavy: **9,451 tokens**, 28,199 bytes / 10,703 characters, 4 observations / 26 omitted.

Reproduce with an already installed compatible tokenizer and model (the script accepts absolute local paths only):

```sh
node --import tsx scripts/measure-memory-tokens.ts /absolute/path/llama-tokenize /absolute/path/installed-qwen3-8b.gguf qwen3:8b
```

The tokenizer receives exact JSON over stdin without an added newline, with `--offline --no-bos --no-parse-special --no-escape --show-count`. Its child environment is empty, so credentials, download settings and provider configuration are not inherited. Missing assets fail; there is no installation or download fallback. No model inference, provider endpoint, vault, candidate data, network or cloud resource is used. Two successive runs produced byte-identical reports; strict standalone TypeScript checking passed, the focused `learning.test.ts` / `p1-learning.test.ts` run passed 29 tests, and invoking without asset arguments failed with usage as intended.

These are exact tokenizer counts for the declared local Qwen3 payloads, rather than character-based estimates. They exclude application instructions, profile/history, schema, chat-template and special-token overhead, provider CLI wrappers and subsequent context compaction in `server/providers.ts`. They do not establish the application's configured provider/model, actual provider usage or cost, prerequisite relevance, candidate usefulness or learning outcomes. MC-22's representative deployed-model/full-prompt and usefulness evaluation remains open; this closes only the reproducible offline payload-count evidence gap for this explicitly declared local model.
