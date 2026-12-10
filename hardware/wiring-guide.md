# Wiring Guide — Photo-Ready Build Steps

Build order: **v1 front end first** (breadboard), test it, then the generator,
then (optionally) **v2** on perfboard. Each step ends with a multimeter check —
do not move on until it passes. References like "row 12" mean the breadboard
row you chose for that net; the point is *one row per net*, documented.

```
╔══════════════════════════════════════════════════════════════════════╗
║  ⚠️  SAFETY — READ FIRST                                              ║
║                                                                      ║
║  1. The scope ground is connected to your laptop's USB ground, and    ║
║     through the laptop charger's mains lead, possibly to protective   ║
║     earth. NEVER probe mains-connected circuits (wall outlets, SMPS   ║
║     primaries, anything driven from the wall without isolation).      ║
║     You can kill the Pico, the laptop's USB port — and yourself.      ║
║  2. Probe only battery-powered or isolated-supply circuits whose      ║
║     common is safe to touch to USB ground.                            ║
║  3. Max input: v1 = 0…6.6 V (positive only). v2 = ±5 V (±7 V on the   ║
║     J2 high range). The clamps survive accidents (±30 V), not abuse.  ║
║  4. Unplug the input before re-wiring anything. Discharge yourself    ║
║     (touch a grounded object) before handling the Pico — ESD.         ║
║  5. If you must look at a mains-referenced circuit, use a proper      ║
║     isolated differential probe. This project cannot do that job.     ║
╚══════════════════════════════════════════════════════════════════════╝
```

Tools: DMM (continuity + DC volts), side cutters, breadboard + 22 AWG solid
jumpers, the BOM from `bom.md`.

---

## Part A — v1 breadboard build

**A0. Pico placement.** Pico straddles the breadboard's centre channel, USB
port overhanging the top edge, pin 1 (GP0) at the **left** of the USB, i.e.
pin numbers 1–20 down the left column, 21–40 up the right column (see
`pinmap.md` §2 for the full map). Every "row N" below is the breadboard row
shared with that Pico pin.

**A1. Power rails.** Jump **pin 36 (3V3 OUT)** → top red rail; **pin 38 (GND)**
→ top blue rail. Add a second jumper **pin 33 (AGND)** → a *separate* strip of
the blue rail (call it the analog ground strip; keep it on the left half).

- ☐ Check: DMM continuity, red rail ↔ pin 36 beeps; blue strip ↔ pin 38 beeps.
- ☐ Check: red rail ↔ blue rail **does not beep** (no 3V3–GND short).

**A2. Input connector.** Mount the BNC jack (or the red/black banana pair)
*off-board* on a small scrap of perfboard or use solder-lug parts with leads.
BNC centre pin (J1.1) → 22 AWG wire → breadboard **row I1** (input high); BNC
shell / black post (J1.2) → the analog ground strip.

- ☐ Check: shell ↔ analog ground strip beeps; centre ↔ row I1 beeps.

**A3. R1 (100 kΩ) — input to node A.** R1 between row I1 and **row A**.

- ☐ Check: continuity I1 ↔ A ≈ 100 kΩ (DMM across it, power off).

**A4. R2 (100 kΩ) — node A to ground.** R2 between row A and the analog
ground strip.

- ☐ Check: I1 ↔ analog ground ≈ 200 kΩ (the two resistors in series).

**A5. C1 (100 nF C0G) — across R1.** Between row I1 and row A, leads as short
as possible. C1 must be C0G — check the marking ("104 C0G" or similar).

- ☐ Check (power off): no continuity I1 ↔ A (DMM resistance reading rises).

**A6. Clamp D1 (BAT54S on its SOT-23 adapter).** This is the step people get
wrong — **pin 3 is the junction, not a common terminal**:

```
 adapter pin 1 (BAT54S pin 1, ANODE end)   → analog ground strip
 adapter pin 2 (BAT54S pin 2, CATHODE end) → red rail (3V3)
 adapter pin 3 (BAT54S pin 3, JUNCTION)    → row A (node A)
```

- ☐ Check (power off, DMM diode mode): black probe on analog ground, red on
  row A → ≈ 0.3–0.5 V drop (GND-side diode forward); red probe on 3V3 rail,
  black on row A → ≈ 0.3–0.5 V drop (3V3-side diode forward). Both *reverse*
  readings open.
- ☐ Double-check the **pin numbering against the adapter's silkscreen** —
  SOT-23 adapters are mirrored easily.

**A7. R3 (1 kΩ) — node A to the ADC row.** R3 between row A and **row P**.
Wire **row P → Pico pin 31 (GP26/ADC0)**.

- ☐ Check: row A ↔ pin 31 ≈ 1 kΩ; row A ↔ analog ground ≈ 101 kΩ.

**A8. C2 (100 nF X7R) — reservoir at the pin.** Between row P and the analog
ground strip, **≤ 15 mm from pin 31** (short leads matter — see
`front-end-v1.md` §6).

- ☐ Check: no continuity row P ↔ analog ground.

**A9. Generator filter.** Install the 3-pin J3 header somewhere convenient:
J3.1 → wire to **Pico pin 20 (GP15)**; J3.3 → R7; R7 → **row F1**; C4 row F1 →
analog ground strip; R8 row F1 → **row F2**; C5 row F2 → analog ground strip;
row F2 → generator BNC centre pin; generator BNC shell → analog ground strip.
Place the shunt on **2-3 (filtered)**.

- ☐ Check: pin 20 ↔ J3.1 beeps; F1 ↔ F2 ≈ 1 kΩ through R8; F1/F2 ↔ ground no
  short.

**A10. Label and photograph.** Photograph the board top-down with all rows
visible, then a close-up of the BAT54S adapter with its silkscreen. These two
photos resolve 90 % of "why doesn't it work" later.

### Before first power-up checklist

```
☐ 1. Power off. Red rail ↔ blue rail: OPEN (no beep, MΩ reading).
☐ 2. Power off. Clamp orientation: diode-mode checks of A6 both pass.
☐ 3. Battery test (Pico still unpowered!): connect a 1.5–5 V battery
     + → J1.1, − → J1.2. DMM on DC volts:
        row A should read ≈ V_bat/2 (±the 1 % resistors)
        row P should read ≈ V_bat/2 too (no ADC connected to argue with it)
     e.g. a 5 V USB power bank into the input → A ≈ 2.50 V.
☐ 4. Remove the battery, connect the Pico to the laptop. The app reports
     "The Rumbling Scope" and `hello` succeeds (webapp: Connect → hello).
☐ 5. Generator off: DMM DC volts from generator BNC centre to ground
     reads ≈ 0 V (GP15 idle low).
☐ 6. Loopback (next section) connected, scope input shows a mid-scale
     trace with the generator on.
```

## Part B — loopback test wiring

The generator feeding its own scope is the build's self-test *and* the
calibration fixture:

```
 generator OUT BNC centre ──── plain wire ──── scope IN BNC centre
 generator OUT BNC shell  ──── plain wire ──── scope IN BNC shell
```

(Or one BNC-BNC cable if both jacks are panel-mounted on the same plate.)

- The generator output (0–3.3 V, after the RC filter) sits comfortably inside
  the v1 input range (0–6.6 V) — the front end halves it to 0–1.65 V at the
  ADC pin. For v2, the same loopback maps it to 1.65–2.75 V at the pin —
  also fine.
- Ground loops: both shells are on the same analog ground strip, so the loop
  area is small. Keep the two wires twisted or adjacent.
- ☐ Check: `gen on` + DC 1.5 V → the scope's raw pin voltage ≈ 0.75 V
  (v1). This is the calibration fixture in `docs/calibration.md`.

## Part C — v2 perfboard build (soldered)

**Start from the interactive layout**: open
[`hardware/perfboard-layout.html`](perfboard-layout.html) in a browser — a
to-scale 2D top view with the underside point-to-point wiring drawn and
color-coded per net, an indicative isometric view, the solder order, and the
perfboard BOM. The placement data lives in
[`hardware/layout-data.js`](layout-data.js); after changing ANY placement run
`node tools/layout-check.mjs` — it electrically re-validates the layout against
the hand-verified netlists (every net connected, no two nets sharing a hole,
no wire landing on a foreign net). The 2D view is the build document; the
isometric view is a sanity aid only. The steps below describe the same build
in words and remain the reference for *why* each net exists.

Perfboard, 2.54 mm grid. Plan the layout as four columns: input | divider+clamp |
MCP6002 | ADC row. **Socket the MCP6002.** One row/strip per net, same net
names as `front-end-v2.md` §3.

**C1.** Solder the socket (notch left), 8-pin. Mark pin 1.

**C2.** Power: 3V3 strip and GND strip across the top; AGND separate strip.
Solder C3 (100 nF) directly across socket pins 8 (VDD) and 4 (GND), shortest
possible leads.

**C3.** Bias divider: R5 (13 kΩ) from the 3V3 strip to net **vb_raw**; R6
(36 kΩ) from vb_raw to GND. Jumper vb_raw → socket pin 5 (U1B +in). Feedback:
pin 7 (U1B out) → pin 6 (U1B −in), both to net **vb_buf**.

**C4.** Signal network: input terminal (net **input_hi**) → R1a (1 MΩ) → net
**mid**; R1b (1 MΩ) from mid to net **node_X**; J2's 2-pin header across R1b
(shunt ON by default = ±5 V range). R2a (470 kΩ) from node_X to vb_buf.

**C5.** Clamp D1 at node_X (junction pin 3 → node_X; pin 1 → GND; pin 2 →
3V3). Insulate the adapter legs — they are 2 mm apart with different nets.

**C6.** Buffer: node_X → socket pin 3 (U1A +in); solder a wire jumper from
pin 3 to pin 2 (U1A −in)? **No** — pin 1 (U1A out) → pin 2 (U1A −in), and
pin 1 → R3 (1 kΩ) → net **adc_pin**.

**C7.** C2 (100 nF) from adc_pin to GND. Wire adc_pin → Pico pin 31; GND strip
→ Pico pin 33 (AGND); 3V3 strip → Pico pin 36.

**C8. Generator onto the same perfboard** (R7/C4/R8/C5 + J3), one strip per
net, output connector beside the input connector.

### v2 checks (power off, then on)

```
☐ Socket pin 4 ↔ GND strip: 0 Ω. Socket pin 8 ↔ 3V3 strip: 0 Ω.
☐ No short 3V3 ↔ GND anywhere (MΩ).
☐ Diode-mode clamp checks (as A6) at node_X.
☐ Battery test: 5 V power bank into input → node_X ≈ 1.649 + 0.320·5 = 3.25 V;
  adc_pin = same; J2 open → node_X ≈ 1.963 + 0.190·5 = 2.91 V.
☐ Power up: socket pin 1 (U1A out) ≈ node_X voltage (unity buffer).
  Pin 7 (U1B out) ≈ 2.42 V.
```

## Part D — what good build photos show

1. Top-down full board with the Pico pin-1 corner visible.
2. The BAT54S adapter close-up (pin 1/2/3 silkscreen + colour bands/wires).
3. Row-P / C2 area showing the ≤ 15 mm rule.
4. J2/J3 shunt positions.
5. The loopback wire pair.

Attach these to `docs/test-results.md` per stage — the test plan references
them.
