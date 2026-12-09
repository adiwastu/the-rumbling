# The Rumbling — Pin Map & Connector Assignment

Board: Raspberry Pi Pico (RP2040), stock board at the default **125 MHz** system
clock. Every frequency in `hardware/generator.md` and every sample-rate in
`docs/protocol.md` assumes that clock — if you re-clock the Pico, redo the math.

Physical pin numbers below follow the official Pico numbering: pins 1–20 run
**down the left header**, pins 21–40 run **up the right header** (pin 21 is the
bottom-right pin, pin 40 is the top-right pin next to VBUS).

---

## 1. Pin assignment table

| Signal | Pico pin | GPIO | Role | Notes |
|---|---|---|---|---|
| Scope input | **31** | **GP26 / ADC0** | Analog input after the front end | Only ADC input used. Front end must keep this pin in 0–3.3 V (see `front-end-v1.md` / `front-end-v2.md`) |
| Generator out | **20** | **GP15** | PWM output → RC filter → output connector | PWM **slice 7, channel B** (datasheet §4.5.2, Table 356). DMA paced by `DREQ_PWM_WRAP7` (DMA DREQ number **31**, pico-sdk `dreq.h`) |
| Status LED | — | **GP25** | Onboard LED, **not on the header** | Slow blink (~1 Hz) = idle, fast blink (~5 Hz) = streaming/capturing, **solid = error** (matches `firmware/src/status_led.c`: toggle every 500 ms idle / 100 ms streaming / timer off on error) |
| Spare ADC 1 | 32 | GP27 / ADC1 | **Free** (reserved for a 2nd channel / rail sense) | Leave unconnected on v1/v2 |
| Spare ADC 2 | 34 | GP28 / ADC2 | **Free** (reserved) | Leave unconnected on v1/v2 |
| Analog supply | 36 | 3V3(OUT) | Powers front end, clamp top rail, op-amp VDD | ~±1–2 % accurate (SMPS) — this *is* the ADC reference on Pico, see §4 |
| Analog ground | 33 | AGND | Quiet ground reference for the front end | Preferred ground point for R2/C2/D1 and the connector shells |
| Ground | 3, 8, 13, 18, 23, 28, 38 | GND | Digital/power ground | Use the one nearest your circuit (pin 28/38 for the analog cluster) |
| USB 5 V | 40 | VBUS | Not used by the hardware | Do not back-feed; laptop power only |
| (unused) | 37 | 3V3_EN | Leave as-is (pulled up on board) | Regulator enabled by default |

Jumpers (board-level, not Pico pins):

| Jumper | Where | Function | Default |
|---|---|---|---|
| **J2 — RANGE** | v2 front end, across R1b (1 MΩ) | Closed = ±5 V range (R1b shorted); open = ±7 V high range (R1b in circuit) | Closed |
| **J3 — FILTER-BYPASS** | generator, 3-pin header at the output | Selects filtered PWM (pin 3) or raw PWM straight from GP15 (pin 1) | Filtered |

> **Note (brief correction):** the brief listed "GP26/GP27/GP28 free" while also
> assigning GP26 to the scope input. Interpretation used everywhere in `hardware/`:
> **GP26 = scope input; GP27 and GP28 are the free/reserved ADC pins.**

---

## 2. ASCII pin diagram of the Pico edge

```
                 ┌──────── micro-USB ────────┐
                 │                           │
            GP0 ─┤ 1                      40 ├─ VBUS          (USB 5 V in)
            GP1 ─┤ 2                      39 ├─ VSYS
            GND ─┤ 3                      38 ├─ GND
            GP2 ─┤ 4                      37 ├─ 3V3_EN
            GP3 ─┤ 5                      36 ├─ 3V3(OUT) ◄── front-end + clamp rail
            GP4 ─┤ 6                      35 ├─ ADC_VREF ◄── ADC reference (see §4)
            GP5 ─┤ 7                      34 ├─ GP28 (ADC2) ◄── FREE
            GND ─┤ 8                      33 ├─ AGND     ◄── front-end ground
            GP6 ─┤ 9                      32 ├─ GP27 (ADC1) ◄── FREE
            GP7 ─┤10                      31 ├─ GP26 (ADC0) ◄── SCOPE INPUT
            GP8 ─┤11                      30 ├─ RUN
            GP9 ─┤12                      29 ├─ GP22
            GND ─┤13                      28 ├─ GND      ◄── analog-area ground
           GP10 ─┤14                      27 ├─ GP21
           GP11 ─┤15                      26 ├─ GP20
           GP12 ─┤16                      25 ├─ GP19
           GP13 ─┤17                      24 ├─ GP18
            GND ─┤18                      23 ├─ GND
           GP14 ─┤19                      22 ├─ GP17
           GP15 ─┤20 ◄── GENERATOR OUT     21 ├─ GP16
                 └───────────────────────────┘
                  GP25 = onboard LED (not on header)
```

---

## 3. Why these pins

- **GP26/ADC0** — the front end delivers 0–3.3 V; any ADC pin would do, GP26 is
  the conventional first choice and sits next to AGND (33) / GND (28) so the
  reservoir capacitor and clamp can be grounded with the shortest possible loop.
- **GP15** — PWM slice 7B. The DMA ring that feeds the generator is paced by the
  slice's *counter wrap* request; slice 7's request is `DREQ_PWM_WRAP7` = 31
  (pico-sdk `hardware/dreq.h`). Any GP works the same way with its own slice's
  DREQ; GP15 keeps the wiring on the left header, clear of the analog cluster.
- **GP27/GP28 free** — reserved for a future second channel (v3) or for
  measuring the 3.3 V rail through a divider without re-plugging anything.

---

## 4. Reference voltage reality check (stock Pico)

The RP2040 ADC has no internal reference: it uses its own supply pin
(`ADC_AVDD`) as the reference. On the stock Pico, `ADC_AVDD` is generated from
the 3.3 V SMPS rail through an R-C filter (201 Ω into 2.2 µF, Pico datasheet
§4.3 "Using the ADC"). Consequences, all quoted from that section:

1. The ADC reference is **the SMPS 3.3 V rail, whose accuracy "isn't great"**
   (±1–2 % is typical) → absolute voltage accuracy of the scope is limited by
   the rail unless you calibrate against an external reference.
2. The ADC draws ~150 µA through the 201 Ω filter → ~30 mV quasi-constant
   offset at the reference, varying by ~+4 mV while sampling and with
   temperature. This is exactly the kind of error the two-point calibration in
   `docs/calibration.md` absorbs.
3. `ADC_VREF` (pin 35) is tied to this filtered supply on-board; the Pico's R7
   (0603) can be removed to isolate it and drive it from an external reference
   (e.g. an LM4040 3.0 V). **Out of scope for v1/v2** — we calibrate instead —
   but it is the documented upgrade path if you need better absolute accuracy.

**Practical rule:** measure the 3.3 V rail once with a DMM and enter the value
in the web app (see `docs/calibration.md` §7). That single measurement is worth
more than any component swap in this design.

---

## 5. Absolute pin limits (RP2040 datasheet §5.5.3)

| Limit | Value | Source |
|---|---|---|
| Voltage at any IO pin | −0.5 … IOVDD + 0.5 V (abs. max); ESD diode conducts ≈ IOVDD + 0.3 V | Table 643/644 + §4.2 of the Pico datasheet |
| ADC input must not exceed IOVDD (3.3 V) | "the maximum ADC input voltage is determined by the digital IO supply" | RP2040 datasheet §4.9 note |
| Pin input leakage | ≤ 1 µA max (typ. far lower) | Table 646 |
| ESD (HBM) | 2 kV | Table 644 |

The front ends in `front-end-v1.md` / `front-end-v2.md` exist to hold the ADC
pin inside 0–3.3 V during normal operation and to limit fault currents to
µA-level during overdrive. The clamp on the front end tops out at
3.3 V + 0.32 V ≈ 3.62 V — just at the ESD-diode conduction point, and R3 (1 kΩ)
limits any current that does reach the chip's own protection to
(3.62 − 3.3)/1 k ≈ 320 µA, which is harmless.
