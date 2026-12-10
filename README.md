# the-rumbling

> **The ground shakes. Your signal shows up on screen.**

A single-channel USB oscilloscope and signal generator built on a Raspberry Pi Pico
(RP2040). Flash one UF2 file, open a web page in Chrome or Edge, press **Connect** —
no drivers, no server, no cloud, no install.

The Pico samples an analog signal, finds the trigger point in software, and streams
short frames of samples over USB CDC to a browser app. The app draws the waveform on
a canvas, computes measurements, and controls the onboard signal generator (sine,
square, triangle, saw, DC) over the same serial link.

---

## ⚠️ Safety — read before probing anything

**The scope ground is connected to your laptop's USB ground, which is connected to
the mains earth of the charger plugged into the laptop.**

- **NEVER probe mains-connected circuits** (wall outlets, switch-mode supply
  primaries, anything driven from the wall without isolation). You can kill the Pico,
  the laptop's USB port, and yourself.
- Probe only circuits that are battery-powered or fed by an isolated supply, and whose
  common is safe to touch to USB ground.
- Inputs must stay within the front-end range given below. The clamp diodes protect
  against transient overdrive, not against sustained abuse.
- If you must look at a mains-referenced circuit, use a proper isolated differential
  probe. This project cannot do that job.

## Hard limits (verified against the RP2040 datasheet)

| Limit | Value | Why |
|---|---|---|
| ADC resolution | 12 bit, **~9 effective bits** | SAR ADC; ENOB ≈ 8.7–9.3 bits typical due to noise/DNL |
| Max sample rate | **500 kS/s** | ADC clock from 48 MHz USB PLL; fixed 96-cycle conversion → 48 MHz ÷ 96 |
| Usable analog bandwidth | **~50–100 kHz** | SAR acquisition, front-end RC, and anti-alias limits — see `hardware/` |
| Input range (v1 front end) | **0 – 6.6 V** (positive only) | 2:1 resistive divider into the 0–3.3 V ADC |
| Input range (v2 front end) | **±5 V** (DC coupled) | Op-amp level shifter, 1 MΩ input — see `hardware/front-end-v2.md` |
| Absolute pin maximum | **0 – 3.3 V at any GPIO** | RP2040 is a 3.3 V part. The front end exists to enforce this |
| USB | Full-speed (12 Mbps) | Sustained streaming above ~250 kS/s can outrun FS USB; single-shot 500 kS/s frames are fine |
| Generator | 1 Hz – 10 kHz (PWM+DMA+RC), stretch: fast square to 1 MHz | see `hardware/generator.md` |

The same list lives inside the app's **About** panel. Do not trust this scope for
anything beyond these numbers.

*(These figures were checked against the RP2040 datasheet, §4.9 ADC and §4.5 PWM:
500 kS/s = 48 MHz USB PLL clock / 96-cycle conversion; PWM CC/TOP registers are
double-buffered and latch at counter wrap.)*

## Repository layout

```
firmware/   C/C++ for the Pico SDK (CMake). Builds the-rumbling.uf2
webapp/     Vite + TypeScript, vanilla, canvas 2D. No UI framework
hardware/   Schematics, pin map, BOM, front-end designs, build notes
docs/       Protocol spec, calibration guide, test plan, results
tools/      Helper scripts (CRC checker, host-side C protocol test harness)
```

## Quick start

1. **Build & flash the firmware** — see [firmware/README.md](firmware/README.md).
   Hold BOOTSEL, plug in the Pico, copy `the-rumbling.uf2` onto the `RPI-RP2` drive.
2. **Run the web app** — see [webapp/README.md](webapp/README.md):
   `cd webapp && npm install && npm run dev`, open the printed localhost URL in
   Chrome or Edge. (A static build can also be served with any file server.)
3. Press **Connect**, pick "The Rumbling Scope" from the serial-port picker.
4. No hardware yet? The app has a **Mock device** mode that runs the whole UI on
   simulated signals — same protocol, zero hardware.

## Status / build order

Built in the 10 acceptance-tested stages of the plan; all software stages are
complete and verified locally, hardware acceptance rows await the physical rig:

- **Done & verified:** repo + protocol spec (S1), web app + mock device,
  100 Vitest tests + clean production build (S2), complete firmware — USB
  protocol, ADC+DMA capture, trigger, roll, generator, calibration, flash
  storage — with a host-side C test harness and triple-validated CRC
  (S3–S8), full hardware design docs + calibration guide + test plan (S9).
- **Done, needs your hardware:** the hardware acceptance rows in
  [docs/test-results.md](docs/test-results.md) (flash it, connect, follow
  [docs/test-plan.md](docs/test-plan.md) §4).
- Release notes with every correction made to the original brief:
  [docs/release-notes.md](docs/release-notes.md).

## Documentation map

- [docs/protocol.md](docs/protocol.md) — the USB protocol (ASCII commands down, framed binary up)
- [docs/calibration.md](docs/calibration.md) — guided gain/offset calibration
- [docs/test-plan.md](docs/test-plan.md) — per-stage acceptance tests
- [hardware/pinmap.md](hardware/pinmap.md) — pin map and connector assignment
- [hardware/front-end-v1.md](hardware/front-end-v1.md) — 0–6.6 V divider front end, with math
- [hardware/front-end-v2.md](hardware/front-end-v2.md) — ±5 V bipolar front end, with math
- [hardware/generator.md](hardware/generator.md) — PWM+DMA waveform generator and RC filter math
- [hardware/bom.md](hardware/bom.md) — bill of materials with part numbers
- [hardware/wiring-guide.md](hardware/wiring-guide.md) — photo-ready breadboard/perfboard guide
- [hardware/perfboard-layout.html](hardware/perfboard-layout.html) — **interactive v2 perfboard layout**: 2D top view + isometric, color-coded underside wiring; validate any change with `node tools/layout-check.mjs`
