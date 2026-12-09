/*
 * capture.c - ADC + DMA free-running capture with software trigger.
 *
 * HOW THE DATA FLOWS
 * ------------------
 *   ADC (GP26/ADC0, free-running) --> ADC FIFO --DREQ--> DMA --> adc_ring[]
 *                                                            (16 KiB ring)
 *   main loop: capture_poll() reads dma write_addr, scans the new samples
 *   for the trigger edge, assembles pre/post-trigger frames into a static
 *   buffer, hands them to usb_cdc (which drops, never blocks, on
 *   backpressure - protocol.md section 4).
 *
 * WHY THE RING IS 8192 x uint16_t ALIGNED TO 16384
 * ------------------------------------------------
 * The RP2040 DMA "ring" replaces the low bits of the write address with a
 * free-running counter: the address wraps around automatically. That only
 * works if the buffer size is a power of two AND the buffer starts
 * 16384-byte aligned, so the wrapped address lands exactly back in the
 * buffer. __attribute__((aligned(16384))) requests that alignment from the
 * linker (it will place this 16 KiB blob on a 16 KiB boundary).
 */

#include "capture.h"

#include <stdbool.h>
#include <stdint.h>

#include "hardware/adc.h"
#include "hardware/dma.h"
#include "pico/stdlib.h"

#include "calib.h"
#include "protocol.h"
#include "trigger.h"
#include "usb_cdc.h"

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

#define ADC_INPUT_GPIO      26u  /* GP26 = ADC0, the scope input pin   */

/* Ring geometry (see file comment for why power-of-two + alignment). */
#define ADC_RING_LEN        8192u                       /* samples       */
#define ADC_RING_BYTES      (ADC_RING_LEN * 2u)         /* 16384 bytes   */
#define ADC_RING_BYTES_SHIFT 14u /* log2(16384): DMA ring size bits    */
#define ADC_RING_MASK       (ADC_RING_LEN - 1u)

/* Noise band for the trigger, in ADC counts. 12 counts is ~0.3% of full
 * scale: comfortably above the ADC's DNL/noise wiggle (ENOB ~9 bits per
 * the README hard limits) but small enough not to swallow real signal
 * steps smaller than that. */
#define TRIG_HYSTERESIS     12u

/* AUTO trigger timeout (brief): give up after one frame plus 4096 extra
 * samples (roughly one extra ring pass for the default sizes) and emit an
 * untriggered frame anyway so the trace keeps scrolling. */
#define AUTO_TIMEOUT_EXTRA  4096u

/* ADC reference in millivolts. On the stock Pico, ADC_VREF is tied to the
 * 3.3 V regulator rail (there is a filter but no independent reference);
 * an external ADC_VREF override is a documented hardware option (docs/
 * calibration.md), which is why this is a variable-friendly constant and
 * not baked into the sample math. */
#define ADC_VREF_MV         3300u

/* Sample rate limits from protocol.md section 1.1 (`rate`), and the ADC
 * clock math: the ADC is clocked from the 48 MHz USB PLL and takes a
 * fixed 96 cycles per conversion, so rate = 48e6 / ((1 + DIV.INT) * 96). */
#define ADC_CLOCK_HZ        48000000u
#define ADC_CYCLES_PER_SAMPLE 96u
#define MIN_RATE_HZ         1000u
#define MAX_RATE_HZ         500000u

/* Frame length limits from protocol.md section 1.1 (`len`). */
#define MIN_LEN_SAMPLES     128u
#define MAX_LEN_SAMPLES     4096u

#define MAX_TRIG_POS_PCT    90u

/* Boot-time defaults; the app reconfigures everything on connect. 100 kS/s
 * keeps the default stream safely inside what full-speed USB sustains. */
#define DEFAULT_RATE_HZ     100000u
#define DEFAULT_LEN         1024u
#define DEFAULT_LEVEL       2048u

/* ------------------------------------------------------------------ */
/* Static buffers (no dynamic allocation anywhere after startup)       */
/* ------------------------------------------------------------------ */

/* The DMA target ring. */
static uint16_t adc_ring[ADC_RING_LEN] __attribute__((aligned(ADC_RING_BYTES)));

/* Staging for one frame's calibrated samples (protocol.md 1.2), the packed
 * payload, and the full frame. All fixed-size worst case so no allocation
 * or resizing ever happens at runtime. */
static uint16_t cal_samples[MAX_LEN_SAMPLES];
static uint8_t payload_buf[PROTOCOL_MAX_PAYLOAD];
static uint8_t tx_frame[PROTOCOL_FRAME_MAX_SIZE];

/* ------------------------------------------------------------------ */
/* Module state                                                        */
/* ------------------------------------------------------------------ */

static int dma_ch = -1; /* claimed DMA channel, -1 = init failed        */
static dma_channel_config dma_cfg; /* kept to re-prime after aborts     */

static capture_mode_t mode = CAP_MODE_IDLE;
static capture_trig_mode_t trig_mode = CAP_TRIG_NORMAL;
static trigger_cfg_t tcfg = {
    TRIGGER_EDGE_RISE, DEFAULT_LEVEL, TRIG_HYSTERESIS
};
static uint8_t trig_pos_pct = 50u; /* protocol.md: default center       */

static uint32_t samp_rate_hz = DEFAULT_RATE_HZ;
static uint32_t frame_len = DEFAULT_LEN;

/* Trigger scan state. scan_pos = next ring index to feed the scanner;
 * the arming flag itself lives in trigger_state_t (pure C, testable). */
static trigger_state_t tstate;
static uint32_t scan_pos;
static uint32_t samples_since_arm; /* for the AUTO timeout              */
static int32_t pending_trig;       /* trigger found, waiting for the
                                    * post-trigger half; -1 = none      */

/* Roll mode emit cursor: next ring index where the next frame starts. */
static uint32_t roll_pos;

/* Data-frame seq counter (protocol.md 2.1: independent of status). */
static uint16_t data_seq;

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

/* Forward distance from ring index a to b, in samples: how many samples
 * after a (wrapping) you must step to reach b. */
static uint32_t ring_dist(uint32_t a, uint32_t b)
{
    return (b + ADC_RING_LEN - a) & ADC_RING_MASK;
}

/* Samples before the trigger inside a frame (trig pos percent of len). */
static uint32_t pre_trigger_count(void)
{
    return ((uint32_t)trig_pos_pct * frame_len) / 100u;
}

/* Current DMA write head, in ring-sample indices.
 *
 * Race-safety of reading the register: the RP2040 datasheet defines
 * WRITE_ADDR as "the next address to be written", updated automatically
 * each time a write COMPLETES. So the snapshot we read is a one-past-
 * the-end cursor and every sample strictly behind it is already in SRAM;
 * DMA never revisits an address inside the ring. We therefore scan up to
 * but excluding the snapshot index and read nothing the DMA might still
 * be writing - no lock, no interrupt disabling needed. (We re-read the
 * register per poll, so we only ever fall further behind, never ahead.) */
static uint32_t ring_head(void)
{
    uint32_t addr = dma_hw->ch[dma_ch].write_addr;
    return ((addr - (uint32_t)(uintptr_t)adc_ring) / 2u) & ADC_RING_MASK;
}

/* Forget all trigger progress: used on run/arm/stop and after parameter
 * changes, because counters that were calibrated in "samples at the old
 * rate" are meaningless at a new rate. */
static void reset_scan_state(void)
{
    uint32_t head = (dma_ch >= 0) ? ring_head() : 0u;
    scan_pos = head;
    roll_pos = head;
    samples_since_arm = 0;
    pending_trig = -1;
    trigger_reset(&tstate);
}

/* ------------------------------------------------------------------ */
/* DMA + ADC plumbing                                                  */
/* ------------------------------------------------------------------ */

/* Stop acquisition: ADC halted, DMA aborted, FIFO flushed.
 *
 * Ordering note: adc_run(false) comes FIRST, so by the time the DMA is
 * aborted no new ADC data arrives and its DREQ deasserts as the FIFO
 * drains. dma_channel_abort() does not clear the channel's EN bit, but
 * with no DREQ the channel stays parked between here and hw_start()
 * (which re-primes everything anyway). This is unlike a PWM-wrap-paced
 * channel, whose DREQ keeps firing and which must have EN cleared to
 * truly stop - see gen.c. */
static void capture_hw_stop(void)
{
    adc_run(false);
    if (dma_ch >= 0) {
        dma_channel_abort(dma_ch);
    }
    adc_fifo_drain();
}

/* (Re)start acquisition: FIFO config, DMA channel fully re-primed from
 * the ring base, then free-run enabled. Called from init, after parameter
 * changes, and after the flash stall. */
static void capture_hw_start(void)
{
    /* FIFO: enable, DMA request per sample (threshold 0), no error
     * flagging into the FIFO, no 8-bit shifting - we want the full u16. */
    adc_fifo_setup(true, true, 0, false, false);

    if (dma_ch >= 0) {
        /* Full configure + trigger in one call. dma_channel_abort() left
         * every register (including EN) untouched, so this rewrites the
         * whole channel from the saved config and starts it cleanly from
         * the ring base. Transfer count = UINT32_MAX: the ring wraps the
         * write address forever, so the count can never run out and the
         * channel never halts. */
        dma_channel_configure(dma_ch, &dma_cfg, adc_ring, &adc_hw->fifo,
                              UINT32_MAX, true);
    }

    adc_run(true); /* free-run conversions forever */
}

void capture_init(void)
{
    adc_init();
    adc_gpio_init(ADC_INPUT_GPIO);
    adc_select_input(0); /* ADC0 = GP26 */

    dma_ch = dma_claim_unused_channel(true /* required: fail hard if none */);

    dma_cfg = dma_channel_get_default_config(dma_ch);
    channel_config_set_transfer_data_size(&dma_cfg, DMA_SIZE_16);
    channel_config_set_read_increment(&dma_cfg, false); /* fixed FIFO addr */
    channel_config_set_write_increment(&dma_cfg, true); /* walk the ring  */
    channel_config_set_dreq(&dma_cfg, DREQ_ADC); /* paced by the ADC FIFO  */
    /* Ring on the WRITE address, wrapping in 16384 bytes (2^14). */
    channel_config_set_ring(&dma_cfg, true, ADC_RING_BYTES_SHIFT);
    channel_config_set_enable(&dma_cfg, true);

    /* Boot default rate (protocol.md 1.4: INT = 48e6/(96*rate) - 1 = 4). */
    adc_set_clkdiv(4.0f);

    /* Prime the DMA and start free-running BEFORE seeding the scan cursor:
     * after the DMA starts, write_addr points into the ring and ring_head()
     * is meaningful. The mode stays IDLE, so nothing is scanned or sent
     * until `run`/`single` - but the ring is always warm with fresh
     * samples, giving `run` valid pre-trigger history immediately. */
    capture_hw_start();
    reset_scan_state();
}

/* ------------------------------------------------------------------ */
/* Configuration commands                                              */
/* ------------------------------------------------------------------ */

bool capture_set_rate(uint32_t target_hz, uint32_t *actual_hz)
{
    if (target_hz < MIN_RATE_HZ || target_hz > MAX_RATE_HZ) {
        return false;
    }

    /* protocol.md 1.4: INT = round(48e6 / (96 * rate)) - 1. 64-bit math:
     * 48e6 * rate overflows 32 bits. round(a/b) = (a + b/2) / b in
     * integer arithmetic. */
    uint64_t denom = (uint64_t)target_hz * ADC_CYCLES_PER_SAMPLE;
    uint64_t q = ((uint64_t)ADC_CLOCK_HZ + denom / 2u) / denom;
    uint32_t div_int = (uint32_t)q - 1u;
    if (div_int > 65535u) {
        div_int = 65535u; /* out of range is already rejected above */
    }

    uint32_t actual = ADC_CLOCK_HZ / ((div_int + 1u) * ADC_CYCLES_PER_SAMPLE);

    samp_rate_hz = actual;

    /* Live reconfiguration per the brief: stop, drain, new divider,
     * restart, reset scan state (counters calibrated at the old rate are
     * meaningless at the new one). The divider is written while the ADC
     * is STOPPED - strictly safer than trusting reconfiguration while
     * conversions are running. */
    capture_hw_stop();
    adc_set_clkdiv((float)div_int); /* SDK: period = (1 + clkdiv) * 96 cycles */
    capture_hw_start();
    reset_scan_state();

    if (actual_hz != NULL) {
        *actual_hz = actual;
    }
    return true;
}

bool capture_set_len(uint32_t samples)
{
    bool pow2 = (samples != 0u) && ((samples & (samples - 1u)) == 0u);
    if (!pow2 || samples < MIN_LEN_SAMPLES || samples > MAX_LEN_SAMPLES) {
        return false;
    }
    frame_len = samples;
    reset_scan_state();
    return true;
}

void capture_set_trig_mode(capture_trig_mode_t m)
{
    trig_mode = m;
    reset_scan_state();
}

void capture_set_edge(trigger_edge_t edge)
{
    tcfg.edge = edge;
    trigger_reset(&tstate);
}

bool capture_set_level(uint32_t counts)
{
    if (counts > 4095u) {
        return false;
    }
    tcfg.level = (uint16_t)counts;
    trigger_reset(&tstate);
    return true;
}

bool capture_set_pos(uint32_t percent)
{
    if (percent > MAX_TRIG_POS_PCT) {
        return false;
    }
    trig_pos_pct = (uint8_t)percent;
    return true;
}

void capture_run(void)
{
    mode = CAP_MODE_RUN;
    reset_scan_state();
}

void capture_stop(void)
{
    mode = CAP_MODE_IDLE;
    /* ADC/DMA keep free-running: the ring stays warm so the next `run`
     * immediately has valid pre-trigger history. No frames are scanned
     * or sent while idle. */
}

bool capture_arm_single(void)
{
    if (dma_ch < 0) {
        return false; /* ERR not_armed: only possible if init failed */
    }
    mode = CAP_MODE_SINGLE;
    reset_scan_state();
    return true;
}

capture_mode_t capture_mode(void)
{
    return mode;
}

uint8_t capture_status_state(void)
{
    if (mode == CAP_MODE_IDLE) {
        return PROTOCOL_STATUS_STATE_IDLE;
    }
    if (trig_mode == CAP_TRIG_OFF) {
        return PROTOCOL_STATUS_STATE_STREAMING;
    }
    return PROTOCOL_STATUS_STATE_ARMED;
}

void capture_pause_for_flash(void)
{
    /* Flash erase/program stalls the XIP bus for tens of milliseconds;
     * freeze acquisition deterministically around it. The sample stream
     * gets an honest hole (real time passed with no samples) - we do not
     * pretend otherwise. */
    capture_hw_stop();
}

void capture_resume_after_flash(void)
{
    reset_scan_state();
    capture_hw_start();
}

/* ------------------------------------------------------------------ */
/* Frame assembly and sending                                          */
/* ------------------------------------------------------------------ */

/* Build one data frame from ring samples starting at `start` and try to
 * send it. USB backpressure drops the frame (counted inside usb_cdc) but
 * never blocks sampling. The data seq counter advances either way: a gap
 * in seq is exactly how the host detects dropped frames (protocol.md 3). */
static void emit_frame(uint32_t start, uint16_t trig_idx, bool roll)
{
    uint16_t count = (uint16_t)frame_len;

    /* Copy out of the ring applying calibration on the way (protocol.md
     * 1.2). One simple per-sample loop instead of two wrapped memcpy
     * spans: the calibration multiply makes plain memcpy impossible
     * anyway, and a frame's 4096 iterations are nothing against the
     * frame period. Note the trigger SCANNER saw raw counts (protocol.md
     * 1.1: level is in raw ADC counts); calibration is applied exactly
     * once, here. */
    for (uint32_t i = 0; i < count; i++) {
        cal_samples[i] = calib_apply(adc_ring[(start + i) & ADC_RING_MASK]);
    }

    size_t plen = protocol_pack_data_payload(payload_buf, sizeof(payload_buf),
                                             samp_rate_hz, trig_idx,
                                             ADC_VREF_MV, cal_samples, count);
    if (plen == 0) {
        return; /* cannot happen with our fixed sizes; stay silent */
    }

    uint8_t flags = 0u;
    if (roll) {
        flags |= PROTOCOL_FLAG_ROLL;
    }
    if (calib_is_active()) {
        flags |= PROTOCOL_FLAG_CAL;
    }

    size_t flen = frame_build(tx_frame, sizeof(tx_frame), PROTOCOL_TYPE_DATA,
                              flags, data_seq, payload_buf, (uint16_t)plen);
    data_seq = (uint16_t)((data_seq + 1u) & 0xFFFFu);

    if (flen > 0) {
        (void)usb_cdc_send_frame(tx_frame, flen);
    }
}

/* ------------------------------------------------------------------ */
/* Main-loop polling                                                   */
/* ------------------------------------------------------------------ */

/* Trig mode OFF (roll): emit consecutive frame_len-sample chunks from
 * roll_pos, as fast as new samples allow, with the roll flag set and no
 * trigger index. Frames tile the ring seamlessly - no gaps, no overlap. */
static void poll_roll(uint32_t wr)
{
    while (ring_dist(roll_pos, wr) >= frame_len) {
        emit_frame(roll_pos, PROTOCOL_TRIG_INDEX_NONE, true);
        roll_pos = (roll_pos + frame_len) & ADC_RING_MASK;
    }
}

/* A trigger is pending: wait until its post-trigger samples have arrived,
 * then assemble the frame (pre-trigger part ends exactly at the trigger
 * sample, frame[trigIdx] == trigger). */
static void poll_pending(uint32_t wr)
{
    uint32_t p = (uint32_t)pending_trig;
    uint32_t pre = pre_trigger_count();
    uint32_t post = frame_len - pre;

    if (ring_dist(p, wr) < post) {
        return; /* still collecting the post-trigger half */
    }

    uint32_t start = (p + ADC_RING_LEN - pre) & ADC_RING_MASK;

    /* Defensive: if the main loop stalled for (nearly) a whole ring
     * period, the pre-trigger samples may already have been overwritten.
     * With an 8192-sample ring, a 4096-frame and a poll every few hundred
     * microseconds this cannot happen in practice; if it ever does, drop
     * the frame rather than emit garbage. */
    if (ring_dist(start, wr) >= frame_len) {
        emit_frame(start, (uint16_t)pre, false);
    }

    /* Re-arm: scan resumes just after the fired sample with a fresh
     * state, so the next trigger must be a genuinely new crossing. */
    scan_pos = (p + 1u) & ADC_RING_MASK;
    samples_since_arm = 0;
    trigger_reset(&tstate);
    pending_trig = -1;

    /* protocol.md `single`: after exactly one frame, stop. Also applies
     * when `run` was issued with `trig mode single`. The main loop picks
     * up the mode change and sends the transition status frame. */
    if (mode == CAP_MODE_SINGLE || trig_mode == CAP_TRIG_SINGLE) {
        mode = CAP_MODE_IDLE;
    }
}

/* Scan whatever arrived since the last poll. The ring window may wrap, so
 * scan it in up to two contiguous chunks. */
static void poll_trigger(uint32_t wr)
{
    uint32_t avail = ring_dist(scan_pos, wr);
    uint32_t scanned = 0;

    while (scanned < avail && pending_trig < 0) {
        uint32_t chunk = avail - scanned;
        uint32_t to_end = ADC_RING_LEN - scan_pos;
        if (chunk > to_end) {
            chunk = to_end;
        }

        int32_t idx = trigger_scan(&adc_ring[scan_pos], chunk, &tcfg, &tstate);
        scanned += chunk;

        if (idx >= 0) {
            uint32_t p = (scan_pos + (uint32_t)idx) & ADC_RING_MASK;
            pending_trig = (int32_t)p;
            samples_since_arm = 0;
            /* Note scan_pos stays behind: poll_pending re-bases it to
             * p+1 when the frame completes. Samples between p and the
             * write head are not lost - they were already consumed into
             * this frame. */
        } else {
            scan_pos = (scan_pos + chunk) & ADC_RING_MASK;
        }
    }

    if (pending_trig >= 0) {
        return;
    }

    samples_since_arm += scanned;

    /* AUTO timeout: no edge within one frame plus one extra ring pass.
     * Emit an untriggered frame anyway (trigIdx = 0xFFFF) so auto mode
     * always shows something, then re-arm. In SINGLE mode this frame
     * completes the shot. */
    if (trig_mode == CAP_TRIG_AUTO
            && samples_since_arm >= frame_len + AUTO_TIMEOUT_EXTRA) {
        uint32_t start = (wr + ADC_RING_LEN - frame_len) & ADC_RING_MASK;
        emit_frame(start, PROTOCOL_TRIG_INDEX_NONE, false);
        samples_since_arm = 0;
        trigger_reset(&tstate);
        if (mode == CAP_MODE_SINGLE) {
            mode = CAP_MODE_IDLE;
        }
    }
}

void capture_poll(void)
{
    if (mode == CAP_MODE_IDLE || dma_ch < 0) {
        return; /* hardware keeps sampling; nobody is watching */
    }

    uint32_t wr = ring_head();

    if (trig_mode == CAP_TRIG_OFF) {
        poll_roll(wr);
    } else if (pending_trig >= 0) {
        poll_pending(wr);
    } else {
        poll_trigger(wr);
    }
}
