# Local communication evaluation

`npm run evaluate:communication -- /path/to/capture.json` compares consented reference transcripts with recognition output entirely offline. It does not record, transcribe, speak, invoke models or read the vault. The input must be a regular JSON file no larger than 4 MiB. Keep references and captures private; output contains hashes, counts and metrics rather than transcript text, technical terms, sample identifiers or voice names.

Use this schema, replacing every value with the actual observation. This is a format example, not a collected result:

```json
{
  "version": "communication-capture-v1",
  "language": "en",
  "recognition": {"engine": "actual engine", "version": "actual installed version"},
  "tts": {"voice": "actual device voice", "local": true, "verifiedAudible": false},
  "samples": [{
    "id": "private-sample-1",
    "reference": "I used a bounded queue and measured latency.",
    "hypothesis": "",
    "technicalTerms": ["bounded queue", "latency"],
    "codeSwitch": false,
    "participantReviewed": false,
    "condition": "technical-vocabulary"
  }]
}
```

Alignment is also bounded to 4 million word-pair cells per sample and 20 million per capture; larger comparisons are rejected before computing results. Split long recordings into shorter reviewed clips.

Collect at most 50 samples per capture, with distinct IDs and trimmed reference/hypothesis strings of at most 18,000 characters. A reference must contain words; a hypothesis can be empty when recognition produced nothing. Ask the speaker to review the reference and recognition result; record that review honestly. Do not mark a voice audible until someone has heard that exact device voice. No sample or consent is inferred from unit fixtures.

Conditions are `quiet`, `background-noise`, `normal-pauses`, `technical-vocabulary` and `code-switch`. Include realistic candidate phrasing, normal pauses and technical identifiers. A phrase contributes to technical-term recall only if it occurs in the reference; matching requires contiguous normalized words. NFC normalization, case folding and sentence-edge punctuation handling preserve distinctions such as `foo_bar`, `Node.js`, `C++`, decimals and signed numbers.

The report gives substitution, deletion and insertion counts and word error rate `(S + D + I) / reference words`; insertions can make WER exceed 1. It also gives technical-term recall, aggregate and condition-specific results, participant-review declarations and reported local TTS audibility. Code-switch samples are explicitly unverified and excluded from English coverage. Recognition/voice identities and sample IDs are hashed. Their authenticity remains unverified.

There is deliberately no universal pass threshold, accent score, fluency-to-competence conversion or automatic supported-language claim. Interpret error types with relevant speakers and the actual interview tasks. A low WER on a small sample does not establish language support, technical correctness, accessibility or learning benefit. The user selected English only for this release on December 4. The current app remains English-only with unverified recognition quality and device-dependent local English TTS; it discloses unsupported languages.

The December 4 real microphone sample documented in [the P2 checkpoint](p2-continuation.md) exposed errors and repetition. It was not silently converted into a complete evaluation capture: the exact full hypothesis and sample conditions were not preserved as reviewed research evidence. Recording now shows provisional cumulative captions about every five seconds, but a fresh user/device observation is still needed to evaluate that experience.
