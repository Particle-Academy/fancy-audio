# Changelog

Notable changes to `@particle-academy/fancy-audio`, in
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format.

**BREAKING** marks anything that can stop working on upgrade. This package is
pre-1.0, so breaking changes land in MINOR releases: read those entries before
upgrading.

## [Unreleased]

## [0.2.0] - 2026-12-26

### Added

- Modulation `gate` nodes use `input` and `control` node IDs and a finite threshold
  (-1e6 to 1e6, including negative controls). Control at or above threshold opens
  fully. On a below-threshold frame, the gate holds fully open, then releases
  linearly to zero; `hold` and `release` default to zero seconds. Rising control
  reopens fully during release and restarts the next hold. Both references are
  validated and ordered, including control-only cycles and pulsing. Non-finite
  thresholds/times and negative times are refused; configurable `maxGateSeconds`
  bounds each time (default 60). Gate state follows smoothing's frame-time and
  ID/type replacement behavior, resets with `reset()`, and the existing output
  flash limit remains unchanged. Existing graphs need no changes.

## 0.1.0 - 2026-12-26

### Added

- `AudioInput`: microphone, file, media element, tab audio and stream URL behind one
  interface, with an explicit state for every outcome. Capture tracks are always
  released, also when stopped while the permission prompt is open.
- Analysis as 101 named signals in one `Float32Array`: level with auto-gain, 3, 8, 16
  or 32 bands, onsets, tempo with phase, confidence
  and the half or double that fits next best, centroid, flux, rolloff, zero
  crossings, chroma, stereo balance and width, silence.
- `band.low`, `band.mid`, `band.high`, `onset.low`, `onset.mid` and `onset.high`: three ranges measured
  from the spectrum whatever `bands` is, split at `lowCrossover` (250 Hz) and `highCrossover` (4000 Hz).
- `spectrum.brightness`: the centroid as 0 to 1 in pitch, from 20 Hz to 20 kHz.
- `bandFrequencies` on `AudioInput`, `SignalAnalyser` and the result of `analyseBuffer`: the lower
  edge, upper edge and centre of every band in Hz.
- `/analysis`: the same analyser without browser code, for buffers and Node.
- `/modulate`: a versioned JSON graph that turns signals into named outputs. Checked against
  a schema with limits before use, evaluated without allocating, and with flashing outputs
  limited to 3 changes a second by default.
- `setLiveSharing` and `state.sharing`: whether the values of a live capture may leave the
  page. Off for every new capture, and shown by `CaptureIndicator` with its own off button.
- `/worklet`: the AudioWorklet module as its own file, for a strict content security
  policy, with a main-thread fallback that `state.mode` reports.
- `/react`: `useAudioAnalyser` and `CaptureIndicator`, with `/styles.css`.
