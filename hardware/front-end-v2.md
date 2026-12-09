# Front End v2 — Bipolar ±5 V, 1 MΩ-class, DC Coupled (MCP6002)

v1's divider is positive-only and loads the circuit under test (200 kΩ). v2
adds one MCP6002 dual op-amp to get:

- **±5 V input range** (negative signals measured, not clamped away),
- **≈ 1.5 MΩ DC input impedance** (7.4× lighter loading than v1),
- **stiff, low-impedance drive into the ADC** (kills the v1 kickback/droop).

```
SAFETY: scope ground = laptop USB ground = possibly mains earth.
NEVER probe mains-connected circuits. Max input ±5 V (±7 V on the J2 high
range, positive side only to +7 V — see §6). See wiring-guide.md.
```

---

## 1. Circuit concept

A **weighted divider into a buffered bias node**, then a unity buffer:

```
V_in ──[R1a 1M]──[R1b 1M ‖ J2]──● X ●──┬──[R2a 470k]──● B ●── U1B buffer ◄── bias divider
                                │     │                                   (R5 13k / R6 36k)
                          D1 BAT54S   └────────── U1A unity buffer ──[R3 1k]──● P ●── GP26
                          (at node X)                                     │
                                                                          C2 100 nF
                                                                          │
                                                                         GND
```

- **Bias node B:** R5 = 13 kΩ from 3V3 to B, R6 = 36 kΩ from B to GND. U1B
  buffers B into a low-impedance reference **V_B**.
- **Signal network:** input → R1a (+ optional series R1b, bypassed by jumper
  J2) → node X → R2a → V_B. Node X sits at a weighted sum of V_in and V_B —
  always positive — and U1A buffers it, R3 + C2 feed the ADC exactly like v1.
- **Clamp:** BAT54S at node X (same orientation as v1: pin 3 junction to X,
  pin 1 to GND, pin 2 to 3V3).
- **U1 = MCP6002** (dual, rail-to-rail I/O, GBW 1 MHz, SR 0.6 V/µs): 1A = signal
  buffer (pins 1-2-3), 1B = bias buffer (pins 5-6-7), pin 8 VDD = 3V3 with
  100 nF decoupling (C3), pin 4 GND.

## 2. Schematic

```
                                J2 (RANGE)
                 R1a            ┌──┐ closed = R1b shorted
  IN(+) ●──[1M]──● M ●──[1M]────┤  │
                 │    │   R1b   └┬─┘
                 │    │          │
                 │    ● X ●──────┘
                 │    │ │ │
                 │    │ │ └──[470k R2a]──● B ●──● U1B.out (pin 7) ─┐
                 │    │ │                    │                        │
                 │    │ │   U1B: +in = pin 5 ◄┘   −in = pin 6 ◄───────┘
                 │    │ │
                 │    │ └──────────────────● U1A.+in (pin 3)
                 │    │                    │
                 │    │    U1A unity: out (pin 1) tied to −in (pin 2)
                 │    │                    │
                 │    │                   [1k R3]
                 │    │                    │
                 │    │                    ● P ●──● C2 100nF ●── GND ──► GP26 (pin 31)
                 │    │
                 │    ● D1.3 (junction)
                 │    ├── D1.2 (cathode end) ──► 3V3(OUT) pin 36
                 │    └── D1.1 (anode end)  ──► GND (AGND pin 33)
  IN(−) ●────────┴────────────────────────────► GND
                                        3V3 ●──[13k R5]──● B_raw ●──[36k R6]── GND
                                                             │
                                              U1B.+in ◄──────┘
                              C3 100 nF from U1 pin 8 (VDD) to GND
```

## 3. Netlist (hand-verified)

```
* the-rumbling front end v2 — MCP6002 DIP-8: 1=OUT-A 2=IN-A− 3=IN-A+
*                              4=VSS  5=IN-B+ 6=IN-B− 7=OUT-B 8=VDD

N001 input_hi : J1.1, R1a.1
N002 mid      : R1a.2, R1b.1, J2.1
N003 node_X   : R1b.2, J2.2, R2a.1, D1.3, U1.3
N004 vb_raw   : R5.2, R6.1, U1.5
N005 vb_buf   : U1.7, U1.6, R2a.2
N006 buf_out  : U1.1, U1.2, R3.1
N007 adc_pin  : R3.2, C2.1, Pico pin 31 (GP26/ADC0)
N008 gnd      : J1.2, R6.2, D1.1, C2.2, C3.2, U1.4, Pico pin 33/28 (GND)
N009 +3V3     : R5.1, D1.2, C3.1, U1.8, Pico pin 36 (3V3 OUT)

D1 = BAT54S: pin 3 junction → node X, pin 1 (anode end) → GND, pin 2 (cathode
end) → 3V3.  J2 default CLOSED (±5 V range).
```

---

## 4. SHOW THE MATH — transfer function

**Bias node.**

```
V_B = 3.3 V · R6/(R5+R6) = 3.3 · 36/49 = 3.3 · 0.7347 = 2.4245 V
Divider current = 3.3/(13k+36k) = 67 µA (U1B bias current ≈ pA — no loading)
```

**Signal network** (superposition; U1B makes V_B a stiff AC ground, U1A's
input draws ≈ pA):

```
V_X = V_in · R2a/(R1a+R2a) + V_B · R1a/(R1a+R2a)
    = V_in · 470/1470      + 2.4245 · 1000/1470
    = 0.31973 · V_in       + 1.64931 V
```

So **V_out = 1.649 + 0.320·V_in** (U1A is unity gain; R3 drops nothing at DC).

**SHOW THE MATH — end-point check**

```
V_in = +5 V : V_out = 1.649 + 0.31973·5 = 3.248 V  ✓ inside 0–3.3 V
V_in = −5 V : V_out = 1.649 − 1.5986    = 0.051 V  ✓ inside 0–3.3 V
```

**Rail clipping points:**

```
V_out = 3.3 V : V_in = (3.3 − 1.6493)/0.31973 = +5.163 V
V_out = 0 V   : V_in = (0   − 1.6493)/0.31973 = −5.158 V
```

⇒ **±5.16 V** input span; the ±5 V spec leaves the MCP6002's rail swing margin
(VOH/VOL within ~10–40 mV of the rails, load-dependent).

> **Correction to the brief:** the brief said rails at "−5.09 V (V_out = 3.3)
> and +5.16 V (V_out = 0)" — both the sign mapping and −5.09 are wrong.
> V_out = 3.3 V is the **positive** clip (+5.16 V), V_out = 0 is the **negative**
> clip (−5.16 V); both magnitudes are 5.16 V.

**App-side folding.** The device-side calibration only ever sees pin counts
(protocol §1.2). The web app stores the hardware version's constants
(slope a = 0.3197, offset b = 1.6493) and reports
`V_in = (V_pin − b)/a`. See `docs/calibration.md` §8.

---

## 5. SHOW THE MATH — input impedance and loading

DC path from the input: R1a → node X → R2a → V_B (stiff, buffered). So

```
Z_in = R1a + R2a ≈ 1 MΩ + 470 kΩ ≈ 1.47 MΩ     (call it ≈ 1.5 MΩ)
```

Up to U1B's closed-loop bandwidth (~1 MHz) this is frequency-independent.

> **Note vs the brief:** the brief's "1 MΩ input impedance" is approximated by
> the series path — the honest number is **≈ 1.47 MΩ**. A strict 1 MΩ would
> need an inverting stage (which flips the signal polarity — worse) or a
> third resistor network; the non-inverting divider is worth the 1.47 MΩ.

Loading table (fraction read = Z_in/(Z_in+R_s)):

| R_s | Fraction read | Error | v1 (200 kΩ) for comparison |
|---|---|---|---|
| 1 kΩ | 0.9993 | −0.07 % | −0.5 % |
| 10 kΩ | 0.9932 | −0.7 % | −4.8 % |
| 100 kΩ | 0.9363 | **−6.4 %** | −33 % |
| 1 MΩ | 0.5951 | **−40 %** | −83 % |
| 1 MΩ with ×10 probe (9 MΩ probe arm + 1.47 MΩ scope = 10.47 MΩ series path) | 10.47/11.47 = 0.913 | −9 % | −2 % |

Standing rule unchanged: **×10 probe for sources ≳ 10 kΩ**; and with v2 a ×10
probe helps less than on v1 because our own Z_in eats into the probe's 9 MΩ
arm — for high-Z work prefer v1 + ×10 probe, or v2 for low-Z bipolar signals.

---

## 6. SHOW THE MATH — the second range (J2) and why "switch R2a" fails

**Goal:** a bigger range. Naive idea from the original brief: open J2 to make
R2a effectively 1 MΩ. Compute it:

```
slope  = R2a/(R1a+R2a) = 1M/(1M+1M)      = 0.500
offset = V_B · R1a/(R1a+R2a) = 2.4245·0.5 = 1.2122 V
clip + : (3.3 − 1.2122)/0.5 = +4.176 V
clip − : (0    − 1.2122)/0.5 = −2.424 V
```

Range **shrinks** to +4.2/−2.4 V and becomes asymmetric — the wrong direction
entirely. Bigger range needs a *smaller* slope, i.e. a **bigger top resistor**.

**Correct approach: J2 parallels R1b (1 MΩ) which sits in series with R1a.**

- J2 **closed** (R1b shorted): top = 1 MΩ → the §4 network → ±5.16 V.
- J2 **open** (R1b in circuit): top = 2 MΩ:

```
slope  = 470k/(2000k + 470k) = 470/2470 = 0.19028
offset = V_B · 2000/2470 = 2.4245 · 0.80972 = 1.9631 V
clip + : (3.3 − 1.9631)/0.19028 = +7.026 V
clip − : (0    − 1.9631)/0.19028 = −10.32 V
```

> **Correction to the brief:** the brief's high-range numbers (slope 0.1688,
> offset 2.015 V, ±7.7 V) are wrong: slope = **0.1903**, offset = **1.9631 V**,
> and the span is **asymmetric: −10.3 V … +7.0 V** (negative side has more
> headroom because the bias point stays at 1.963 V while the slope halves).
> Document conservatively as a **±7 V safe range** for symmetric signals; the
> app's J2 profile uses slope 0.1903 / offset 1.9631.

**Overdrive survival (both ranges).** The clamp + 1 MΩ are the protection:

```
+30 V at input, node X clamped at 3.6 V:
  I = (30 − 3.6)/1 MΩ = 26.4 µA   (≤ 30 µA, brief's bound holds)
  P_R1a = (26.4 µA)² · 1 MΩ = 0.70 mW  — nothing heats
```

Node X is clamped to −0.3 … 3.6 V; U1A and the ADC pin stay inside their rails.
The clamp diodes' 30 V reverse rating is never exceeded (they only ever see
≈ 3.3 V reverse bias). Sustained ±30 V is safe; mains is not.

---

## 7. SHOW THE MATH — op-amp limits (MCP6002)

| Parameter | Datasheet | Consequence |
|---|---|---|
| GBW 1 MHz | noise gain of unity buffer = 1 | closed-loop BW ≈ 1 MHz — flat across the scope's 50–100 kHz usable band |
| SR 0.6 V/µs | full-scale sine at the output has V_pk = 1.65 V | f_max = SR/(2π·V_pk) = 0.6e6/(2π·1.65) = **57.9 kHz** ✓ above the 50–100 kHz usable BW (above ~58 kHz a full-scale sine slews soft — another reason for the README's BW cap) |
| V_OS ≤ ±4.5 mV max | two buffers in the path (1A direct, 1B scaled by 1000/1470 = 0.68) | ≤ 4.5 + 4.5·0.68 ≈ 7.6 mV at the output ≈ **24 mV input-referred ≈ 0.5 % FS** — constant, **removed by calibration** |
| I_B ≈ 1 pA typ | through R1a 1 MΩ | ≤ 1 µV…(max spec ~100 pA) → ≤ 100 µV — negligible |
| 1 % resistors | gain error | worst case ±1.4 % (below) — **removed by calibration** |

**SHOW THE MATH — worst-case resistor gain error (1 % parts):**

```
G' (R1a −1 %, R2a +1 %) = 470·1.01/(1000·0.99 + 470·1.01) = 474.7/1464.7 = 0.32407 → +1.37 %
G' (R1a +1 %, R2a −1 %) = 470·0.99/(1000·1.01 + 470·0.99) = 465.3/1475.3 = 0.31540 → −1.36 %
```

(≈ the brief's ±1.3 %, recomputed at ±1.4 %.) The bias-divider tolerance adds
±~1 % to the *offset* term (±20 mV at the output ≈ ±60 mV input-referred).
All constant terms vanish in the two-point calibration; what remains is
nonlinearity + drift → **±1 % after cal** matches v1.

---

## 8. SHOW THE MATH — ADC kickback with a buffered source

Same reservoir as v1: R3 = 1 kΩ + C2 = 100 nF at GP26. Differences from v1:

- **Refill path:** node X is driven by U1A (output impedance ≈ 50–100 Ω at HF,
  datasheet-grade for MCP6002 into a capacitive-ish load with R3 isolating it —
  stable). Total refill R ≈ 1.1 kΩ:

  ```
  sustained droop at 10 kHz full-scale sine (C_s = 3 pF):
  d = 4·f·A·C_s·R = 4·10⁴·1.65·3e-12·1.1e3 = 0.22 mV   (v1: 10 mV — ~46× better)
  ```

- **Transient kick** is identical (C2 supplies it): ≤ 99 µV = 0.12 LSB.
- **Stability note:** R3 isolates C2 from the op-amp output — the classic
  capacitive-load fix; with R3 ≥ 1 kΩ the MCP6002 (60° phase margin class) is
  stable with 100 nF on the far side. Keep R3 where it is; don't "improve" it
  to 0 Ω.

## 9. Decoupling and layout notes

- **C3 = 100 nF X7R** from U1 pin 8 (VDD) to pin 4 (GND), ≤ 10 mm from the pin.
- U1A/U1B inputs' traces short; ground return via AGND (pin 33).
- C2 at the Pico pin, exactly as v1 (≤ 15 mm from pin 31).
- On perfboard: socket the MCP6002, keep R1a/R1b/R2a leads short (they are the
  input impedance — breadboard leakage/parasitics distort high-Z work; v2 is
  meant to be soldered).

## 10. When to choose v2 vs v1

| | v1 | v2 |
|---|---|---|
| Range | 0–6.6 V, positive only | ±5 V (±7 V high range) |
| Input impedance | 200 kΩ | ≈ 1.47 MΩ |
| Parts | 2 R + 2 C + 1 clamp | + 5 R, 1 C, 1 op-amp, socket, J2 |
| Kickback/droop @ 10 kHz FS | ≤ 10 mV | ≤ 0.22 mV |
| DC accuracy after cal | ±1 % (±2 % absolute w/o rail entry) | same |
| Best for | logic levels, rails, batteries, high-Z work with a ×10 probe | op-amp outputs, audio bipolar signals, low-Z sources |
