/*
 * tusb_config.h - TinyUSB stack configuration for the-rumbling.
 *
 * Layout follows the TinyUSB device examples (examples/device/cdc_msc),
 * which is also what the Pico SDK's own USB code is built from. The SDK's
 * `tinyusb_device` interface target already passes CFG_TUSB_MCU=
 * OPT_MCU_RP2040 on the compiler command line, so most knobs here are
 * wrapped in #ifndef guards: they keep this header self-contained (the
 * file also parses for host-side tooling) while deferring to CMake when
 * the SDK provides the value.
 */

#ifndef _TUSB_CONFIG_H_
#define _TUSB_CONFIG_H_

#ifdef __cplusplus
extern "C" {
#endif

/* -------------------------------------------------------------------- */
/* Common configuration                                                  */
/* -------------------------------------------------------------------- */

/* Target MCU and OS glue. OPT_OS_PICO tells TinyUSB to use the SDK's
 * time/GPIO/timer APIs instead of its own. */
#ifndef CFG_TUSB_MCU
#define CFG_TUSB_MCU           OPT_MCU_RP2040
#endif

#ifndef CFG_TUSB_OS
#define CFG_TUSB_OS            OPT_OS_PICO
#endif

#ifndef CFG_TUSB_DEBUG
#define CFG_TUSB_DEBUG         0
#endif

/* Device stack only - we never act as a USB host. */
#define CFG_TUD_ENABLED        1

/* The RP2040 USB controller is full-speed only (12 Mbit/s); this matches
 * the protocol's design assumption (README hard limits table). */
#ifndef BOARD_TUD_RHPORT
#define BOARD_TUD_RHPORT       0
#endif

#ifndef BOARD_TUD_MAX_SPEED
#define BOARD_TUD_MAX_SPEED    OPT_MODE_DEFAULT_SPEED
#endif

#ifndef CFG_TUD_MAX_SPEED
#define CFG_TUD_MAX_SPEED      BOARD_TUD_MAX_SPEED
#endif

/* Memory placement glue required by older TinyUSB versions; harmless
 * (and defaulted) in newer ones. RP2040 DMA can reach all of SRAM, so no
 * special section is needed. */
#ifndef CFG_TUSB_MEM_SECTION
#define CFG_TUSB_MEM_SECTION
#endif

#ifndef CFG_TUSB_MEM_ALIGN
#define CFG_TUSB_MEM_ALIGN     __attribute__((aligned(4)))
#endif

/* -------------------------------------------------------------------- */
/* Device configuration                                                  */
/* -------------------------------------------------------------------- */

/* Control endpoint 0 packet size (full speed max). */
#ifndef CFG_TUD_ENDPOINT0_SIZE
#define CFG_TUD_ENDPOINT0_SIZE 64
#endif

/* --------------------------- class drivers --------------------------- */

#define CFG_TUD_CDC            1  /* the one and only interface: serial */
#define CFG_TUD_MSC            0  /* no mass storage                    */
#define CFG_TUD_HID            0
#define CFG_TUD_MIDI           0
#define CFG_TUD_VENDOR         0

/* Endpoint packet size for CDC bulk endpoints: 64 bytes is the full-speed
 * maximum (protocol.md uses the standard CDC layout, 64-byte bulk). */
#define CFG_TUD_CDC_EP_BUFSIZE 64

/*
 * FIFO sizes. These are RAM buffers between application code and USB:
 *
 *  - TX: MUST hold one whole worst-case frame at once. usb_cdc.c does an
 *    all-or-nothing tud_cdc_n_write_available() check (protocol.md s4),
 *    and the biggest possible data frame is 8212 bytes (len 4096). The
 *    FIFO must be a power of two, so 16384 it is. Without this, big
 *    frames would NEVER fit and would be dropped forever.
 *    Cost: 16 KiB of the RP2040's 264 KiB SRAM - the price of "never
 *    block, never split a frame".
 *
 *  - RX: commands are short ASCII lines; 256 is generous.
 *    (Sizes must be powers of two: TinyUSB fifos use wrap masks.)
 */
#define CFG_TUD_CDC_TX_BUFSIZE 16384
#define CFG_TUD_CDC_RX_BUFSIZE 256

#ifdef __cplusplus
}
#endif

#endif /* _TUSB_CONFIG_H_ */
