/*
 * gen.c - PWM + DMA waveform generator on GP15.
 *
 * GP15 is PWM slice 7, channel B: RP2040 PWM slice = (pin >> 1) & 7 gives
 * (15 >> 1) & 7 = 7, and odd pins are the B channel - but we do NOT rely
 * on that arithmetic: pwm_gpio_to_slice_num()/pwm_gpio_to_channel() do the
 * mapping for us, so the code survives a pin change.
 *
 * WHY DMA INTO THE CC REGISTER IS GLITCH-FREE
 * -------------------------------------------
 * The PWM compare (CC) and wrap (TOP) registers are double-buffered and
 * only latch at a counter wrap (RP2040 datasheet section 4.5). The DMA
 * paces ONE CC write per PWM period (DREQ = slice wrap), so every value
 * in the table lands in hardware exactly once per period, aligned to the
 * wrap boundary. Rebuilding the table and restarting DMA therefore never
 * emits a partial pulse: the output continues at the old values until a
 * wrap, then latches the new table starting at index 0 - a clean cycle
 * boundary, not a glitch.
 *
 * CLOCKING
 * --------
 * PWM is clocked from sys_clk (125 MHz on a stock Pico). We deliberately
 * do NOT change clk_sys - every other peripheral assumes it.
 *
 * NOTE ON THE DIVIDER (correction vs the original brief): the RP2040 PWM
 * divider is INT8.FRAC4 fixed point - the integer part is only 8 bits
 * (0..255). A divider of 256 is NOT representable, so the candidate list
 * is {1, 16, 255} (matching hardware/generator.md section 2) instead of
 * the brief's {1, 16, 256}. Passing exact integers as floats to
 * pwm_set_clkdiv() is safe: they map exactly into the 8.4 format.
 */

#include "gen.h"

#include <math.h>
#include <stdbool.h>
#include <stdint.h>

#include "hardware/dma.h"
#include "hardware/gpio.h"
#include "hardware/pwm.h"
#include "pico/stdlib.h"

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

#define GEN_PIN            15u    /* generator output pin (front end RC) */

/* sys_clk on a stock Pico. PWM frequency math is exact only if clk_sys
 * really is 125 MHz (the SDK default) - another reason never to
 * reconfigure the clock in this project. */
#define GEN_SYS_CLK_HZ     125000000.0f

/* Table is up to 256 entries of u16. The DMA read ring wraps in
 * (table_len * 2) bytes, which requires the table to be aligned to the
 * ring size - aligned(512) covers the largest ring (256 * 2). */
#define GEN_TABLE_MAX      256u
#define GEN_TABLE_ALIGN    (GEN_TABLE_MAX * 2u) /* 512 */

/* Ring sizes tried, largest first: a bigger table means more samples per
 * cycle (smoother wave) but a lower TOP for the same frequency, trading
 * frequency resolution against amplitude resolution. The solver below
 * balances the two. */
static const uint32_t gen_n_candidates[6] = { 256u, 128u, 64u, 32u, 16u, 8u };

/* Integer clock dividers tried, smallest first (larger TOP+1 for a given
 * frequency = better resolution in both axes). All <= 255, see the
 * divider note above; same list as hardware/generator.md section 2. */
static const uint32_t gen_div_candidates[3] = { 1u, 16u, 255u };

#define GEN_TOP_PLUS1_MIN  2u      /* TOP+1 must be >= 2 to toggle at all */
#define GEN_TOP_PLUS1_MAX  65536u  /* TOP is 16-bit */
#define GEN_MIN_TOP_RES    100u    /* amplitude floor for the preferred
                                    * solution: >= ~6.6 bits of CC range */
#define GEN_ERR_PREFERRED  0.001f /* preferred solution: err <= 0.1% */

/* Output envelope (protocol.md: amp 0..3300 mV, offset -1650..1650 mV).
 * Frequency ranges: table mode supports 1 Hz..10 kHz (protocol.md gen
 * freq); `gen fast` is documented up to 1 MHz, hence the wider acceptance
 * ceiling in gen_set_freq(). */
#define GEN_FULLSCALE_MV     3300.0f
#define GEN_MIN_FREQ_HZ      1.0f
#define GEN_FAST_MAX_FREQ_HZ 1000000.0f
#define GEN_MAX_AMP_MV       3300u
#define GEN_MIN_OFFSET_MV    (-1650)
#define GEN_MAX_OFFSET_MV    1650
#define GEN_MIN_DUTY         1u
#define GEN_MAX_DUTY         99u
#define GEN_DEFAULT_DUTY     50u

/* ------------------------------------------------------------------ */
/* Static state (all allocation happens at build time)                 */
/* ------------------------------------------------------------------ */

static uint16_t wave_table[GEN_TABLE_MAX] __attribute__((aligned(GEN_TABLE_ALIGN)));
static uint32_t table_len = GEN_TABLE_MAX; /* entries actually used (pow2) */

static uint gen_slice;  /* PWM slice of GEN_PIN (7 for GP15) */
static uint gen_chan;   /* PWM channel A=0 / B=1 (B for GP15) */
static int  gen_dma_ch = -1;

static gen_wave_t wave = GEN_WAVE_SINE;
static float freq_hz = 1000.0f;        /* requested target  */
static float freq_actual_hz = 1000.0f; /* achieved, reported in replies */
static uint32_t amp_mv = 1000u;
static int32_t offset_mv = 0;
static uint32_t duty_pct = GEN_DEFAULT_DUTY;

static bool is_on = false;
static bool fast_mode = false;

/* ------------------------------------------------------------------ */
/* Register plumbing                                                   */
/* ------------------------------------------------------------------ */

/*
 * The DMA target: our half of the CC register.
 *
 * CC is a 32-bit register holding channel A in bits 15:0 and channel B in
 * bits 31:16. A 16-bit DMA write only updates the addressed halfword (the
 * bus fabric honors the narrow write), so aiming the transfer at
 * &cc + halfword_lane updates ONLY our channel's compare value - the
 * other channel keeps whatever it had. In the SDK PWM_CHAN_A == 0 and
 * PWM_CHAN_B == 1, which happens to equal the halfword lane index, and
 * pwm_gpio_to_channel() returns exactly that 0/1. (This halfword trick is
 * the same one pico-extras' audio_pwm uses.)
 */
static io_rw_16 *gen_cc_lane(void)
{
    return (io_rw_16 *)&pwm_hw->slice[gen_slice].cc + gen_chan;
}

/* Stop the table DMA for real. Safe to call unconditionally.
 *
 * GOTCHA: dma_channel_abort() only raises the hardware ABORT request and
 * waits for BUSY to clear - it does NOT clear the channel's EN bit. On a
 * DREQ-paced channel (ours is paced by the PWM wrap, which fires every
 * period, forever) a disabled-but-still-enabled channel would simply
 * restart on the next wrap trigger, reloading its old TRANS_COUNT. To
 * actually park it we must clear EN ourselves via a non-triggering
 * config write (dma_channel_set_config with trigger=false uses the
 * non-triggering CTRL alias, per the SDK source). */
static void gen_dma_stop(void)
{
    if (gen_dma_ch >= 0) {
        dma_channel_abort(gen_dma_ch);

        dma_channel_config off = dma_channel_get_default_config(gen_dma_ch);
        channel_config_set_enable(&off, false);
        dma_channel_set_config(gen_dma_ch, &off, false);
    }
}

/* Start (or restart) the table playback: one 16-bit transfer into our CC
 * halfword per PWM wrap, reading a ring of table_len entries forever.
 *
 * Restart-vs-mid-flight-edit rationale: we abort + restart whenever the
 * parameters change instead of editing the table under a running DMA.
 * Because CC latches at wrap (see file comment), the worst case is that
 * the remainder of the current period keeps the OLD waveform shape, and
 * the new waveform starts cleanly at table index 0 on the next wrap - no
 * partial pulses, no torn samples. */
static void gen_dma_start(void)
{
    gen_dma_stop();

    uint ring_bits = 0;
    uint32_t ring_bytes = table_len * 2u;
    while ((1u << ring_bits) < ring_bytes) {
        ring_bits++;
    }

    dma_channel_config cfg = dma_channel_get_default_config(gen_dma_ch);
    channel_config_set_transfer_data_size(&cfg, DMA_SIZE_16);
    channel_config_set_read_increment(&cfg, true);  /* walk the table      */
    channel_config_set_write_increment(&cfg, false);/* fixed CC lane       */
    channel_config_set_dreq(&cfg, pwm_get_dreq(gen_slice)); /* per wrap    */
    channel_config_set_ring(&cfg, false, ring_bits);/* ring on READ addr   */
    channel_config_set_enable(&cfg, true);

    dma_channel_configure(gen_dma_ch, &cfg, gen_cc_lane(), wave_table,
                          UINT32_MAX, true);
}

/* ------------------------------------------------------------------ */
/* Frequency solver                                                    */
/* ------------------------------------------------------------------ */

/*
 * Solve f_out = clk_sys / (div * (TOP+1) * N) for a table of N entries.
 *
 * Worked examples (with GEN_SYS_CLK_HZ = 125 MHz; verified against a
 * reference implementation of this exact algorithm):
 *   1 Hz    -> div 16, N 256, TOP+1 30518: 125e6 / (16 * 30518 * 256)
 *              = 0.999986 Hz (-0.0014% error). (div 1 does not fit:
 *              TOP+1 would be 488281 > 65536.)
 *   1000 Hz -> div 1,  N 256, TOP+1  488: 1000.58 Hz (0.058% error).
 *   10 kHz  -> div 1,  N  32, TOP+1  391: 9990.4 Hz (0.096%).
 *              (N 64 gives 10016 Hz = 0.16%, over the 0.1% bound; N 128
 *              and N 256 would push TOP+1 under 100 - too little
 *              amplitude resolution. So N 32 is the largest table that
 *              satisfies both bounds - exactly the brief's policy.)
 *
 * Policy (from the brief): prefer the LARGEST N whose TOP+1 lands in
 * [100, 65536] with error <= 0.1%; otherwise take the minimal-error
 * solution with TOP+1 in [2, 65536]. Within one N, the smallest divider
 * is preferred because it gives the largest TOP+1 (finest resolution).
 * Returns false only for pathological inputs (f <= 0 / NaN).
 */
static bool gen_solve(float target, uint32_t *out_div, uint32_t *out_n,
                      uint32_t *out_top_plus1, float *out_actual)
{
    if (!(target > 0.0f)) {
        return false; /* rejects NaN and <= 0 */
    }

    float best_err = 1e30f;
    uint32_t b_div = 1u, b_n = 8u, b_t = GEN_TOP_PLUS1_MIN;
    float b_act = target;

    for (uint32_t ni = 0; ni < 6u; ni++) {
        const uint32_t n = gen_n_candidates[ni];
        for (uint32_t di = 0; di < 3u; di++) {
            const uint32_t div = gen_div_candidates[di];
            const float base = GEN_SYS_CLK_HZ / (float)div;

            uint32_t t = (uint32_t)lroundf(base / ((float)n * target));
            if (t < GEN_TOP_PLUS1_MIN || t > GEN_TOP_PLUS1_MAX) {
                continue; /* does not fit the 16-bit compare range */
            }
            float actual = base / ((float)t * (float)n);
            float err = fabsf(actual - target) / target;

            /* Track the overall best (minimal err) candidate. */
            if (err < best_err) {
                best_err = err;
                b_div = div;
                b_n = n;
                b_t = t;
                b_act = actual;
            }

            /* Preferred: first (largest N, then smallest div) candidate
             * meeting both the resolution floor and the error bound.
             * Because we scan N from largest to smallest and div from
             * smallest to largest, the FIRST such hit is exactly the
             * policy's choice - take it and stop. */
            if (t >= GEN_MIN_TOP_RES && err <= GEN_ERR_PREFERRED) {
                *out_div = div;
                *out_n = n;
                *out_top_plus1 = t;
                *out_actual = actual;
                return true;
            }
            /* Pass-1 candidates never fail after this point for our
             * supported 1 Hz..10 kHz range; if they ever would, the
             * minimal-error candidate tracked above is the fallback. */
        }
    }

    /* Fallback: minimal error over everything that fits. */
    if (best_err == 1e30f) {
        return false; /* nothing fit at all (target far outside range) */
    }
    *out_div = b_div;
    *out_n = b_n;
    *out_top_plus1 = b_t;
    *out_actual = b_act;
    return true;
}

/* ------------------------------------------------------------------ */
/* Wave table                                                          */
/* ------------------------------------------------------------------ */

/*
 * Rebuild wave_table[] for the CURRENT solution's TOP.
 *
 * Sample i carries (offset + amp * shape(i)) millivolts, clamped into the
 * 0..3300 mV envelope (this implements protocol.md's "device clamps
 * amp+|offset| to the envelope"), then converted to PWM counts:
 *
 *   counts = round(mV / 3300 * (TOP+1)),  clamped to 0..TOP
 *
 * AMPLITUDE CEILING: CC == TOP+1 would mean "always high" (a duty cycle
 * above 100%), which is why counts clamp at TOP. The reachable peak is
 * therefore 3.3 V * TOP/(TOP+1): 99.998% at TOP=65535 (1 Hz sine), but
 * only 99.7% at TOP=391 (10 kHz square) - ~10 mV short. Documented, not
 * a bug: it is inherent to PWM-only output.
 */
static void gen_build_table(uint32_t top_plus1)
{
    const uint32_t top = top_plus1 - 1u;
    const float two_pi = 6.28318530717958647692f;

    uint32_t square_high = (table_len * duty_pct) / 100u; /* square only */

    for (uint32_t i = 0; i < table_len; i++) {
        float phase = (float)i / (float)table_len; /* 0..1 over one cycle */
        float shape;

        switch (wave) {
        case GEN_WAVE_SINE:
            shape = sinf(phase * two_pi);
            break;
        case GEN_WAVE_SQUARE:
            shape = (i < square_high) ? 1.0f : -1.0f;
            break;
        case GEN_WAVE_TRI:
            /* 0..0.5 rises -1..+1, 0.5..1 falls +1..-1. */
            shape = (phase < 0.5f) ? (4.0f * phase - 1.0f)
                                   : (3.0f - 4.0f * phase);
            break;
        case GEN_WAVE_SAW:
            shape = 2.0f * phase - 1.0f; /* rising ramp */
            break;
        case GEN_WAVE_DC:
        default:
            shape = 0.0f; /* flat line at the offset */
            break;
        }

        float mv = (float)offset_mv + (float)amp_mv * shape;
        if (mv < 0.0f) {
            mv = 0.0f;
        }
        if (mv > GEN_FULLSCALE_MV) {
            mv = GEN_FULLSCALE_MV;
        }

        uint32_t counts = (uint32_t)lroundf(
            mv / GEN_FULLSCALE_MV * (float)top_plus1);
        if (counts > top) {
            counts = top; /* the documented amplitude ceiling */
        }
        wave_table[i] = (uint16_t)counts;
    }
}

/* ------------------------------------------------------------------ */
/* Apply modes                                                         */
/* ------------------------------------------------------------------ */

/*
 * DC gets a DEDICATED path instead of the table solver.
 *
 * Why: a DC level is one constant compare value - the table shape is
 * irrelevant, so N should be 1, not whatever the waveform solver picks.
 * Going through the normal solve (e.g. 1 kHz -> N 256, TOP+1 488) leaves
 * only 488 duty steps, i.e. 3.3 V / 489 = 6.8 mV quantization on the
 * level - enough to eat the calibration pass tolerance at small offsets.
 * Instead we solve for the LARGEST TOP+1 at the requested frequency
 * (smallest divider that fits), giving ~10 000 steps at 10 kHz
 * (0.26 mV/step) and 65 536 steps at the 7.5 Hz raw floor.
 */
static void gen_dc_solve(float target, uint32_t *out_div,
                         uint32_t *out_top_plus1, float *out_actual)
{
    /* Smallest divider whose TOP+1 fits [100, 65536]: the largest duty
     * resolution at the requested frequency. */
    uint32_t div = gen_div_candidates[2]; /* 255: slowest option */
    uint32_t top_plus1 = GEN_TOP_PLUS1_MAX;
    bool found = false;
    for (uint32_t di = 0; di < 3u; di++) {
        div = gen_div_candidates[di];
        uint32_t t = (uint32_t)lroundf(GEN_SYS_CLK_HZ
                                       / ((float)div * target));
        if (t >= GEN_MIN_TOP_RES && t <= GEN_TOP_PLUS1_MAX) {
            top_plus1 = t;
            found = true;
            break;
        }
    }
    if (!found) {
        /* Below the raw-PWM floor (~7.5 Hz at div 255): pin the period
         * at the slowest/longest representable point. The LEVEL itself
         * is unaffected - CC is constant - only the (invisible) carrier
         * frequency differs from the request. */
        div = gen_div_candidates[2];
        top_plus1 = GEN_TOP_PLUS1_MAX;
    }

    *out_div = div;
    *out_top_plus1 = top_plus1;
    *out_actual = GEN_SYS_CLK_HZ / ((float)div * (float)top_plus1);
}

/* DC apply: constant CC, no DMA - one pwm_set_chan_level() call sets the
 * level and it holds forever (CC is re-latched every wrap, same value). */
static bool gen_apply_dc(void)
{
    uint32_t div, top_plus1;
    float actual;
    gen_dc_solve(freq_hz, &div, &top_plus1, &actual);
    freq_actual_hz = actual;

    gen_dma_stop(); /* no table playback for a constant level */

    /* Level in counts, clamped into [0, TOP] with SIGNED arithmetic: a
     * negative offset rounds to a negative count, and clamping that after
     * an unsigned cast would wrap to "always high" - the exact bug this
     * ordering avoids. */
    uint32_t top = top_plus1 - 1u;
    int32_t cc = (int32_t)lroundf((float)offset_mv / GEN_FULLSCALE_MV
                                  * (float)top_plus1);
    if (cc < 0) {
        cc = 0; /* negative offset cannot go below 0 V on this hardware */
    } else if (cc > (int32_t)top) {
        cc = (int32_t)top; /* amplitude ceiling, same as gen_build_table() */
    }

    pwm_set_clkdiv(gen_slice, (float)div);
    pwm_set_wrap(gen_slice, (uint16_t)top);
    pwm_set_chan_level(gen_slice, gen_chan, (uint16_t)cc);
    return true;
}

/* Table mode: solve, build, configure PWM, restart DMA. */
static bool gen_apply_table(void)
{
    if (wave == GEN_WAVE_DC) {
        return gen_apply_dc();
    }

    uint32_t div, n, top_plus1;
    float actual;
    if (!gen_solve(freq_hz, &div, &n, &top_plus1, &actual)) {
        return false;
    }

    table_len = n;
    freq_actual_hz = actual;

    gen_build_table(top_plus1);

    /* Order matters: set the divider and wrap BEFORE the DMA starts
     * pulling values, so the first DMA-written compare value is evaluated
     * with the final period. Both registers latch at the next wrap, so a
     * running output steps over cleanly. */
    pwm_set_clkdiv(gen_slice, (float)div);
    pwm_set_wrap(gen_slice, (uint16_t)(top_plus1 - 1u));
    pwm_set_chan_level(gen_slice, gen_chan, wave_table[0]);

    gen_dma_start();
    return true;
}

/*
 * Solve the raw-square divider/TOP for fast mode. Targets outside what a
 * raw square can represent (~7.5 Hz floor: div 255 with TOP+1 = 65536;
 * ~62.5 MHz ceiling: div 1 with TOP+1 = 2) are PINNED to the nearest
 * representable edge - slow targets clamp DOWN to the floor, fast targets
 * clamp UP to the ceiling - and the caller reports what actually runs.
 */
static void gen_fast_solve(float target, uint32_t *out_div,
                           uint32_t *out_top_plus1, float *out_actual)
{
    /* Smallest divider first: largest TOP+1 for the target frequency. */
    uint32_t div = gen_div_candidates[2]; /* 255: slowest option */
    uint32_t t = GEN_TOP_PLUS1_MAX;       /* slowest representable */
    bool found = false;
    for (uint32_t di = 0; di < 3u; di++) {
        div = gen_div_candidates[di];
        t = (uint32_t)lroundf(GEN_SYS_CLK_HZ / ((float)div * target));
        if (t >= GEN_TOP_PLUS1_MIN && t <= GEN_TOP_PLUS1_MAX) {
            found = true;
            break;
        }
    }
    if (!found) {
        /* Out of representable range in both directions: the div=1
         * result tells us which edge to pin to. */
        uint32_t t1 = (uint32_t)lroundf(GEN_SYS_CLK_HZ / target);
        if (t1 < GEN_TOP_PLUS1_MIN) {
            /* target above ~62.5 MHz: run at the ceiling */
            div = gen_div_candidates[0]; /* 1 */
            t = GEN_TOP_PLUS1_MIN;       /* 2 */
        } else {
            /* target below ~7.5 Hz: run at the floor */
            div = gen_div_candidates[2]; /* 255 */
            t = GEN_TOP_PLUS1_MAX;       /* 65536 */
        }
    }

    *out_div = div;
    *out_top_plus1 = t;
    *out_actual = GEN_SYS_CLK_HZ / ((float)div * (float)t);
}

/* Fast (stretch) mode: raw square from the PWM slice alone, no DMA, no
 * table. The RC filter must be bypassed with the hardware jumper for this
 * to be usable above a few kHz; the spec target is 1 MHz. */
static void gen_apply_fast(void)
{
    uint32_t div, top_plus1;
    float actual;
    gen_fast_solve(freq_hz, &div, &top_plus1, &actual);
    freq_actual_hz = actual;

    gen_dma_stop(); /* fast mode does not use the table DMA */

    /* CC from duty, clamped to [1, TOP]: 1 keeps at least one cycle-high
     * count (duty 1% never disappears entirely), TOP respects the
     * amplitude ceiling described in gen_build_table(). */
    uint32_t t = top_plus1;
    uint32_t top = t - 1u;
    uint32_t cc = (t * duty_pct) / 100u;
    if (cc < 1u) {
        cc = 1u;
    }
    if (cc > top) {
        cc = top;
    }

    pwm_set_clkdiv(gen_slice, (float)div);
    pwm_set_wrap(gen_slice, (uint16_t)top);
    pwm_set_chan_level(gen_slice, gen_chan, (uint16_t)cc);
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

void gen_init(void)
{
    gen_slice = pwm_gpio_to_slice_num(GEN_PIN);
    gen_chan = pwm_gpio_to_channel(GEN_PIN); /* 1 = B for the odd pin 15 */

    gpio_set_function(GEN_PIN, GPIO_FUNC_PWM);

    gen_dma_ch = dma_claim_unused_channel(true);

    /* Defined power-off state: slice running, compare 0 -> pin low. */
    pwm_set_clkdiv(gen_slice, 1.0f);
    pwm_set_wrap(gen_slice, 1023u);
    pwm_set_chan_level(gen_slice, gen_chan, 0u);
    pwm_set_enabled(gen_slice, true);
}

bool gen_set_wave(gen_wave_t w)
{
    wave = w;
    if (is_on && !fast_mode) {
        gen_apply_table(); /* shape lives in the table; rebuild it */
    }
    return true;
}

bool gen_set_freq(float target_hz, float *actual_hz)
{
    /* Acceptance: 0.001 Hz .. GEN_FAST_MAX_FREQ_HZ (1 MHz).
     *
     * protocol.md tension handled here: `gen freq` documents 1..10000 Hz
     * (table mode's supported range), while `gen fast` documents "up to
     * 1 MHz" - and there is no separate fast-frequency command. So the
     * device accepts the wider range: values above 10 kHz are only
     * meaningful with `gen fast on` + the RC-bypass jumper, and accepting
     * them lets the host set the frequency BEFORE flipping fast mode on.
     * Targets below 1 Hz snap to the 1 Hz floor (protocol.md note 5).
     * Every reply reports the actual achieved frequency. */
    if (!(target_hz > 0.0f) || target_hz > GEN_FAST_MAX_FREQ_HZ) {
        return false;
    }
    if (target_hz < GEN_MIN_FREQ_HZ) {
        target_hz = GEN_MIN_FREQ_HZ;
    }
    freq_hz = target_hz;

    if (is_on) {
        if (fast_mode) {
            gen_apply_fast();
        } else {
            gen_apply_table();
        }
    } else {
        /* Output off: solve without touching hardware so the reply still
         * carries the frequency that WOULD be produced. */
        uint32_t div, t;
        float actual;
        if (fast_mode) {
            gen_fast_solve(freq_hz, &div, &t, &actual);
            freq_actual_hz = actual;
        } else if (wave == GEN_WAVE_DC) {
            gen_dc_solve(freq_hz, &div, &t, &actual);
            freq_actual_hz = actual;
        } else if (gen_solve(freq_hz, &div, &t, &actual)) {
            freq_actual_hz = actual;
        }
    }

    if (actual_hz != NULL) {
        *actual_hz = freq_actual_hz;
    }
    return true;
}

bool gen_set_amp(uint32_t mv)
{
    if (mv > GEN_MAX_AMP_MV) {
        return false;
    }
    amp_mv = mv;
    if (is_on && !fast_mode) {
        gen_apply_table();
    }
    return true;
}

bool gen_set_offset(int32_t mv)
{
    if (mv < GEN_MIN_OFFSET_MV || mv > GEN_MAX_OFFSET_MV) {
        return false;
    }
    offset_mv = mv;
    if (is_on && !fast_mode) {
        gen_apply_table();
    }
    return true;
}

bool gen_set_duty(uint32_t percent)
{
    if (percent < GEN_MIN_DUTY || percent > GEN_MAX_DUTY) {
        return false;
    }
    duty_pct = percent;
    if (is_on) {
        if (fast_mode) {
            gen_apply_fast(); /* duty shapes the raw square too */
        } else {
            gen_apply_table(); /* square's high/low split */
        }
    }
    return true;
}

void gen_on(void)
{
    is_on = true;
    if (fast_mode) {
        gen_apply_fast();
    } else {
        (void)gen_apply_table();
    }
}

void gen_off(void)
{
    is_on = false;
    gen_dma_stop();
    /* Compare 0 -> 0% duty -> pin low: "offset released to 0 V" per
     * protocol.md. The slice stays enabled so the next `gen on` starts
     * from a known state. */
    pwm_set_chan_level(gen_slice, gen_chan, 0u);
}

bool gen_is_on(void)
{
    return is_on;
}

bool gen_set_fast(bool fast)
{
    fast_mode = fast;
    if (is_on) {
        if (fast_mode) {
            gen_apply_fast();
        } else {
            (void)gen_apply_table(); /* revert to table mode */
        }
    }
    return true;
}

bool gen_is_fast(void)
{
    return fast_mode;
}
