# Changelog

Notable changes to `@particle-academy/fancy-audio`, in
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format.

**BREAKING** marks anything that can stop working on upgrade. This package is
pre-1.0, so breaking changes land in MINOR releases: read those entries before
upgrading.

## [Unreleased]

## 0.1.0 - 2026-12-26

### Added

- `AudioInput`: microphone, file, media element, tab audio and stream URL behind one
  interface, with an explicit state for every outcome. Capture tracks are always
  released, also when stopped while the permission prompt is open.
- Analysis as 93 named signals in one `Float32Array`: level with auto-gain, 3, 8, 16
  or 32 bands, onsets, tempo with phase and confidence, centroid, flux, rolloff, zero
  crossings, chroma, stereo balance and width, silence.
- `/analysis`: the same analyser without browser code, for buffers and Node.
- `/worklet`: the AudioWorklet module as its own file, for a strict content security
  policy, with a main-thread fallback that `state.mode` reports.
- `/react`: `useAudioAnalyser` and `CaptureIndicator`, with `/styles.css`.
