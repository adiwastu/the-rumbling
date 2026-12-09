# The Rumbling — Web App

The scope front-end: canvas trace, measurements, cursors, generator panel, and
calibration — talking USB CDC serial to the Pico via **Web Serial**, or to an
in-page **mock device** when you have no hardware.

## Requirements

- Chrome or Edge (Chromium). Web Serial needs a **secure context**: `localhost`
  or HTTPS. `file://` will not work.
- For real hardware: the Pico flashed with `the-rumbling.uf2`
  (see [firmware/README.md](../firmware/README.md)).

## Run it

```bash
npm install
npm run dev        # prints a http://localhost:5173 URL — open that
```

Production build + preview:

```bash
npm run build      # tsc typecheck + vite build → dist/
npm run preview
```

Tests (Vitest, no browser needed):

```bash
npm test
```

## First run

1. Open the page → press **Use mock device** if you have no Pico: the entire UI
   runs against simulated signals that speak the same protocol.
2. With a Pico plugged in: press **Connect**, choose **The Rumbling Scope** in the
   port picker. If the Pico is unplugged mid-session, the app notices and
   reconnects automatically when it reappears.
3. Browsers without Web Serial get a banner explaining this and a one-click
   mock-mode fallback.

## What lives where

```
src/protocol/    frame.ts (CRC-16/CCITT-FALSE, stream parser, reference encoder),
                 commands.ts (ASCII command builders + reply parsing)
src/transport/   transport.ts (Transport interface), webSerial.ts, mock.ts
src/mock/        device.ts — the mock device: same protocol, synthetic signals
src/dsp/         measure.ts (Vpp/Vrms/freq/duty math), fft.ts (radix-2, Hann)
src/core/        state.ts (tiny observable store + prefs), timebase.ts
                 (time/div → rate/len/mode), units.ts (front-end v1/v2 scaling)
src/ui/          canvas.ts (renderer, cursors, trigger marker, persistence),
                 panels.ts, app.ts
```

Only devDependencies: `vite`, `typescript`, `vitest`. No UI framework, no chart
library — grid and trace are hand-drawn on a 2D canvas.

## Keyboard shortcuts

| Key | Action |
|---|---|
| `Space` | Run/Stop |
| `S` | Single capture |
| `P` | Toggle persistence display |
| `F` | Toggle FFT view |
| `C` | Cycle cursor mode (off → time → voltage → both) |

## Front-end scaling

The device reports ADC-pin volts (0–3.3 V). To display real input volts, pick the
front-end version in the View panel: **v1** (÷2 divider, 0–6.6 V) or
**v2** (op-amp, `V_in = (V_pin − 1.649)/0.32`, ±5 V). See
[hardware/front-end-v2.md](../hardware/front-end-v2.md).
