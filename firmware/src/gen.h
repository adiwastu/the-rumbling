/*
 * gen.h - the signal generator on GP15 (PWM slice 7 channel B, RC-filtered
 * by the front end; `gen fast` bypasses the RC filter via a hardware
 * jumper - see hardware/generator.md).
 *
 * The output value stream is a static table played into the PWM compare
 * register (CC) by a DMA channel paced one transfer per PWM period
 * (DREQ = pwm wrap). Because PWM CC and TOP are double-buffered and latch
 * at counter wrap (RP2040 datasheet section 4.5), changing the table or
 * frequency never produces a partial/mid-period pulse: the new values
 * latch cleanly at a wrap boundary.
 */

#ifndef GEN_H
#define GEN_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    GEN_WAVE_SINE = 0,
    GEN_WAVE_SQUARE, /* the only shape that uses duty */
    GEN_WAVE_TRI,
    GEN_WAVE_SAW,    /* rising */
    GEN_WAVE_DC
} gen_wave_t;

void gen_init(void);

/* Parameters (per protocol.md section 1.1):
 *   wave   shape selection
 *   freq   target frequency in Hz; snaps to the representable grid and
 *          writes the actual value to *actual_hz. Inputs down to 0.001 Hz
 *          snap to the 1 Hz floor. Table mode supports 1 Hz..10 kHz;
 *          targets up to 1 MHz are accepted for `gen fast` (protocol.md's
 *          documented stretch max) and snap to the raw-square grid.
 *   amp    PEAK amplitude in mV (0..3300)
 *   offset DC offset in mV (-1650..1650); amp+|offset| is clamped into
 *          the 0..3300 mV envelope at table build time
 *   duty   percent high time, square only (1..99, default 50)
 * Returns false when a value is out of range. */
bool gen_set_wave(gen_wave_t wave);
bool gen_set_freq(float target_hz, float *actual_hz);
bool gen_set_amp(uint32_t mv);
bool gen_set_offset(int32_t mv);
bool gen_set_duty(uint32_t percent);

/* `gen on` / `gen off`. Off drives the pin low (offset released to 0 V). */
void gen_on(void);
void gen_off(void);
bool gen_is_on(void);

/* `gen fast on|off` (stretch feature): raw PWM square, no DMA table, up
 * to ~1 MHz target. When turned off the normal table mode resumes. */
bool gen_set_fast(bool fast);
bool gen_is_fast(void);

#ifdef __cplusplus
}
#endif

#endif /* GEN_H */
