import { describe, expect, it } from "vitest";
import { ANALYSER_OPTION_RULES, resolveAnalyserOptions, SignalAnalyser, type AnalyserOptions } from "../src/analysis";

const rules = Object.entries(ANALYSER_OPTION_RULES);

describe("analyser options", () => {
  it("fills in every default", () => {
    const resolved = resolveAnalyserOptions() as unknown as Record<string, unknown>;
    for (const [name, rule] of rules) expect(resolved[name]).toBe(rule.default);
  });

  for (const [name, rule] of rules) {
    it(`checks ${name}`, () => {
      const bad: unknown[] =
        rule.kind === "number"
          ? [NaN, Infinity, -Infinity, rule.min - 1, rule.max + 1, "5", null]
          : rule.kind === "boolean"
            ? ["yes", 1, null]
            : ["nope", 5, NaN, null];
      if (rule.kind === "number" && rule.integer) bad.push(rule.min + 0.5);
      if (rule.kind === "number" && rule.powerOfTwo) bad.push(rule.min + 1);
      if (rule.kind === "range") bad.splice(bad.indexOf(null), 1);
      for (const value of bad) {
        expect(() => new SignalAnalyser(48000, { [name]: value } as AnalyserOptions), String(value)).toThrow(name);
      }
    });
  }

  it("takes a preferred tempo range as two numbers, low then high", () => {
    expect(resolveAnalyserOptions({ preferredRange: [90, 180] }).preferredRange).toEqual([90, 180]);
    expect(resolveAnalyserOptions({}).preferredRange).toBeNull();
    for (const bad of [[180, 90], [90, 90], [90], [90, NaN], [90, Infinity], [1, 90], [90, 180, 200], "90-180", {}, 90]) {
      expect(() => resolveAnalyserOptions({ preferredRange: bad as [number, number] }), String(bad)).toThrow(/preferredRange/);
    }
  });

  it("refuses unknown names and options that contradict each other", () => {
    expect(() => resolveAnalyserOptions({ band: 8 } as AnalyserOptions)).toThrow(/unknown option "band"/);
    expect(() => resolveAnalyserOptions({ fftSize: 1024, hopSize: 2048 })).toThrow(/hopSize/);
    expect(() => resolveAnalyserOptions({ minBpm: 150, maxBpm: 150 })).toThrow(/minBpm/);
    expect(() => resolveAnalyserOptions({ minFrequency: 1500, maxFrequency: 1200 })).toThrow(/minFrequency/);
    expect(() => resolveAnalyserOptions({ chromaMinFrequency: 900, chromaMaxFrequency: 800 })).toThrow(/chroma/);
    expect(() => resolveAnalyserOptions({ lowCrossover: 3000, highCrossover: 3000 })).toThrow(/lowCrossover/);
    expect(() => resolveAnalyserOptions({ minFrequency: 300 })).toThrow(/lowCrossover/);
    expect(() => resolveAnalyserOptions({ maxFrequency: 4000 })).toThrow(/highCrossover/);
    expect(() => resolveAnalyserOptions(null as unknown as AnalyserOptions)).toThrow(/object/);
  });

  it.each([NaN, Infinity, 0, -1, 1e9])("refuses a sample rate of %s", (rate) => {
    expect(() => new SignalAnalyser(rate)).toThrow(/sampleRate/);
  });
});
