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
- Analysis as 94 named signals in one `Float32Array`: level with auto-gain, 3, 8, 16
  or 32 bands, onsets, tempo with phase, confidence
  and the half or double that fits next best, centroid, flux, rolloff, zero
  crossings, chroma, stereo balance and width, silence.
- `/analysis`: the same analyser without browser code, for buffers and Node.
- `/modulate`: a versioned JSON graph that turns signals into named outputs. Checked against
  a schema with limits before use, evaluated without allocating, and with flashing outputs
  limited to 3 changes a second by default.
- `setLiveSharing` and `state.sharing`: whether the values of a live capture may leave the
  page. Off for every new capture, and shown by `CaptureIndicator` with its own off button.
- `/worklet`: the AudioWorklet module as its own file, for a strict content security
  policy, with a main-thread fallback that `state.mode` reports.
- `/react`: `useAudioAnalyser` and `CaptureIndicator`, with `/styles.css`.
