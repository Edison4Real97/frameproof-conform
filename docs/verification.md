# Verification status — v0.1.1

Mac: Node 24.24.0, FFmpeg and FFprobe 9.1, 8/8 automated test groups passed. The predecessor v0.1 passed 7/7 on Linux FFmpeg 7.1.6; v0.1.1 has not yet been re-run there. Windows is unverified.

Synthetic tests include rational frame edges, VFR and B-frame timestamps, missing final duration, correct and shifted frames, drop/extra frames, identifier rebinding on rename, wrong media hash, proxy clock drift, and audio channel/sample/hash/50 ms start-offset failures. Metadata variations produce the appropriate result for actual decoded evidence rather than a hard-coded muxer header.

Limited anonymized production-media spot-check (two 1080p sources, 50 and 25 fps into 24 fps ProRes controls): an independent decoded-PTS oracle agreed on 96/96 output-to-source frame positions. The correct output reported 59 MATCH, 37 AMBIGUOUS, no wrong/missing/extra frames (REVIEW). A deliberate +2-source-frame output reported 60 WRONG_NEIGHBOR and 36 AMBIGUOUS (FAIL). A separate, experimental 256×144 16-bit luma comparison found the closest expected source frame for 96/96 correct and the +2 neighbor for 96/96 shifted; this higher-resolution method is not implemented in v0.1.1. The threshold requires more independent samples.

One previously exported 15-second UHD NLE output and separate aligned PCM WAV yielded equal 48 kHz stereo layout, 720,000 samples per channel, exact PCM equality and zero start offset. This was an audio-only comparison of a historical export, not a fresh NLE conform. No source media, edit project, filenames, private manifests, or source fingerprints are published here.

All results are scoped evidence, not proof of generalized production reliability, full-resolution color correctness, or frame identity when images are indistinguishable.
