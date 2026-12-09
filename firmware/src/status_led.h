/*
 * status_led.h - onboard LED (GP25) heartbeat driven by a repeating
 * hardware-alarm timer, so blink timing never depends on the main loop
 * keeping up (the main loop can stall for tens of ms during a flash save).
 */

#ifndef STATUS_LED_H
#define STATUS_LED_H

#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    LED_MODE_IDLE = 0,      /* slow blink (toggles every 500 ms) */
    LED_MODE_STREAMING = 1, /* fast blink (toggles every 100 ms) */
    LED_MODE_ERROR = 2      /* solid on until the mode is changed   */
} led_mode_t;

/* Configure GP25 as output and start the idle blink. */
void status_led_init(void);

/* Switch blink pattern. Safe to call with the same mode repeatedly
 * (no-ops); the timer is reprogrammed only on a real change. */
void status_led_set_mode(led_mode_t mode);

led_mode_t status_led_get_mode(void);

#ifdef __cplusplus
}
#endif

#endif /* STATUS_LED_H */
