/*
 * main.c - the-rumbling firmware orchestration: boot, main loop, command
 * dispatch (protocol.md section 1.1), status frames, and the LED mode.
 *
 * FW VERSION: 1.0.0 (protocol version 1)
 */

#include <errno.h>
#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "pico/stdlib.h"

#include "calib.h"
#include "capture.h"
#include "gen.h"
#include "protocol.h"
#include "status_led.h"
#include "usb_cdc.h"

#define FW_VERSION "1.0.0"

/* protocol.md section 2.5: status frames at least every 2 s while
 * streaming (we send them while armed, too - the host shows "waiting"). */
#define STATUS_PERIOD_MS 2000u

/* ================================================================== */
/* WHY SINGLE CORE (deliberate decision per the project brief)          */
/* ================================================================== */
/*
 * Everything - USB (via TinyUSB's IRQ + tud_task in this loop), command
 * handling, trigger scanning, frame assembly - runs on core 0. Core 1 is
 * never started. Measured reasoning:
 *
 *  - The trigger scan is the only per-sample CPU work: a load, two
 *    compares and a branch, ~6-10 cycles per sample. At the maximum
 *    500 kS/s that is roughly 3-5% of one 125 MHz core, and DMA does all
 *    the actual sample movement without CPU involvement.
 *  - Frame assembly costs a few cycles per sample of one frame
 *    (calibration multiply + two byte stores), amortized over a frame
 *    period of milliseconds.
 *  - A second core would save that few-percent margin at the cost of
 *    cross-core races on the ring cursor, seq counters and the USB FIFO
 *    (spinlocks, cache-coherent statics, harder debugging). The project
 *    brief says "core 1 only if you can show it helps": it does not -
 *    core 0 idles most of the time even in worst-case streaming.
 *  - The flash save path (cal save) is the only long stall; it pauses
 *    capture deterministically and is documented in the protocol.
 */

/* ================================================================== */
/* Reply helpers wrapping usb_cdc's builders                           */
/* ================================================================== */

static void reply_ok(void)
{
    reply_ok_kv(NULL);
}

/* ================================================================== */
/* Numeric argument parsing                                            */
/* ================================================================== */

/* Parse one decimal integer in [min, max]. Strict: the whole token must
 * be consumed and must not overflow (errno). Returns false on any
 * violation; the parsed value lands in *out. */
static bool parse_long(const char *s, long min, long max, long *out)
{
    if (s == NULL || *s == '\0') {
        return false;
    }
    errno = 0;
    char *end = NULL;
    long v = strtol(s, &end, 10);
    if (end == s || *end != '\0' || errno != 0 || v < min || v > max) {
        return false;
    }
    *out = v;
    return true;
}

/* Parse one decimal float (protocol.md allows fractional frequencies).
 * Finite check rejects "nan"/"inf" spellings that strtof accepts. */
static bool parse_float(const char *s, float *out)
{
    if (s == NULL || *s == '\0') {
        return false;
    }
    errno = 0;
    char *end = NULL;
    float v = strtof(s, &end);
    if (end == s || *end != '\0' || errno != 0 || !isfinite(v)) {
        return false;
    }
    *out = v;
    return true;
}

/* ================================================================== */
/* Status frames                                                       */
/* ================================================================== */

static uint16_t status_seq; /* independent of data + reply counters */

/* Sticky "flash save failed" marker for the LED. The capture state machine
 * has no error state of its own, so this is the one condition that turns
 * the LED solid-on; the next successful `cal save` clears it. */
static bool flash_led_error = false;

static void send_status_frame(void)
{
    static uint8_t payload[PROTOCOL_STATUS_PAYLOAD_SIZE];
    static uint8_t frame[PROTOCOL_FRAME_HEADER_SIZE
                         + PROTOCOL_STATUS_PAYLOAD_SIZE
                         + PROTOCOL_FRAME_CRC_SIZE];

    uint32_t uptime_ms = (uint32_t)to_ms_since_boot(get_absolute_time());

    size_t plen = protocol_pack_status_payload(payload, sizeof(payload),
                                               capture_status_state(), 0u,
                                               usb_cdc_dropped_count(),
                                               uptime_ms);
    size_t flen = frame_build(frame, sizeof(frame), PROTOCOL_TYPE_STATUS,
                              0u, status_seq, payload, (uint16_t)plen);
    status_seq = (uint16_t)((status_seq + 1u) & 0xFFFFu);

    if (flen > 0) {
        (void)usb_cdc_send_frame(frame, flen); /* drops+counts when full */
    }
}

/* ================================================================== */
/* Command handlers (protocol.md section 1.1)                          */
/* ================================================================== */

static void cmd_hello(void)
{
    reply_ok_kv("name=the-rumbling", "fw=" FW_VERSION, "protocol=1", NULL);
}

static void cmd_rate(const char *arg)
{
    long hz;
    if (!parse_long(arg, 1000, 500000, &hz)) {
        reply_err("bad_value rate");
        return;
    }
    uint32_t actual = 0;
    if (!capture_set_rate((uint32_t)hz, &actual)) {
        reply_err("bad_value rate");
        return;
    }
    char kv[32];
    snprintf(kv, sizeof(kv), "rate=%lu", (unsigned long)actual);
    reply_ok_kv(kv, NULL);
}

static void cmd_len(const char *arg)
{
    long n;
    if (!parse_long(arg, 128, 4096, &n)
            || !capture_set_len((uint32_t)n)) {
        /* capture_set_len double-checks the power-of-two rule. */
        reply_err("bad_value len");
        return;
    }
    char kv[32];
    snprintf(kv, sizeof(kv), "len=%ld", n);
    reply_ok_kv(kv, NULL);
}

static void cmd_trig_mode(const char *arg)
{
    if (strcmp(arg, "auto") == 0) {
        capture_set_trig_mode(CAP_TRIG_AUTO);
    } else if (strcmp(arg, "normal") == 0) {
        capture_set_trig_mode(CAP_TRIG_NORMAL);
    } else if (strcmp(arg, "single") == 0) {
        /* In `run`, stop after one frame (the `single` command does the
         * same for a one-shot from any mode). */
        capture_set_trig_mode(CAP_TRIG_SINGLE);
    } else if (strcmp(arg, "off") == 0) {
        capture_set_trig_mode(CAP_TRIG_OFF); /* roll streaming */
    } else {
        reply_err("bad_value mode");
        return;
    }
    reply_ok();
}

static void cmd_trig_edge(const char *arg)
{
    if (strcmp(arg, "rise") == 0) {
        capture_set_edge(TRIGGER_EDGE_RISE);
    } else if (strcmp(arg, "fall") == 0) {
        capture_set_edge(TRIGGER_EDGE_FALL);
    } else {
        reply_err("bad_value edge");
        return;
    }
    reply_ok();
}

static void cmd_trig_level(const char *arg)
{
    long lvl;
    if (!parse_long(arg, 0, 4095, &lvl) || !capture_set_level((uint32_t)lvl)) {
        reply_err("bad_value level");
        return;
    }
    reply_ok();
}

static void cmd_trig_pos(const char *arg)
{
    long pct;
    if (!parse_long(arg, 0, 90, &pct) || !capture_set_pos((uint32_t)pct)) {
        reply_err("bad_value pos");
        return;
    }
    reply_ok();
}

static void cmd_run(void)
{
    capture_run();
    reply_ok(); /* the transition status frame follows from the main loop */
}

static void cmd_stop(void)
{
    capture_stop();
    reply_ok();
}

static void cmd_single(void)
{
    if (!capture_arm_single()) {
        reply_err("not_armed"); /* protocol.md: "never happens in practice" */
        return;
    }
    reply_ok();
}

static void cmd_gen_wave(const char *arg)
{
    if (strcmp(arg, "sine") == 0) {
        gen_set_wave(GEN_WAVE_SINE);
    } else if (strcmp(arg, "square") == 0) {
        gen_set_wave(GEN_WAVE_SQUARE);
    } else if (strcmp(arg, "tri") == 0) {
        gen_set_wave(GEN_WAVE_TRI);
    } else if (strcmp(arg, "saw") == 0) {
        gen_set_wave(GEN_WAVE_SAW);
    } else if (strcmp(arg, "dc") == 0) {
        gen_set_wave(GEN_WAVE_DC);
    } else {
        reply_err("bad_value wave");
        return;
    }
    reply_ok();
}

static void cmd_gen_freq(const char *arg)
{
    float f;
    /* Accept 0.001..1000000 Hz: the table-mode spec range is 1..10000
     * (protocol.md gen freq) but `gen fast` documents up to 1 MHz with no
     * separate frequency command, so the wider range is accepted here and
     * the generator snaps/report the actual value (values below 1 Hz snap
     * to the 1 Hz floor). See gen.c for the full rationale. */
    if (!parse_float(arg, &f) || f < 0.001f || f > 1000000.0f) {
        reply_err("bad_value freq");
        return;
    }
    float actual = 0.0f;
    if (!gen_set_freq(f, &actual)) {
        reply_err("bad_value freq");
        return;
    }
    char kv[48];
    snprintf(kv, sizeof(kv), "freq=%.4f", (double)actual);
    reply_ok_kv(kv, NULL);
}

static void cmd_gen_amp(const char *arg)
{
    long mv;
    if (!parse_long(arg, 0, 3300, &mv) || !gen_set_amp((uint32_t)mv)) {
        reply_err("bad_value amp");
        return;
    }
    reply_ok();
}

static void cmd_gen_offset(const char *arg)
{
    long mv;
    if (!parse_long(arg, -1650, 1650, &mv) || !gen_set_offset((int32_t)mv)) {
        /* amp + |offset| envelope clamping happens in the table build. */
        reply_err("bad_value offset");
        return;
    }
    reply_ok();
}

static void cmd_gen_duty(const char *arg)
{
    long pct;
    if (!parse_long(arg, 1, 99, &pct) || !gen_set_duty((uint32_t)pct)) {
        reply_err("bad_value duty");
        return;
    }
    reply_ok();
}

static void cmd_gen_on(void)
{
    gen_on();
    reply_ok();
}

static void cmd_gen_off(void)
{
    gen_off();
    reply_ok();
}

static void cmd_gen_fast(const char *arg)
{
    if (strcmp(arg, "on") == 0) {
        gen_set_fast(true);
    } else if (strcmp(arg, "off") == 0) {
        gen_set_fast(false);
    } else {
        reply_err("bad_value fast");
        return;
    }
    reply_ok();
}

static void cmd_cal_gain(const char *arg)
{
    float g;
    if (!parse_float(arg, &g) || !calib_set_gain(g)) {
        reply_err("bad_value gain");
        return;
    }
    reply_ok();
}

static void cmd_cal_offset(const char *arg)
{
    float o;
    if (!parse_float(arg, &o) || !calib_set_offset(o)) {
        reply_err("bad_value offset");
        return;
    }
    reply_ok();
}

static void cmd_cal_save(void)
{
    if (!calib_save()) {
        flash_led_error = true;
        reply_err("busy"); /* verify-after-write failed; extremely rare */
        return;
    }
    flash_led_error = false;
    reply_ok();
}

static void cmd_cal_get(void)
{
    char text[64];
    snprintf(text, sizeof(text), "OK gain=%.6f offset=%.3f",
             (double)calib_get_gain(), (double)calib_get_offset());
    reply_text(text);
}

static void cmd_cal_reset(void)
{
    calib_reset();
    reply_ok();
}

/* ================================================================== */
/* Line dispatch                                                       */
/* ================================================================== */

/* Dispatch one complete, NUL-terminated command line (no '\n'). Token
 * format per protocol.md section 1: tokens separated by whitespace,
 * leading/trailing whitespace tolerated. */
static void handle_line(const char *line)
{
    /* strtok's first call skips leading delimiters automatically, which
     * implements the "leading whitespace tolerated" rule. */
    static char buf[128];
    size_t l = strlen(line);
    if (l >= sizeof(buf)) {
        reply_err("bad_command");
        return;
    }
    memcpy(buf, line, l + 1u);

    const char *sep = " \t";
    char *tok1 = strtok(buf, sep);
    if (tok1 == NULL) {
        return; /* whitespace-only line: ignored like an empty line */
    }
    char *tok2 = strtok(NULL, sep);
    char *tok3 = tok2 ? strtok(NULL, sep) : NULL;

    if (strcmp(tok1, "hello") == 0 && tok2 == NULL) {
        cmd_hello();
    } else if (strcmp(tok1, "rate") == 0 && tok2 != NULL && tok3 == NULL) {
        cmd_rate(tok2);
    } else if (strcmp(tok1, "len") == 0 && tok2 != NULL && tok3 == NULL) {
        cmd_len(tok2);
    } else if (strcmp(tok1, "trig") == 0 && tok2 != NULL && tok3 != NULL) {
        if (strcmp(tok2, "mode") == 0) {
            cmd_trig_mode(tok3);
        } else if (strcmp(tok2, "edge") == 0) {
            cmd_trig_edge(tok3);
        } else if (strcmp(tok2, "level") == 0) {
            cmd_trig_level(tok3);
        } else if (strcmp(tok2, "pos") == 0) {
            cmd_trig_pos(tok3);
        } else {
            reply_err("bad_command");
        }
    } else if (strcmp(tok1, "run") == 0 && tok2 == NULL) {
        cmd_run();
    } else if (strcmp(tok1, "stop") == 0 && tok2 == NULL) {
        cmd_stop();
    } else if (strcmp(tok1, "single") == 0 && tok2 == NULL) {
        cmd_single();
    } else if (strcmp(tok1, "gen") == 0 && tok2 != NULL && tok3 != NULL) {
        if (strcmp(tok2, "wave") == 0) {
            cmd_gen_wave(tok3);
        } else if (strcmp(tok2, "freq") == 0) {
            cmd_gen_freq(tok3);
        } else if (strcmp(tok2, "amp") == 0) {
            cmd_gen_amp(tok3);
        } else if (strcmp(tok2, "offset") == 0) {
            cmd_gen_offset(tok3);
        } else if (strcmp(tok2, "duty") == 0) {
            cmd_gen_duty(tok3);
        } else if (strcmp(tok2, "fast") == 0) {
            cmd_gen_fast(tok3);
        } else {
            reply_err("bad_command");
        }
    } else if (strcmp(tok1, "gen") == 0 && tok2 != NULL && tok3 == NULL) {
        if (strcmp(tok2, "on") == 0) {
            cmd_gen_on();
        } else if (strcmp(tok2, "off") == 0) {
            cmd_gen_off();
        } else {
            reply_err("bad_command");
        }
    } else if (strcmp(tok1, "cal") == 0 && tok2 != NULL && tok3 != NULL) {
        if (strcmp(tok2, "gain") == 0) {
            cmd_cal_gain(tok3);
        } else if (strcmp(tok2, "offset") == 0) {
            cmd_cal_offset(tok3);
        } else {
            reply_err("bad_command");
        }
    } else if (strcmp(tok1, "cal") == 0 && tok2 != NULL && tok3 == NULL) {
        if (strcmp(tok2, "save") == 0) {
            cmd_cal_save();
        } else if (strcmp(tok2, "get") == 0) {
            cmd_cal_get();
        } else if (strcmp(tok2, "reset") == 0) {
            cmd_cal_reset();
        } else {
            reply_err("bad_command");
        }
    } else {
        reply_err("bad_command");
    }
}

/* ================================================================== */
/* Main                                                                */
/* ================================================================== */

int main(void)
{
    /* Boot order matters: calibration before capture (capture applies it
     * to every frame), USB before the handler wiring, everything before
     * the loop starts pumping. */
    calib_init();
    usb_cdc_init();
    usb_cdc_set_line_handler(handle_line);
    capture_init();
    gen_init();
    status_led_init();

    uint8_t last_state = 0xFFu; /* force an initial status frame */
    uint32_t last_status_ms = 0;

    for (;;) {
        /* 1. USB: service TinyUSB and pull complete command lines.
         *    Commands are answered immediately, before any frames their
         *    side effects produce (protocol.md section 1: "the reply to
         *    a command always precedes any data frames caused by it"). */
        usb_cdc_poll_lines();

        /* 2. Capture: scan new samples, assemble + send frames. */
        capture_poll();

        /* 3. Status frames: on every state transition and periodically
         *    while not idle (protocol.md section 2.5). */
        uint8_t state = capture_status_state();
        uint32_t now = (uint32_t)to_ms_since_boot(get_absolute_time());
        if (state != last_state) {
            send_status_frame();
            last_state = state;
            last_status_ms = now;
        } else if (state != PROTOCOL_STATUS_STATE_IDLE
                   && (now - last_status_ms) >= STATUS_PERIOD_MS) {
            send_status_frame();
            last_status_ms = now;
        }

        /* 4. LED: reflect capture state; a failed flash save turns it
         *    solid-on until the next successful `cal save`. */
        if (flash_led_error) {
            status_led_set_mode(LED_MODE_ERROR);
        } else if (state == PROTOCOL_STATUS_STATE_IDLE) {
            status_led_set_mode(LED_MODE_IDLE);
        } else {
            status_led_set_mode(LED_MODE_STREAMING);
        }
    }

    /* unreachable */
}
