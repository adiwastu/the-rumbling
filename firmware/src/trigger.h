/*
 * trigger.h - the edge/hysteresis trigger scanner, as pure C with no SDK
 * includes, so tools/host-test can exercise it on a desktop.
 *
 * Hysteresis design (documented choice):
 *
 *   A real scope never fires the trigger on "sample crossed level" alone -
 *   a noisy signal sitting on the threshold would fire hundreds of times
 *   per second. Instead we use the classic two-state hysteresis machine:
 *
 *     Rising edge:
 *       - ARM   when a sample is BELOW  (level - hysteresis)
 *       - FIRE  on the first sample >= level after arming
 *     Falling edge:
 *       - ARM   when a sample is ABOVE  (level + hysteresis)
 *       - FIRE  on the first sample <= level after arming
 *
 *   So a dip of at least `hysteresis` counts below the level is required
 *   before the next edge can fire. Noise smaller than the hysteresis band
 *   cannot re-trigger, no matter how fast it wiggles.
 *
 *   We deliberately do NOT require the firing sample to clear
 *   level + hysteresis (a "wide window" variant); that would miss edges
 *   that stop between level and level + hysteresis (e.g. slow ramps),
 *   which is more confusing for a beginner scope than the noise tradeoff
 *   it buys. One sample below (level - hyst), then first sample at/beyond
 *   level: that is the scheme.
 */

#ifndef TRIGGER_H
#define TRIGGER_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    TRIGGER_EDGE_RISE = 0,
    TRIGGER_EDGE_FALL = 1
} trigger_edge_t;

/* Everything the scanner needs to know. Deliberately tiny and copyable so
 * the capture module can keep one instance and pass it around. */
typedef struct {
    trigger_edge_t edge;
    uint16_t level;      /* trigger threshold in raw ADC counts, 0..4095 */
    uint16_t hysteresis; /* noise band in counts; see header comment     */
} trigger_cfg_t;

/* Scanner state that must SURVIVE between scan calls: samples arrive in
 * small batches (one capture_poll at a time) and the edge may straddle two
 * batches, so "have we armed yet?" has to live outside the scan itself. */
typedef struct {
    bool armed; /* true once a sample crossed to the "wrong" side */
} trigger_state_t;

/* Forget history: no edge is armed. Called on (re-)arm, stop, and after a
 * trigger fired, so the same edge never fires twice. */
void trigger_reset(trigger_state_t *state);

/*
 * Scan n samples (already in contiguous memory) for the configured edge.
 *
 * Returns the index (0..n-1) of the FIRST triggering sample, or -1 if none
 * of these n samples triggers. Updates *state so the next call continues
 * seamlessly (the arming dip may be in this call, the rise in the next).
 *
 * Pure function of its inputs: no globals, no SDK calls, no allocation.
 */
int32_t trigger_scan(const uint16_t *samples, size_t n,
                     const trigger_cfg_t *cfg, trigger_state_t *state);

#ifdef __cplusplus
}
#endif

#endif /* TRIGGER_H */
