import { describe, expect, it } from "vitest";
import {
  analyseBuffer,
  bandEdges,
  SIGNAL,
  SIGNAL_COUNT,
  SignalAnalyser,
  type AnalyserOptions,
  type BandCount,
} from "../src/analysis";
import { at, final, GROUP_ONSETS as ONSETS, jumps, run } from "./support/measure";
import { hits, mix, noise, RATE, samples, sine } from "./support/synth";

const BANDS = [SIGNAL.BAND_LOW, SIGNAL.BAND_MID, SIGNAL.BAND_HIGH];
const COUNTS: BandCount[] = [3, 8, 16, 32];

/** A tone that starts over 5 ms: an instant start is a click, which really is in every range. */
const tone = (hz: number) => sine(hz, 0.4, 0.6).map((v, i) => v * Math.min(1, i / 240) * Math.exp(-i / 1500));
const tones = (hz: number, times: number[], seconds: number) => {
  const audio = samples(seconds);
  for (const t of times) audio.set(tone(hz), t * RATE);
  return audio;
};
const LINEAR: AnalyserOptions = { bandScale: "linear", autoGain: false, chroma: false };

describe("band frequencies", () => {
  it.each(COUNTS)("are the edges the analyser measures with, for %i bands", (bands) => {
    const analyser = new SignalAnalyser(RATE, { bands });
    const { bandFrequencies } = analyser;
    expect(bandFrequencies).toHaveLength(bands);
    bandFrequencies.forEach((f, b) => {
      expect([f.lower, f.upper]).toEqual([analyser.bandEdges[b], analyser.bandEdges[b + 1]]);
      expect(f.centre).toBeCloseTo(Math.sqrt(f.lower * f.upper), 9);
    });
    expect(bandFrequencies[0].lower).toBe(40);
    expect(bandFrequencies[bands - 1].upper).toBeCloseTo(16000, 6);
    // Plain data, and nobody can change what the next reader sees.
    expect(JSON.parse(JSON.stringify(bandFrequencies))).toEqual(bandFrequencies);
    expect(Object.isFrozen(bandFrequencies) && bandFrequencies.every((f) => Object.isFrozen(f))).toBe(true);
  });

  it("name the band that a tone at each centre lights", () => {
    const { bandFrequencies } = new SignalAnalyser(RATE, { bands: 8 });
    bandFrequencies.forEach(({ centre }, b) => {
      const a = run(sine(centre, 0.4), { bands: 8, chroma: false });
      const levels = bandFrequencies.map((_, i) => final(a, SIGNAL.BAND + i));
      expect(levels.indexOf(Math.max(...levels))).toBe(b);
    });
  });

  it("follow the options and the sample rate", () => {
    expect(new SignalAnalyser(RATE, { bands: 3 }).bandFrequencies.map((f) => [f.lower, f.upper])).toEqual([[40, 250], [250, 4000], [4000, 16000]]);
    const narrow = new SignalAnalyser(RATE, { bands: 8, minFrequency: 100, maxFrequency: 8000 }).bandFrequencies;
    expect([narrow[0].lower, narrow[7].upper]).toEqual([100, 8000]);
    // Half the sample rate is the most there is.
    expect(new SignalAnalyser(22050, { bands: 8 }).bandFrequencies[7].upper).toBeCloseTo(11025, 6);
  });

  it("come with an offline result", () => {
    const a = analyseBuffer({ channels: [samples(0.1, 22050)], sampleRate: 22050 }, { bands: 32 });
    expect(a.bandFrequencies).toEqual(new SignalAnalyser(22050, { bands: 32 }).bandFrequencies);
    expect(a.bandFrequencies[31].upper).toBeCloseTo(bandEdges(32, 40, 11025)[32], 6);
  });
});

describe("grouped bands", () => {
  it.each([[100, 0], [180, 0], [350, 1], [1000, 1], [3800, 1], [4200, 2], [10000, 2]])("a tone at %i Hz is in group %i only", (hz, group) => {
    for (const bands of COUNTS) {
      const a = run(sine(hz, 0.5), { ...LINEAR, bands });
      const levels = BANDS.map((s) => final(a, s));
      expect(levels[group]).toBeCloseTo(0.5, 1);
      for (const other of [0, 1, 2]) if (other !== group) expect(levels[other], `${bands} bands, group ${other}`).toBeLessThan(0.03);
    }
  });

  it("follow the crossovers, not the bands", () => {
    // With 3 bands, 600 Hz and 3000 Hz share a band.
    for (const bands of COUNTS) {
      const levels = (hz: number) => {
        const a = run(sine(hz, 0.5), { ...LINEAR, bands, lowCrossover: 1000, highCrossover: 2000 });
        return BANDS.map((s) => Math.round(final(a, s) * 10) / 10);
      };
      expect([600, 1500, 3000].map(levels)).toEqual([[0.5, 0, 0], [0, 0.5, 0], [0, 0, 0.5]]);
    }
  });

  it("are the same whatever `bands` is, and equal to the 3 bands at the default crossovers", () => {
    const audio = mix(noise(2, 0.05), hits(2, [[0.5, "kick", 0.6], [1, "snare", 0.4], [1.5, "hat", 0.3]]));
    const all = COUNTS.map((bands) => run(audio, { bands, chroma: false }));
    for (let f = 0; f < all[0].frameCount; f++) {
      for (const signal of [...BANDS, ...ONSETS]) for (const a of all) expect(at(a, f, signal)).toBe(at(all[0], f, signal));
      BANDS.forEach((s, g) => expect(at(all[0], f, s)).toBe(at(all[0], f, SIGNAL.BAND + g)));
    }
  });

  it("stay 0 for a range above half the sample rate", () => {
    const a = analyseBuffer({ channels: [noise(2, 0.3, 1, 8000)], sampleRate: 8000 });
    expect(final(a, SIGNAL.BAND_MID)).toBeGreaterThan(0.3);
    for (let f = 0; f < a.frameCount; f++) expect([at(a, f, SIGNAL.BAND_HIGH), at(a, f, SIGNAL.ONSET_HIGH)]).toEqual([0, 0]);
  });
});

describe("grouped onsets", () => {
  it.each([[80, 0], [1000, 1], [8000, 2]])("a hit at %i Hz is one onset in group %i, and none in the others", (hz, group) => {
    const times = [1, 1.6, 2.2, 2.8, 3.4];
    for (const bands of COUNTS) {
      const a = run(tones(hz, times, 4.5), { bands, chroma: false });
      const found = ONSETS.map((s) => jumps(a, s));
      expect(found.map((f) => f.length), `${bands} bands`).toEqual([0, 1, 2].map((g) => (g === group ? times.length : 0)));
      found[group].forEach((t, i) => expect(Math.abs(t - times[i])).toBeLessThan(0.015));
    }
  });

  it("one hit across several bands of a group is one onset, not several", () => {
    const burst = noise(0.08, 0.4, 3).map((v, i) => v * Math.min(1, i / 240) * Math.exp(-i / 900));
    const audio = samples(4);
    for (const t of [1, 2, 3]) audio.set(burst, t * RATE);
    const a = run(audio, { bands: 32, chroma: false });
    expect(a.events.filter((e) => e.type === "band-onset").length).toBeGreaterThan(30);
    expect(ONSETS.map((s) => jumps(a, s).length)).toEqual([3, 3, 3]);
  });

  it("two hits at the same moment are found in both ranges, also when one is much weaker", () => {
    const audio = mix(tones(80, [1, 1.7, 2.4], 3.5), tones(8000, [1, 1.7, 2.4], 3.5).map((v) => v * 0.03));
    expect(ONSETS.map((s) => jumps(run(audio, { chroma: false }), s).length)).toEqual([3, 0, 3]);
  });

  it("jump to 1, then fade as `onset` does", () => {
    const a = run(tones(80, [1], 2), { onsetDecayMs: 200 });
    let first = 0;
    while (at(a, first, SIGNAL.ONSET_LOW) === 0) first++;
    expect(at(a, first, SIGNAL.ONSET_LOW)).toBe(1);
    expect(at(a, first, SIGNAL.TIME)).toBeCloseTo(1.03, 1);
    const later = Math.round((0.2 * RATE) / 512);
    expect(at(a, first + later, SIGNAL.ONSET_LOW)).toBeCloseTo(Math.exp((-later * 512) / RATE / 0.2), 4);
  });

  it("send no event of their own", () => {
    const { events } = run(tones(80, [1], 2), { bands: 3 });
    expect(new Set(events.map((e) => e.type))).toEqual(new Set(["silence-end", "onset", "band-onset"]));
    expect(events.filter((e) => e.type === "band-onset").every((e) => "band" in e && e.band < 3)).toBe(true);
  });
});

describe("spectrum.brightness", () => {
  const brightness = (hz: number) => final(run(sine(hz, 0.5)), SIGNAL.SPECTRUM_BRIGHTNESS);

  it.each([200, 632.46, 2000, 6324.6, 16000])("is the place of the centroid from 20 Hz to 20 kHz, in pitch, at %f Hz", (hz) => {
    expect(brightness(hz)).toBeCloseTo(Math.log(hz / 20) / Math.log(1000), 2);
  });

  it("grows by the same amount for every octave", () => {
    const steps = [500, 1000, 2000, 4000, 8000].map(brightness);
    for (let i = 1; i < steps.length; i++) expect(steps[i] - steps[i - 1]).toBeCloseTo(Math.log(2) / Math.log(1000), 2);
  });

  it("is 0 in silence, also over a faint noise floor, and never leaves 0 to 1", () => {
    for (const audio of [samples(1), noise(1, 0.0005)]) {
      const a = run(audio);
      for (let f = 0; f < a.frameCount; f++) expect(at(a, f, SIGNAL.SPECTRUM_BRIGHTNESS)).toBe(0);
    }
    const high = analyseBuffer({ channels: [sine(40000, 0.5, 0.5, 96000)], sampleRate: 96000 });
    expect(final(high, SIGNAL.SPECTRUM_BRIGHTNESS)).toBe(1);
    expect(high.frames).toHaveLength(high.frameCount * SIGNAL_COUNT);
  });
});
