/*
 * usb_cdc.h - the USB CDC (serial) front end: init, the main-loop pump,
 * the ASCII command line reader, and the non-blocking frame sender.
 *
 * The one rule this module exists to enforce (protocol.md section 4):
 * USB must NEVER block. If the host stops reading, frames are DROPPED and
 * sampling continues. Every send is "check space, write, flush" with no
 * waiting loop anywhere.
 */

#ifndef USB_CDC_H
#define USB_CDC_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Start the TinyUSB device stack (rhport 0). Call once at boot, before the
 * main loop.tud_init(0) is used rather than tusb_init() because its
 * signature is identical across every TinyUSB version the Pico SDK has
 * shipped (0.13 through 0.17+), where tusb_init() grew parameters in the
 * newer releases.
 */
void usb_cdc_init(void);

/*
 * Register the callback that receives one complete ASCII command line
 * (no trailing '\n', no '\r'). Lines are dispatched from the main loop
 * only - see usb_cdc_poll_lines below.
 */
void usb_cdc_set_line_handler(void (*handler)(const char *line));

/*
 * Main-loop pump:
 *  - runs tud_task() so TinyUSB services the hardware (endpoint transfers,
 *    control requests). This MUST be called regularly from the main loop;
 *    it is never safe to call from an interrupt (TinyUSB is not
 *    interrupt re-entrant on RP2040).
 *  - drains incoming characters into the line buffer and dispatches
 *    complete lines to the registered handler.
 */
void usb_cdc_poll_lines(void);

/*
 * Send one fully-built frame (header+payload+CRC) if the CDC TX buffer can
 * hold all of it right now; otherwise drop it, count it in the dropped
 * counter, and return false. Either way this call never waits.
 */
bool usb_cdc_send_frame(const uint8_t *buf, size_t len);

/* True when the host has opened the CDC port (DTR set). Used to decide
 * whether status frames are worth queueing. */
bool usb_cdc_connected(void);

/* Number of frames dropped due to lack of TX space (reported in the
 * status frame's dropped field, protocol.md sections 2.5 and 4). */
uint16_t usb_cdc_dropped_count(void);

/* Reply helpers: build a type-2 text frame and try to send it. If the CDC
 * TX buffer is full even for a reply, the reply is dropped and counted
 * (commands are idempotent, so the host can simply re-issue them).
 *
 * reply_ok_kv takes NULL-terminated key=value string pieces and produces
 *   "OK piece1 piece2 ..."  e.g. reply_ok_kv("rate=250000", NULL);
 * reply_err produces "ERR <reason>", e.g. reply_err("bad_value level").
 * reply_text sends a fully pre-formatted line (used by `cal get`). */
void reply_ok_kv(const char *first, ...) __attribute__((sentinel));
void reply_err(const char *reason);
void reply_text(const char *text);

#ifdef __cplusplus
}
#endif

#endif /* USB_CDC_H */
