# Front End v1 — Positive-Only 0–6.6 V Divider (THE DEFAULT BUILD)

Two resistors, two capacitors, one dual-Schottky clamp. This is the front end
the project ships first: it halves the input voltage into the ADC's 0–3.3 V
window and protects the pin.

**Do not skip the compensation capacitor C1.** The original brief omitted it;
the first section below shows why the circuit does not work without it.

```
SAFETY: scope ground = laptop USB ground = possibly mains earth.
NEVER probe mains-connected circuits. Max input 0–6.6 V (this front end is
positive-only: negative inputs are clamped, not measured). See wiring-guide.md.
```

---

## 1. The critical design point: the divider is low-pass *without* C1

Circuit without C1: input → R1 → node A → R2 → GND, C2 (100 nF) from the ADC
pin to GND, R3 in series to the (high-impedance) ADC pin.

The ADC pin is high-impedance, so R3 carries no signal current and the signal
path is the classic divider with C2 across the bottom leg.

**SHOW THE MATH — transfer function of the uncompensated divider**

Impedance of the bottom leg: Z2 = R2 ∥ (1/jωC2). Then

```
H(jω) = V_pin/V_in = Z2/(R1 + Z2)
      = R2 / (R1 + R2 + jω·R1·R2·C2)          [multiply num & denom by (R2+Zc)/Zc]
```

This is a first-order low-pass with DC gain R2/(R1+R2) = 0.5 and pole

```
f_pole = (R1 + R2) / (2π·R1·R2·C2) = 1 / (2π·(R1∥R2)·C2)
       = 1 / (2π · 50 kΩ · 100 nF) = 1/(2π·5.0 ms) = 31.8 Hz
```

Everything above **31.8 Hz is attenuated −20 dB/decade**: a 10 kHz sine would
come out 300× too small. The scope would only see DC and mains hum.

> **Correction to the brief:** the brief quoted fc = 1/(2π·101k·100n) ≈ 16 Hz.
> That used R2+R3 as the resistance, but R3 feeds the (high-Z) ADC pin and is
> not in the signal path. The correct pole uses R1∥R2 = 50 kΩ → **31.8 Hz**.
> Same conclusion (catastrophic), slightly different number.

**The fix:** put C1 (100 nF) across R1. This is the classic compensated
divider inside every 10× scope probe.

**SHOW THE MATH — why compensation works**

With Z1 = R1 ∥ (1/jωC1) and Z2 = R2 ∥ (1/jωC2):

```
H = Z2/(Z1+Z2) = 1/(1 + Z1/Z2)
Z1/Z2 = (R1/R2) · (1 + jωR2C2)/(1 + jωR1C1)
```

If **R1·C1 = R2·C2** the frequency term cancels exactly and H = R2/(R1+R2) at
every frequency. Check both ends:

- DC:  R2/(R1+R2) = 100k/200k = **0.5**
- HF:  C1/(C1+C2) = 100n/200n = **0.5**  ✓ identical — response is flat.

Tolerance: C1 = 105 nF (5 % high) → HF gain = 105/205 = 0.5122 → the HF
response tilts **+2.4 %** vs DC (a small overshoot on fast edges, mild HF
emphasis on sines). **Use C0G/NP0 for C1** (±5 %, drift-free) and trim the
residual tilt with the scope's own calibration: calibrate at low frequency
(e.g. 1 kHz, where the tilt is < 0.2 %) — `docs/calibration.md` does exactly
this. X7R is acceptable for C2 (reservoir only) but never for C1.

---

## 2. Schematic

```
  scope input +                    node A                      ADC pin
       │                           ││◄── clamp node              │
       │        R1 100k            ││        R3 1k               │
  J1.1 ●───[████]────────● A ●───────────[████]────────● P ●──────● GP26 (pin 31)
       │                 │  │                      │             │
       │        C1 100nF │  │      R2 100k         │  C2 100nF   │
       │        (C0G)    │  │                      │             │
       │          ●──────┤  │                      │             │
       │          │      │  ●───[████]────────●─────┼──●          │
       │          │      │                     │    │  │         │
       │          │      │            D1 BAT54S│    │  │         │
       │          │      │             pin 3 ──┘    │  │         │
       │          │      │    (series junction)     │  │         │
       │          │      │                          │  │         │
  J1.2 ●──────────┴──────┴──────────● GND ●──────────┴──┴─────────┴──● GND
  (input −)                                        │
                                        3V3(OUT) ◄──┘  D1 pin 2 (cathode end)
```

Cleaner, node-by-node:

```
                 R1 100k            R3 1k
  IN(+) ●───┬──[████]───● A ●──────────[████]──● P ●───► GP26 (pin 31)
            │           │ │
       C1 ◄─┘           │ │  R2 100k        C2 100 nF
     100 nF C0G         │ │                      │
   (across R1)          │ ●──[████]──● GND ●────┴──● GND ●
            │           │ │
            ●───────────┘ │ └──● D1.3 (junction, to node A)
   IN(−) ●────────────────┴───● GND ●
                                 │
                    D1.1 (anode end) ──► GND
                    D1.2 (cathode end) ──► 3V3(OUT) (pin 36)
```

- J1: input connector — BNC jack or red/black binding posts (see `bom.md`).
- All grounds go to **AGND (pin 33)** or the nearest GND (pin 28/38).
- C2 sits **right at the Pico pin**, ≤ 15 mm of trace/wire from pin 31.

## 3. Netlist (hand-verified)

```
* the-rumbling front end v1 — checked by hand, no KiCad project (see §9)
* pins: R.x.1 = left/top lead, R.x.2 = right/bottom lead; D1 = BAT54S SOT-23

N001 input_hi : J1.1, R1.1, C1.1
N002 node_A   : R1.2, C1.2, R2.1, D1.3, R3.1
N003 adc_pin  : R3.2, C2.1, Pico pin 31 (GP26/ADC0)
N004 gnd      : J1.2, R2.2, D1.1, C2.2, Pico pin 33 (AGND) or 28 (GND)
N005 +3V3     : D1.2, Pico pin 36 (3V3 OUT)

D1 = BAT54S (SERIES pair): pin 3 = junction of the two diodes,
     pin 1 = anode of the low diode, pin 2 = cathode of the high diode.
```

Every net has exactly the connections listed; a beginner can trace this against
the schematic in five minutes — that is the point of shipping a netlist.

---

## 4. SHOW THE MATH — divider ratio, range and resolution

**Range.** DC gain = 0.5, ADC window 0–3.3 V ⇒ input range
V_in = V_pin / 0.5 = **0 … 6.6 V**. Negative inputs are clamped (§7), not
measured: this front end is **positive-only**.

**Resolution.** The ADC's nominal LSB = 3.3 V / 4095:

```
LSB at pin    = 3.3 / 4095 = 0.806 mV
LSB at input  = 0.806 mV / 0.5 = 1.61 mV
```

**Noise.** The RP2040 datasheet (§4.9.3, Table 587) measures **ENOB = 8.6 min /
8.7 typ / 8.8 max** at 250 kS/s. RMS noise for ENOB `E` is
Q_eff/√12 where Q_eff = 3.3/2^E:

```
Q_eff   = 3.3 / 2^8.7 = 3.3 / 415.9 = 7.9 mV  (effective LSB)
RMS noise = 7.9 / √12 = 2.29 mV at pin  = 2.8 counts  = 4.6 mV at input
```

> **Correction to the brief:** "with ~9 ENOB → ~0.8 mV effective at pin" is
> wrong by ~3×. 0.806 mV is the *nominal* 12-bit LSB; the noise that actually
> arrives is ≈ 2.3 mV RMS at pin (≈ 2.8 counts). Expect ±2…±3 LSB of flicker
> on a single trace; averaging 16 samples in roll mode buys √16 = 4× → ≈ 1 mV
> RMS at the input.

Practical single-shot resolution ≈ ±3 LSB ≈ **±5 mV at the input**; after
calibration the DC accuracy spec (README, test-plan) is ±2 % of reading.

---

## 5. SHOW THE MATH — input impedance and loading

At DC the input looks like R1 + R2 (C1/C2 carry no DC):

```
Z_in = R1 + R2 = 200 kΩ
```

What that does to a source with Thevenin resistance R_s — the scope reads the
divider V_src · Z_in/(R_s + Z_in):

| R_s (source impedance) | Fraction read | Reading error |
|---|---|---|
| 1 kΩ | 200/201 = 0.995 | −0.5 % |
| 10 kΩ | 200/210 = 0.952 | −4.8 % |
| 100 kΩ | 200/300 = 0.667 | **−33 %** |
| 1 MΩ | 200/1200 = **0.167** | **−83 %** |
| 1 MΩ with ×10 probe (10 MΩ) | 10M/10.2M = 0.980 | −2.0 % |

> **Correction to the brief:** the brief called this "loading error … 16.7 %".
> 16.7 % is the *fraction you read* of a 1 MΩ source — the error is −83 %.
> Hence the standing note: **use a ×10 probe for any source ≳ 10 kΩ.** A ×10
> probe turns 1 MΩ sources into a −2 % error and 100 kΩ sources into −0.2 %.

---

## 6. SHOW THE MATH — charge kickback and the C2 reservoir

The RP2040 ADC is a SAR: once per sample it charges an internal sample
capacitor from the pin. The datasheet (§4.9.2) states: *"The ADC input is
capacitive, and when sampling, it places **about 1 pF** across the input (there
will be additional capacitance from outside the ADC, such as packaging and PCB
routing…) The effective impedance, even when sampling at 500 ksps, is **over
100 kΩ**, and for DC measurements there should be no need to buffer."*

> **Correction to the brief:** the brief said "no precise sample-capacitance
> figure is given in the RP2040 datasheet". The datasheet does not give a
> precise spec value, but it *does* publish the design figure we need: ~1 pF
> sample capacitance and >100 kΩ effective input impedance at 500 kS/s. We
> design to that figure and add margin.

Budget C_s = 1–3 pF (chip ~1 pF + package/Pico-board routing). Our divider's
Thevenin source at the pin: R_th = (R1∥R2) + R3 = 50k + 1k = **51 kΩ**, V_th up
to 3.3 V, mid-scale V_pin = 1.65 V. T_sample = 2 µs at 500 kS/s (96 cycles ×
1/48 MHz, datasheet §4.9.2).

**(a) Transient kick per sample — why C2 must exist.** Each sample takes
Q_s = C_s·ΔV from the pin node, ΔV = voltage change since the previous sample.
With C2 = 100 nF present (C2/C_s ≥ 33 000), C2 supplies the charge and only
sags:

```
δ_kick = C_s·ΔV_max / C2 = 3 pF · 3.3 V / 100 nF = 99 µV = 0.12 LSB
```

Sub-LSB **even if the signal slews a full-scale step every sample**. (5 pF
worst case: 165 µV = 0.2 LSB.)

**(b) Refill bound.** Between samples the divider recharges C2 through R_th.
The most charge the front end can deliver in one 2 µs period (worst case,
full-scale gap) is I_max·T with I_max = V_pin/R_th:

```
Q_refill = (1.65 V / 51 kΩ) · 2 µs = 32.4 µA · 2 µs = 65 pC
         → equivalent droop on C2: δ = V_pin·T/(R_th·C2)
           = 1.65 V · 2e-6 s / (51e3 Ω · 100e-9 F) = 0.65 mV = 0.8 LSB
```

The ADC's actual per-sample demand (a) is ≤ 10 pC — about 6× smaller than this
65 pC refill capacity — so the reservoir holds the pin inside ≈ 1 LSB of the
true value while slewing. *(This is the brief's δ formula; the honest reading
is "refill capacity per sample period", not a steady-state droop — see (c).)*

**(c) Sustained droop on fast signals — the price of a 200 kΩ front end.**
Charge balance over many samples: the divider must supply the average sample
current I_avg = C_s·ΔV_avg/T through R_th, so the pin sits low by

```
d = I_avg · R_th = C_s · ΔV_avg · R_th / T,   ΔV_avg = 4·f·A·T for a sine
  = 4·f·A·C_s·R_th
```

Worked numbers, full-scale sine at the pin (A = 1.65 V), C_s = 1–3 pF:

| Signal frequency | d, C_s = 1 pF | d, C_s = 3 pF |
|---|---|---|
| 1 kHz  | 0.34 mV (0.02 % FS) | 1.0 mV (0.06 % FS) |
| 10 kHz | 3.4 mV (0.2 % FS) | 10 mV (0.6 % FS) |
| 100 kHz | 34 mV (2 % FS) | 101 mV (6 % FS) |

DC and slow signals (≤ 1 kHz) are unaffected to well under 1 % — the very
first sample draws a one-off charge, after that ΔV ≈ 0 and no current flows
(which is why the datasheet says DC needs no buffering). The rising droop with
frequency is one of several reasons the README caps usable bandwidth at
50–100 kHz. The buffered v2 front end cuts R_th to ≈ 1.1 kΩ → ~46× better
(0.22 mV at 10 kHz FS).

**(d) What if we omitted C2?** Then C_s must charge through 51 kΩ: settle
τ = R_th·C_s = 52–156 ns for 1–3 pF. Per the datasheet's ">100 kΩ is fine at
500 ksps" statement this would *probably* work — **but** the length of the
acquisition window inside the 96-cycle conversion is *not published* in the
datasheet, so it cannot be guaranteed, and breadboard strays change it.
With C2 the sample cap charges from the reservoir through **R3 = 1 kΩ only**:
τ = 1 kΩ × C_s ≈ 1–3 ns — 50 000× faster, and the result no longer depends on
any unpublished number. That is why C2 is not optional.

---

## 7. SHOW THE MATH — clamp (BAT54S) and overdrive survival

**BAT54S orientation — read this before wiring.** The BAT54S is a **series**
pair of Schottky diodes in one SOT-23 package (Fairchild/onsemi datasheet,
"Connection Diagram"):

```
        3  ◄── series junction (cathode of D_low = anode of D_high)
       / \
      /   \
  1 ◄┤     ├► 2
 anode ┐   ┌ cathode
  (low diode) (high diode)
```

- **Pin 3 = the junction** between the two diodes — this goes to **node A**.
- **Pin 1 = the anode end** of the lower diode → **GND**.
- **Pin 2 = the cathode end** of the upper diode → **3V3(OUT)**.

Beginners misread this part because BAT54A (common anode) and BAT54C (common
cathode) have completely different internals in the same package. If your
vendor is not onsemi/Fairchild, check *their* connection diagram — but pin 3 =
series junction is the standard for all of them.

**How it conducts.** Current flows through a diode when V_anode − V_cathode >
V_F. BAT54S V_F = 240 mV max @ 0.1 mA (datasheet).

- GND-side diode: anode = GND, cathode = node A. Conducts when
  0 − V_A > 0.24 V ⇒ **V_A < −0.24 V** (at our currents ≈ −0.3 V) → clamps
  negative excursions.
- 3V3-side diode: anode = node A, cathode = 3V3. Conducts when
  V_A − 3.3 > 0.24 V ⇒ **V_A > 3.54 V** (≈ 3.6 V at our currents) → clamps
  positive excursions.

Between −0.3 V and +3.6 V the clamp is out of the circuit (reverse-biased) and
the divider does all the work. The ADC pin therefore never leaves
0 − 0.3 V … 3.3 + 0.32 V ≈ −0.3 … 3.62 V — inside the RP2040's
−0.5 … IOVDD + 0.5 V absolute max and barely touching the ESD-diode conduction
point (IOVDD + 0.3 V), where R3 limits any current into the chip to
(3.62 − 3.3)/1 kΩ ≈ 320 µA — harmless.

**Overdrive fault current is limited by R1.** Worst legitimate case, 30 V at
the input with node A clamped at 3.6 V:

```
I = (30 − 3.6) V / 100 kΩ = 264 µA          (safe — BAT54S is rated 200 mA)
P_R1 = (264 µA)² · 100 kΩ = 7.0 mW          (nothing heats)
```

Negative overdrive −5 V: I = (5 − 0.3)/100 kΩ = 47 µA. Same story.

**Sustained overdrive note:** the clamp protects against *transients and
accidents*, not sustained abuse — a 30 V input held indefinitely is *fine
electrically* here (7 mW), but anything beyond ±30 V, or mains, will exceed the
BAT54S 30 V reverse rating or R1's 250 mW. Never probe mains (safety box).

---

## 8. SHOW THE MATH — leakage errors

Two leakage paths into the 101 kΩ from the pin node to ground (R2 + R3):

- **Pin input leakage** — RP2040 datasheet Table 646: ≤ **1 µA max**
  (typical is nA-level at room temperature):

  ```
  worst case: 1 µA × 101 kΩ = 101 mV at pin  → 0.2 V at input ≈ 3 % FS
  ```

  That is the *corner-spec* number; a typical unit shows ≪ 1 µA. The error is
  constant for a fixed bias point and **is absorbed by two-point calibration**.

- **Clamp leakage** — BAT54S reverse leakage: 2 µA max at V_R = 25 V; at our
  ≤ 3.3 V reverse bias and room temperature, tens of nA is typical:

  ```
  50 nA × 101 kΩ = 5.1 mV at pin ≈ 0.15 % FS
  ```

  Schottky leakage roughly doubles every 10 °C — this, not the resistors, is
  the dominant *drift* term. Hence the spec "±1 % after calibration at stable
  temperature."

> **Correction to the brief:** the brief quoted "datasheet order ±50 nA" pin
> leakage. The RP2040 datasheet (Table 646) spec is **1 µA max** — 20× larger.
> Both errors are removed by calibration; the doc numbers above now match the
> datasheet.

---

## 9. Bandwidth — what actually limits it

- **Divider:** compensated, flat to far beyond 100 kHz (pole-zero cancellation
  in §1; residuals are second-order, in the MHz range).
- **ADC:** the RP2040's own acquisition dynamics + the droop of §6(c) — the
  README's usable BW of **~50–100 kHz** is the honest system number, and the
  datasheet ENOB characterisation (250 kS/s, ~1 kHz input) was done well inside
  it.
- **Filtering / aliasing:** at 500 kS/s Nyquist is 250 kHz; anything above that
  aliases. For signals above ~50 kHz expect visible droop and noise — that is
  the documented limit, not a defect.

## 10. Why there is no KiCad file (yet)

The netlist in §3 is **hand-verified**: every connection was traced against the
ASCII schematic by a human. An unreviewed machine-generated KiCad netlist is
worse than none — it *looks* authoritative and hides wiring errors. Once the
breadboard build passes the acceptance tests in `docs/test-plan.md` (stage 3),
a KiCad project can be drawn *from this netlist* and diffed against it; the
netlist stays the source of truth.

## 11. Error budget summary (v1, after calibration)

| Error source | Size | Removed by cal? |
|---|---|---|
| Divider ratio (1 % resistors) | ±1 % | Yes (loopback cal) |
| ADC gain error | ±1–2 % | Yes (loopback cal) |
| 3.3 V rail error | ±1–2 % | Cancels *inside* the loopback fit (§2 of calibration.md) but shifts *absolute* accuracy of external signals by 3.3/V_rail − 1 — needs the DMM rail entry |
| ADC offset (incl. the ~30 mV ADC_AVDD bias effect, Pico datasheet §4.3 ≈ 0.9 % FS) | ≤ ~1 % FS | Yes (two-point cal) |
| ADC INL/DNL (datasheet §4.9.4) | ±1 LSB-ish | No (cal is linear) |
| Noise (ENOB 8.7) | 2.8 counts RMS | Partly (averaging) |
| Leakage (pin ≤ 1 µA, clamp ≈ 50 nA typ) | ≤ 101 mV worst / ~5 mV typ | Constant part: yes. Drift with temperature: no |
| Kickback/droop (§6) | ≤ 0.8 LSB ≤ 10 kHz FS | No (rate-dependent) |
| **Net spec** | **±2 % DC after cal (±1 % with rail entry), stable temperature** | |
