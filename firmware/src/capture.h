/*
 * capture.h - ADC + DMA free-running capture and the trigger/frame state
 * machine around it.
 *
 * Architecture in one paragraph: the ADC free-runs into a 16384-byte SRAM
 * ring buffer via DMA, forever (even when "idle"). Software never touches
 * individual samples during acquisition - it only reads the DMA write
 * pointer and scans new samples for the trigger in the main loop. Frames
 * are assembled only when a trigger (or roll-mode boundary) is ready.
 */

#ifndef CAPTURE_H
#define CAPTURE_H

#include <stdbool.h>
#include <stdint.h>

#include "trigger.h" /* trigger_cfg_t / trigger_edge_t (pure C) */

#ifdef __cplusplus
extern "C" {
#endif

/* Capture run mode: idle = hardware runs, no scanning/frames.
 * run = continuous; single = emit exactly one frame, then go idle. */
typedef enum {
    CAP_MODE_IDLE = 0,
    CAP_MODE_RUN = 1,
    CAP_MODE_SINGLE = 2
} capture_mode_t;

/* Trigger mode (protocol.md section 1.1 `trig mode`):
 * auto   = like normal, but emits an untriggered frame after a timeout
 * normal = wait indefinitely for the edge
 * single = in `run`, stop after one frame (the `single` command does the
 *          same for one shot from any mode)
 * off    = roll: stream consecutive frames, no trigger at all           */
typedef enum {
    CAP_TRIG_AUTO = 0,
    CAP_TRIG_NORMAL = 1,
    CAP_TRIG_SINGLE = 2,
    CAP_TRIG_OFF = 3
} capture_trig_mode_t;

void capture_init(void);

/* Snap the ADC sample rate to the nearest exactly-representable value
 * (protocol.md section 1.4), apply it, and write the actual rate to
 * *actual_hz. Returns false (and changes nothing) if target is outside
 * 1000..500000 S/s. Safe to call while capturing: acquisition restarts
 * with a clean scan state. */
bool capture_set_rate(uint32_t target_hz, uint32_t *actual_hz);

/* Frame length in samples: power of two, 128..4096 (protocol.md `len`). */
bool capture_set_len(uint32_t samples);

void capture_set_trig_mode(capture_trig_mode_t mode);
void capture_set_edge(trigger_edge_t edge);
bool capture_set_level(uint32_t counts);   /* 0..4095, raw ADC counts */
bool capture_set_pos(uint32_t percent);    /* 0..90, pre-trigger split */

/* Start continuous capture (`run`) / stop (`stop`). */
void capture_run(void);
void capture_stop(void);

/* Arm for exactly one frame, then stop (`single`). Returns false only if
 * the hardware was never initialized (protocol's ERR not_armed case -
 * "never happens in practice"). */
bool capture_arm_single(void);

capture_mode_t capture_mode(void);

/* Current protocol.md section 2.5 state byte:
 * 0 idle, 1 armed (waiting for trigger), 2 streaming (roll). */
uint8_t capture_status_state(void);

/* Used by calib save around the flash erase/program stall. */
void capture_pause_for_flash(void);
void capture_resume_after_flash(void);

/* Main-loop pump: read the DMA write pointer, scan new samples for the
 * trigger, assemble and try to send frames. Non-blocking by design -
 * if USB can't take a frame it is dropped (see usb_cdc_send_frame). */
void capture_poll(void);

#ifdef __cplusplus
}
#endif

#endif /* CAPTURE_H */
