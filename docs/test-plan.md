# Test Plan — 10 Build-Order Stages

The project is built in 10 acceptance-tested stages (README "Status / build
order"). Each stage ships with: unit tests (webapp), host C harness tests
(`tools/`), and — once hardware exists — a hardware acceptance procedure with
exact steps and pass criteria. A stage is *done* only when everything
applicable passes and is logged in `docs/test-results.md`.

```
SAFETY: all hardware stages inherit the wiring-guide.md safety box.
Scope ground = laptop USB ground = possibly mains earth. NEVER probe
mains-connected circuits.
```

---

## 1. The 10 stages

| Stage | Deliverable | Hardware needed |
|---|---|---|
| S1 | Toolchain + firmware skeleton + status LED patterns (GP25) | Pico |
| S2 | USB CDC + ASCII command parser (`hello`, `ERR` paths) | Pico |
| S3 | ADC engine: `rate`/`len`, exact-rate snapping, DMA into FIFO | Pico |
| S4 | Frame protocol: magic/CRC framing, text replies, status frames | Pico |
| S5 | Trigger engine: auto/normal/single, edge, level, `trig pos` | v1 front end |
| S6 | Roll mode (`trig off`) + flow control / drop accounting | v1 front end |
| S7 | Generator: PWM+DMA table engine, shapes, amp/offset, freq solve | v1 front end + generator |
| S8 | Fast square (`gen fast`) + J3 bypass | + J3 |
| S9 | Calibration: `cal` commands, flash persistence, guided panel | loopback fixture |
| S10 | Webapp integration + release: timebase, measurements, mock device | full v1 build |

v2 (bipolar front end) has its own acceptance block in §4 (V2) and slots in
after S9.

---

## 2. Unit tests the webapp ships (Vitest)

The webapp ships exactly these test files (a stage is blocked if any is
missing or red). Every protocol behaviour tested here is normative text from
`docs/protocol.md`.

| Test file | What it proves |
|---|---|
| `webapp/src/protocol/frame.test.ts` | CRC-16/CCITT-FALSE (`crc16`, streaming `crc16Update`) against the KAT `"123456789"` → `0x29B1` (protocol §2.2); `encodeFrame` for type 1/2/3; `FrameParser`: magic `0x5AA5` scan (wire bytes `A5 5A`), header extraction, payload slicing across arbitrary **chunked feeds**; **resync** (§3): a corrupted frame is dropped with exactly one CRC error and the good frames around it survive; garbage without magic costs no CRC error; **seq-gap** counting as lost-frame events |
| `webapp/src/protocol/commands.test.ts` | Every ASCII command coder (`hello` … `calReset`) serializes exactly per §1.1, including argument validation client-side: rate 1000…500000, len pow2 128…4096, `gen amp` 0…3300, `gen offset` −1650…1650, `gen duty` 1…99, `trig pos` 0…90, `trig level` 0…4095; **reply parsing** of `OK key=value` / `ERR bad_value <what>` |
| `webapp/src/core/units.test.ts` | Front-end mappings both directions: `direct` (identity), `v1` (pin = in/2; 6.6 V in → 3.3 V at pin), `v2` (pin = 0.32·in + 1.649; ±5 V → ~0.05/3.25 V); `countsToVolts`/`voltsToCounts` with the `vref_mV` field (rail entry, `calibration.md` §7); guided-calibration expected counts (0.5 V gen → 0.25 V pin → 310.2 counts, per `calibration.md` §3) |
| `webapp/src/core/timebase.test.ts` | The UI time/div list {20 µs … 2 s} (16 settings) → valid capture plans: rate always a canonical rate (§1.4), len a power of two in 128…4096; window < 256 µs → 500 kS/s + minimum length; triggered → len 4096 at the largest rate spanning 128…4096 samples; **roll** (window ≥ 0.5 s) → 256-sample frames, rate clamped 1000…20000 S/s |
| `webapp/src/dsp/measure.test.ts` | `computeMeasurements` (Vpp, Vrms, mean, frequency, duty) against synthetic vectors with hand-computed answers (1 kHz sine/square at 100 kS/s over exactly 100 periods) |
| `webapp/src/dsp/fft.test.ts` | Spectrum view correctness: impulse → flat spectrum, round-trip invertibility, two-tone separation (5 and 17 cycles) |
| `webapp/src/mock/device.test.ts` | MockDevice emits protocol-correct bytes: verified through the *real* `FrameParser` — hello identity, rate/len snapping replies, `cal gain/offset/get` handling, data frames with correct `vref_mV`/`seq` fields, trigger search incl. `0xFFFF` (no trigger) in roll |
| `webapp/src/transport/mock.test.ts` | `Transport` integration: connect/disconnect events, `hello` → `OK name=the-rumbling fw=… protocol=1`, run streams, stop is clean — the whole UI runs without hardware |

> **Gap note:** the J2 high-range v2 profile (slope 0.19028, offset 1.9631,
> `front-end-v2.md` §6) is not yet a `FrontendId` in `units.ts` (only
> `direct`/`v1`/`v2`). Add `v2hi` + a test row before the V2 acceptance stage.
> The device-side calibration is unaffected (§8 of `calibration.md`).

## 3. Host C harness tests (`tools/`)

The firmware's protocol core is pure C with no SDK dependencies, so it is
tested on the desktop — `tools/host-test/host_test.c` **#includes the firmware
sources directly** (`protocol.c`, `trigger.c`), so the exact code that ships on
the Pico is what gets tested. There is no CMake host target or `run.sh`: the
plain **Makefile** (`cc`) is the runner.

| Harness | What it proves |
|---|---|
| `tools/host-test/host_test.c` (+ `Makefile`) | Single-file suite, 8 groups: CRC vectors (KAT + golden **byte-level** frames for all 3 types — cross-validated against an independent Node implementation), `encode` frame-build limits, and the `trigger_scan` state machine (rise/fall, hysteresis, incremental batches) |
| `tools/crc-check.mjs` | Dependency-free CRC calculator/self-test (`0x29B1` KAT) for debugging captured streams: `node tools/crc-check.mjs --hex "…"`, `--file dump.bin --offset 2 --len 20` — defaults to offset 2 because the magic bytes are excluded from the CRC |

Run both in CI-less mode before any hardware stage: `make -C tools/host-test
test` + `node tools/crc-check.mjs`.

## 4. Hardware acceptance procedures

Fixture for every procedure: v1 front end + generator per `wiring-guide.md`
Part A, loopback per Part B. Record every result in `docs/test-results.md`
using the §6 skeleton, and attach the build photos from wiring-guide Part D.

### S1 — Board bring-up

1. Flash the skeleton UF2 (BOOTSEL → copy → board reboots).
2. Watch the LED: **pass** = slow blink (~1 Hz) idle; fast blink (~5 Hz) while
   capturing/streaming; solid on = error (semantics of
   `firmware/src/status_led.c`; behaviour asserted in later stages).
3. DMM: 3V3 OUT pin 36 = 3.3 V ± 10 %; note the exact value — this is the
   rail entry for `calibration.md` §7.
- **Pass:** LED pattern observed; rail value logged; no USB errors in `dmesg`
  / Device Manager (CDC enumerated or, at this stage, at least BOOTSEL drive).

### S2 — Command parser

1. Connect with the webapp, press **Connect**, select "The Rumbling Scope".
2. Send `hello` → expect `OK name=the-rumbling fw=<v> protocol=1`.
3. Send `bogus` → `ERR bad_command`; `rate 100` → `ERR bad_value rate`;
   `len 100` (not pow2 / < 128) → `ERR bad_value len`.
4. Send 200 chars → treated as `bad_command` (§1 line limit).
- **Pass:** all five responses exact (byte-compare against protocol §1.1/§1.3);
  `test_cmdparse.c` green.

### S3 — ADC engine

1. `rate 500000`, `len 4096`, `single` → one data frame; payload 10 + 8192
   bytes; `rate` field = 500000.
2. `rate 1000` → reply `OK rate=1000` (exactly representable, §1.4 table);
   repeat for the full 9-row table.
3. `rate 123456` → reply reports the snapped rate; error < 1/INT.
- **Pass:** frame layout byte-exact (CRC valid); snapping table verified;
  single-shot 500 kS/s completes without FIFO overrun (status `dropped` = 0).

### S4 — Framing

1. Run the S3 captures through `frame-parser.test.ts` fixtures — device
   stream must parse byte-identically.
2. Status frames: `run`/`stop` transitions emit type-3 (state 1/2/0) and at
   least one per 2 s while streaming.
- **Pass:** 100 % of frames parse; CRC errors = 0 over a 5-minute idle + burst
  session.

### S5 — Trigger engine (needs front end)

Loopback: generator **1 kHz sine**, amp 1000 mV, **offset 1000 mV** (the
envelope `amp + |offset| ≤ 3300` mV is 0–3.3 V *unipolar* — a bipolar shape
must be centred with offset = amp, otherwise the PWM clamps its negative half
and the "sine" is half-wave rectified), `gen on`. Pin voltage (v1) swings
0.25–0.75 V around 0.5 V.

1. `trig mode normal`, `trig edge rise`, `trig level` = mid-scale counts:
   0.5 V at the pin → 0.5·4095/3.3 ≈ **621 counts**, `trig pos 50`.
2. Capture 10 consecutive frames at 100 kS/s, len 2048.
3. Overlay check: waveforms aligned at the trigger point within ±1 sample.
4. Measure the frequency from the frames (app measurement): 1000 Hz ± 1 %.
5. `single` → exactly one frame, then stop.
- **Pass (1 kHz sine, no jitter):** all 10 frames align ±1 sample; measured
  frequency within 1 %; zero CRC errors; no trigger-search failures in normal
  mode.

### S6 — Roll mode + flow control (full time/div list)

App timebase policy (`webapp/src/core/timebase.ts`, covered by
`timebase.test.ts`): UI time/div list = `{20 µs, 50 µs, 100 µs, 200 µs, 500 µs,
1 ms, 2 ms, 5 ms, 10 ms, 20 ms, 50 ms, 100 ms, 200 ms, 500 ms, 1 s, 2 s}` on
the 10-division-wide grid (10×8). **Roll** is selected when the window
(10 × time/div) ≥ 0.5 s — i.e. `50 ms/div … 2 s/div` — and streams
**256-sample frames** at the nearest canonical rate to 4·256/window, clamped
to 1000…20000 S/s (≈ 8–10 frames/s). Triggered timebases (20 µs/div … 20 ms/div)
use len 4096 at the largest canonical rate spanning 128…4096 samples; below a
256 µs window, 500 kS/s with the largest fitting length.

1. Set `trig mode off` (roll), generator 1 Hz sine (slow enough to see
   movement at every roll timebase), `gen on`.
2. For **every roll timebase** (50 ms/div, 100 ms/div, 200 ms/div, 500 ms/div,
   1 s/div, 2 s/div): let roll stream **30 s**. Roll rates are ≤ 20 kS/s —
   deep inside the FS-USB envelope (~250 kS/s), so drops indicate a real bug.
3. Check the status frame `dropped` counter and the app's seq-gap counter
   after each 30 s run.
4. For the triggered timebases (20 µs/div … 20 ms/div): verify `single` and
   `normal` capture at each setting (S5 procedure at 1 kHz); sustained
   *continuous* streaming at 500 kS/s is NOT exercised here (documented FS USB
   limitation — known-limitations checklist).
- **Pass (roll across the full list):** every roll timebase: dropped = 0,
  seq gap = 0, ~8–10 frames/s arrival, trace advances smoothly for the full
  30 s; triggered timebases: clean single-shot and triggered capture.

### S7 — Generator

1. For f ∈ {1, 10, 100, 1000, 5000, 10000} Hz × shapes {sine, square, tri,
   saw}: bipolar shapes are centred with `offset = amp` (unipolar 0–3.3 V
   envelope — see the S5 note); measure frequency from loopback captures (app
   measurement).
   **Pass: within 1 %** for every combination (spec is ≤ 1 %; the worked
   solve table in `generator.md` §2 predicts ≤ 0.1 %).
2. Shape check: sine smooth (no steps > 2 counts at 10 kHz), square edges
   monotone, tri/saw monotone segments (visual + derivative script).
3. Amplitude: 1000 mV pk sine at ≤ 1 kHz → measured Vpp within ±2 % after
   cal; at 10 kHz compare against the filter model (`generator.md` §4: −4.7 dB
   plain cascade / −2.0 dB buffered) ± 3 %.
4. Offset/amp envelope: offset ±1650 mV with amp 1000 mV → no clipping of the
   envelope; `gen off` → 0 V DC (DMM on the generator BNC).
5. Carrier ripple: DMM AC-mV or scope at ≥ 1 ms/div, generator DC 1.65 V →
   **pass ≤ 15 mV** (predicted ≤ 12 mV).
- **Pass:** all of the above.

### S8 — Fast square

1. J3 shunt → 1-2 (bypass). `gen fast on`, `gen freq 1000000`, duty 50.
2. Measure on a second scope or frequency counter if available: **pass =
   1 MHz ± 0 % (exactly representable, TOP+1 = 125)**; duty 49–51 %.
3. Edge sanity on the second scope: rise ≤ 100 ns on a short wired connection.
4. Aliasing demo (documented limitation): view the 1 MHz square on THIS
   scope at 500 kS/s and at 250 kS/s — expect a flat or slowly-beating trace,
   not a square. Record screenshots; this is the "known limitations" evidence.
5. `gen fast off` + J3 back to 2-3 → filtered output restored.
- **Pass:** 1 MHz exact externally; aliasing behaviour documented; no damage.

### S9 — Calibration (DC within 2 % after cal + noise floor; survives power cycle)

Fixture: loopback, `calibration.md` §3 procedure end-to-end.

1. Run the guided panel (reset → 500 mV → 2500 mV → fit → save).
2. Verify at 1500 mV: mean counts 930.7 ± 1 % (± 9.3 counts).
3. **DC within 2 % after cal:** for level ∈ {100, 500, 1500, 2500, 3200} mV:
   displayed input voltage within ±2 % (±1 % with the rail entered).
4. **Noise floor:** `rate 500000`, `len 4096`, DC input (generator 1.65 V,
   mid-scale), `trig off`: compute σ over 4096 samples.
   - ENOB from noise: `ENOB = 12 − log2(σ·√12)` (σ in counts).
     Check: σ = 2.8 → 8.72; σ = 2.3 → 9.01.
   - **Pass: σ ≤ 4 counts (ENOB ≥ 8.2), peak-peak ≤ 16 counts** (typical
     8.7 ENOB / 2.8 counts per datasheet Table 587).
5. **Cal survives power cycle:** `cal get`, unplug USB, replug, `cal get`
   again → identical gain/offset; repeat step 3 at 1500 mV.
6. `cal reset` + `cal save` → gain 1.0/offset 0 restored (and repeat 2).
- **Pass:** steps 1–6 all within limits; values logged.

### S10 — Webapp integration + release (loopback shape+freq 1 Hz → 10 kHz)

Full v1 build, calibrated (S9 state).

1. **Loopback sweep, all shapes:** f ∈ {1, 2, 5, 10, 20, 50, 100, 200, 500,
   1000, 2000, 5000, 10000} Hz × {sine, square, tri, saw}, bipolar shapes
   centred (`offset = amp`, unipolar envelope — S5 note). At each point the
   app's frequency measurement must land **within 1 %** of the requested
   frequency, and the shape must be visually correct (shape script from S7).
2. Trigger at every decade (S5 procedure at 1 Hz / 100 Hz / 10 kHz).
3. Measurements panel: Vpp/Vrms/mean/frequency against the generator's own
   settings within 2 % (amplitude, ≤ 1 kHz) and 1 % (frequency).
4. Mock device parity: same test in mock mode must produce the same pass
   verdicts (proves the UI, not the hardware).
5. 30-minute soak at 10 kHz + 100 kS/s: CRC errors = 0, dropped = 0, no
   memory growth in the app (devtools heap snapshot compare).
- **Pass:** sweep 100 % green; soak clean; release notes updated.

### V2 — Bipolar front end acceptance (after S9)

Build v2 per `wiring-guide.md` Part C; app profile switched to v2
(slope 0.3197, offset 1.6493); device-side recalibration run
(`calibration.md` §3 with the v2 profile).

1. **Zero check:** input shorted (BNC cap) → displayed 0 V ± 50 mV
   (residual = cal linearity + op-amp offset drift).
2. **Bipolar loopback:** generator DC −500 mV… wait — the generator cannot
   go negative. Use the external path: AA battery (1.5 V) → input with
   **reversed** polarity gives −1.5 V: displayed −1.50 V ± 2 %. Normal
   polarity → +1.50 V ± 2 %.
3. **Loopback positive checks:** gen DC 500/2500 mV → displayed +0.50/+2.50 V
   ± 2 % (the v2 folding puts 2.5 V at pin 2.448 V — inside range).
4. **Range check (J2):** battery +5 V power bank (or 4×AA = 6 V through a
   known divider): J2 closed, +4 V input → +4.00 ± 2 %; J2 open (high range):
   +6 V input → +6.00 ± 2 % (app on high-range profile), and pin voltage
   stays < 3.3 V (DMM check at pin 31).
5. **Bipolar sine (needs an external source):** any battery-driven op-amp
   module or signal source ±2 V sine at 1 kHz → displayed Vpp within ±3 %,
   mean ≈ 0 ± 50 mV.
6. **Overdrive sanity:** 9 V battery directly on input (±9 V exceeds the ±5 V
   spec on purpose, briefly): reading rails (clipped display), then returns to
   normal after removal; `hello` still OK; DMM confirms pin 31 within
   −0.3…3.6 V during the overdrive.
- **Pass:** steps 1–5 within limits; step 6 documented as expected behaviour.

---

## 5. Known limitations checklist (assert in release notes)

- [ ] **FS USB sustained streaming:** > ~250 kS/s sustained can outrun USB
  full-speed; the app's roll timebases run at ≤ 20 kS/s (256-sample frames),
  500 kS/s is used for triggered/single-shot frames only
  (README hard-limit table; S6 evidence attached).
- [ ] **Aliased 1 MHz square:** fast square mode feeds *other* equipment;
  on this scope's screen anything above 250 kHz Nyquist (usable BW
  50–100 kHz) aliases — S8 evidence attached.
- [ ] **Input impedance loading:** v1 = 200 kΩ, v2 ≈ 1.47 MΩ; a 1 MΩ source
  reads −83 % / −40 % respectively; use a ×10 probe for sources ≳ 10 kΩ
  (`front-end-v1.md` §5, `front-end-v2.md` §5).
- [ ] **Positive-only v1:** negative inputs clamp, never measure.
- [ ] **DC coupling only:** no AC-coupled mode; offset the source or use v2.
- [ ] **10 kHz generator amplitude:** −4.7 dB on the plain v1 cascade
  (−2.0 dB buffered) — documented in `generator.md` §4.
- [ ] **Trigger jitter:** ±1 sample (software trigger on the sample grid).
- [ ] **Linear calibration only:** no INL correction; ±1 LSB-ish nonlinearity
  remains.
- [ ] **Absolute accuracy:** 3.3 V rail limits (±1–2 %) unless the DMM rail
  entry is used (`calibration.md` §7).
- [ ] **One cal pair per device:** switching front ends (v1/v2) requires
  recalibration; switching J2 requires a profile change only.

## 6. Results table skeleton (fill in `docs/test-results.md`)

```markdown
# the-rumbling — test results
(Fill one row per executed test. Attach photos/screenshots by name.)

| Date | Stage | Test | Expected | Actual | Pass | Notes (serial #, rail V, temp) |
|---|---|---|---|---|---|---|
| | S1 | 3V3 rail DMM | 3.30 V ±10 % (record exact) | | | |
| | S2 | hello | OK name=the-rumbling fw=<v> protocol=1 | | | |
| | S2 | bogus command | ERR bad_command | | | |
| | S3 | rate table snap (9 rows) | OK rate=<exact> | | | |
| | S4 | 5-min CRC soak | 0 CRC errors | | | |
| | S5 | 1 kHz sine trigger jitter | ±1 sample, 10 frames | | | |
| | S6 | roll 30 s @ every roll time/div (50 ms…2 s) | dropped = 0, seq gap = 0 | | | |
| | S7 | loopback freq 1 Hz…10 kHz all shapes | ±1 % | | | |
| | S7 | carrier ripple DC 1.65 V | ≤ 15 mV | | | |
| | S8 | fast square 1 MHz (external counter) | 1 000 000 Hz ±0 | | | |
| | S9 | cal fit + verify @1.5 V | 930.7 ± 9.3 counts | | | |
| | S9 | DC after cal, 5 points | ±2 % (±1 % with rail) | | | |
| | S9 | noise floor σ / ENOB | σ ≤ 4 (ENOB ≥ 8.2) | | | |
| | S9 | cal survives power cycle | identical gain/offset | | | |
| | S10 | loopback sweep 13 freqs × 4 shapes | 100 % pass | | | |
| | S10 | 30-min soak 100 kS/s | 0 CRC, 0 dropped | | | |
| | V2 | zero / ±battery / range / overdrive | see §V2 | | | |
```

Keep one table per hardware build; a new front end or Pico means a new table.
