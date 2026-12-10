# Bill of Materials — the-rumbling hardware

Two builds:

- **v1 minimal** — the default: divider front end + generator, built on a
  breadboard. ~10 components + Pico + connectors.
- **v2 full** — v1 parts *plus* the bipolar front end (MCP6002), built on
  perfboard (soldered — high-impedance nodes hate breadboards).

> **Ordering note.** Part numbers below are current-as-of-writing examples;
> distributor stock moves, so treat the MPNs as search keys on Digi-Key/Mouser/
> LCSC ("search by MPN") rather than guaranteed links. Prices are rough USD
> unit prices for small quantities. Where a substitution is fine, the
> *requirement* column is what must be respected — it is the requirement, not
> the example MPN, that this BOM guarantees.

## 1. v1 minimal build

| # | Ref | Part | Requirement | Example MPN (verify) | Qty | ≈$ | Subsystem |
|---|---|---|---|---|---|---|---|
| 1 | — | Raspberry Pi Pico (or Pico H) | RP2040, 3.3 V logic, headers soldered | Raspberry Pi **SC0917** (Pico H, pre-soldered) or **SC0915** + hand-solder headers | 1 | 4–5 | core |
| 2 | R1 | 100 kΩ resistor | metal film, **1 %**, 1/4 W axial | Yageo **MFR-25FBF52-100K** | 1 | 0.10 | front end v1 |
| 3 | R2 | 100 kΩ resistor | metal film, **1 %**, 1/4 W axial | Yageo **MFR-25FBF52-100K** | 1 | 0.10 | front end v1 |
| 4 | R3 | 1 kΩ resistor | metal film 1 % (5 % works) | Yageo **MFR-25FBF52-1K** | 1 | 0.10 | front end v1 |
| 5 | C1 | 100 nF capacitor | **C0G/NP0, ±5 %**, ≥ 50 V, radial or leaded | TDK **FG28C0G1H104JNT06** or Kemet **C330C104J5G5TA** | 1 | 0.40 | front end v1 — **do not substitute X7R** |
| 6 | C2 | 100 nF capacitor | X7R, 50 V, radial (reservoir — tolerance uncritical) | Kemet **C315C104M5U5TA** or any radial 100 nF X7R | 1 | 0.15 | front end v1 |
| 7 | D1 | BAT54S | **series** Schottky pair, SOT-23 | onsemi **BAT54S-7-F** (or Vishay BAT54S) | 1 | 0.30 | front end v1 |
| 8 | — | SOT-23 → DIP adapter | 3-pin, for breadboarding D1 | generic "SOT-23 to DIP adapter PCB" (or substitute two axial 1N5819, see note) | 1 | 0.50 | front end v1 |
| 9 | R7 | 1 kΩ resistor | metal film 1 % (5 % works) | Yageo **MFR-25FBF52-1K** | 1 | 0.10 | generator |
| 10 | R8 | 1 kΩ resistor | metal film 1 % (5 % works) | Yageo **MFR-25FBF52-1K** | 1 | 0.10 | generator |
| 11 | C4 | 8.2 nF capacitor | **C0G/NP0, ±5 %**, 50 V, radial (E12 value) | TDK **FG28C0G1H822JNT06** or Kemet **C315C822J1G5TA** | 2 (C4, C5) | 0.40 ea | generator |
| 12 | J3 | 3-pin header 2.54 mm + shunt | straight breakaway | generic (e.g. Wurth 61300311121) + shunt | 1 | 0.30 | generator |
| 13 | J1 | Input connector | 1× BNC chassis jack, solder-lug/PCB — *any panel BNC works* | Amphenol RF **031-1521** (verify footprint) or generic solder-lug BNC | 1 | 1–3 | connectors |
| 14 | OUT | Generator connector | 1× BNC chassis jack (same as J1) | as above | 1 | 1–3 | connectors |
| 15 | — | Banana/binding post alternative to BNC | 2× 4 mm solder-lug sockets + leads | any chassis banana pair | 2 | 0.50 ea | connectors (alt) |
| 16 | — | Breadboard + jumpers | 830-tie-point, 22 AWG solid jumper kit | generic | 1 | 6 | build |
| 17 | — | Input lead | coax/braid (RG174 or salvaged RCA cable), BNC male one end, croc clips other | any | 1 | 3 | build |

**D1 through-hole alternative:** two discrete axial Schottky diodes
**1N5819-TP** (Micro Commercial) wired as the series pair (D_low anode→GND,
junction→node A, D_high cathode→3V3) replaces the BAT54S + adapter exactly.
V_F differs by < 100 mV at our µA currents; clamp thresholds shift
accordingly (≈ −0.3 V / +3.6 V → ≈ −0.25 V / +3.55 V). No other changes.

## 2. v2 additions (build on top of v1's generator; front end replaces v1's)

| # | Ref | Part | Requirement | Example MPN (verify) | Qty | ≈$ | Subsystem |
|---|---|---|---|---|---|---|---|
| 18 | U1 | MCP6002 dual op-amp | RRIO, GBW 1 MHz, **DIP-8** for socketed build | Microchip **MCP6002-I/P** (DIP-8); **MCP6002-I/SN** (SOIC-8) if you can solder SMD | 1 | 0.50 | front end v2 |
| 19 | — | 8-pin DIP socket | soldered build | generic | 1 | 0.10 | front end v2 |
| 20 | R1a | 1 MΩ resistor | metal film **1 %** (ratio-critical with R2a) | Yageo **MFR-25FBF52-1M** | 1 | 0.10 | front end v2 |
| 21 | R1b | 1 MΩ resistor | metal film **1 %** | Yageo **MFR-25FBF52-1M** | 1 | 0.10 | front end v2 (J2 range) |
| 22 | R2a | 470 kΩ resistor | metal film **1 %** (ratio-critical) | Yageo **MFR-25FBF52-470K** | 1 | 0.10 | front end v2 |
| 23 | R5 | 13 kΩ resistor | metal film **1 %** (E24 value) | Yageo **MFR-25FBF52-13K** | 1 | 0.10 | front end v2 |
| 24 | R6 | 36 kΩ resistor | metal film **1 %** (E24 value) | Yageo **MFR-25FBF52-36K** | 1 | 0.10 | front end v2 |
| 25 | C3 | 100 nF capacitor | X7R, 50 V, radial (op-amp decoupling) | same as C2 | 1 | 0.15 | front end v2 |
| 26 | J2 | 2-pin header + shunt | 2.54 mm (RANGE jumper across R1b) | generic | 1 | 0.20 | front end v2 |
| 27 | U2 (opt) | MCP6002 | second half used as generator output buffer (§ generator) | Microchip **MCP6002-I/P** | 1 | 0.50 | generator (v2 option) |
| 28 | — | Perfboard | 2.54 mm pitch, ≥ 7×9 cm | generic FR4 or phenolic | 1 | 3 | build (v2) |

**Reuse from v1:** R3, C2, D1 (+ adapter or the 1N5819 pair), connectors,
Pico, generator parts are identical in v2 (the same net names are reused in
`front-end-v2.md`).

## 3. Consumables / bench minimum

| Item | Notes |
|---|---|
| DMM with continuity + DC mV | for every check in `wiring-guide.md`; also the one-time 3.3 V rail measurement (`calibration.md` §7) |
| Solder, flux, side cutters, desoldering braid | v2 perfboard |
| 22 AWG solid wire + stranded hook-up wire | breadboard / interconnects |
| Heat-shrink or spaghetti tubing | over the BAT54S adapter legs (adjacent pins are different nets) |
| AA battery (1.5 V) | manual calibration reference (`calibration.md` §6) |
| USB-A ↔ micro-B cable | data-capable (not charge-only!) |

## 4. What tolerance actually matters

| Part | Tolerance | Why |
|---|---|---|
| R1, R2 (v1 divider) | 1 % | sets the ×2 scale; 1 % → ±1 % scale error (cal absorbs it, but start honest) |
| C1 (compensation) | **C0G ±5 %** | HF/flatness tilt; X7R drifts + is voltage-dependent → do not substitute |
| C4, C5 (filter) | **C0G ±5 %** | sets fc = 19.4 kHz; X7R would drift fc (amplitude table wrong) |
| C2, C3 | any X7R | reservoir/decoupling — value uncritical, bigger is fine |
| R1a, R2a (v2) | 1 % **same brand/batch** | the 0.3197 slope is their *ratio*; matching batch cancels drift |
| R5, R6 (v2 bias) | 1 % | sets V_B = 2.4245 V (cal absorbs constant error) |
| R3, R7, R8 | 5 % fine | R3 = kickback isolation (value ≫ precision); R7/R8 set filter impedance with C4/C5 |
| D1 | BAT54S or 2× 1N5819 | clamp thresholds shift < 100 mV — cal absorbs |
| Pico | stock only | ADC reference = the SMPS 3.3 V rail (see `pinmap.md` §4); clones with different regulators change the noise picture |

## 5. Notes on specific parts

- **Perfboard builders:** open `hardware/perfboard-layout.html` for the
  placement diagram (2D + isometric) with the wiring plan; diodes are listed
  as BAT54S for a PCB — on 2.54 mm perfboard use **2 x 1N5819 (DO-41)** instead,
  same clamp topology. J1/J4 are 2-pos 5.08 mm terminal blocks.


- **Yageo MFR-25FBF** = the MF 1/4 W metal-film axial series (250 mW, 1 %,
  50 ppm/°C). Any vendor's 1 % metal film in 1/4 W is equivalent.
- **BAT54S pinout gotcha** — see `front-end-v1.md` §7: pin 3 is the *series
  junction*, not a common terminal. This is the single most likely build error.
- **BNC jack:** any through-hole/chassis BNC is fine for ≤ 1 MHz. Amphenol
  031-1521 is a common PCB-mount choice but footprint/leg style varies — order
  after checking the leg type you want (solder lug vs PCB pin). Banana posts
  are an acceptable substitute for sub-100 kHz bench use.
- **Pico H (SC0917)** ships with headers pre-soldered — recommended for the
  breadboard build. The base SC0915 needs 2×20 pins of 2.54 mm male header
  soldered (note the symmetric 20+20 layout, not 1×40 straight).
