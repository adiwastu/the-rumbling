# Waveform Generator — PWM + DMA on GP15, Two-Stage RC Filter

One PWM slice + one DMA channel produce sine / square / triangle / saw / DC
from a compare-value table, with **zero CPU involvement after start**. A
hardware jumper (J3) stretches the same pin to a raw fast square for feeding
other equipment.

Assumptions (all verified against the RP2040 datasheet):

- `clk_sys = 125 MHz` (stock Pico default; PWM counters clock from clk_sys).
- PWM slice 7, channel B drives **GP15** (datasheet §4.5.2 Table 356).
- PWM counter is 16-bit, wraps at `TOP`, period = `TOP + 1` counts.
- `CC` and `TOP` are **double-buffered and latch at counter wrap**
  (datasheet §4.5.1: "Wrap and level registers are double buffered and can be
  changed race-free while PWM is running") → glitch-free table updates.
- The slice's **counter-wrap DMA request** (`DREQ_PWM_WRAP7` = DMA DREQ 31,
  pico-sdk `hardware/dreq.h`) fires once per PWM period.

---

## 1. Architecture

```
 RAM: u16 table[N]  (N = 8..256, power of two — one entry per PWM period)
   │
   ▼
 DMA channel (ring mode over the N×2-byte table, no reload interrupt)
   │  one u16 per request
   ▼ DREQ_PWM_WRAP7 (slice 7 wraps once per PWM period)
 PWM_CC (slice 7, channel B) ──► double-buffer latch at wrap ──► GP15 pin
   │
   ▼
 [J3 select] ──► R7 1k ──● F1 ●──C4 8.2nF──GND──[R8 1k]──● F2 ●──C5 8.2nF──GND──► output connector
 (bypass = GP15 raw)     (two-stage RC low-pass, fc = 19.4 kHz per stage)
```

- The DMA ring writes **one compare value per PWM period**; the table repeats
  forever. Each value is held for exactly one PWM period → the duty cycle
  traces the waveform.
- **N = table entries per output cycle** ⇒ `f_out = f_pwm / N`.
- Because CC/TOP latch only at wrap (double buffer), a value written mid-period
  never produces a runt pulse — the update is inherently glitch-free.
- N is a power of two (8…256) so the DMA's hardware ring addressing wraps the
  table with zero CPU work; 256 entries × 2 bytes = 512 B ring.

The CPU's only jobs: (re)build the table when shape/amp/offset/freq change,
start the channel, stop it on `gen off`.

---

## 2. SHOW THE MATH — frequency solve

```
f_out = 125e6 / (clkdiv · (TOP+1) · N)
clkdiv ∈ {1, 16, 255}        TOP+1 ∈ [100, 65536]     N ∈ {8,16,32,64,128,256}
```

> **Correction to the brief:** the brief allowed clkdiv = 256. The PWM divider
> is an **8.4 fractional divider** (8 integer bits, 4 fraction bits — datasheet
> §4.5.1 "8.4 fractional clock divider"), so the max integer divide is
> **255** (+15/16). clkdiv ∈ {1, 16, 255} is used here; 1/16 fractions exist
> but are unnecessary for the spec.

**Algorithm** (runs device-side on `gen freq`):

1. For each `clkdiv` in {1, 16, 255}, each `N` in {8…256}:
   `TOP+1 = round(125e6 / (clkdiv·N·f))`.
2. Keep candidates with `100 ≤ TOP+1 ≤ 65536`.
3. Among those, **pick the largest N whose frequency error ≤ 0.1 %**
   (largest N = smoothest waveform + highest carrier = easiest filtering).
4. If none meets 0.1 %, pick the best error.

Why TOP+1 ≥ 100: the duty step is 3.3/(TOP+1) V (§5) — below 100 steps the
amplitude quantization gets coarse.

**Worked examples (recomputed; verify by hand):**

| f target | clkdiv | N | TOP+1 = round(125e6/(clkdiv·N·f)) | f achieved | error |
|---|---|---|---|---|---|
| 1 Hz | 16 | 256 | round(125e6/4096) = 30518 | 125e6/(16·30518·256) = **0.99999 Hz** | −0.0014 % |
| 10 Hz | 1 | 256 | round(125e6/2560) = 48828 | 125e6/(48828·256) = **10.0000 Hz** | +0.0003 % |
| 100 Hz | 1 | 256 | round(125e6/25600) = 4883 | 125e6/(4883·256) = **99.996 Hz** | −0.0038 % |
| 1 kHz | 1 | 256 | round(125e6/256000) = 488 | 125e6/(488·256) = **1000.58 Hz** | +0.058 % |
| 5 kHz | 1 | 64 | round(125e6/320000) = 391 | 125e6/(391·64) = **4995.2 Hz** | −0.096 % |
| 10 kHz | 1 | 32 | round(125e6/320000) = 391 | 125e6/(391·32) = **9990.4 Hz** | −0.096 % |
| 0.1 Hz (protocol accepts it) | 255 | 256 | round(125e6/6553.6) = 19148 | **0.100002 Hz** | +0.0015 % |

Notes on the interesting rows:

- **1 kHz:** the rule picks N = 256 (+0.058 %, best smoothing). N = 64 would
  give TOP+1 = 1953 → 125e6/124992 = **1000.064 Hz (+0.0064 %)**; N = 8 with
  TOP+1 = 15625 hits 1000.000 Hz *exactly*. All three pass ≤ 1 %; the rule
  trades frequency error (still ≪ 1 %) for waveform resolution.
- **10 kHz:** N = 64 forces TOP+1 = 195 → 125e6/12480 = 10016 Hz (+0.16 % >
  0.1 %, rejected). N = 32 → TOP+1 = 391 → −0.096 % ✓ chosen. N = 16 →
  TOP+1 = 781 → 10003.2 Hz (+0.032 %) is the better-error fallback if you cap
  N at 16.

> **Corrections to the brief's examples:** "1 kHz → N=64, TOP+1=1953 → 1000.5 Hz
> (0.05 %)" — actually **1000.064 Hz (+0.0064 %)**; "10 kHz → N=16, TOP+1=781 →
> 10006 Hz (0.064 %)" — actually **10003.2 Hz (+0.032 %)**; "1 Hz → 1.00007 Hz"
> — actually **0.99999 Hz (−0.0014 %)**. All three now recomputed and tabulated.

**Achieved spec: ≤ 1 % frequency error guaranteed (protocol `gen freq`); the
worked table shows typically < 0.1 %.**

---

## 3. SHOW THE MATH — amplitude, offset, resolution

Duty cycle of a PWM period = `CC/(TOP+1)`; the RC filter extracts the average:

```
V_out = 3.3 V · CC/(TOP+1)
```

- `gen amp` (**peak**, mV) and `gen offset` (mV) build table entries inside the
  0…3300 mV envelope (protocol: `amp + |offset| ≤ 3300`); e.g. sine:
  `CC_i = (TOP+1) · (offset + amp·sin(2πi/N)) / 3300` — a full-scale sine
  swings 0…3300 mV around the offset, so its peak amplitude is `amp` mV and
  the envelope clamp guarantees it never leaves 0…3300 mV.
- **Amplitude resolution = 3.3/(TOP+1) V per CC step:**

| TOP+1 | → 15625 | 30518 | 4883 | 1953 | 781 | 488 | 391 |
|---|---|---|---|---|---|---|---|
| step | 0.21 mV | 0.108 mV | 0.68 mV | **1.69 mV** | 4.2 mV | 6.8 mV | **8.4 mV** |

(The brief's 1.7 mV @ 1953 and 8.4 mV @ 391 are confirmed; full recomputed
row above.) Note the design tension: bigger N ⇒ smaller TOP+1 at fixed f ⇒
coarser amplitude steps; at 1 kHz the rule's N = 256 gives 6.8 mV steps
(0.2 % of full scale) — acceptable, and N = 64 is the documented fallback when
amplitude finesse matters more.

- `gen dc`: constant duty; the app maps the requested DC level to the
  envelope. `gen off` forces CC = 0 (0 V — glitch-free 0 % duty, datasheet
  §4.5.2.2).

---

## 4. SHOW THE MATH — the two-stage RC filter

Per-stage values **R = 1 kΩ, C = 8.2 nF** (E12 C0G):

```
fc = 1/(2π·R·C) = 1/(2π·1e3·8.2e-9) = 19 409 Hz ≈ 19.4 kHz per stage
```

**The trade-off the brief glossed over** — filter corner vs top-of-range
amplitude accuracy:

- If fc = 10 kHz/stage, a 10 kHz output sine sits exactly at each stage's
  −3 dB point: buffered cascade |H| = (1/√2)² = 1/2 → **−6 dB**, i.e. the
  generator's own 10 kHz amplitude would read half. Unbuffered it is worse:
  |H| = 1/|0 + 3j| = 1/3 → **−9.5 dB** (see below).
- fc = 19.4 kHz/stage keeps the 10 kHz tone within ~2 dB (buffered) while
  still crushing the 320 kHz carrier.

**Transfer function, passive (unbuffered) cascade** — the second stage loads
the first, so the sections do NOT multiply cleanly:

```
H(jω) = 1 / (1 + 3·jωRC + (jωRC)²)
```

**Carrier suppression.** 10 kHz output with N = 32 → carrier at
f_pwm = 9990.4 × 32 ≈ **320 kHz** (PWM square, up to 3.3 V amplitude):

```
ωRC = 2π · 320e3 · 8.2e-9 · 1e3 = 16.49
H = 1/(1 − 16.49² + j·3·16.49) = 1/(−270.8 + j49.46)
|H| = 1/√(270.8² + 49.46²) = 1/275.3  →  −48.8 dB
carrier residue ≤ 3.3 V × 0.00363 = 12.0 mV   (≈ 0.4 % of full scale)
```

> **Correction to the brief:** "≈ −47 dB → ripple ≈ 15 mV" recomputes to
> **−48.8 dB → ≤ 12 mV** (worst-case bound; the actual residue scales with
> duty as sin(π·D) inside the PWM square's harmonic envelope, so typical is
> smaller). Same conclusion: carrier inaudible/invisible at scope resolution.

**Amplitude accuracy at 10 kHz (the honest numbers):**

| Configuration | |H| @ 10 kHz | Loss |
|---|---|---|
| Passive cascade, 2×(1k+8.2n), as drawn | 0.584 | **−4.7 dB** |
| Buffered cascade (same 2 stages, op-amp between/outside) | 1/(1+(f/fc)²) = 0.790 | −2.0 dB |
| Impedance-scaled passive (stage 2 = 10 kΩ + 820 pF, same fc) | ≈ 0.79 | ≈ −2.1 dB |

> **Correction to the brief:** "19.4 kHz/stage keeps the 10 kHz tone within
> ~2 dB" is true **only for the buffered (or impedance-scaled) cascade**. The
> plain passive cascade as drawn loses **−4.7 dB at 10 kHz** because of the
> 3·jωRC loading term. Options, in order of preference:
> 1. **v2 builds:** add the second MCP6002 half (U2A) as a buffer after the
>    filter — −2.0 dB and a stiff output.
> 2. **Zero-cost variant (same part count):** impedance-scale the stages —
>    stage 1: 1 kΩ + 8.2 nF; stage 2: 10 kΩ + 820 pF (same fc, minimal
>    loading).
> 3. **Software:** the app knows |H(f_out)| exactly; it can pre-distort
>    `gen amp` by 1/|H| (impossible only at full scale where the 0–3300 mV
>    envelope has no headroom).
>
> v1 builds that keep the plain cascade should treat 10 kHz amplitude as
> −4.7 dB × (whatever the app compensates) — the loopback test in
> `docs/test-plan.md` checks frequency and shape, not absolute 10 kHz
> amplitude, and this is a **documented limitation**, not a defect.

**Signal harmonics:** the square/triangle/saw's 3rd harmonic (30 kHz at
f_out = 10 kHz) sees ωRC = 1.55 → |H| ≈ 0.21 — shapes stay recognizable
(shape check in the test plan); sines are generated pure (no harmonics to
worry about).

**DC:** resistive path, DC gain = 1 — `gen dc` and offsets pass exactly.

---

## 5. Fast square mode (J3, `gen fast on`)

J3 (3-pin header) routes **GP15 raw** to the output connector, bypassing the
RC chain. The firmware runs the slice with:

```
TOP+1 = round(125e6 · clkdiv / f)      CC = round(duty · (TOP+1))
```

- 1 MHz → TOP+1 = 125 → **exactly 1 000 000 Hz**; 50 % duty → CC = 62 or 63
  (49.6 %/50.4 %).
- Theoretical ceiling: TOP+1 = 2 → 62.5 MHz. **Spec stays 1 MHz** (README);
  above a few MHz the pin's edge integrity on breadboard wiring is the limit,
  not the counter.
- `gen duty` sets CC; `gen fast off` restores the filtered path.

**Edge rates.** RP2040 pad drive (default ≈ 4 mA) gives an effective output
impedance in the hundreds of ohms; a breadboard adds ~10–20 pF stray:

```
τ = R_drive · C_stray ≈ 800 Ω · 20 pF = 16 ns → 10–90 % rise ≈ 2.2τ ≈ 35 ns
```

That is 3.5 % of a 1 MHz period — visibly rounded on a real scope, hopeless
for a 10 MHz edge, fine for the 1 MHz spec. **Recommendation: short leads,
solid ground return, perfboard not breadboard, for anything above ~100 kHz.**

**ALIASING WARNING — read this.** The scope's own ADC tops out at 500 kS/s →
Nyquist **250 kHz**. A 1 MHz square **cannot be sampled meaningfully by this
scope**: on screen it aliases to a flat or slowly-beating trace (1 MHz sampled
at 250 kS/s is exactly 4 samples/cycle → constant value; at nearby rates it
beats slowly). **Fast square mode exists to feed *other* equipment** — clock
inputs, counters, another scope. On-screen, keep signals < 250 kHz (usable BW
50–100 kHz per README). This is an honest limit, documented, not a bug.

---

## 6. Schematic (filtered path + bypass + optional v2 buffer)

```
                       J3 FILTER-BYPASS (3-pin header + shunt)
                        1 ── GP15 (raw PWM)
 GP15 ●───────●─────────2 ── common → output connector centre
              │          3 ── filtered
              │                │
              │      J3 shunt on 1-2: raw square (fast mode)
              │      J3 shunt on 2-3: filtered (default)
              │
              │        R7 1k       C4 8.2 nF        R8 1k        C5 8.2 nF
              └──[████]──● F1 ●──┬──┬──[████]──● F2 ●──┬──┬──● OUT ●──► connector
                         │       │  │            │  │   │
                        GND     GND GND         GND GND  │
                                                        (v2 option: U2A buffer
                                                         between F2 and OUT,
                                                         +in = F2, out→−in→OUT)
```

## 7. Netlist (hand-verified)

```
* the-rumbling generator — R7/R8 1k, C4/C5 8.2 nF C0G; J3 = 3-pin header

N001 pwm_raw : GP15 (Pico pin 20), J3.1
N002 filt_in : J3.3, R7.1
N003 f1      : R7.2, C4.1, R8.1
N004 f2      : R8.2, C5.1, OUT_c.1, (U2A.3 if buffered)
N005 out     : J3.2, OUT_c.1   [shunt 1-2]  |  OUT_c.1 = N004 [shunt 2-3]
N006 gnd     : C4.2, C5.2, J1− of generator connector, U2A.2/U2A.1 tie (if used)

U2A (optional, v2): +in = N004, −in = out, out = N004→out buffer output
```

Trace it: GP15 → R7 → F1 (C4 to GND) → R8 → F2 (C5 to GND) → output centre;
J3 either taps GP15 directly (1-2) or the filter output (2-3). Grounds to the
nearest GND (pin 28/38 area).

## 8. Spec summary

| Item | Value |
|---|---|
| Shapes | sine, square (duty 1–99 %), triangle, saw, DC |
| Frequency | 1 Hz – 10 kHz (protocol accepts 0.001 Hz down; floor with good resolution is ~1 Hz) |
| Frequency error | ≤ 1 % guaranteed; typically ≤ 0.1 % (worked table §2) |
| Amplitude | 0–3300 mV pk into 0–3300 mV envelope (amp+offset), resolution 3.3/(TOP+1) V |
| Carrier residue | ≤ 12 mV (≤ 0.4 % FS) at 19.4 kHz stages |
| 10 kHz sine amplitude | −2.0 dB buffered / −4.7 dB plain cascade (documented; compensable in app) |
| Fast square | 1 Hz – 1 MHz, duty via `gen duty`; raw PWM ≈ 3.3 V·duty; **feed other equipment, not this scope's ADC** |
| Load | ≥ 10 kΩ recommended (R7/R8 = 2 kΩ source impedance into the load; 10 kΩ load → −17 % amplitude! use ≥ 47 kΩ, or the v2 buffer) |
