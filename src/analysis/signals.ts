/**
 * The signal map: which value lives at which index of the output Float32Array.
 *
 * STABLE. The layout never depends on options: 32 slots are always reserved for
 * bands and 32 for band onsets, whatever `bands` is set to. Names and indices
 * may be added in the reserved slot 31 or at the end; an existing one never moves.
 */
export const MAX_BANDS = 32;

/** Total length of the signals array. */
export const SIGNAL_COUNT = 102;

export const SIGNAL = {
  LEVEL_RMS: 0,
  LEVEL_PEAK: 1,
  LEVEL_GAIN: 2,
  LEVEL_NORMALIZED: 3,
  SILENCE: 4,
  ONSET: 5,
  TEMPO_BPM: 6,
  TEMPO_PHASE: 7,
  TEMPO_CONFIDENCE: 8,
  TEMPO_BEAT: 9,
  SPECTRUM_CENTROID: 10,
  SPECTRUM_FLUX: 11,
  SPECTRUM_ROLLOFF: 12,
  SPECTRUM_ZCR: 13,
  STEREO_BALANCE: 14,
  STEREO_WIDTH: 15,
  CHROMA: 16,
  TIME: 28,
  TEMPO_ALTERNATE: 29,
  SPECTRUM_BRIGHTNESS: 30,
  BAND: 32,
  BAND_ONSET: 64,
  BAND_LOW: 96,
  BAND_MID: 97,
  BAND_HIGH: 98,
  ONSET_LOW: 99,
  ONSET_MID: 100,
  ONSET_HIGH: 101,
} as const;

const CHROMA_KEYS = ["c", "cs", "d", "ds", "e", "f", "fs", "g", "gs", "a", "as", "b"] as const;

function buildIndex(): Record<string, number> {
  const map: Record<string, number> = {
    "level.rms": SIGNAL.LEVEL_RMS,
    "level.peak": SIGNAL.LEVEL_PEAK,
    "level.gain": SIGNAL.LEVEL_GAIN,
    "level.normalized": SIGNAL.LEVEL_NORMALIZED,
    silence: SIGNAL.SILENCE,
    onset: SIGNAL.ONSET,
    "tempo.bpm": SIGNAL.TEMPO_BPM,
    "tempo.phase": SIGNAL.TEMPO_PHASE,
    "tempo.confidence": SIGNAL.TEMPO_CONFIDENCE,
    "tempo.beat": SIGNAL.TEMPO_BEAT,
    "spectrum.centroid": SIGNAL.SPECTRUM_CENTROID,
    "spectrum.flux": SIGNAL.SPECTRUM_FLUX,
    "spectrum.rolloff": SIGNAL.SPECTRUM_ROLLOFF,
    "spectrum.zcr": SIGNAL.SPECTRUM_ZCR,
    "stereo.balance": SIGNAL.STEREO_BALANCE,
    "stereo.width": SIGNAL.STEREO_WIDTH,
  };
  CHROMA_KEYS.forEach((key, i) => (map[`chroma.${key}`] = SIGNAL.CHROMA + i));
  map.time = SIGNAL.TIME;
  map["tempo.alternate"] = SIGNAL.TEMPO_ALTERNATE;
  map["spectrum.brightness"] = SIGNAL.SPECTRUM_BRIGHTNESS;
  for (let i = 0; i < MAX_BANDS; i++) map[`band.${i}`] = SIGNAL.BAND + i;
  for (let i = 0; i < MAX_BANDS; i++) map[`onset.${i}`] = SIGNAL.BAND_ONSET + i;
  map["band.low"] = SIGNAL.BAND_LOW;
  map["band.mid"] = SIGNAL.BAND_MID;
  map["band.high"] = SIGNAL.BAND_HIGH;
  map["onset.low"] = SIGNAL.ONSET_LOW;
  map["onset.mid"] = SIGNAL.ONSET_MID;
  map["onset.high"] = SIGNAL.ONSET_HIGH;
  return map;
}

/** Signal name to index. Frozen and JSON-friendly. */
export const SIGNALS: Readonly<Record<string, number>> = /* @__PURE__ */ Object.freeze(buildIndex());

/** Every signal name, in index order. */
export const SIGNAL_NAMES: readonly string[] = /* @__PURE__ */ Object.freeze(
  Object.keys(SIGNALS).sort((a, b) => SIGNALS[a] - SIGNALS[b]),
);

/** Index of a named signal. Throws on an unknown name instead of returning undefined. */
export function signalIndex(name: string): number {
  if (!Object.prototype.hasOwnProperty.call(SIGNALS, name)) {
    throw new RangeError(`fancy-audio: unknown signal "${name}". See SIGNAL_NAMES.`);
  }
  return SIGNALS[name];
}

/** Put a signals array in its resting state: everything 0, except silence, which is 1. */
export function resetSignals(signals: Float32Array): void {
  signals.fill(0);
  signals[SIGNAL.SILENCE] = 1;
}
