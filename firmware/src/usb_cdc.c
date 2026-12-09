/*
 * usb_cdc.c - USB CDC transport. See usb_cdc.h for the contract:
 * never block, drop on backpressure, count what you drop.
 */

#include "usb_cdc.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

#include "protocol.h"
#include "tusb.h"

/* ------------------------------------------------------------------ */
/* Line reader state                                                    */
/* ------------------------------------------------------------------ */

/* protocol.md section 1: commands are ASCII lines, LF-terminated; lines
 * longer than 127 characters are a bad_command error. The buffer is 128
 * bytes so a maximal legal line (127 chars) plus the NUL terminator fits
 * exactly, and the 128th character trips the overflow path instead of
 * overflowing memory. */
#define LINE_BUF_SIZE      128u
#define LINE_MAX_CHARS     127u

static char   line_buf[LINE_BUF_SIZE];
static size_t line_len;
static bool   line_overflow; /* saw >127 chars before the '\n': poison line */

static void (*line_handler)(const char *line);

/* ------------------------------------------------------------------ */
/* Counters (both saturate at 65535 - the status frame field is u16)    */
/* ------------------------------------------------------------------ */

static uint16_t dropped_frames; /* frames discarded for lack of TX space */
static uint16_t reply_seq;      /* seq for type-2 frames, independent of
                                 * data/status counters (protocol.md 2.4)  */

/* ------------------------------------------------------------------ */
/* Init and main-loop pump                                              */
/* ------------------------------------------------------------------ */

void usb_cdc_init(void)
{
    line_len = 0;
    line_overflow = false;
    line_handler = NULL;
    dropped_frames = 0;
    reply_seq = 0;

    /* Bring up the TinyUSB device stack on DCD rhport 0. The RP2040 USB
     * controller + PLL config happens inside the SDK's tinyusb port. */
    tud_init(0);
}

void usb_cdc_set_line_handler(void (*handler)(const char *line))
{
    line_handler = handler;
}

void usb_cdc_poll_lines(void)
{
    /* Service the USB stack first: this moves queued TX bytes into the
     * endpoint FIFO (draining our big TX buffer) and pulls RX bytes in.
     * Never call this from an interrupt - only from the main loop. */
    tud_task();

    if (!tud_cdc_n_connected(0)) {
        /* Host not listening: nothing to read, and any stale partial line
         * stays put until reconnect. Cheap and safe. */
        return;
    }

    /* Read whatever arrived in small chunks rather than byte-by-byte:
     * one API call per up-to-32 bytes is much cheaper at 500 kS/s loop
     * rates, and the remaining logic still processes byte-by-byte. */
    uint8_t chunk[32];
    uint32_t n = tud_cdc_n_read(0, chunk, (uint32_t)sizeof(chunk));

    for (uint32_t i = 0; i < n; i++) {
        char c = (char)chunk[i];

        if (c == '\r') {
            continue; /* tolerate CRLF hosts: CR is simply ignored */
        }

        if (c == '\n') {
            /* End of one command line: dispatch it, then reset. */
            if (line_overflow) {
                reply_err("bad_command"); /* protocol.md section 1 */
            } else if (line_len > 0 && line_handler != NULL) {
                line_buf[line_len] = '\0';
                line_handler(line_buf);
            }
            /* Empty lines are ignored (protocol.md section 1): no reply. */
            line_len = 0;
            line_overflow = false;
            continue;
        }

        if (line_len < LINE_MAX_CHARS) {
            line_buf[line_len++] = c;
        } else {
            /* 128th character before LF: the whole line is poisoned.
             * Keep eating until the LF so the NEXT line starts clean. */
            line_overflow = true;
        }
    }
}

/* ------------------------------------------------------------------ */
/* Frame sending                                                        */
/* ------------------------------------------------------------------ */

bool usb_cdc_send_frame(const uint8_t *buf, size_t len)
{
    /* All-or-nothing per protocol.md section 4: a frame must go on the
     * wire contiguously (the host scans for magic mid-stream), so we only
     * start writing if the whole frame fits the TX buffer right now.
     * tud_task() between polls keeps draining this buffer to the host.
     * Note: this is why CFG_TUD_CDC_TX_BUFSIZE in tusb_config.h must be
     * larger than PROTOCOL_FRAME_MAX_SIZE - otherwise the biggest frames
     * (len 4096 -> 8212 bytes) would NEVER fit and would always drop. */
    if (tud_cdc_n_write_available(0) < len) {
        if (dropped_frames < 0xFFFFu) {
            dropped_frames++;
        }
        return false;
    }

    /* Same-thread guarantee: nothing between the available() check and
     * this write can shrink the buffer (we are not preempted; tud_task is
     * not called from interrupts), so the write always succeeds in full. */
    size_t written = tud_cdc_n_write(0, buf, (uint32_t)len);
    tud_cdc_n_write_flush(0); /* push as many complete 64-byte packets to
                               * the endpoint FIFO as fit - non-blocking */

    if (written != len) {
        /* Should be unreachable (see above) but if it ever happens,
         * treat it exactly like a drop so counters stay truthful. */
        if (dropped_frames < 0xFFFFu) {
            dropped_frames++;
        }
        return false;
    }
    return true;
}

bool usb_cdc_connected(void)
{
    return tud_cdc_n_connected(0);
}

uint16_t usb_cdc_dropped_count(void)
{
    return dropped_frames;
}

/* ------------------------------------------------------------------ */
/* Replies                                                              */
/* ------------------------------------------------------------------ */

/* Reply text is short by construction (a status line), so 128 bytes is a
 * comfortable bound; the helpers below never build anything longer. */
#define REPLY_TEXT_MAX 128u

void reply_text(const char *text)
{
    static uint8_t frame[PROTOCOL_FRAME_HEADER_SIZE + REPLY_TEXT_MAX
                         + PROTOCOL_FRAME_CRC_SIZE];
    static uint8_t payload[REPLY_TEXT_MAX];

    size_t tlen = strlen(text);
    if (tlen > REPLY_TEXT_MAX) {
        tlen = REPLY_TEXT_MAX; /* cannot happen with our fixed strings */
    }
    memcpy(payload, text, tlen);

    /* Replies use their own seq counter (protocol.md 2.4). The counter
     * advances even when the frame is dropped: a dropped reply simply
     * leaves a gap, matching the "host counts gaps as loss" model. */
    size_t flen = frame_build(frame, sizeof(frame), PROTOCOL_TYPE_TEXT,
                              0u, reply_seq, payload, (uint16_t)tlen);
    reply_seq = (uint16_t)((reply_seq + 1u) & 0xFFFFu);

    if (flen > 0) {
        (void)usb_cdc_send_frame(frame, flen); /* may drop + count */
    }
}

void reply_ok_kv(const char *first, ...)
{
    static char text[REPLY_TEXT_MAX];

    /* Build "OK" + " piece" for each NULL-terminated argument. A fixed
     * buffer with bounds checks instead of printf-format tricks: replies
     * are a handful of short literal strings and the pieces are all
     * device-controlled (never host input), but the check costs nothing. */
    size_t pos = 0;
    text[pos++] = 'O';
    text[pos++] = 'K';

    va_list ap;
    va_start(ap, first);
    const char *piece = first;
    while (piece != NULL) {
        /* Reserve one byte for the NUL at the end of each write. */
        if (pos + 1u < REPLY_TEXT_MAX) {
            text[pos++] = ' ';
        }
        while (*piece != '\0' && pos + 1u < REPLY_TEXT_MAX) {
            text[pos++] = *piece++;
        }
        piece = va_arg(ap, const char *);
    }
    va_end(ap);
    text[pos] = '\0';

    reply_text(text);
}

void reply_err(const char *reason)
{
    static char text[REPLY_TEXT_MAX];

    /* "ERR " + reason, bounds-checked as above. */
    size_t pos = 0;
    static const char prefix[] = "ERR ";
    for (size_t i = 0; i < sizeof(prefix) - 1u; i++) {
        text[pos++] = prefix[i];
    }
    while (*reason != '\0' && pos + 1u < REPLY_TEXT_MAX) {
        text[pos++] = *reason++;
    }
    text[pos] = '\0';

    reply_text(text);
}
