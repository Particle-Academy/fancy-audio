import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SIGNAL, SignalAnalyser } from "../src/analysis";
import {
  at,
  final,
  CLICK_TEMPOS,
  DRUM_TEMPOS,
  measureClicks,
  measureDrums,
  measureGroupOnsets,
  measureLoopGroups,
  measureOnsets,
  measureTempoChange,
  ONSET_SNRS,
  PATTERNS,
  quantile,
  run,
} from "./support/measure";
import { beatTimes, clicks, drums, noise, RATE, samples, sine } from "./support/synth";

/**
 * Measures accuracy on synthesised audio, prints the tables and checks them
 * against README.md, so the published numbers cannot drift from the code.
 * After a deliberate change, copy the printed tables into README.
 */
const TEMPO_TOLERANCE = 0.005;
const PHASE_TOLERANCE_MS = 10;
const CHANGE_LIMIT_SECONDS = 7;

const percent = (x: number) => `${Math.round(x * 100)}%`;
const mean = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
const average = (list: number[]) => (list.length ? mean(list).toFixed(2) : "none");
const snr = (db: number | null) => (db === null ? "none" : `${db} dB`);

const NUMBER = /[0-9]+(?:[.][0-9]+)?/g;

/**
 * Prints the table and compares it with the one in README that has the same head.
 * Node versions round differently, so each number may differ by its column's
 * tolerance. The words must be the same. A column with tolerance `null` is not compared.
 */
function publish(rows: (string | number)[][], tolerances: Record<string, number | null>): void {
  const lines = rows.map((r) => `| ${r.join(" | ")} |`);
  lines.splice(1, 0, `| ${rows[0].map(() => "---").join(" | ")} |`);
  console.log(`\n${lines.join("\n")}`);
  const readme = readFileSync("README.md", "utf8").split(/\r?\n/);
  const start = readme.indexOf(lines[0]);
  expect.soft(start, `README has no table with the head ${lines[0]}`).toBeGreaterThan(-1);
  expect.soft(readme[start + lines.length] ?? "", "README has more rows than were measured").toBe("");
  const wrong: string[] = [];
  rows.slice(1).forEach((row, i) => {
    const cells = (readme[start + 2 + i] ?? "").split("|").slice(1, -1).map((c) => c.trim());
    rows[0].forEach((head, c) => {
      const tolerance = tolerances[head];
      if (tolerance === null) return;
      const [now, then] = [String(row[c]), cells[c] ?? ""];
      const [a, b] = [now, then].map((t) => (t.match(NUMBER) ?? []).map(Number));
      const same =
        now.replace(NUMBER, "#") === then.replace(NUMBER, "#") &&
        a.every((x, k) => Math.abs(x - b[k]) <= (tolerance ?? 0) + 1e-9);
      if (!same) wrong.push(`${row[0]}, ${head}: measured ${now}, README says ${then}`);
    });
  });
  expect.soft(wrong, "README 'Measured accuracy' is out of date: copy in the printed table").toEqual([]);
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
    ], { Measured: 0.05, Confidence: 0.02, "Phase error, median": 0.5, "Phase error, worst": 1, "Settled after": 0.3 });
  });

  it("a tempo change is followed", () => {
    const rows = [[120, 90], [90, 140], [128, 174], [174, 60]].map(([a, b]) => measureTempoChange(a, b));
    for (const r of rows) expect(r.seconds, `${r.from} to ${r.to}`).toBeLessThan(CHANGE_LIMIT_SECONDS);
    publish([
      ["Tempo change", "Within 2% of the new tempo after"],
      ...rows.map((r) => [`${r.from} to ${r.to} BPM`, `${r.seconds.toFixed(1)} s`]),
    ], { "Within 2% of the new tempo after": 0.3 });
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
      ["Drum loop", "Noise (SNR)", "Right", "Half", "Double", "Other", "Confidence where right, mean", "Confidence where wrong, mean", "Phase error where right, median", "Which were wrong"],
      ...rows.map((r) => [
        r.pattern,
        snr(r.snrDb),
        `${r.counts.right} of ${DRUM_TEMPOS.length}`,
        r.counts.half,
        r.counts.double,
        r.counts.other,
        average(r.sure.right),
        average(r.sure.wrong),
        `${r.phaseMedianMs.toFixed(1)} ms`,
        r.missed.join(", ") || "none",
      ]),
    ], {
      Right: 1, Half: 1, Double: 1,
      "Confidence where right, mean": 0.05, "Confidence where wrong, mean": 0.1,
      "Phase error where right, median": 0.5, "Which were wrong": null,
    });
    const right = rows.flatMap((r) => r.sure.right);
    const wrong = rows.flatMap((r) => r.sure.wrong);
    publish([
      ["All drum loops", "Loops", "Mean confidence", "Median", "Lowest", "Highest"],
      ...([["Tempo right", right], ["Half or double", wrong]] as const).map(([name, all]) => [
        name, all.length, average(all), ...[0.5, 0, 1].map((q) => quantile(all, q).toFixed(2)),
      ]),
    ], { Loops: 2, "Mean confidence": 0.03, Median: 0.05, Lowest: 0.05, Highest: 0.05 });
    // Confidence must tell the two apart, or an app cannot use it.
    expect(mean(right) - mean(wrong)).toBeGreaterThan(0.25);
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
    ], { Precision: 2, Recall: 2, "Median timing error": 0.5 });
  });

  it("grouped onsets: which hits land in which range", { timeout: 300_000 }, () => {
    const cases = [
      ["Kick", [["kick", 0.6]]],
      ["Snare", [["snare", 0.45]]],
      ["Hi-hat", [["hat", 0.15]]],
      ["Kick and hi-hat at once", [["kick", 0.6], ["hat", 0.1]]],
    ] as const;
    const rows = ([null, 20] as (number | null)[]).flatMap((db) => cases.map(([name, drums]) => ({ name, db, ...measureGroupOnsets(drums, db) })));
    const clean = rows.slice(0, 4);
    for (const { name, groups } of clean) expect(groups.map((g) => g.extra), name).toEqual([0, 0, 0]);
    const own = [[0], [0, 1, 2], [2], [0, 2]];
    clean.forEach(({ name, count, groups }, i) => {
      for (const g of own[i]) expect(groups[g].hit, name).toBe(count);
    });
    expect(clean[0].groups[2].hit, "a kick is not high").toBe(0);
    expect(clean[2].groups[0].hit, "a hi-hat is not low").toBeLessThan(clean[2].count * 0.03);
    publish([
      ["Hits", "Noise (SNR)", "Count", "`onset.low`", "`onset.mid`", "`onset.high`"],
      ...rows.map((r) => [r.name, snr(r.db), r.count, ...r.groups.map((g) => `${g.hit}, and ${g.extra} false`)]),
    ], { "`onset.low`": 3, "`onset.mid`": 3, "`onset.high`": 3 });

    const loops = PATTERNS.map((p) => measureLoopGroups(p, 120));
    for (const r of loops) {
      expect(r.low.recall, r.pattern).toBe(1);
      expect(Math.min(r.low.precision, r.high.precision), r.pattern).toBeGreaterThan(0.9);
    }
    publish([
      ["Drum loop, 120 BPM", "`onset.low` precision", "`onset.low` recall", "`onset.high` precision", "`onset.high` recall"],
      ...loops.map((r) => [r.pattern, ...[r.low, r.high].flatMap((s) => [percent(s.precision), percent(s.recall)])]),
    ], { "`onset.low` precision": 4, "`onset.low` recall": 4, "`onset.high` precision": 4, "`onset.high` recall": 4 });
  });

  it("names the half or double as the alternate, and a preferred range settles it", { timeout: 60_000 }, () => {
    const slow = drums("four-on-the-floor", 80, 16);
    const guess = run(slow);
    expect(final(guess, SIGNAL.TEMPO_BPM) / 160).toBeCloseTo(1, 1);
    expect(final(guess, SIGNAL.TEMPO_ALTERNATE) / 80).toBeCloseTo(1, 1);
    expect(final(guess, SIGNAL.TEMPO_CONFIDENCE)).toBeLessThan(0.6);
    const told = run(slow, { preferredRange: [60, 100] });
    expect(final(told, SIGNAL.TEMPO_BPM) / 80).toBeCloseTo(1, 1);
    expect(final(told, SIGNAL.TEMPO_CONFIDENCE)).toBeGreaterThan(final(guess, SIGNAL.TEMPO_CONFIDENCE) + 0.2);
    // Beats keep coming while the octave is in doubt: the pulse itself is steady.
    expect(guess.events.filter((e) => e.type === "beat").length).toBeGreaterThan(20);
    // A plain click fits one tempo only.
    const click = run(clicks(beatTimes(120, 16), 16));
    expect(final(click, SIGNAL.TEMPO_ALTERNATE)).toBe(0);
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
