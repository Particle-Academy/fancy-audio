import { describe, expect, it } from "vitest";
import {
  analyseBuffer,
  bandEdges,
  Fft,
  SIGNAL,
  SIGNAL_COUNT,
  SIGNAL_NAMES,
  SignalAnalyser,
  signalIndex,
  SIGNALS,
  type BandCount,
} from "../src/analysis";
import { final, run } from "./support/measure";
import { gaussian, mix, noise, RATE, samples, sine } from "./support/synth";

const loudestBand = (a: ReturnType<typeof run>, bands: number) => {
  let best = 0;
  for (let b = 1; b < bands; b++) if (final(a, SIGNAL.BAND + b) > final(a, SIGNAL.BAND + best)) best = b;
  return best;
};

const stereo = (left: Float32Array, right: Float32Array) => {
  const a = analyseBuffer({ channels: [left, right], sampleRate: RATE });
  return { balance: final(a, SIGNAL.STEREO_BALANCE), width: final(a, SIGNAL.STEREO_WIDTH), a };
};

describe("Fft", () => {
  it.each([2, 8, 64, 512])("matches a direct DFT at size %i", (n) => {
    const g = gaussian(n);
    const re = Float64Array.from({ length: n }, g);
    const im = Float64Array.from({ length: n }, g);
    const wantRe = new Float64Array(n);
    const wantIm = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < n; i++) {
        const angle = (-2 * Math.PI * ((i * k) % n)) / n;
        wantRe[k] += re[i] * Math.cos(angle) - im[i] * Math.sin(angle);
        wantIm[k] += re[i] * Math.sin(angle) + im[i] * Math.cos(angle);
      }
    }
    new Fft(n).forward(re, im);
    for (let k = 0; k < n; k++) {
      expect(Math.abs(re[k] - wantRe[k])).toBeLessThan(1e-9);
      expect(Math.abs(im[k] - wantIm[k])).toBeLessThan(1e-9);
    }
  });

  it("refuses sizes that are not a power of two, and wrong buffers", () => {
    expect(() => new Fft(12)).toThrow(/power of two/);
    expect(() => new Fft(8).forward(new Float64Array(4), new Float64Array(8))).toThrow(/length 8/);
  });
});

describe("a sine", () => {
  it.each([3, 8, 16, 32] as BandCount[])("lights the band that holds it, with %i bands", (bands) => {
    const edges = bandEdges(bands, 40, 16000);
    for (let b = 0; b < bands; b++) {
      const centre = Math.sqrt(edges[b] * edges[b + 1]);
      // Below 70 Hz, 32 bands are narrower than the window can separate. See README.
      if (bands === 32 && centre < 70) continue;
      expect([centre, loudestBand(run(sine(centre, 0.4), { bands, chroma: false }), bands)]).toEqual([centre, b]);
    }
  });

  it.each([100, 440, 1000, 5000, 12000])("at %i Hz gives its centroid, rolloff and zero crossings", (hz) => {
    const a = run(sine(hz, 0.5));
    expect(Math.abs(final(a, SIGNAL.SPECTRUM_CENTROID) - hz)).toBeLessThan(Math.max(12, hz * 0.02));
    expect(Math.abs(final(a, SIGNAL.SPECTRUM_ROLLOFF) - hz)).toBeLessThan(30);
    expect(Math.abs((final(a, SIGNAL.SPECTRUM_ZCR) * RATE) / 2 - hz)).toBeLessThan(25);
  });

  it("gives its RMS and peak", () => {
    const a = run(sine(440, 0.5, 0.5));
    expect(final(a, SIGNAL.LEVEL_RMS)).toBeCloseTo(0.5 / Math.SQRT2, 2);
    expect(final(a, SIGNAL.LEVEL_PEAK)).toBeCloseTo(0.5, 3);
  });

  it("gives its pitch class for every semitone from A2 to G#7", () => {
    for (let midi = 45; midi <= 104; midi++) {
      const a = run(sine(440 * Math.pow(2, (midi - 69) / 12), 0.4));
      const chroma = Array.from({ length: 12 }, (_, i) => final(a, SIGNAL.CHROMA + i));
      expect([midi, chroma.indexOf(Math.max(...chroma))]).toEqual([midi, midi % 12]);
      expect(chroma.filter((v) => v > 0.2)).toHaveLength(1);
    }
  });

  it("gives the three notes of a C major chord", () => {
    const a = run(mix(sine(261.63, 0.5, 0.2), sine(329.63, 0.5, 0.2), sine(392, 0.5, 0.2)));
    const chroma = Array.from({ length: 12 }, (_, i) => final(a, SIGNAL.CHROMA + i));
    expect(chroma.map((v) => (v > 0.5 ? 1 : 0))).toEqual([1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0]);
  });
});

describe("level", () => {
  it("auto-gain brings quiet and loud input towards the target, within its limit", () => {
    for (const amplitude of [0.02, 0.2, 0.9]) {
      expect(final(run(sine(440, 3, amplitude)), SIGNAL.LEVEL_NORMALIZED)).toBeCloseTo(0.25, 1);
    }
    expect(final(run(sine(440, 3, 0.02), { autoGainMax: 2 }), SIGNAL.LEVEL_GAIN)).toBe(2);
    expect(final(run(sine(440, 1, 0.02), { autoGain: false }), SIGNAL.LEVEL_GAIN)).toBe(1);
  });

  it("does not raise the noise floor during a pause", () => {
    const audio = mix(sine(440, 2, 0.3), noise(6, 0.0005));
    const a = run(audio);
    expect(final(a, SIGNAL.LEVEL_GAIN)).toBeLessThan(2);
    expect(final(a, SIGNAL.LEVEL_NORMALIZED)).toBeLessThan(0.01);
  });

  it("applies attack and release in the stated time", () => {
    const audio = samples(2);
    audio.set(sine(1000, 1, 0.5));
    const opts = { bands: 3 as const, attackMs: 100, releaseMs: 300, autoGain: false, bandScale: "linear" as const };
    const a = run(audio, opts);
    const mid = (t: number) => a.frames[Math.round((t * RATE) / 512) * SIGNAL_COUNT + SIGNAL.BAND + 1];
    const full = mid(0.95);
    expect(full).toBeCloseTo(0.5, 1);
    // One time constant after the step, plus the 43 ms the window needs to fill or empty.
    expect(mid(0.13) / full).toBeGreaterThan(0.5);
    expect(mid(0.13) / full).toBeLessThan(0.8);
    expect(mid(1.33) / full).toBeGreaterThan(0.3);
    expect(mid(1.33) / full).toBeLessThan(0.5);
  });
});

describe("stereo", () => {
  const tone = sine(440, 0.5);
  const quiet = samples(0.5);

  it("reports balance from -1 (left) to 1 (right)", () => {
    expect(stereo(tone, quiet).balance).toBeCloseTo(-1, 5);
    expect(stereo(quiet, tone).balance).toBeCloseTo(1, 5);
    expect(stereo(tone, tone).balance).toBeCloseTo(0, 5);
  });

  it("reports width from 0 (mono) through one half (unrelated) to 1 (opposite phase)", () => {
    expect(stereo(tone, tone).width).toBeCloseTo(0, 5);
    expect(stereo(tone, tone.map((v) => -v)).width).toBeCloseTo(1, 5);
    expect(stereo(noise(0.5, 0.2, 1), noise(0.5, 0.2, 2)).width).toBeCloseTo(0.5, 1);
  });

  it("still hears level, spectrum and pitch when the channels cancel in mono", () => {
    const { a } = stereo(tone, tone.map((v) => -v));
    expect(final(a, SIGNAL.LEVEL_RMS)).toBeCloseTo(0.5 / Math.SQRT2, 2);
    expect(final(a, SIGNAL.SPECTRUM_CENTROID)).toBeGreaterThan(420);
    expect(final(a, SIGNAL.CHROMA + 9)).toBe(1);
  });

  it("reads zero crossings from the right channel when the left is empty", () => {
    expect((final(stereo(quiet, tone).a, SIGNAL.SPECTRUM_ZCR) * RATE) / 2).toBeGreaterThan(415);
  });
});

describe("silence", () => {
  it("starts silent, ends silence on sound, and starts it again after the hold", () => {
    const audio = samples(5);
    audio.set(sine(440, 1), RATE);
    const events = run(audio, { silenceHoldMs: 500 }).events.filter((e) => e.type.startsWith("silence"));
    expect(events.map((e) => e.type)).toEqual(["silence-end", "silence-start"]);
    expect(events[0].time).toBeGreaterThan(1);
    expect(events[0].time).toBeLessThan(1.03);
    expect(events[1].time).toBeGreaterThan(2.5);
    expect(events[1].time).toBeLessThan(2.6);
  });

  it("gives no onsets, no beats and no tempo confidence", () => {
    const a = run(samples(8));
    expect(a.events).toEqual([]);
    for (let f = 0; f < a.frameCount; f++) {
      expect(a.frames[f * SIGNAL_COUNT + SIGNAL.TEMPO_CONFIDENCE]).toBe(0);
      expect(a.frames[f * SIGNAL_COUNT + SIGNAL.SILENCE]).toBe(1);
    }
  });
});

describe("band onsets", () => {
  it("name the band a hit is in", () => {
    const audio = samples(4);
    // A 5 ms attack: an instant one is a click, which really is in every band.
    const shape = (v: number, i: number) => v * Math.min(1, i / 240) * Math.exp(-i / 1500);
    const hit = sine(100, 0.4, 0.6).map(shape);
    const high = sine(8000, 0.4, 0.6).map(shape);
    for (const t of [1, 2, 3]) audio.set(hit, t * RATE);
    for (const t of [1.5, 2.5]) audio.set(high, t * RATE);
    const { events } = run(audio, { bands: 3 });
    const tenths = (list: typeof events) => list.map((e) => Math.round(e.time * 10) / 10);
    const times = (band: number) => tenths(events.filter((e) => e.type === "band-onset" && e.band === band));
    expect(times(0)).toEqual(expect.arrayContaining([1, 2, 3]));
    expect(times(2)).toEqual(expect.arrayContaining([1.5, 2.5]));
    expect(times(0)).not.toContain(1.5);
    const whole = events.filter((e) => e.type === "onset");
    expect(tenths(whole)).toEqual([1, 1.5, 2, 2.5, 3]);
    expect(whole.every((e) => !("band" in e))).toBe(true);
  });
});

describe("the output contract", () => {
  it("reuses one signals array and one event buffer for every frame", () => {
    const analyser = new SignalAnalyser(RATE);
    const { signals, rawEvents } = analyser;
    const { buffer } = signals;
    let frames = 0;
    analyser.process(noise(2, 0.2), null, (a) => {
      frames++;
      expect(a.signals).toBe(signals);
      expect(a.signals.buffer).toBe(buffer);
      expect(a.rawEvents).toBe(rawEvents);
    });
    expect(frames).toBe(Math.floor((2 * RATE) / 512));
  });

  it("gives the same frames whatever size the chunks are", () => {
    const audio = mix(noise(3, 0.05), sine(330, 3));
    const collect = (size: number) => {
      const analyser = new SignalAnalyser(RATE);
      const out: number[] = [];
      for (let i = 0; i < audio.length; i += size) {
        analyser.process(audio.subarray(i, i + size), null, (a) => out.push(...a.signals));
      }
      return out;
    };
    const whole = [...run(audio).frames];
    expect(collect(128)).toEqual(whole);
    expect(collect(1777)).toEqual(whole);
  });

  it("recovers from samples that are not numbers", () => {
    const audio = sine(440, 2);
    audio[1000] = NaN;
    audio[1001] = Infinity;
    audio[1002] = -Infinity;
    const a = run(audio);
    expect(a.frames.every(Number.isFinite)).toBe(true);
    expect(final(a, SIGNAL.LEVEL_RMS)).toBeCloseTo(0.5 / Math.SQRT2, 2);
  });

  it("keeps every normalised signal in its range on hostile input", () => {
    const g = gaussian(9);
    const audio = samples(6).map((_, i) => (i % 9000 < 4000 ? g() * 4 : 0));
    const a = run(audio, { bands: 32 });
    const unit = SIGNAL_NAMES.filter((n) => /^(band|onset|chroma|silence)|normalized|flux|zcr|width|phase|confidence|beat|brightness/.test(n));
    for (let f = 0; f < a.frameCount; f++) {
      for (const name of unit) {
        const v = a.frames[f * SIGNAL_COUNT + SIGNALS[name]];
        if (!(v >= 0 && v <= 1)) throw new Error(`${name} = ${v} in frame ${f}`);
      }
    }
  });

  it("has a stable signal map", () => {
    // Changing any of these numbers breaks every consumer that stored one.
    expect(SIGNAL_COUNT).toBe(102);
    expect(SIGNAL_NAMES).toHaveLength(101);
    expect(SIGNALS).toMatchObject({
      "level.rms": 0, "level.peak": 1, "level.gain": 2, "level.normalized": 3, silence: 4, onset: 5,
      "tempo.bpm": 6, "tempo.phase": 7, "tempo.confidence": 8, "tempo.beat": 9,
      "spectrum.centroid": 10, "spectrum.flux": 11, "spectrum.rolloff": 12, "spectrum.zcr": 13,
      "stereo.balance": 14, "stereo.width": 15, "chroma.c": 16, "chroma.b": 27, time: 28,
      "tempo.alternate": 29, "band.0": 32, "band.31": 63, "onset.0": 64, "onset.31": 95,
      "spectrum.brightness": 30, "band.low": 96, "band.mid": 97, "band.high": 98,
      "onset.low": 99, "onset.mid": 100, "onset.high": 101,
    });
    expect(signalIndex("tempo.phase")).toBe(7);
    expect(() => signalIndex("toString")).toThrow(/unknown signal/);
  });

  it("works at other sample rates", () => {
    for (const rate of [8000, 22050, 44100, 96000]) {
      const a = analyseBuffer({ channels: [sine(1000, 1, 0.5, rate)], sampleRate: rate });
      expect(Math.abs(final(a, SIGNAL.SPECTRUM_CENTROID) - 1000)).toBeLessThan(25);
      expect(final(a, SIGNAL.CHROMA + 11)).toBe(1);
    }
  });
});
