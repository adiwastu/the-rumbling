# Release Notes — the-rumbling

## v1.0.0

**The ground shakes. Your signal shows up on screen.**

A single-channel 0–6.6 V (v1) or ±5 V (v2) USB oscilloscope plus 1 Hz–10 kHz signal
generator on a Raspberry Pi Pico, displayed and controlled by a browser app over Web
Serial. No server, no cloud, no drivers.

### Highlights

- **Firmware** (Pico SDK, C): free-running ADC + DMA ring capture to 500 kS/s,
  software trigger (auto/normal/single/off-roll, rise/fall, hysteresis),
  pre/post-trigger frames, PWM+DMA waveform generator, flash calibration, TinyUSB
  CDC that never blocks the capture path.
- **Web app** (Vite + TypeScript, vanilla): canvas trace on a 10×8 grid at 60 fps,
  full measurement set, time/voltage cursors, persistence display, roll mode,
  PNG/CSV export, guided calibration, generator panel — all against a
  `Transport` interface with a `MockTransport` so the entire UI runs without
  hardware and is unit-testable (Vitest).
- **Protocol v1** (`docs/protocol.md`): ASCII commands in, CRC-16/CCITT-FALSE
  framed binary out. Forward-scanning parser resyncs after corrupt frames and
  counts errors in the UI.

### Corrections made to the original brief

The brief was checked against the RP2040 datasheet and basic circuit theory before
building. Where it was wrong or self-contradictory, the design was fixed and the
reason documented:

1. **Generator pacing changed.** The brief said "played into the PWM compare
   register by DMA, **paced by a DMA timer**". Pacing by an independent timer
   writes `CC` mid-period and races the hardware's wrap-time latch; the RP2040 PWM
   `CC`/`TOP` registers are double-buffered and transfer at counter wrap (datasheet
   §4.5). We pace the DMA with **`DREQ_PWM_WRAP`** instead: exactly one compare
   update per PWM period, latched at wrap, glitch-free by construction.
2. **v1 front end needed a compensation capacitor.** The brief's "100 nF at the ADC
   pin" plus the 100 kΩ/100 kΩ divider form an uncompensated divider whose pole is
   1/(2π·(R1‖R2)·C2) ≈ **31.8 Hz** — as specified, the scope would not even see its
   own generator's 1 kHz output. Fixed with the classic compensated-divider fix:
   100 nF across the top resistor (`R1·C1 = R2·C2`), making the attenuation
   frequency-independent. Math in `hardware/front-end-v1.md`.
3. **Generator filter revised, with an honest roll-off budget.** A two-stage
   10 kHz filter attenuates a 10 kHz sine by ~6 dB; stages were moved to
   ~19.4 kHz (R=1k, C=8.2 nF). Careful cascade math (`hardware/generator.md` §4)
   shows the **passive** two-stage still loses −4.7 dB at 10 kHz from the
   inter-stage loading term (3·jωRC); v2's op-amp buffer (or an impedance-scaled
   second stage) recovers most of it, and the PWM carrier is suppressed ≈ −49 dB
   (≤ ~12 mV ripple). The doc presents all three options with numbers.
4. **`cal get`, `trig pos`, and `gen fast` commands added** to protocol v1 —
   without `cal get` the host cannot show corrected volts; `trig pos` makes
   "trigger at screen center" configurable as the brief describes; `gen fast`
   drives the brief's fast-square stretch mode.
5. **v2 front end polarity fixed by topology.** The obvious single-supply
   op-amp level shifter (inverting summer) produces an *inverted* waveform on
   screen. v2 uses a weighted passive divider into a unity-gain buffer, which is
   non-inverting and simpler: `V_out = 0.3197·V_in + 1.6493 V`, ≈1.47 MΩ input,
   ±5 V range, hard clip at ≈ +5.16/−5.16 V. Full math (including the
   J2-open high-range mapping, −10.3…+7.0 V) in `hardware/front-end-v2.md`.
6. **USB bandwidth honesty.** Full-speed USB (12 Mbps) cannot sustain 500 kS/s of
   continuous frames plus overhead indefinitely. The firmware drops rather than
   blocks (per the brief) and counts drops; the app surfaces both device-reported
   drops and host-side sequence gaps. Rule of thumb in the docs: ≤ 250 kS/s for
   continuous streaming, 500 kS/s fine for single-shot 4096-sample frames
   (~8.2 ms of bus time).
7. **1 MHz fast square is generate-only.** The ADC's Nyquist limit is 250 kHz, so
   the scope *cannot* display its own 1 MHz square un-aliased. Documented in
   `hardware/generator.md`; the mode exists for feeding other equipment.
8. **Verified as correct from the brief** (no change): 500 kS/s max ADC rate
   (48 MHz USB PLL ÷ 96-cycle conversion), ~9 effective bits, 0–3.3 V pin limits,
   2×100 kΩ divider ratio, BAT54S clamp suitability (its series pair orientation
   is explained in the hardware doc), VID 0x2E8A, power-of-two DMA ring
   requirement, CRC-16/CCITT-FALSE parameters, frame length 128–4096.

### Known limitations

- Real ADC bandwidth ≈ 50–100 kHz and ENOB ≈ 9 bits — stated in the About panel.
- Continuous streaming above ~250 kS/s can outrun full-speed USB → dropped frames
  (counted, never blocks).
- v1 input impedance is 200 kΩ (||~50 nF compensated) — use a ×10 probe for
  high-impedance sources.
- Scope ground is laptop USB ground. **Never probe mains-connected circuits.**
- 1 MHz generator square aliases on the scope's own screen (ADC Nyquist 250 kHz).

### Upgrade / build

See `firmware/README.md` and `webapp/README.md`. Protocol version is 1; both
sides check it at `hello`.
