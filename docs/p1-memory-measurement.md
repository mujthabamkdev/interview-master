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
