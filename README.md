# FrameProof Conform

**A local, read-only verification CLI for video post-production.**

When an edit is conformed from proxies or exported at a different frame rate, an output can look correct yet silently use the wrong source frame, drop a frame, drift in time or lose an audio channel. FrameProof Conform checks a declared edit against decoded media and reports concrete evidence rather than declaring success from container metadata alone.

**v0.1.1 is an experimental early release.** It is not an NLE plugin, creative editor, color QC system, or delivery certification.

## What it checks

- Source identity using SHA-256; renamed identical files remain valid.
- Actual decoded frame timestamps and rational frame-rate mapping, including variable presentation intervals.
- Relative proxy clock and thumbnail frame correspondence.
- Straight-cut edit conformity: expected and neighboring source frames, missing or extra frames, and output cadence.
- Audio PCM equality, channel layout, sample count, and relative start. A single-stream PCM WAV may be declared aligned to timeline zero.

No account, model API, cloud service or npm dependency is required. Inputs are not modified or uploaded.

## Quick start

Install Node.js 20+ and FFmpeg/FFprobe with the FFV1, H.264 and PNG encoders needed for the test fixtures. Use your OS's supported installers and put both executables on PATH. This project does not bundle media executables.

    git clone https://github.com/Edison4Real97/frameproof-conform.git
    cd frameproof-conform
    node --test tests/*.test.cjs
    node examples/demo.cjs ./example-run

The demo generates only synthetic video locally, an expected output and a deliberately shifted output. Read the JSON reports in the generated directory. Run the CLI directly:

    node bin/frameproof.cjs inspect original.mov
    node bin/frameproof.cjs map original.mov 24/1 0 48
    node bin/frameproof.cjs proxy original.mov proxy.mov
    node bin/frameproof.cjs verify manifest.json render.mov
    node bin/frameproof.cjs audio reference.wav render.mov --timeline-zero

## Manifest

See [manifest-template.json](examples/manifest-template.json). Replace the placeholder SHA-256 with the output of inspect. Paths resolve relative to the manifest directory. Ranges are zero-based half-open timeline frame intervals relative to the first displayed source frame. Clips must be contiguous, native-speed straight cuts; at is the output frame index. An optional WAV reference:

    "audioReference": {
      "file": "mix.wav",
      "sha256": "<64-character SHA-256>",
      "alignment": "timeline-zero"
    }

The explicit alignment declaration means the first PCM WAV sample is expected at timeline time zero; the tool does not guess synchronization. Alternatively supply an aligned video+audio reference without the WAV alignment field.

## Interpret results

| Status | Meaning |
|---|---|
| PASS_VIDEO_ONLY | Scoped luma evidence and output cadence agree; audio was not proven. |
| PASS_AUDIO_ONLY | PCM and relative start agree; picture was not checked. |
| PASS_SCOPED | Both scoped visual and audio checks agree. |
| REVIEW | Uncertain evidence, including similar neighboring frames, metadata warnings or unknown audio layout/start. |
| FAIL | Discrepancy such as incorrect neighboring frame, missing frame, drift, identity or audio mismatch. |

Exit codes: 0 indexed/scoped pass, 1 failure or invalid/unsupported input, 2 review. Treat REVIEW as unresolved, never as pass. JSON reports can be kept with local QC evidence. Do not publish reports containing confidential source hashes, paths or proprietary data.

## Limitations

The visual comparison uses 64×36 luma thumbnails and ±3 neighboring source frames, with provisional thresholds. It can detect many frame-selection faults but cannot uniquely distinguish near-identical frames or certify the full-resolution image, color, creative intent, or arbitrary effects. Crops, motion interpolation, optical flow, retiming, complex transitions and compositing are out of scope. A visual input must contain exactly one playable video stream. Longer assets need further performance and memory validation. The current input is a JSON manifest, not direct FCPXML or OTIO. The CLI assumes a trustworthy local FFmpeg installation.

Read [verification.md](docs/verification.md) for measured results and open validation gaps. For a reproducible issue, use synthetic or explicitly shareable clips, not customer work.

## Roadmap

- High-resolution second-stage checks for ambiguous frames.
- Streaming frame indexing and controlled long-media benchmarks.
- Independent mixed-rate NLE round-trip validation.
- Read-only interchange adapters and a more convenient QC report.

## License

[MIT](LICENSE). Node.js and FFmpeg are separate runtime dependencies, not distributed with this project. See [THIRD_PARTY.md](THIRD_PARTY.md).

## 中文简介

面向影视后期的离线帧级回套与代理校验工具：核对原片身份、解码时间戳、剪点对应、代理帧顺序及音频采样。早期版本强调可验证证据，不替代专业审片；无法确定的帧必须标为 REVIEW。
