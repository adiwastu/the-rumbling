# Calibration Guide — Two-Point Gain/Offset

This walks through exactly what the web app's **Calibration** panel does, with
every formula derived. It matches the device commands in `docs/protocol.md`
(`cal gain`, `cal offset`, `cal save`, `cal get`, `cal reset`) and the wiring
in `hardware/wiring-guide.md` Part B.

---

## 1. What the device does with calibration

Per `protocol.md` §1.2, the firmware applies, sample by sample:

```
calibrated = clamp(round(raw · gain + offset), 0, 4095)
```

Frames carry **calibrated counts**. The contract: after calibration,

```
V_pin (volts) = counts · 3.3 / 4095
```

Calibration lives entirely **device-side at the ADC pin**. The front-end scale
(v1 ÷2, v2 slope/offset folding) is a property of the *hardware version* and is
applied by the web app (§8) — never baked into `gain`/`offset`.

## 2. The fixture: loopback

```
 generator OUT BNC centre ─── wire ─── scope IN BNC centre
 generator OUT BNC shell  ─── wire ─── scope IN BNC shell
```

Two facts make this fixture excellent and one makes it incomplete — all three
are worth understanding before pressing buttons.

**SHOW THE MATH — why the 3.3 V rail cancels out of the fit**

The generator's output and the ADC's reference are the *same rail*:

```
firmware duty:      d = V_req / 3300            (device assumes a 3.3 V rail)
generator output:   V_gen = d · V_rail
v1 front end:       V_pin = ratio · V_gen       (ratio ≈ 0.5, has resistor error)
ADC raw counts:     c = V_pin / V_rail · 4095
                    = ratio · (V_req/3300) · V_rail / V_rail · 4095
                    = ratio · V_req · 4095 / 3300      ← V_rail GONE
```

The rail drops out completely: raw counts depend only on the requested level,
the divider ratio and the ADC's own gain. Consequences:

1. **The two-point fit corrects divider-ratio error and ADC gain error**
   exactly, regardless of what the rail is doing.
2. **It cannot see rail error.** For an *external* signal V_x,
   c = ratio·V_x·4095/V_rail — the rail error survives calibration and shows
   up as `displayed = true · 3.3/V_rail`. With the rail 1.8 % high (3.36 V)
   everything external reads 1.8 % low. → §7: measure the rail once with a
   DMM and enter it in the app.
3. **Loopback self-consistency is free**: after cal, loopback readings are
   exact (better than 0.1 %) because both sides of the error cancel — that is
   what the verification step actually demonstrates.

## 3. The guided procedure (web app Calibration panel)

Run after `wiring-guide.md` Part B (loopback wired, device connected).

**Step 0 — clean slate.** Send `cal reset` (panel button). The device now
reports raw counts (gain = 1.0, offset = 0).

**Step 1 — low point.** Set generator: `gen wave dc`, level **500 mV**, `gen
on`. Let it settle (≥ 2 s), record the **mean raw counts c1** over ≥ 4096
samples (the panel's "record point 1" does the averaging; noise σ ≈ 2.8
counts → mean uncertainty < 0.1 count).

**Step 2 — high point.** Level **2500 mV**, record **mean raw counts c2**.

**Step 3 — the two-point fit.** Panel computes:

**SHOW THE MATH — deriving gain**

Calibration must make counts proportional to true pin voltage. For each point:

```
c1 · g + o = V1p · 4095 / 3.3
c2 · g + o = V2p · 4095 / 3.3
```

where `V_p = s · V_gen + b` is the front-end mapping (v1: s = 0.5, b = 0;
v2: s = 0.3197, b = 1.6493 — see `front-end-v2.md` §4). Subtract the two
equations (o drops out):

```
(c2 − c1) · g = (V2p − V1p) · 4095 / 3.3
g = (V2p − V1p) · 4095 / (3.3 · (c2 − c1))
```

Back-substitute into the first equation:

```
o = V1p · 4095 / 3.3 − c1 · g
```

> **Correction to the brief:** the brief's offset formula was
> `offset_counts = c1·gain − V1·4095/3.3` — that is the **negative** of the
> correct value (it would double a positive reading error instead of removing
> it). Correct: `offset = V1p·4095/3.3 − c1·gain`. Also, the brief's gain
> formula omitted the front-end scale: with generator-side voltages it must be
> `g = s·(V2 − V1)·4095 / (3.3·(c2 − c1))`.

For v1 (s = 0.5, points 500 mV / 2500 mV): `V2p − V1p = 1.000 V` and
`V1p·4095/3.3 = 310.23`, so the panel really computes:

```
g = 1240.91 / (c2 − c1)
o = 310.23 − c1 · g
```

**Worked example** (v1, deliberately imperfect hardware: divider ratio 0.497
instead of 0.5, rail 3.36 V, ADC gain 2 % high):

```
c1 = 1.02 · 0.497 · 500 · 4095/3300 = 314.5 counts   (ideal would be 310.2)
c2 = 1.02 · 0.497 · 2500 · 4095/3300 = 1572.7 counts (ideal 1551.1)

g = 1240.91 / (1572.7 − 314.5) = 1240.91/1258.1 = 0.98631
o = 310.23 − 314.5 · 0.98631   = 310.23 − 310.22 = +0.0 counts

check: g should equal s_nominal/(ratio·ADC_gain) = 0.5/(0.497·1.02) = 0.98631 ✓
(the 3.36 V rail appears nowhere — §2)
```

**Step 4 — program the device.** Panel sends, in this order:

```
cal gain 0.98631
cal offset 0.0        (negative values normal: e.g. cal offset -2.5)
cal save              (writes one 4 KiB flash sector; capture pauses briefly)
cal get               → OK gain=0.98631 offset=0.00000  (read-back check)
```

**Step 5 — verify.** Level **1500 mV**, read the mean:

```
expected counts = 0.5 · 1500 mV · 4095/3300 = 930.68   (v1: V_pin = 0.750 V)
pass: |mean − 930.7| ≤ 9.3 counts (1 %)
```

The worked example gives 930.7 — exact, because a two-point fit inverts any
*linear* error chain exactly between and around the two points; the residual
is only nonlinearity (ADC INL/DNL ±1 LSB-ish) and PWM duty quantization
(≤ 0.003 % in the DC mode's high-resolution duty, see §9). **Pass criterion:
≤ 1 % at 1.5 V.**

**Step 6 — done.** The panel shows the stored `gain`/`offset` from `cal get`.

## 4. Manual calibration without the panel

Same math, by hand, with any two known DC levels. A battery works as the
reference if you don't want to use the generator:

- 1.5 V AA cell → v1 pin voltage 0.75 V → expected 930.7 counts.
- Two points are still better than one; if you only have one known level,
  set `cal gain 1.0` and trim offset only:
  `o = 930.68 − c_measured` (fixes offset, leaves gain errors).

Example: measured mean at the battery = 921.0 → `o = 930.68 − 921.0 = +9.7`
→ `cal offset 9.7`, `cal save`.

## 5. What to expect after calibration

| Quantity | Value |
|---|---|
| DC accuracy, loopback (self-consistency) | ≤ 0.1 % |
| DC accuracy, external signals | ≤ 1 % with rail entered (§7); 1–2 % without (rail error) |
| Noise floor | 2.8 counts RMS (ENOB 8.7 typ, datasheet Table 587) → ±3 LSB flicker; 16× averaging → ~1 mV at input |
| Drift | BAT54S clamp leakage roughly doubles per +10 °C (Schottky); recalibrate after large temperature changes |
| Frequency response | flat per the compensated divider (v1) / buffer BW (v2); absolute amplitude near 10 kHz shaped by the generator filter (`generator.md` §4) |

v1 residual error budget after cal: ADC INL/DNL (±1 LSB-ish) + noise + leakage
drift → **±1 % at stable temperature, ±2 % absolute without the rail entry**.

## 6. When to recalibrate

- After flashing firmware **for the first time on a board** (flash sector may
  hold garbage).
- After switching front ends (v1 ↔ v2) — the device holds **one** cal pair;
  see §8.
- After a large temperature swing or a front-end component change.
- `cal reset` + `cal save` returns the device to gain 1.0 / offset 0.

## 7. The rail measurement (once, with a DMM)

The ADC reference on a stock Pico is the 3.3 V SMPS rail through a 201 Ω/2.2 µF
filter (Pico datasheet §4.3) — its accuracy "isn't great" (±1–2 %). Because of
the cancellation in §2, calibration cannot correct it. Do this once:

1. Pico running, USB connected (this is the operating condition — the rail
   sags a little under load).
2. DMM, DC volts, black probe on a GND pin, red on **pin 36 (3V3 OUT)**.
3. Enter the reading (e.g. **3.36 V**) into the app's *Rail voltage* field.
   The app then converts counts with `V_pin = counts·V_rail/4095`, which
   removes the last absolute error term.

## 8. Why v2 needs its front-end scale set in the app

The device-side calibration puts the ADC pin's *counts* right
(`V_pin = counts·3.3/4095`). But what the user wants is the **input** voltage,
and that mapping is hardware:

```
v1: V_in = V_pin / 0.5                      (divider, 2× restore)
v2: V_in = (V_pin − 1.6493) / 0.3197        (slope + offset folding)
v2, J2 open (high range): V_in = (V_pin − 1.9631) / 0.19028
```

The firmware has no idea which front end is attached — the protocol keeps
`gain`/`offset` device-side (per-volt-at-pin), so the app stores a
**hardware profile** (version, slope, offset, rail) and applies the folding
when displaying. Rules:

- Select the profile in the app before calibrating; the panel's expected
  counts (Step 3/5) come from that profile.
- **Changing J2 invalidates the profile** — switch the app to the high-range
  profile (or re-run the panel; the device-side cal does not change, only the
  app-side folding does).
- If strict accuracy matters for v2, refine the *app-side* constants with an
  external known DC (battery): after device cal, measure the battery, compare
  to the DMM reading, and nudge the profile slope/offset — the two-point
  device cal has already removed everything the device can see.

## 9. Implementation notes for the panel/firmware

- **DC duty resolution:** for `gen wave dc` the firmware should use a
  high-resolution duty mode (e.g. fixed N = 8 → TOP+1 = 15625, duty step
  3.3/15625 = 0.21 mV). Duty quantization error at the cal points is then
  ≤ 0.5/15625 = 0.003 % — invisible. (With the 1 kHz waveform settings'
  TOP+1 = 488 it would be ≤ 0.1 % — still passes, but why spend the budget.)
- `cal save` pauses capture (flash erase of one 4 KiB sector); the panel
  should `stop` first and restart after.
- The panel must run `cal reset` before Step 1, or the recorded "raw" counts
  already contain the old calibration.
- Keep a per-build log (gain, offset, rail, date, temperature) in
  `docs/test-results.md` — the drift column in §5 is only useful if you can
  compare across recalibrations.
