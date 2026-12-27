# @particle-academy/fancy-audio

[![Fancified](art/fancified.svg)](https://particle.academy)

Live audio input and analysis for the browser, part of the
[Fancy Dev Kit](https://github.com/Particle-Academy). Open a microphone, a file,
a media element, a shared tab or a stream through one interface, and read level,
spectrum, onsets, tempo, pitch classes and stereo as named signals. A small JSON
graph can turn those into named outputs, for lights, motion or colour.

- **No runtime dependencies.** React is an optional peer, for `/react` only.
- **Off the main thread** in an AudioWorklet loaded from its own file, so it
  works under a strict content security policy. It falls back to the main
  thread, and tells you when it did.
- **Every outcome is a state** your app can show: refused, blocked by policy,
  waiting for a tap, no device, and so on.
- **Modulation from plain JSON** that is checked before it runs, so an agent may write it.
- **The same analyser runs offline** on a buffer, in Node too.

<!-- fancy-agents-note:start -->
> **For agents.** This package is listed on the Fancy MCP catalog server at
> `https://ui.particle.academy/mcp` (streamable HTTP, no API key; MCP id `fancy-ui`),
> with install commands and docs, alongside the rest of the kit. How an agent
> installs and uses this package is in [AGENTS.md](https://github.com/Particle-Academy/fancy-audio/blob/main/AGENTS.md).
<!-- fancy-agents-note:end -->

## Privacy

**This package never records, stores or sends audio.** Samples are analysed in
memory and dropped.

The measured values are a different matter. Level, silence or onsets can still
show that somebody is present or speaking, and when. An app that shares signals
with other people, a server or an agent must ask the person first.

**They can leave the browser through the MCP bridge.** If your app registers
`registerAudioBridge` from `@particle-academy/agent-integrations`, an agent can read
these values, and so can whatever the agent reports to. For a microphone or a shared
tab, the bridge gives no values until the person turned on sharing for that capture:

```ts
shareButton.onclick = () => input.setLiveSharing(true); // state.sharing: "off" becomes "on"
```

- It is off for every new capture, and ends when the capture stops or its source changes.
- Call it only from the click of the person being captured, never for an agent. It is
  refused where the browser reports that there was no recent click.
- `CaptureIndicator` shows it while it is on, with its own button to turn it off.
- Files, stream addresses and ordinary media elements are readable without it. An element
  that plays a live stream (`srcObject`) counts as live.

This setting is an answer for whoever sends values out. It cannot stop your own code
from sending them.

## Install

```bash
npm install @particle-academy/fancy-audio
```

## Use it

```ts
import { AudioInput } from "@particle-academy/fancy-audio";

const input = new AudioInput({ analysis: { bands: 8 } });

input.on("state", (state) => console.log(state.status, state.error?.message));
input.on("beat", (beat) => console.log("beat at", beat.time, "s,", beat.bpm, "BPM"));

button.onclick = () => input.start({ kind: "microphone" });
stopButton.onclick = () => input.stop();

function draw() {
  meter.value = input.read("level.normalized");
  requestAnimationFrame(draw);
}
draw();
```

### Sources

```ts
input.start({ kind: "microphone" }); // also: deviceId, constraints
input.start({ kind: "file", file }); // a File, Blob or ArrayBuffer; also: loop, monitor
input.start({ kind: "element", element }); // an <audio> or <video> on the page
input.start({ kind: "tab" }); // the person picks a tab; desktop browsers only
input.start({ kind: "stream", url }); // http(s), and the server must allow CORS; also: monitor
```

Files and streams are played aloud unless `monitor` is `false`. A microphone or a
shared tab never is, because that would feed back.

### States

| `state.status` | Means | What to offer |
| --- | --- | --- |
| `idle` | Never started | A start button |
| `requesting` | Waiting for the person or the device | A stop button |
| `needs-gesture` | The browser wants a tap before audio may run | A button that calls `resume()` |
| `running` | Signals are live | A stop button |
| `denied` | The person or the browser refused | How to allow it in the browser |
| `blocked-by-policy` | The page's Permissions-Policy refuses without asking | Nothing the person can do: the site must change its header |
| `unsupported` | The browser cannot do this, or the page is not on https | Another source |
| `no-device` | No microphone, or a tab shared without its audio | Try again |
| `cors-blocked` | The audio's server does not allow this site to read it | Another source |
| `error` | Anything else; see `state.error` | Try again |
| `stopped` | Stopped; `state.stopReason` says why | A start button |

`state` also carries `capturing` (a microphone or tab track is live, so the
browser shows its indicator), `sharing` (`not-live`, `off` or `on`), `permission`, `source`, `mode` (`worklet` or
`main-thread`) and `modeReason`. It is plain JSON and a new object per change.

`stop()` releases the capture tracks at once, so the browser's recording
indicator goes off. That includes stopping while the permission prompt is still
open: a stream that arrives later is stopped as soon as it arrives.

### React

```tsx
import { CaptureIndicator, useAudioAnalyser } from "@particle-academy/fancy-audio/react";
import "@particle-academy/fancy-audio/styles.css";

function Listener() {
  const audio = useAudioAnalyser({
    source: { kind: "microphone" },
    onBeat: () => flash(),
  });
  return (
    <>
      <button onClick={audio.start}>Listen</button>
      <CaptureIndicator
        state={audio.state}
        onStop={audio.stop}
        onResume={audio.resume}
        onSharingChange={audio.setLiveSharing}
      />
    </>
  );
}
```

Pass `active` and `onActiveChange` to control it from your own state. Frames never
cause a render: read `audio.signals` in an animation frame, or use `onFrame`.
Add `offerSharing` to the indicator for a button that turns sharing on.
`CaptureIndicator` takes every text through `labels`, in English by default, and
its colours from the kit's `--fancy-*` tokens with fallbacks.

### Modulation

```ts
import { Modulator } from "@particle-academy/fancy-audio/modulate";

const modulator = new Modulator(
  {
    version: 1,
    nodes: [
      { id: "bass", type: "signal", signal: "band.0" },
      { id: "soft", type: "smoothing", input: "bass", rise: 0.02, fall: 0.3 },
      { id: "hit", type: "envelope", trigger: "tempo.beat", decay: 0.25 },
      { id: "both", type: "combine", op: "max", inputs: ["soft", "hit"] },
    ],
    outputs: [
      { name: "size", from: "soft", min: 0, max: 1 },
      { name: "glow", from: "both", flashing: true },
    ],
  },
  { flashingOutputs: ["glow"] },
);

input.on("frame", (signals) => {
  modulator.evaluate(signals, input.read("time"));
  lamp.style.opacity = String(modulator.read("glow"));
});
```

| Node | Fields | Gives |
| --- | --- | --- |
| `signal` | `signal` | A signal by name |
| `constant` | `value` | A number |
| `lfo` | `shape` (`sine`, `triangle`, `square`, `saw`), `hz`, `phase` | 0 to 1, from the time alone |
| `envelope` | `trigger` (`tempo.beat`, `onset`, `onset.low`, `onset.mid`, `onset.high`, `onset.N`), `attack`, `decay` | Rises to 1 on a hit, then falls |
| `amount` | `input`, `amount`, `offset` | `input * amount + offset` |
| `curve` | `input`, `shape` (`power`, `smooth`, `invert`), `exponent` for `power` | 0 to 1, bent |
| `range` | `input`, `inMin`, `inMax`, `outMin`, `outMax` | One range moved to another, clamped |
| `smoothing` | `input`, `rise`, `fall` | The input, slowed down |
| `combine` | `op` (`add`, `multiply`, `min`, `max`, `mix`), `inputs`, `mix` for `mix` | One value from several |
| `gate` | `input`, `control`, `threshold`, `hold`, `release` | The input multiplied by a gate level from 0 to 1 |

Times are in seconds. An output has a `name`, `from`, `min` and `max` (0 and 1 by
default) and `flashing`.

A gate's `input` and `control` are node IDs. It is fully open while
`control >= threshold`; otherwise it starts closed until control has opened it.
`hold` and `release` default to 0 seconds. The first frame that observes control
below threshold starts the hold: the gate stays fully open for that duration,
then its level falls **linearly** to 0 over the release. A zero release closes
at the end of hold; with both defaults it closes immediately. The output uses
the current input on every frame, including during hold and release.

Control rising to or above threshold during either phase reopens the gate fully
at once and restarts the next hold/release cycle. Timers use the same frame-time
deltas as smoothing; a repeated or backwards frame advances them by zero. Replacing
a graph preserves gate state when its ID and type remain, also when its parameters
change, as with smoothing. A new ID/type starts closed; `reset()` clears gate state.
Invalid replacements leave it running unchanged.

Thresholds may be negative: for example, an `amount` node with an offset can
produce negative controls (the LFO itself gives 0 to 1). The finite threshold
range is -1,000,000 to 1,000,000, matching other graph values. Hold and release
must be finite and non-negative, each no larger than `maxGateSeconds` (60 by
default, configurable on the modulator or parser). Both references participate
in validation, cycle checks, evaluation order and pulsing detection. A pulsing
control still requires the output's flashing declaration; the output flash
limit runs after the gate, unchanged.

```ts
{ id: "audible", type: "gate", input: "soft", control: "bass", threshold: 0.1, hold: 0.15, release: 0.3 }
```

- **A graph may come from anywhere.** Unknown node types and fields, cycles, unsafe names
  and values beyond the limits are refused, and nothing in it runs as code.
  `new Modulator(bad)` throws; `modulator.replace(bad)` returns
  `{ ok: false, errors: [{ path: "nodes[2].input", message }] }` and the running graph goes on.
- **Time is passed in.** The same graph, signals and times always give the same outputs.
- **Flashing is limited.** An output with `flashing: true` may turn from brighter to darker
  or back 3 times in any second; an earlier turn waits and the value holds still.
  [WCAG 2.3.1](https://www.w3.org/WAI/WCAG22/Understanding/three-flashes-or-below-threshold.html)
  allows three flashes a second, and a flash is a pair of turns, so this default is half of
  what it allows. Raise `maxFlashChangesPerSecond` to 6 for the full allowance: above about
  90 BPM, a pulse on every beat needs more than 3.
- An output that pulses (from an LFO, an envelope, a beat or an onset) must say `flashing`
  true or false. **A graph can say false when it is not true**, so name the outputs you use
  for brightness or colour in `flashingOutputs`. Those are always limited, also while
  graphs are being swapped.

### Offline

```ts
import { analyseBuffer, SIGNAL, SIGNAL_COUNT } from "@particle-academy/fancy-audio/analysis";

const { frames, frameCount, events } = analyseBuffer({ channels: [left, right], sampleRate: 48000 });
const bpm = frames[(frameCount - 1) * SIGNAL_COUNT + SIGNAL.TEMPO_BPM];
```

`/analysis` has no browser code in it. `SignalAnalyser` is the class underneath,
for feeding samples as they come.

### The worklet file

Bundlers that understand `new URL("./worklet.js", import.meta.url)` need nothing:
checked with Vite 8, both the dev server and a production build. If `state.modeReason` is
`load-failed` or `no-worklet-url`, say where the file is:

```ts
import workletUrl from "@particle-academy/fancy-audio/worklet?url"; // Vite

new AudioInput({ workletUrl });
```

The policy needs `script-src 'self'` (or wherever you serve the file from), and
no `unsafe-eval` or `blob:`. Streams also need `media-src`, and `connect-src` for telling a
CORS refusal from a dead server.

## Signals

`input.signals` is one `Float32Array` of 102 values, the same array for the life of the
input. Indices are stable and do not depend on options. `SIGNALS` maps every
name to its index.

| Index | Name | Range | Meaning |
| --- | --- | --- | --- |
| 0 | `level.rms` | 0 to 1 | Loudness over the window |
| 1 | `level.peak` | 0 to 1 | Largest sample; can pass 1 when the input clips |
| 2 | `level.gain` | above 0 | Gain chosen by auto-gain |
| 3 | `level.normalized` | 0 to 1 | `level.rms` times the gain |
| 4 | `silence` | 0 or 1 | 1 while silent, and while nothing runs |
| 5 | `onset` | 0 to 1 | Jumps to 1 on an attack anywhere, then fades |
| 6 | `tempo.bpm` | BPM | 0 until there is an estimate. Read it together with the confidence |
| 7 | `tempo.phase` | 0 to 1 | 0 on the beat, rising until the next |
| 8 | `tempo.confidence` | 0 to 1 | How sure the tempo is. Lower when half or double fits nearly as well |
| 9 | `tempo.beat` | 0 to 1 | Jumps to 1 on a beat, then fades |
| 10 | `spectrum.centroid` | Hz | Brightness |
| 11 | `spectrum.flux` | 0 to 1 | How much the spectrum rose |
| 12 | `spectrum.rolloff` | Hz | 85% of the energy is below it |
| 13 | `spectrum.zcr` | 0 to 1 | Zero crossings per sample |
| 14 | `stereo.balance` | -1 to 1 | -1 left only, 1 right only |
| 15 | `stereo.width` | 0 to 1 | 0 mono, 0.5 unrelated channels or one channel only, 1 opposite phase |
| 16 to 27 | `chroma.c` to `chroma.b` | 0 to 1 | Strength of each pitch class, the strongest is 1 |
| 28 | `time` | seconds | Audio time analysed since the start |
| 29 | `tempo.alternate` | BPM | Half or double of `tempo.bpm` when that fits nearly as well, or 0 |
| 30 | `spectrum.brightness` | 0 to 1 | `spectrum.centroid` in pitch: 0 at 20 Hz or lower, 1 at 20 kHz or higher, the same step for every octave. 0 in silence |
| 32 to 63 | `band.0` to `band.31` | 0 to 1 | Spectrum, low to high. Unused bands stay 0 |
| 64 to 95 | `onset.0` to `onset.31` | 0 to 1 | As `onset`, for one band |
| 96 | `band.low` | 0 to 1 | Spectrum from `minFrequency` to `lowCrossover` |
| 97 | `band.mid` | 0 to 1 | Spectrum from `lowCrossover` to `highCrossover` |
| 98 | `band.high` | 0 to 1 | Spectrum from `highCrossover` to `maxFrequency` |
| 99 | `onset.low` | 0 to 1 | As `onset`, for an attack in the low range |
| 100 | `onset.mid` | 0 to 1 | As `onset`, for an attack in the mid range |
| 101 | `onset.high` | 0 to 1 | As `onset`, for an attack in the high range |

31 is reserved. `onset` and `beat` signals fade on purpose, so a 60 Hz
animation loop cannot miss one between two frames.

**Low, mid and high** are measured from the spectrum and do not depend on `bands`. One hit is
one onset in each range it reaches, however many bands it touches. A range that rose only by what an attack in another range
spilled into it does not count. A hit that really reaches several ranges, such as a snare, counts in each. They
send no events: `=== 1` in a `frame` listener is a new hit. In a range above half the sample rate both signals stay 0.

**Where the bands lie.** `input.bandFrequencies` has one `{ lower, upper, centre }` in Hz per band,
lowest first: the edges the analyser measures with, and the middle in pitch.

```ts
const labels = input.bandFrequencies?.map((band) => `${Math.round(band.centre)} Hz`) ?? [];
```

It is `null` while no audio context is open (before `start`, after `stop` and after a failure), because the sample
rate can lower the top edge. In React, read `audio.input.bandFrequencies`. `SignalAnalyser` and the
result of `analyseBuffer` have `bandFrequencies` too, never `null`.

Events: `onset` (an attack anywhere in the spectrum), `band-onset` (an attack in one
`band`; one hit usually lands in several), `beat`, `silence-start`, `silence-end`, `frame` and `state`. Their `time` is in
the same seconds as the `time` signal. The analyser starts out silent, so the
first event is normally `silence-end`.

## Options

A value that is not finite, out of range or misspelt throws with the option's name.

`new AudioInput({ analysis: { ... } })`, and the second argument of
`analyseBuffer` and `SignalAnalyser`:

| Option | Default | Allowed | Meaning |
| --- | --- | --- | --- |
| `bands` | `16` | 3, 8, 16, 32 | Number of spectrum bands: 3, 8, 16 or 32. |
| `fftSize` | `2048` | 256 to 16384 | Analysis window in samples, a power of two. |
| `hopSize` | `512` | 64 to 8192 | Samples between frames. Not larger than fftSize. |
| `minFrequency` | `40` | 10 to 2000 | Lowest band edge in Hz. |
| `maxFrequency` | `16000` | 1000 to 96000 | Highest band edge in Hz, lowered to half the sample rate when needed. |
| `lowCrossover` | `250` | 20 to 5000 | Where the low range ends and the mid range starts, in Hz. Above `minFrequency`. |
| `highCrossover` | `4000` | 200 to 20000 | Where the mid range ends and the high range starts, in Hz. Above `lowCrossover`, below `maxFrequency`. |
| `attackMs` | `10` | 0 to 5000 | Time constant for a band rising. |
| `releaseMs` | `150` | 0 to 10000 | Time constant for a band falling. |
| `bandScale` | `db` | db, linear | How band amplitude maps to 0..1. |
| `minDb` | `-60` | -120 to -10 | Level that maps to 0 with bandScale "db". |
| `autoGain` | `true` | true, false | Raise quiet input and lower loud input towards autoGainTarget. |
| `autoGainTarget` | `0.25` | 0.01 to 1 | RMS level that auto-gain aims for. |
| `autoGainMax` | `30` | 1 to 1000 | Largest gain, and 1/this is the smallest. |
| `autoGainReleaseMs` | `4000` | 10 to 60000 | Time constant for the gain rising again after a loud part. |
| `silenceDb` | `-50` | -120 to 0 | RMS level in dBFS below which input counts as silent. |
| `silenceHoldMs` | `1500` | 0 to 60000 | How long input must stay below silenceDb before silence starts. |
| `onsetThreshold` | `3` | 0.1 to 50 | Onset threshold in deviations above the recent mean. Higher finds fewer. |
| `onsetMinIntervalMs` | `60` | 0 to 5000 | Shortest time between two onsets in one band. |
| `onsetDecayMs` | `120` | 1 to 5000 | Time constant of the decaying onset and beat signals. |
| `minBpm` | `55` | 30 to 300 | Slowest tempo considered. |
| `maxBpm` | `200` | 40 to 400 | Fastest tempo considered. |
| `preferredBpm` | `130` | 30 to 400 | Tempo preferred when a rhythm fits both a tempo and its half or double. |
| `preferredRange` | `null` | null, or two numbers from 30 to 400 | Tempos you expect, as [lowest, highest] BPM. Half or double outside it then loses, unless it fits far better. |
| `tempoMemoryMs` | `4000` | 1000 to 30000 | Time constant of the tempo memory. Shorter follows changes faster and is less steady. |
| `beatConfidence` | `0.3` | 0 to 1 | How regular the pulse must be before beat events are sent. Doubt about half or double does not count here. |
| `rolloff` | `0.85` | 0.01 to 0.99 | Share of spectral energy below the rolloff frequency. |
| `chroma` | `true` | true, false | Compute chroma. |
| `chromaFftSize` | `8192` | 1024 to 32768 | Window for chroma in samples, a power of two. |
| `chromaInterval` | `4` | 1 to 64 | Compute chroma once every this many frames. |
| `chromaMinFrequency` | `100` | 20 to 2000 | Lowest frequency counted in chroma. |
| `chromaMaxFrequency` | `5000` | 200 to 20000 | Highest frequency counted in chroma. |
| `tuningHz` | `440` | 400 to 480 | Frequency of A4 in Hz. |

`new AudioInput({ ... })`:

| Option | Default | Allowed | Meaning |
| --- | --- | --- | --- |
| `mode` | `auto` | auto, main-thread | "auto" uses an AudioWorklet when it can. "main-thread" never does. |
| `mainThreadBufferSize` | `1024` | 256 to 16384 | Samples per callback on the main thread, a power of two. |
| `gestureTimeoutMs` | `1000` | 0 to 10000 | How long to wait for audio to start before asking for a tap. |
| `streamTimeoutMs` | `15000` | 100 to 120000 | How long a stream URL may take to start. |
| `maxFileBytes` | `268435456` | 1 to 4294967296 | Largest file accepted, in bytes. |
| `workletUrl` | next to the module | a file URL | Where the worklet file is served. `blob:` and `data:` are refused |
| `audioContext` | a new one | an `AudioContext` | Use yours. It is never closed by this package |

`new Modulator(graph, { ... })`:

| Option | Default | Allowed | Meaning |
| --- | --- | --- | --- |
| `maxNodes` | `64` | 1 to 1024 | Most nodes in a graph. |
| `maxOutputs` | `16` | 1 to 256 | Most outputs in a graph. |
| `maxInputs` | `8` | 2 to 64 | Most inputs of one combine node. |
| `maxOutputValue` | `1000` | 1 to 1000000 | Largest `min` or `max` of an output, either sign. |
| `maxLfoHz` | `20` | 0.1 to 100 | Fastest LFO, in Hz. |
| `maxGateSeconds` | `60` | 0 to 1000000 | Longest hold or release of one gate, in seconds. |
| `maxFlashChangesPerSecond` | `3` | 1 to 60 | Changes of direction per second that an output marked as flashing may make. |
| `flashingOutputs` | none | output names | Outputs that are always limited, whatever the graph says |

## Measured accuracy

Measured by `npm run accuracy` with the default options, and compared with this
page by the tests. Node versions round differently, so a number may differ from the page by a
little: 0.05 BPM, 0.3 s, 0.5 ms (1 ms for the worst phase), 2 points of precision and recall,
0.02 to 0.1 of confidence, one loop per row of the drum table, 3 hits and 4 points for low, mid and high onsets. "Which were wrong" is not
compared. **All of it is synthesised audio, which is easier than real
music**: exact tempo, clean attacks, no vocals, no reverb. No recorded music has
been measured. Expect worse on real recordings, above all for tempo.

**Click tracks** (a 1.5 kHz tick, 20 s; phase error over the last 12 s):

| Click track | Measured | Confidence | Phase error, median | Phase error, worst | Settled after |
| --- | --- | --- | --- | --- | --- |
| 60 BPM | 60.00 | 1.00 | 4.0 ms | 5.2 ms | 7.3 s |
| 90 BPM | 90.00 | 1.00 | 3.2 ms | 3.9 ms | 2.3 s |
| 120 BPM | 119.99 | 1.00 | 2.8 ms | 3.9 ms | 0.8 s |
| 128 BPM | 127.99 | 1.00 | 1.6 ms | 4.4 ms | 1.2 s |
| 140 BPM | 139.96 | 1.00 | 2.3 ms | 2.9 ms | 1.1 s |
| 174 BPM | 174.04 | 1.00 | 2.4 ms | 3.0 ms | 0.9 s |

"Settled after" is the time from which the tempo stays within 2%. The tests allow 0.5% on
tempo and 10 ms on phase.

**Tempo changes** in a click track. The tests allow 7 s:

| Tempo change | Within 2% of the new tempo after |
| --- | --- |
| 120 to 90 BPM | 3.8 s |
| 90 to 140 BPM | 2.5 s |
| 128 to 174 BPM | 2.9 s |
| 174 to 60 BPM | 5.7 s |

**Drum loops** (kick, snare and hi-hat over a held chord, 16 s, at 70, 80, 90, 100,
110, 120, 128, 140, 150, 160, 174 and 185 BPM). "Half" and "Double" are the classic
mistakes:

| Drum loop | Noise (SNR) | Right | Half | Double | Other | Confidence where right, mean | Confidence where wrong, mean | Phase error where right, median | Which were wrong |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| four-on-the-floor | none | 7 of 12 | 2 | 3 | 0 | 0.78 | 0.33 | 2.0 ms | 70 read as 140, 80 read as 160, 90 read as 180, 174 read as 87, 185 read as 93 |
| backbeat | none | 10 of 12 | 0 | 2 | 0 | 0.85 | 0.44 | 2.6 ms | 70 read as 140, 80 read as 160 |
| syncopated | none | 8 of 12 | 2 | 2 | 0 | 0.78 | 0.53 | 3.2 ms | 70 read as 140, 80 read as 160, 174 read as 87, 185 read as 93 |
| four-on-the-floor | 10 dB | 10 of 12 | 0 | 2 | 0 | 0.86 | 0.44 | 3.3 ms | 70 read as 140, 80 read as 160 |
| backbeat | 10 dB | 11 of 12 | 0 | 1 | 0 | 0.75 | 0.55 | 4.7 ms | 70 read as 140 |
| syncopated | 10 dB | 9 of 12 | 2 | 1 | 0 | 0.76 | 0.40 | 5.3 ms | 70 read as 140, 174 read as 87, 185 read as 93 |
| four-on-the-floor | 0 dB | 12 of 12 | 0 | 0 | 0 | 0.99 | none | 4.5 ms | none |
| backbeat | 0 dB | 10 of 12 | 2 | 0 | 0 | 0.80 | 0.41 | 5.2 ms | 174 read as 87, 185 read as 93 |
| syncopated | 0 dB | 7 of 12 | 5 | 0 | 0 | 0.21 | 0.49 | 6.4 ms | 140 read as 70, 150 read as 75, 160 read as 80, 174 read as 87, 185 read as 93 |

All 108 of them, by whether the tempo was right:

| All drum loops | Loops | Mean confidence | Median | Lowest | Highest |
| --- | --- | --- | --- | --- | --- |
| Tempo right | 84 | 0.78 | 0.89 | 0.00 | 1.00 |
| Half or double | 24 | 0.44 | 0.46 | 0.06 | 0.86 |

What this says plainly:

- **Slow loops (70 to 90 BPM) are often read as double, and fast ones (from about
  140 BPM) as half.** The same rhythm honestly fits both. If you know the range,
  set `preferredRange`, for example `[60, 100]`, or `minBpm` and `maxBpm`.
- **Confidence tells right from wrong on average, not every time.** It drops when half or
  double fits nearly as well, and `tempo.alternate` then names that tempo. But some
  wrong rows are still confident (up to 0.86), some right ones are not, and in the
  syncopated loop at 0 dB the wrong tempos are the more confident ones.
- Even a plain click track is read as half from about 190 BPM, and as double at
  55 BPM, with the default options.

**No pulse.** Six 30 s runs of white noise, 30 s of silence and a 30 s steady tone:
the highest confidence at any moment was 0.00, with no beat events.

**Onsets** (4 runs of 20 s, 253 notes at random times, pitch and strength, in white noise;
a match is within 50 ms; SNR is against the first 50 ms of the notes):

| Noise (SNR) | Precision | Recall | Median timing error |
| --- | --- | --- | --- |
| none | 100% | 100% | 0.8 ms |
| 30 dB | 98% | 97% | 1.9 ms |
| 20 dB | 98% | 91% | 2.6 ms |
| 10 dB | 97% | 85% | 3.8 ms |
| 5 dB | 97% | 72% | 4.8 ms |
| 0 dB | 94% | 38% | 5.5 ms |

Notes in noise are missed before false ones appear. Lower `onsetThreshold` to
find more.

**Low, mid and high onsets** (4 runs of 20 s of one kind of hit, at random times and strengths; how many of
the hits gave an onset in each range, and how many onsets had no hit; SNR as above):

| Hits | Noise (SNR) | Count | `onset.low` | `onset.mid` | `onset.high` |
| --- | --- | --- | --- | --- | --- |
| Kick | none | 158 | 158, and 0 false | 158, and 0 false | 0, and 0 false |
| Snare | none | 158 | 158, and 0 false | 158, and 0 false | 158, and 0 false |
| Hi-hat | none | 158 | 1, and 0 false | 158, and 0 false | 158, and 0 false |
| Kick and hi-hat at once | none | 158 | 158, and 0 false | 158, and 0 false | 158, and 0 false |
| Kick | 20 dB | 158 | 158, and 13 false | 126, and 7 false | 0, and 8 false |
| Snare | 20 dB | 158 | 158, and 13 false | 158, and 7 false | 158, and 8 false |
| Hi-hat | 20 dB | 158 | 0, and 11 false | 153, and 3 false | 158, and 4 false |
| Kick and hi-hat at once | 20 dB | 158 | 158, and 13 false | 129, and 7 false | 74, and 8 false |

A snare has energy in all three ranges. The attacks of this kick and this hi-hat also reach the mid range. In noise,
a hi-hat under a kick is often missed.

| Drum loop, 120 BPM | `onset.low` precision | `onset.low` recall | `onset.high` precision | `onset.high` recall |
| --- | --- | --- | --- | --- |
| four-on-the-floor | 97% | 100% | 98% | 100% |
| backbeat | 94% | 100% | 98% | 100% |
| syncopated | 98% | 100% | 100% | 36% |

Kick and snare count as low here, snare and hi-hat as high. The syncopated loop has a hi-hat every
125 ms, three of four of them soft, and most of those are missed.

**Limits.** With 32 bands, a tone below about 70 Hz can light the band next to its own,
because those bands are narrower than the window can separate. Chroma counts
overtones, so a rich single note also shows its fifth.

**Cost.** About 0.15 ms per frame (median; 99th percentile about 2 ms) on a desktop computer in Node, of the 10.7 ms between frames
at 48 kHz. Phones have not been measured.

## Browsers

**Really run: headless Chromium 159 on Windows, and nothing else.** With a policy of `script-src 'self'`, it covers the worklet on an
oscillator in an `OfflineAudioContext`, a file through the worklet and through the fallback,
a fake microphone, the autoplay rule, a Permissions-Policy refusal and a CORS refusal.

**Only covered by fakes in the tests, never run: Safari on macOS and iOS, Firefox, Chrome on
Android, and a real microphone or shared tab in any browser.** Try your app there before you rely on it.

- Tab audio is a desktop Chromium feature. A browser that shares a tab without audio
  gives `no-device`, and one without screen capture gives `unsupported`.
- Only Chromium lets a page read its Permissions-Policy. Elsewhere a refusal by
  policy shows as `denied`.

## License

MIT
