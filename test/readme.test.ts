import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ANALYSER_OPTION_RULES, INPUT_OPTION_RULES, SIGNAL_NAMES, SIGNALS, type OptionRule } from "../src/index";
import { MODULATOR_OPTION_RULES } from "../src/modulate";

const readme = readFileSync("README.md", "utf8");

/** The documented defaults and ranges are the ones in the code. */
describe("README", () => {
  const range = (rule: OptionRule) =>
    rule.kind === "number" ? `${rule.min} to ${rule.max}` : rule.kind === "enum" ? rule.values.join(", ") : rule.kind === "range" ? `null, or two numbers from ${rule.min} to ${rule.max}` : "true, false";

  for (const [name, rule] of Object.entries({ ...ANALYSER_OPTION_RULES, ...INPUT_OPTION_RULES, ...MODULATOR_OPTION_RULES })) {
    it(`documents ${name}`, () => {
      expect(readme).toContain(`| \`${name}\` | \`${rule.default}\` | ${range(rule)} |`);
    });
  }

  it("documents every signal at its index", () => {
    for (const name of SIGNAL_NAMES) {
      if (/^(band|onset)[.][0-9]|^chroma[.]/.test(name)) continue;
      expect(readme).toContain(`| ${SIGNALS[name]} | \`${name}\` |`);
    }
    for (const row of ["| 16 to 27 | `chroma.c` to `chroma.b` |", "| 32 to 63 | `band.0` to `band.31` |", "| 64 to 95 | `onset.0` to `onset.31` |"]) {
      expect(readme).toContain(row);
    }
  });
});
