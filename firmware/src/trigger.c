/*
 * trigger.c - the hysteresis edge scanner. Pure C (see trigger.h for the
 * state machine rationale and why the state lives across calls).
 */

#include "trigger.h"

void trigger_reset(trigger_state_t *state)
{
    state->armed = false;
}

int32_t trigger_scan(const uint16_t *samples, size_t n,
                     const trigger_cfg_t *cfg, trigger_state_t *state)
{
    if (samples == NULL || cfg == NULL || state == NULL || n == 0) {
        return -1;
    }

    /* Signed arithmetic on purpose: (level - hysteresis) can go negative
     * for a low level, and (level + hysteresis) can exceed 4095 for a high
     * level. Comparing in int avoids unsigned wraparound surprises that
     * would silently disable arming at the extremes. */
    const int32_t low  = (int32_t)cfg->level - (int32_t)cfg->hysteresis;
    const int32_t high = (int32_t)cfg->level + (int32_t)cfg->hysteresis;

    for (size_t i = 0; i < n; i++) {
        const int32_t s = (int32_t)samples[i];

        if (cfg->edge == TRIGGER_EDGE_RISE) {
            if (s < low) {
                /* Deep enough below the level: arm. Staying below just
                 * keeps us armed (this sample IS the arming sample). */
                state->armed = true;
            } else if (state->armed && s >= (int32_t)cfg->level) {
                /* First sample back at/above the level after the arming
                 * dip: this is the edge. Disarm so the SAME crossing is
                 * not reported again on the next batch of samples. */
                state->armed = false;
                return (int32_t)i;
            }
            /* Between low and level (or above level while unarmed): noise
             * inside the hysteresis band - do nothing. */
        } else { /* TRIGGER_EDGE_FALL: mirror image of the above */
            if (s > high) {
                state->armed = true;
            } else if (state->armed && s <= (int32_t)cfg->level) {
                state->armed = false;
                return (int32_t)i;
            }
        }
    }

    return -1; /* no complete edge within these n samples */
}
