# Voice model sources and notices

Verified on 2026-12-07. Voice labels in Interview Master identify synthetic presets; they do not imply endorsement by a speaker or model author. Assets remain separate local downloads, not application source files.

## Piper Joe

Source: [Joe medium model card](https://huggingface.co/rhasspy/piper-voices/blob/a6a610ca99eea18a5730d7db5b46ad129b80d5ac/en/en_US/joe/medium/MODEL_CARD), revision `a6a610ca99eea18a5730d7db5b46ad129b80d5ac`, published in rhasspy/piper-voices. The card identifies the Joe dataset and the rdh training base as CC0. The [repository metadata](https://huggingface.co/rhasspy/piper-voices/blob/a6a610ca99eea18a5730d7db5b46ad129b80d5ac/README.md) declares MIT. Keep source and license information with redistributed assets; CC0 itself does not require attribution. This records published metadata, not a separate clearance of personality or trademark rights.

The ONNX SHA-256 matches the pinned upstream LFS object, and the configuration SHA-256 matches the small configuration fetched from that same revision:

- ONNX: `abf4b998e34045cbd00eaf050de2de620f81ded6eb8b85a24b022a1c2b3f08d2`
- Configuration: `9b91a652090ffa8a49e36569afa9acc8ead2b3a22a950e8e6ca11914f3e85d56`

Piper runtime software has its own license; model metadata does not replace runtime license obligations.

## PersonaPlex natural presets, including NATM1

NVIDIA PersonaPlex-7B-v1, converted to MLX 4-bit weights and NumPy voice prompts by samttran. The [pinned model card](https://huggingface.co/samttran/personaplex-7b-v1-mlx-q4/blob/0ecfa74df501193a20e32660b3baf46fd73fb982/README.md) explicitly identifies the NAT voice prompts as converted NVIDIA assets. Revision: `0ecfa74df501193a20e32660b3baf46fd73fb982`.

The [NVIDIA Open Model License](https://huggingface.co/samttran/personaplex-7b-v1-mlx-q4/blob/0ecfa74df501193a20e32660b3baf46fd73fb982/LICENSE-NVIDIA-Open-Model-License.txt) grants royalty-free use, including commercial use, subject to its conditions. Redistribution must include the Agreement and its required NVIDIA attribution in a Notice file. Preserve the upstream [NOTICE](https://huggingface.co/samttran/personaplex-7b-v1-mlx-q4/blob/0ecfa74df501193a20e32660b3baf46fd73fb982/NOTICE), including the Moshi/Moshiko CC-BY-4.0 credit and the description of the conversion. The local setup already downloads and checksums the Agreement and NOTICE with the assets.

Retain applicable third-party notices and attribution when redistributing; indicate further modifications. Use also remains subject to the license's guardrail, legal compliance, and linked [Trustworthy AI terms](https://www.nvidia.com/en-us/agreements/trustworthy-ai/terms/), including its prohibition on unlawful uses. No NVIDIA endorsement or trademark permission is implied.

`voices/NATM1.npz` is 836,644 bytes. Its SHA-256 was verified from the [pinned upstream LFS metadata](https://huggingface.co/api/models/samttran/personaplex-7b-v1-mlx-q4/tree/0ecfa74df501193a20e32660b3baf46fd73fb982/voices?expand=true), without downloading model weights or voice data:

`0b3aee752192554374e0bf23f55ac3e9c5173e6a7f75935cb0393c01a0057f99`
