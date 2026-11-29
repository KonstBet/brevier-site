# Silero VAD v6.3 (16 kHz)

Vendored voice-activity model used by the ASR worker. The app loads it from the extension
package instead of downloading it from Hugging Face, so the first utterance does not wait
on a network request and the VAD still works offline.

- Source: <https://github.com/snakers4/silero-vad/releases/tag/v6.3>
- File: `src/silero_vad/data/silero_vad_16k_op15.onnx` at
  `63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01`
- SHA-256: `59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b`
- License: MIT (see `LICENSE`)
- Inputs: `input` float32 `[batch, 576]`, `state` float32 `[2, batch, 128]`,
  `sr` int64 scalar (`16000`)
- Outputs: `output` float32 `[batch, 1]`, `stateN` float32 `[2, batch, 128]`

The 576-sample window is 64 samples of context from the previous window plus 512 new
samples. Keep that window and the recurrent state aligned with the worker code in
`src/engine/worker/worker.ts` and `src/engine/worker/vad-worker.ts`.
