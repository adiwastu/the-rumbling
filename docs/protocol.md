# The Rumbling — USB Protocol Specification

- Protocol version: **1**
- Firmware name: `the-rumbling`
- Transport: USB CDC-ACM serial (TinyUSB), VID `0x2E8A` (Raspberry Pi Ltd),
  PID `0x000A` (PiCDC, the SDK's standard CDC PID), product string
  **"The Rumbling Scope"**.
- Baud rate is ignored (USB CDC has no real baud), but the host may set any value.

All integers on the wire are **little endian** unless stated otherwise.

---

## 1. Host → device: ASCII text lines

The host sends **ASCII commands, one per line, terminated by a single `\n` (LF)**.
Empty lines are ignored. Lines longer than 127 characters are treated as a
`bad_command` error. Whitespace between tokens is a single space; leading/trailing
whitespace is tolerated. Numeric arguments are decimal (frequency may contain a
fractional part, e.g. `gen freq 1000.5`). The device parses commands and replies
asynchronously — the reply to a command always precedes any data frames caused by it.

The device never sends unprompted plain ASCII; **all** device→host traffic is binary
frames (text replies are just frames of type 2 — see below).

### 1.1 Commands

| Command | Arguments | Effect |
|---|---|---|
| `hello` | — | Reply: `OK name=the-rumbling fw=<version> protocol=1` |
| `rate <Hz>` | 1000…500000 | Set ADC sample rate. The device snaps to the nearest exactly representable rate and replies with it: `OK rate=<actual>` |
| `len <samples>` | power of two, 128…4096 | Samples per frame (pre-trigger + post-trigger) |
| `trig mode <auto\|normal\|single\|off>` | | `off` = roll/continuous streaming, no trigger |
| `trig edge <rise\|fall>` | | Trigger edge direction |
| `trig level <counts>` | 0…4095 | Trigger threshold in raw ADC counts |
| `trig pos <percent>` | 0…90 | Trigger position inside the frame, in percent (default 50 → trigger at screen center). Pre-trigger = pos% of `len` |
| `run` | — | Start continuous capture (auto/normal re-arm after every frame; `off` streams continuously) |
| `stop` | — | Stop capture |
| `single` | — | Arm for exactly one frame, then stop (works from any mode) |
| `gen wave <sine\|square\|tri\|saw\|dc>` | | Generator shape |
| `gen freq <Hz>` | 0.001…1000000 | Generator frequency. The table generator is spec'd **1…10000 Hz** (1 Hz floor with good amplitude resolution); values above 10 kHz are accepted for the `gen fast` stretch mode only. Sub-Hz values are accepted but snapped to the representable grid; the reply always includes the actual frequency |
| `gen amp <mV>` | 0…3300 | Generator **peak** amplitude in millivolts |
| `gen offset <mV>` | −1650…1650 | Generator DC offset in millivolts. Device clamps `amp + |offset|` to the 0…3300 mV envelope |
| `gen duty <percent>` | 1…99 | Duty cycle for `square` (default 50); ignored by other shapes |
| `gen on` | — | Generator output enabled |
| `gen off` | — | Generator output drives 0 V (offset released to 0) |
| `gen fast <on\|off>` | — | **Stretch feature.** Fast square mode: raw PWM slice square wave on GP15, RC filter bypassed (hardware jumper). Frequency up to 1 MHz, amplitude fixed ≈ 3.3 V·duty |
| `cal gain <f>` | e.g. `1.000123` | Set gain correction factor (not persisted until `cal save`) |
| `cal offset <f>` | e.g. `-2.5` | Set offset correction in ADC counts (not persisted until `cal save`) |
| `cal save` | — | Write gain+offset to flash (erases one 4 KiB flash sector; capture pauses briefly) |
| `cal get` | — | Reply: `OK gain=<f> offset=<f>` |
| `cal reset` | — | Gain = 1.0, offset = 0 (does not write flash until `cal save`) |

### 1.2 Corrections applied by calibration

For every sample, the firmware applies:

```
calibrated = clamp(round(raw * gain + offset), 0, 4095)
```

Frames therefore always carry **calibrated 12-bit counts**. The frame's `vref_mV`
field converts counts to volts at the ADC pin: `V_pin = counts / 4095 * vref_mV / 1000`.
The front-end scale factor (v1: ×2 divider, v2: ÷0.32 gain with −1.65 V offset
folding) is a property of the *hardware version*, stored in the web app, not in the
device — see `docs/calibration.md`.

### 1.3 Replies

Every command produces exactly one **type-2 (text) frame** whose payload is ASCII:

- Success: `OK` optionally followed by ` key=value` pairs.
- Failure: `ERR <reason>`, reasons include:
  - `ERR bad_command` — unknown command or malformed line
  - `ERR bad_value <what>` — argument out of range or wrong type
  - `ERR not_armed` — `single` issued but device cannot arm (never happens in practice)
  - `ERR busy` — flash operation conflict (device stops capture first, so rare)

The text payload has **no trailing newline** inside the frame.

### 1.4 Exactly representable sample rates

`ADC` sample rate = 48 MHz ÷ ((1 + `ADC_DIV.INT`) × 96), `ADC_DIV.INT` = 0…65535.
Exactly representable rates (no error) that the app uses:

| Rate (S/s) | ADC_DIV.INT |
|---|---|
| 1000 | 499 |
| 2000 | 249 |
| 5000 | 99 |
| 10000 | 49 |
| 20000 | 24 |
| 50000 | 9 |
| 100000 | 4 |
| 250000 | 1 |
| 500000 | 0 |

Other rates are snapped to `INT = round(48e6 / (96·rate)) − 1` (error < 1/`INT`),
and the reply reports the actual rate.

---

## 2. Device → host: binary frames

The device emits a continuous byte stream of framed messages. The host maintains a
parser that **scans for the magic value** — this makes resync after corruption
trivial.

### 2.1 Frame layout

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0 | 2 | magic `u16` = `0x5AA5` | On the wire: bytes `A5 5A` (little endian) |
| 2 | 1 | type `u8` | 1 = data, 2 = text reply, 3 = status |
| 3 | 1 | flags `u8` | bit0 = roll (continuous stream, no trigger), bit1 = calibration applied, bits 2–7 reserved (0) |
| 4 | 2 | seq `u16` | Wraps 0xFFFF → 0. Data frames and status frames have independent counters |
| 6 | 2 | payload length `u16` | Bytes of payload, max 8202 |
| 8 | *n* | payload | See below |
| 8+n | 2 | crc16 `u16` | **CRC-16/CCITT-FALSE** (poly 0x1021, init 0xFFFF, no reflect, no final xor) computed over bytes from **offset 2 (type) through the end of the payload**. The magic bytes are *not* included. Stored little endian |

Minimum frame size: 10 bytes (empty payload).

### 2.2 CRC-16/CCITT-FALSE reference

```text
crc = 0xFFFF
for each byte b in (type, flags, seq_lo, seq_hi, len_lo, len_hi, payload…):
    crc ^= b << 8
    for 8 times:
        crc = (crc << 1) ^ 0x1021 if crc & 0x8000 else crc << 1
        crc &= 0xFFFF
```

Known-answer test: CRC-16/CCITT-FALSE of the 9 ASCII bytes `"123456789"` is
`0x29B1`.

### 2.3 Type 1 — data frame payload

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | sample rate `u32` (S/s, actual value as configured) |
| 4 | 2 | trigger index `u16`; **0xFFFF = no trigger** (roll mode or trigger not found) |
| 6 | 2 | sample count `u16` (= `len`) |
| 8 | 2 | ADC reference voltage `u16` in millivolts (default 3300) |
| 10 | 2·count | samples, `u16` each, 12-bit right-aligned (0…4095), calibrated, little endian |

Frame payload size = 10 + 2·count → 266 bytes (len 128) to 8202 bytes (len 4096).

**Trigger index semantics:** index into the frame's sample array where the trigger
edge occurred. With `trig pos 50` the trigger sits at `len/2`; the app maps it to the
screen center. In roll mode it is always `0xFFFF`.

### 2.4 Type 2 — text reply frame payload

ASCII (UTF-8) text, one line, e.g. `OK` or `OK rate=250000` or
`ERR bad_value level`. The reply frame shares the same framing/CRC; its `seq`
counter is independent of data frames.

### 2.5 Type 3 — status frame payload (8 bytes)

Sent on state transitions (run/stop/armed/error) and at least every 2 s while
streaming.

| Offset | Size | Field |
|---|---|---|
| 0 | 1 | state `u8`: 0=idle, 1=armed (waiting for trigger), 2=streaming, 3=error |
| 1 | 1 | flags `u8` reserved (0) |
| 2 | 2 | dropped frames `u16` — frames the device discarded because the host stopped reading |
| 4 | 4 | uptime `u32` in milliseconds |

---

## 3. Error handling on the host

On a CRC mismatch, or a payload length that would run past the receive window, the
host:

1. Increments a **CRC error counter** (shown in the UI).
2. Discards the first byte of the candidate frame and **scans forward for the next
   `0x5AA5` magic** in the buffer, then re-attempts parsing there.

The host also treats a gap in the data-frame `seq` counter as a lost-frame event
(dropped by the device under USB backpressure) and surfaces the running loss count.
The device counts its own drops too and reports them in the status frame.

## 4. Flow control contract

- The device **never blocks** on USB. Before assembling a frame it checks
  `tud_cdc_n_write_available()` for the full frame size; if there is not enough
  space it drops the frame, increments `dropped`, and keeps sampling.
- The host must drain the port continuously; while paused it should `stop` the
  device or expect drops.
- Text replies are small and are queued ahead of data; if the CDC buffer is too
  full even for a reply, the reply is dropped (commands are re-issuable).

## 5. Design notes / deviations from the original brief

1. **`cal get` was added.** Without it the host cannot display the stored
   correction; the brief's list otherwise has no way to read calibration state back.
2. **`trig pos` was added.** The brief requires "the trigger point can sit at the
   screen center"; a fixed 50% split satisfies that, but an adjustable split makes
   single-shot event capture actually useful. Default 50 keeps the brief's behavior.
3. **`gen fast` was added** to drive the documented "stretch" fast-square mode.
4. Roll mode is expressed as `trig mode off` + the roll flag; no extra command.
5. `gen freq` is accepted down to 0.001 Hz so the UI slider never errors, but the
   hardware floor with good amplitude resolution is ~1 Hz (see
   `hardware/generator.md`); the device snaps and reports the actual value.
6. **`gen freq` upper bound is 1 MHz, not 10 kHz.** The brief's command list
   capped frequency at 10 kHz, but the stretch-mode fast square (`gen fast`,
   filter bypassed) has no separate frequency command — reusing `gen freq` for
   both keeps the grammar small. The device accepts 0.001 Hz…1 MHz for either
   mode; above 10 kHz without fast mode the table output is not meaningful (the
   PWM carrier collapses onto the signal), and both the docs and the app UI say
   so. All three implementations (firmware, mock, spec) agree on the range.
