# Contributing to @particle-academy/fancy-audio

Notes for anyone, human or agent, working ON this package's code. How to USE the
package is in [AGENTS.md](./AGENTS.md); what it is, is in [README.md](./README.md).
`CLAUDE.md` is a symlink to this file, so Claude Code reads these notes when it
works in this repo.

## Build and test

```bash
npm run build       # tsup, two configs
npm run typecheck   # tsc --noEmit
npm run lint        # tsc --noEmit && eslint .
npm test            # vitest run
npm run accuracy    # the accuracy suite alone, printing its tables
```

- `src/analysis/`: pure functions over samples. `src/live/`: sources, states, the
  worklet. `src/react/`: the hook and the indicator.
- `scripts/browser-check.mjs` runs the BUILT package in headless Chromium under a strict
  policy. It is not part of `npm test`, because Playwright is not a dependency here. Run it by hand
  after a change to `src/live/`; its header says how.

## Invariants

- **Nothing touches `window`, `navigator` or `AudioContext` at import, or in the
  `AudioInput` constructor.** `test/node.test.ts` runs in Node.
- **`src/analysis/` knows nothing of Web Audio.** The worklet, the main-thread fallback
  and offline analysis run the same `SignalAnalyser`; `test/worklet.test.ts` compares them frame by frame.
- **The signal map is a public contract.** An index never moves, and does not depend
  on `bands`. New signals take reserved slots (29 to 31), or the array grows at the end.
- **Per-frame code allocates nothing in the analyser.** Buffers are made in constructors. The
  worklet hands its frame buffers over and gets them back.
- **A capture track is stopped on every path out.** Each `await` in `AudioInput.run` and
  `sources.ts` can be overtaken by `stop()`; after each one, check `signal.aborted` and
  release what just arrived. `release` stops tracks before anything that can throw.
- **A failure is a state, never a rejection and never silence.** A new failure needs a
  status, a stable `code` and a message.
- **Status names, signal names and `AudioInputState` are JSON-friendly on purpose:** a later
  modulation layer and an MCP bridge will read them as they are. A bridge may read
  state and signals and stop capture. It must not be able to start capture without the
  person, because only the person can answer the prompt.
- **Never load the worklet from a blob or a string.** It must work with `script-src 'self'`.

## Traps in the build

- **`dist/worklet.js` must have no imports.** Bundlers copy that one file as an asset. It has
  its own tsup config with `splitting: false` for that reason.
- **`clean` is a script, not a tsup option.** The two configs run in parallel, and one
  would delete the other's output.
- `new URL("./worklet.js", import.meta.url)` in `src/live/input.ts` must stay written exactly
  like that: bundlers look for the expression. The file must stay beside the chunks in `dist/`.

## Accuracy

`test/accuracy.test.ts` measures, checks limits, and fails when README's tables no longer
match. After a deliberate change, run `npm run accuracy` and copy the printed tables into README, the bad
rows included. Do not tune to the corpus alone: it is synthetic, and it is small.

`ATTACK_POSITION` in `analyser.ts` was set from measured timing error. Change it only with the
onset and phase columns in view.

## Changelog

Update `CHANGELOG.md` (`## [Unreleased]`) in the same commit as the change.
