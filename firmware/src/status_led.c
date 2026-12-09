/*
 * status_led.c - heartbeat LED. A repeating timer (the SDK's alarm-pool
 * timer, not a PWM slice, so it works regardless of pin wiring) toggles
 * GP25 at the pattern period. The callback runs in interrupt context and
 * only touches the GPIO - the mode it reads is written only from the main
 * loop, one byte, so no locking is needed (worst case the LED shows the
 * old pattern for one blink cycle after a change).
 */

#include "status_led.h"

#include "pico/stdlib.h"

/* GP25 is the onboard LED of the standard Raspberry Pi Pico (same value
 * as PICO_DEFAULT_LED_PIN there; a literal keeps the module usable on
 * boards that do not define it). */
#define STATUS_LED_GPIO 25u

/* Half-periods: the timer toggles, so a full blink period is twice this.
 * "500 ms period blink (slow)" = toggle every 500 ms, and 100 ms for the
 * fast streaming pattern. */
#define LED_BLINK_MS_IDLE      500
#define LED_BLINK_MS_STREAMING 100

static repeating_timer_t led_timer;
static bool timer_running = false;
static bool led_is_on = false;
static led_mode_t current_mode = LED_MODE_IDLE;

/* Timer callback: return true to keep the timer repeating. */
static bool led_toggle_callback(repeating_timer_t *rt)
{
    (void)rt;
    led_is_on = !led_is_on;
    gpio_put(STATUS_LED_GPIO, led_is_on);
    return true;
}

static bool led_start_timer(int32_t period_ms)
{
    return add_repeating_timer_ms(period_ms, led_toggle_callback, NULL,
                                  &led_timer);
}

void status_led_init(void)
{
    gpio_init(STATUS_LED_GPIO);
    gpio_set_dir(STATUS_LED_GPIO, GPIO_OUT);
    gpio_put(STATUS_LED_GPIO, false);

    timer_running = led_start_timer(LED_BLINK_MS_IDLE);
}

void status_led_set_mode(led_mode_t mode)
{
    if (mode == current_mode) {
        return;
    }
    current_mode = mode;

    if (timer_running) {
        cancel_repeating_timer(&led_timer);
        timer_running = false;
    }

    if (mode == LED_MODE_ERROR) {
        /* Solid on: no timer at all. */
        led_is_on = true;
        gpio_put(STATUS_LED_GPIO, true);
        return;
    }

    int32_t period = (mode == LED_MODE_STREAMING) ? LED_BLINK_MS_STREAMING
                                                  : LED_BLINK_MS_IDLE;
    led_is_on = false;
    timer_running = led_start_timer(period);
}

led_mode_t status_led_get_mode(void)
{
    return current_mode;
}
