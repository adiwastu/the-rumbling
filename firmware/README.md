# the-rumbling — firmware

RP2040 (Raspberry Pi Pico) firmware for the USB oscilloscope + signal
generator. Builds `the-rumbling.uf2`. Works with **Pico SDK 1.5.x and
2.x** (both ship the bundled TinyUSB this firmware targets).

## Module map

| File | Role |
|---|---|
| `src/protocol.c/.h` | Wire frames + CRC16. **Pure C, no SDK** (host-testable) |
| `src/trigger.c/.h` | Hysteresis edge scanner. **Pure C, no SDK** (host-testable) |
| `src/usb_cdc.c/.h` | CDC transport: never blocks, drops frames on backpressure |
| `src/usb_descriptors.c` | VID 0x2E8A / PID 0x000A, "The Rumbling Scope", CDC |
| `src/tusb_config.h` | TinyUSB device configuration (one CDC interface) |
| `src/capture.c/.h` | ADC→DMA ring, software trigger, pre/post-trigger frames |
| `src/gen.c/.h` | PWM+DMA waveform generator on GP15 (+ `gen fast` raw square) |
| `src/calib.c/.h` | gain/offset calibration, stored in the last flash sector |
| `src/status_led.c/.h` | GP25 heartbeat (idle blink / streaming blink / solid) |
| `src/main.c` | boot, command dispatch (protocol.md §1.1), status frames |

## Prerequisites

1. **Pico SDK** — clone `https://github.com/raspberrypi/pico-sdk` and its
   submodules (TinyUSB lives in `pico-sdk/lib/tinyusb`, and the build
   needs it — do not skip `--recursive`):
   ```sh
   git clone -b 1.5.1 https://github.com/raspberrypi/pico-sdk.git
   cd pico-sdk && git submodule update --init && cd ..
   ```
   SDK 2.x works too (`-b 2.1.0` or master); both are fine for this code.
2. **Toolchain**: `arm-none-eabi-gcc` (>= 10 recommended), `cmake` (>= 3.13),
   `make` or `ninja`, and a native build tool for CMake.
   - Linux (Debian/Ubuntu): `sudo apt install cmake gcc-arm-none-eabi \
     libnewlib-arm-none-eabi build-essential`
   - Windows: install [Arm GNU Toolchain](https://developer.arm.com/downloads/-/arm-gnu-toolchain-downloads)
     and [CMake](https://cmake.org/download/); use **Developer Command Prompt
     / Git Bash**, or VS Code with the Raspberry Pi Pico extension.

## Build

### Linux / macOS / WSL / Git Bash

```sh
cd firmware
export PICO_SDK_PATH=/path/to/pico-sdk        # or pass -D below
mkdir build && cd build
cmake -DPICO_SDK_PATH=$PICO_SDK_PATH -DCMAKE_BUILD_TYPE=Release ..
make -j4
```

### Windows (cmd or PowerShell with CMake + Arm GCC on PATH)

```bat
cd firmware
set PICO_SDK_PATH=C:\pico\pico-sdk
mkdir build && cd build
cmake -G Ninja -DPICO_SDK_PATH=%PICO_SDK_PATH% ..
ninja
```

Output: `build/the-rumbling.uf2` (plus `.elf`, `.hex`, `.bin`, `.dis`).

### Ninja on Linux too

If you prefer ninja everywhere: `cmake -G Ninja .. && ninja`.

## Flash

1. Hold the **BOOTSEL** button while plugging the Pico into USB.
2. It appears as a mass-storage drive named **RPI-RP2**.
3. Copy `the-rumbling.uf2` onto that drive. The Pico reboots into the
   firmware immediately.

## Verify

- Device manager / `lsusb` should show **"The Rumbling Scope"**
  (VID `2e8a`, PID `000a`, CDC serial port; serial number = board id).
- The onboard LED blinks slowly (idle). `run` → fast blink (streaming).
- Quick smoke test without the web app (Linux):
  ```sh
  python3 -m serial.tools.miniterm /dev/ttyACM0
  hello            # -> binary frame containing OK name=the-rumbling ...
  ```
  (All device output is framed binary — see `docs/protocol.md`; type-2
  frames carry the ASCII replies.)

## Notes

- **Web Serial requires a secure context**: the browser app must be served
  from `https://` or `http://localhost` (Chrome/Edge only).
- stdio (printf over UART/USB) is deliberately **disabled** — the USB
  controller is owned by our own TinyUSB device stack; enabling SDK stdio
  USB would start a second driver on the same peripheral.
- `cal save` erases/writes one 4 KiB flash sector: capture pauses and USB
  may hiccup once for a few tens of milliseconds. This is documented in
  the protocol (`docs/protocol.md` sections 3/4) and tolerated by the host.
- Unit-testable parts (frame building, CRC, trigger scanner) run on any
  desktop C compiler — see `tools/host-test/` in the repo root.
