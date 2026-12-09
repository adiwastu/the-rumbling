# CMakeLists.txt - the-rumbling firmware
#
# Build (see README.md for full setup instructions):
#   mkdir build && cd build
#   cmake -DPICO_SDK_PATH=/path/to/pico-sdk ..
#   make            (or ninja / cmake --build .)
#   -> the-rumbling.uf2 lands in this build directory.

cmake_minimum_required(VERSION 3.13)

# Standard SDK bootstrap: locates PICO_SDK_PATH (or fetches the SDK from
# git when PICO_SDK_FETCH_FROM_GIT=1) and does add_subdirectory() on it.
# This file is a verbatim copy of the SDK's external/pico_sdk_import.cmake.
include(pico_sdk_import.cmake)

project(the-rumbling C CXX ASM)
set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

# Initializes the Raspberry Pi Pico SDK (must come after project()).
pico_sdk_init()

# ---------------------------------------------------------------------
# Firmware target. The project name IS the UF2 name: the SDK's
# pico_add_extra_outputs() produces the-rumbling.uf2 among the outputs.
# ---------------------------------------------------------------------
add_executable(the-rumbling
    src/main.c
    src/protocol.c        # pure C wire format (also built by tools/host-test)
    src/trigger.c         # pure C trigger scanner (also built by tools/host-test)
    src/usb_cdc.c         # CDC transport, line reader, non-blocking frame send
    src/usb_descriptors.c # USB device/config/string descriptors
    src/capture.c         # ADC + DMA ring, trigger state machine, frames
    src/gen.c             # PWM + DMA waveform generator on GP15
    src/calib.c           # gain/offset calibration + flash storage
    src/status_led.c      # GP25 heartbeat
)

target_include_directories(the-rumbling PRIVATE src)

# ---------------------------------------------------------------------
# Libraries.
#
# tinyusb_device + tinyusb_board are the Pico SDK's interface libraries
# for a standalone TinyUSB device build (the same ones the SDK's own
# stdio_usb and the pico-examples usb/device/* examples use):
#   - tinyusb_device  pulls in the TinyUSB core + the RP2040
#     peripheral driver, defines CFG_TUSB_MCU=OPT_MCU_RP2040, and already
#     links pico_fix_rp2040_usb_device_enumeration (an enumeration
#     robustness fix) for us, so we do NOT add that target separately.
#   - tinyusb_board   provides the board glue layer (bsp/board_api.h).
# FALLBACK NOTE: if a given SDK version lacks these targets (the TinyUSB
# submodule was not initialized - run `git submodule update --init` in
# the SDK), the escape hatch is pico_enable_stdio_usb(the-rumbling 1)
# + linking pico_stdio_usb instead; if you ever do that, stdio/printf
# must stay disabled (see the stdio switches below) so there are not two
# tud_task() drivers fighting over the USB controller.
# ---------------------------------------------------------------------
target_link_libraries(the-rumbling PRIVATE
    pico_stdlib
    hardware_adc       # ADC + FIFO (capture)
    hardware_dma       # ring-buffer DMA (capture) + CC streaming (gen)
    hardware_pwm       # generator on GP15
    hardware_flash     # calibration storage (flash_range_erase/program)
    hardware_irq       # (SDK already pulls this in; kept explicit per brief)
    hardware_vreg      # linked per brief; unused at the stock 125 MHz
                       # clk_sys - reserved for future overclock builds
    pico_unique_id     # board serial number for the USB string descriptor
    tinyusb_device     # see block comment above
    tinyusb_board      # see block comment above
)

# ---------------------------------------------------------------------
# stdio: OFF. All device->host output is our own framed protocol, and the
# USB peripheral is owned by our TinyUSB device stack. Enabling either
# stdio backend would start a SECOND USB/UART driver: printf garbage on
# the wire and two tud_task drivers on one controller. main.c never
# prints; diagnostics are visible through protocol text replies.
# ---------------------------------------------------------------------
pico_enable_stdio_uart(the-rumbling 0)
pico_enable_stdio_usb(the-rumbling 0)

# Reply strings format floats ("freq=1000.0000", "gain=1.000123"). The
# SDK's default printf implementation (pico) supports %f out of the box
# (PICO_PRINTF_SUPPORT_FLOAT defaults to 1); we pin it explicitly so a
# toolchain switch to the "compiler" (newlib-nano) printf - whose default
# config drops %f - cannot silently break replies. (NOTE: there is no
# pico_enable_printf_float() in the SDK, despite folklore saying otherwise.)
pico_set_printf_implementation(the-rumbling pico)

pico_set_program_name(the-rumbling "the-rumbling")
pico_set_program_version(the-rumbling "1.0.0")
pico_set_program_description(the-rumbling "USB oscilloscope + signal generator")

# Produces the-rumbling.uf2 (plus .elf/.hex/.bin/.dis) in the build dir.
pico_add_extra_outputs(the-rumbling)
