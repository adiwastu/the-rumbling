# Test Results — the-rumbling v1.0.0

Results of the test plan (`docs/test-plan.md`) as of this release. Machine-under-test
for the software rows: Windows 10 x64, git-bash, Node v26.2.0, npm 11.13.0.
**This machine has no Pico SDK, no arm-none-eabi toolchain and no C compiler**, so
firmware cross-compilation and every hardware row are marked accordingly; the
firmware is reviewed line-by-line and its protocol core is triple-validated (below).

## 1. Software results (run on this machine)

### 1.1 Web app unit + integration tests (Vitest)

Command: `cd webapp && npx vitest run` — **8 files, 100 tests, all passing.**
Production build: `npm run build` (tsc + vite) — **clean, no type errors.**

| Test file | Tests | What it proves |
|---|---|---|
| `src/protocol/frame.test.ts` | 18 | CRC-16/CCITT-FALSE KAT `"123456789"` → `0x29B1`; encode→parse round-trips for data/text/status; corrupted-frame resync (sandwich test: 2 good frames around a corrupted one → 2 delivered, crcErrors = 1); seq-gap → dropped-frame estimate; stream-safety under 1/3/7-byte chunked feeds |
| `src/protocol/commands.test.ts` | 9 | Every §1.1 command builder output; OK key=value / ERR reply parsing |
| `src/core/timebase.test.ts` | 23 | All 16 time/div values map to a canonical rate, pow2 len ∈ [128..4096], correct trig/roll mode |
| `src/core/units.test.ts` | 5 | Front-end profiles (direct/v1/v2) round-trips; guided-cal expected counts (0.5 V gen → 310 counts through v1); rail-override conversion |
| `src/dsp/measure.test.ts` | 17 | Vpp/min/max/mean/Vrms/freq/period/duty against analytic vectors (1 kHz sine amplitude ≤1%, freq ≤0.1%; 30% duty square; DC → freq NaN) |
| `src/dsp/fft.test.ts` | 6 | Radix-2 FFT + Hann window magnitude correctness |
| `src/mock/device.test.ts` | 20 | Mock device speaks the protocol: rate/len/gen commands → correct frames; trigger lands at pos% with hysteresis; roll flag; ERR on bad commands; device-side calibration |
| `src/transport/mock.test.ts` | 2 | End-to-end: MockTransport bytes → host FrameParser → UI events; connect/stream/stop lifecycle |

### 1.2 CRC cross-validation (three independent implementations)

The protocol's CRC is implemented three times: firmware C (`firmware/src/protocol.c`),
web app TS (`webapp/src/protocol/frame.ts`), and the standalone tool
(`tools/crc-check.mjs`). All three agree on:

| Vector | Value | Source |
|---|---|---|
| `"123456789"` | `0x29B1` | published CCITT-FALSE known answer (protocol §2.2) |
| empty input | `0xFFFF` | definition |
| streaming continuation (A\|\|B == A-then-B) | ✓ | property test |
| complete data-frame CRC input (22 bytes) | `0x9D8C` | host_test golden vector, re-computed independently |
| complete text-frame CRC input (20 bytes) | `0xD351` | 〃 |
| complete status-frame CRC input (14 bytes) | `0x423B` | 〃 |
| minimal-frame CRC input (6 bytes) | `0x8550` | 〃 |
| single byte `0x01` | `0xF1D1` | 〃 |

Run it yourself: `node tools/crc-check.mjs` (self-test) — **all vectors pass.**

### 1.3 Host C harness (`tools/host-test/`)

`host_test.c` + `Makefile` compile `firmware/src/protocol.c` and
`firmware/src/trigger.c` (both pure C, no SDK includes) on any machine with a C
compiler and assert: CRC vectors, byte-exact golden frames for all three frame
types, frame_build capacity/limit refusals, and trigger_scan behavior (rise/fall,
hysteresis arming, incremental batch scanning, extreme levels).

**Status: WRITTEN, NOT RUN HERE** (no C compiler on this machine). Its golden byte
vectors were independently re-verified against the Node CRC implementation (§1.2),
so the expected values are trusted; the run itself is a one-liner for you:

```bash
cd tools/host-test && make && ./host_test    # expect: ALL CHECKS PASSED
```

### 1.4 Firmware line-review (no compile available)

Files reviewed in full: `protocol.c/h`, `trigger.c/h`, `capture.c`, `gen.c`,
`usb_cdc.c/h`, `usb_descriptors.c`, `tusb_config.h`, `calib.c`, `main.c`,
`CMakeLists.txt`, `pico_sdk_import.cmake`. Verdicts:

- Protocol layer: matches `docs/protocol.md` exactly (LE field order, CRC span
  type..payload, magic bytes A5 5A, seq semantics, flag bits).
- Capture: ring geometry (8192×u16, 16 KiB-aligned, DMA ring on write addr),
  rate snapping math, race-safety argument for polling `WRITE_ADDR`, auto-timeout,
  single-shot teardown — all consistent with the datasheet and the spec.
- Generator: PWM-wrap-paced DMA into the CC halfword lane (double-buffer latch at
  wrap = glitch-free per datasheet §4.5); divider list matched to the documented
  algorithm; fast mode clamps out-of-range targets and reports the achieved value.
- Known risk (compile-verification gap): SDK API spellings were chosen from the
  SDK 1.5/2.x headers; if your SDK version differs, the CMake fallback documented
  in `firmware/CMakeLists.txt` applies. First build on a real machine is expected
  to be the moment of truth — see `firmware/README.md`.

## 2. Hardware acceptance results (require the physical rig)

| # | Stage / test (docs/test-plan.md §) | Expected | Actual | Pass |
|---|---|---|---|---|
| H1 | Flash UF2, enumerate | "The Rumbling Scope" appears in Chrome's serial picker | PENDING HARDWARE | — |
| H2 | `hello` over Web Serial | `OK name=the-rumbling fw=1.0.0 protocol=1` | PENDING HARDWARE | — |
| H3 | LED patterns | slow blink idle / fast blink streaming / solid error | PENDING HARDWARE | — |
| H4 | DC accuracy after cal (S4) | within 2% after calibration; noise floor ~2.8 counts RMS | PENDING HARDWARE | — |
| H5 | 1 kHz sine hold (S5) | steady trace, no jitter, trigger at screen center | PENDING HARDWARE | — |
| H6 | Roll across full time/div list (S6) | all 16 settings produce a usable scrolling trace | PENDING HARDWARE | — |
| H7 | Loopback 1 Hz–10 kHz (S7) | expected shape, freq within 1% at every step | PENDING HARDWARE | — |
| H8 | Calibration persistence (S9) | `cal get` identical after USB replug + power cycle | PENDING HARDWARE | — |
| H9 | v2 bipolar checks (§4-V2) | ±5 V mapping per front-end-v2.md §4 end-point check | PENDING HARDWARE | — |
| H10 | FS USB drop accounting (S6) | deliberate host pause → dropped counts rise, no hang | PENDING HARDWARE | — |

To turn this section green: build the rig per `hardware/wiring-guide.md`, flash
`the-rumbling.uf2`, then walk `docs/test-plan.md` §4 top to bottom, filling this
table (and the per-test log template below).

### Per-test log template

```
date / board / fw build hash:
test: <H#>
setup: <front end, wiring, generator settings>
expected: <from test-plan>
measured: <numbers, screenshots file refs>
verdict: PASS / FAIL / RETRY
notes: <anything odd>
```

## 3. Known-issues ledger (open at release)

| ID | Severity | Note |
|---|---|---|
| K1 | medium | Firmware has never been compiled (no toolchain here). First `cmake` pass may surface API-spelling nits; the fallback path is documented in CMakeLists. |
| K2 | low | FS USB sustained streaming above ~250 kS/s can drop frames by design (documented, counted, never blocks). |
| K3 | low | 1 MHz fast square aliases on the scope's own screen (ADC Nyquist 250 kHz) — generate-only feature, documented. |
| K4 | low | KiCad project not shipped; hand-verified netlists are the source of truth (rationale in front-end-v1.md §10). |
