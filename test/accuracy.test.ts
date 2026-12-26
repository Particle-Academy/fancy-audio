import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SIGNAL, SignalAnalyser } from "../src/analysis";
import {
  at,
  CLICK_TEMPOS,
  DRUM_TEMPOS,
  measureClicks,
  measureDrums,
  measureOnsets,
  measureTempoChange,
  ONSET_SNRS,
  PATTERNS,
  quantile,
  run,
} from "./support/measure";
import { noise, RATE, samples, sine } from "./support/synth";

/**
 * Measures accuracy on synthesised audio, prints the tables and checks them
 * against README.md, so the published numbers cannot drift from the code.
 * After a deliberate change, copy the printed tables into README.
 */
const TEMPO_TOLERANCE = 0.005;
const PHASE_TOLERANCE_MS = 10;
const CHANGE_LIMIT_SECONDS = 7;

const percent = (x: number) => `${Math.round(x * 100)}%`;
const snr = (db: number | null) => (db === null ? "none" : `${db} dB`);

function publish(rows: (string | number)[][]): void {
  const [head, ...body] = rows;
  const lines = [head, head.map(() => "---"), ...body].map((r) => `| ${r.join(" | ")} |`);
  console.log(`\n${lines.join("\n")}`);
  const readme = readFileSync("README.md", "utf8").replace(/\r\n/g, "\n");
  expect(readme, "README 'Measured accuracy' is out of date: copy in the printed table").toContain(lines.join("\n"));
}

describe("measured accuracy", () => {
  it("click tracks: tempo and phase", () => {
    const rows = CLICK_TEMPOS.map(measureClicks);
    for (const r of rows) {
      expect(Math.abs(r.measured / r.bpm - 1), `${r.bpm} BPM`).toBeLessThan(TEMPO_TOLERANCE);
      expect(r.phaseWorstMs, `${r.bpm} BPM phase`).toBeLessThan(PHASE_TOLERANCE_MS);
      expect(r.confidence).toBeGreaterThan(0.9);
    }
    publish([
      ["Click track", "Measured", "Confidence", "Phase error, median", "Phase error, worst", "Settled after"],
      ...rows.map((r) => [
        `${r.bpm} BPM`,
        r.measured.toFixed(2),
        r.confidence.toFixed(2),
        `${r.phaseMedianMs.toFixed(1)} ms`,
        `${r.phaseWorstMs.toFixed(1)} ms`,
        `${r.lockSeconds.toFixed(1)} s`,
      ]),
    ]);
  });

  it("a tempo change is followed", () => {
    const rows = [[120, 90], [90, 140], [128, 174], [174, 60]].map(([a, b]) => measureTempoChange(a, b));
    for (const r of rows) expect(r.seconds, `${r.from} to ${r.to}`).toBeLessThan(CHANGE_LIMIT_SECONDS);
    publish([
      ["Tempo change", "Within 2% of the new tempo after"],
      ...rows.map((r) => [`${r.from} to ${r.to} BPM`, `${r.seconds.toFixed(1)} s`]),
    ]);
  });

  it("drum loops: half-time and double-time errors are counted", { timeout: 300_000 }, () => {
    const rows = ([null, 10, 0] as (number | null)[]).flatMap((db) => PATTERNS.map((p) => measureDrums(p, db)));
    for (const r of rows) {
      const { right, half, double, other } = r.counts;
      expect(right + half + double + other).toBe(DRUM_TEMPOS.length);
      // Right or an octave off is the honest claim for a drum loop. Anything else is a defect.
      expect(other, r.missed.join("; ")).toBe(0);
      expect(r.phaseMedianMs).toBeLessThan(15);
      expect(right, `${r.pattern} ${snr(r.snrDb)}: ${r.missed.join("; ")}`).toBeGreaterThanOrEqual(6);
    }
    publish([
      ["Drum loop", "Noise (SNR)", "Right", "Half", "Double", "Other", "Mean confidence", "Phase error where right, median", "Which were wrong"],
      ...rows.map((r) => [
        r.pattern,
        snr(r.snrDb),
        `${r.counts.right} of ${DRUM_TEMPOS.length}`,
        r.counts.half,
        r.counts.double,
        r.counts.other,
        r.confidence.toFixed(2),
        `${r.phaseMedianMs.toFixed(1)} ms`,
        r.missed.join(", ") || "none",
      ]),
    ]);
  });

  it("onsets: precision and recall", { timeout: 300_000 }, () => {
    const rows = ONSET_SNRS.map(measureOnsets);
    expect(rows[0].precision).toBeGreaterThan(0.97);
    expect(rows[0].recall).toBeGreaterThan(0.97);
    expect(rows[2].precision).toBeGreaterThan(0.9);
    expect(rows[2].recall).toBeGreaterThan(0.85);
    publish([
      ["Noise (SNR)", "Precision", "Recall", "Median timing error"],
      ...rows.map((r) => [snr(r.snrDb), percent(r.precision), percent(r.recall), `${r.offsetMs.toFixed(1)} ms`]),
    ]);
  });

  it("audio without a pulse gives low tempo confidence and no beats", { timeout: 300_000 }, () => {
    const cases: [string, Float32Array][] = [
      ...[1, 2, 3, 4, 5, 6].map((s): [string, Float32Array] => [`noise ${s}`, noise(30, 0.1, s)]),
      ["silence", samples(30)],
      ["steady tone", sine(440, 30)],
    ];
    for (const [name, audio] of cases) {
      const a = run(audio, { chroma: false });
      let highest = 0;
      for (let f = 0; f < a.frameCount; f++) highest = Math.max(highest, at(a, f, SIGNAL.TEMPO_CONFIDENCE));
      console.log(`${name}: highest confidence in 30 s = ${highest.toFixed(2)}`);
      expect(highest, name).toBeLessThan(0.2);
      expect(a.events.filter((e) => e.type === "beat"), name).toEqual([]);
    }
  });

  it("time per frame", () => {
    const analyser = new SignalAnalyser(RATE, { bands: 32 });
    const audio = noise(20, 0.1);
    const times: number[] = [];
    for (let i = 0; i + 512 <= audio.length; i += 512) {
      const block = audio.subarray(i, i + 512);
      const start = performance.now();
      analyser.process(block, block);
      times.push(performance.now() - start);
    }
    const settled = times.slice(200);
    const [median, p99] = [quantile(settled, 0.5), quantile(settled, 0.99)];
    console.log(`time per frame: median ${median.toFixed(3)} ms, 99th percentile ${p99.toFixed(3)} ms, of 10.7 ms available`);
    // A wide limit: this guards against a change of kind, not against a slow machine.
    expect(median).toBeLessThan(3);
  });

  it("confidence falls to 0 when the rhythm stops", () => {
    const audio = samples(20);
    const pulse = run(audio.map((_, i) => (i < 480000 && i % 24000 < 200 ? 0.5 : 0)));
    expect(at(pulse, 900, SIGNAL.TEMPO_CONFIDENCE)).toBeGreaterThan(0.8);
    expect(at(pulse, pulse.frameCount - 1, SIGNAL.TEMPO_CONFIDENCE)).toBe(0);
    const beats = pulse.events.filter((e) => e.type === "beat").map((e) => e.time);
    expect(beats[beats.length - 1]).toBeLessThan(13);
  });
});
