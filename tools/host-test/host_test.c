/*
 * host_test.c - desktop verification of the-rumbling's protocol core.
 *
 * Run on any machine with a C compiler; CI-less verification of the
 * protocol core. This file #includes the firmware sources DIRECTLY
 * (firmware/src/protocol.c and firmware/src/trigger.c) so the exact code
 * that ships on the Pico is what gets tested - no stubs, no copies.
 *
 * Build:   make          (or: cc -O2 -std=c11 -Wall -Wextra \
 *                           -I../../firmware/src -o host_test host_test.c)
 * Run:     ./host_test   (Windows: host_test.exe)
 *
 * The golden byte vectors below were produced from an independent
 * Python implementation of docs/protocol.md section 2.2 (bitwise
 * CRC-16/CCITT-FALSE) and are anchored by the standard known-answer
 * test: CRC-16/CCITT-FALSE("123456789") == 0x29B1 (also stated in
 * protocol.md). Every byte of the expected frames is written out
 * explicitly so the test reads like the spec.
 */

#include <stdio.h>
#include <string.h>

/* Firmware sources under test (pure C - no SDK includes inside them). */
#include "../../firmware/src/protocol.c"
#include "../../firmware/src/trigger.c"

/* ------------------------------------------------------------------ */
/* Tiny assert harness                                                 */
/* ------------------------------------------------------------------ */

static int checks_failed;

#define CHECK(cond)                                                          \
    do {                                                                     \
        if (!(cond)) {                                                       \
            printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);           \
            checks_failed++;                                                 \
        }                                                                    \
    } while (0)

#define CHECK_EQ_U32(actual, expected)                                       \
    do {                                                                     \
        uint32_t a_ = (uint32_t)(actual), e_ = (uint32_t)(expected);         \
        if (a_ != e_) {                                                      \
            printf("FAIL %s:%d: %s == 0x%08lX, expected 0x%08lX\n",          \
                   __FILE__, __LINE__, #actual,                              \
                   (unsigned long)a_, (unsigned long)e_);                    \
            checks_failed++;                                                 \
        }                                                                    \
    } while (0)

/* ------------------------------------------------------------------ */
/* CRC known-answer vectors                                            */
/* ------------------------------------------------------------------ */

static void test_crc_vectors(void)
{
    /* protocol.md section 2.2 states this one explicitly. */
    CHECK_EQ_U32(crc16_ccitt_false((const uint8_t *)"123456789", 9), 0x29B1u);

    /* Empty input returns the init value, 0xFFFF. */
    CHECK_EQ_U32(crc16_ccitt_false((const uint8_t *)"", 0), 0xFFFFu);

    /* Independent reference vector (computed with the bitwise algorithm
     * from protocol.md, cross-checked against the KAT above). */
    CHECK_EQ_U32(crc16_ccitt_false((const uint8_t *)"\x01", 1), 0xF1D1u);
}

/* ------------------------------------------------------------------ */
/* frame_build: one full DATA frame, every byte hand-checked           */
/* ------------------------------------------------------------------ */

static void test_frame_build_data(void)
{
    /*
     * Frame under construction (protocol.md section 2.3):
     *   type = 1 (data), flags = 0x02 (calibration applied), seq = 1
     *   payload: rate=250000 u32, trigIdx=2 u16, count=3 u16,
     *            vref=3300 u16, samples {512, 2048, 4095} u16 each
     *
     * Expected payload (16 bytes, everything little endian):
     *   90 D0 03 00   250000    = 0x0003D090
     *   02 00         trigIdx   = 2
     *   03 00         count     = 3
     *   E4 0C         vref mV   = 3300 = 0x0CE4
     *   00 02         sample    = 512  = 0x0200
     *   00 08         sample    = 2048 = 0x0800
     *   FF 0F         sample    = 4095 = 0x0FFF
     *
     * CRC input = bytes from offset 2 (type) through the payload end:
     *   01 02 01 00 10 00 | 90 D0 03 00 02 00 03 00 E4 0C 00 02 00 08 FF 0F
     * CRC-16/CCITT-FALSE of those 22 bytes = 0x9D8C, stored LE as 8C 9D.
     */
    static const uint8_t expected_payload[16] = {
        0x90, 0xD0, 0x03, 0x00, 0x02, 0x00, 0x03, 0x00,
        0xE4, 0x0C, 0x00, 0x02, 0x00, 0x08, 0xFF, 0x0F
    };
    static const uint8_t expected_frame[26] = {
        0xA5, 0x5A,                       /* magic 0x5AA5, LE -> A5 5A      */
        0x01,                             /* type 1 = data                  */
        0x02,                             /* flags = FLAG_CAL               */
        0x01, 0x00,                       /* seq = 1, LE                    */
        0x10, 0x00,                       /* payload len = 16, LE           */
        0x90, 0xD0, 0x03, 0x00,           /* rate                           */
        0x02, 0x00,                       /* trigIdx                        */
        0x03, 0x00,                       /* count                          */
        0xE4, 0x0C,                       /* vref                           */
        0x00, 0x02, 0x00, 0x08, 0xFF, 0x0F, /* samples                      */
        0x8C, 0x9D                        /* CRC 0x9D8C, LE                 */
    };

    static const uint16_t samples[3] = { 512u, 2048u, 4095u };

    uint8_t payload[PROTOCOL_MAX_PAYLOAD];
    uint8_t frame[PROTOCOL_FRAME_MAX_SIZE];

    size_t plen = protocol_pack_data_payload(payload, sizeof(payload),
                                             250000u, 2u, 3300u,
                                             samples, 3u);
    CHECK_EQ_U32(plen, 16u); /* 10 header + 2*3 samples */
    CHECK(memcmp(payload, expected_payload, sizeof(expected_payload)) == 0);

    size_t flen = frame_build(frame, sizeof(frame), PROTOCOL_TYPE_DATA,
                              PROTOCOL_FLAG_CAL, 1u, payload, (uint16_t)plen);
    CHECK_EQ_U32(flen, 26u); /* 8 header + 16 payload + 2 CRC */
    CHECK(memcmp(frame, expected_frame, sizeof(expected_frame)) == 0);

    /* Cross-checks on the built frame (structural, not just golden
     * bytes): CRC field equals a fresh CRC over type..payload, and the
     * magic really sits at bytes 0..1 as A5 5A. */
    CHECK(frame[0] == 0xA5 && frame[1] == 0x5A);
    uint16_t stored = (uint16_t)(frame[24] | ((uint16_t)frame[25] << 8));
    CHECK_EQ_U32(stored,
                 crc16_ccitt_false(&frame[2], (size_t)flen - 4u));
}

/* ------------------------------------------------------------------ */
/* frame_build: one full TEXT reply frame                              */
/* ------------------------------------------------------------------ */

static void test_frame_build_text(void)
{
    /*
     * type = 2 (text), flags = 0, seq = 7, payload "OK rate=250000" (14).
     * CRC input: 02 00 07 00 0E 00 | "OK rate=250000" -> 0xD351 -> 51 D3.
     */
    static const uint8_t expected[24] = {
        0xA5, 0x5A,
        0x02, 0x00,
        0x07, 0x00,
        0x0E, 0x00,
        0x4F, 0x4B, 0x20, 0x72, 0x61, 0x74, 0x65, 0x3D, 0x32, 0x35,
        0x30, 0x30, 0x30, 0x30, /* "OK rate=250000" */
        0x51, 0xD3
    };

    uint8_t frame[PROTOCOL_FRAME_MAX_SIZE];
    size_t flen = frame_build(frame, sizeof(frame), PROTOCOL_TYPE_TEXT, 0u,
                              7u, (const uint8_t *)"OK rate=250000", 14u);
    CHECK_EQ_U32(flen, 24u);
    CHECK(memcmp(frame, expected, sizeof(expected)) == 0);
}

/* ------------------------------------------------------------------ */
/* frame_build: one full STATUS frame                                  */
/* ------------------------------------------------------------------ */

static void test_frame_build_status(void)
{
    /*
     * type = 3 (status), flags = 0, seq = 42.
     * payload (8): state=2 (streaming), rsv=0, dropped=5, uptime=123456
     *   02 00 | 05 00 | 40 E2 01 00     (123456 = 0x0001E240)
     * CRC input: 03 00 2A 00 08 00 | payload -> 0x423B -> 3B 42.
     */
    static const uint8_t expected[18] = {
        0xA5, 0x5A,
        0x03, 0x00,
        0x2A, 0x00,              /* seq = 42 */
        0x08, 0x00,              /* payload len = 8 */
        0x02, 0x00,              /* state = streaming, rsv = 0 */
        0x05, 0x00,              /* dropped = 5 */
        0x40, 0xE2, 0x01, 0x00,  /* uptime = 123456 ms */
        0x3B, 0x42
    };

    uint8_t payload[PROTOCOL_STATUS_PAYLOAD_SIZE];
    uint8_t frame[PROTOCOL_FRAME_HEADER_SIZE + PROTOCOL_STATUS_PAYLOAD_SIZE
                  + PROTOCOL_FRAME_CRC_SIZE];

    size_t plen = protocol_pack_status_payload(payload, sizeof(payload),
                                               2u, 0u, 5u, 123456u);
    CHECK_EQ_U32(plen, 8u);

    size_t flen = frame_build(frame, sizeof(frame), PROTOCOL_TYPE_STATUS,
                              0u, 42u, payload, (uint16_t)plen);
    CHECK_EQ_U32(flen, 18u);
    CHECK(memcmp(frame, expected, sizeof(expected)) == 0);
}

/* ------------------------------------------------------------------ */
/* frame_build: limits                                                 */
/* ------------------------------------------------------------------ */

static void test_frame_build_limits(void)
{
    uint8_t frame[PROTOCOL_FRAME_MAX_SIZE];

    /* Minimum frame: empty payload = 10 bytes. */
    size_t n = frame_build(frame, sizeof(frame), PROTOCOL_TYPE_TEXT, 0u, 0u,
                           NULL, 0u);
    CHECK_EQ_U32(n, 10u);
    static const uint8_t expected_min[10] = {
        0xA5, 0x5A, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x50, 0x85
    };
    /* CRC over 02 00 00 00 00 00 = 0x8550 -> LE 50 85 (reference vector,
     * verified with the independent Python implementation of section
     * 2.2, itself anchored by the "123456789" KAT). */
    CHECK(memcmp(frame, expected_min, sizeof(expected_min)) == 0);

    /* Buffer one byte too small: refuse, do not write. */
    n = frame_build(frame, 25u, PROTOCOL_TYPE_DATA, 0u, 0u,
                    (const uint8_t[16]){0}, 16u);
    CHECK_EQ_U32(n, 0u);

    /* Payload over the protocol maximum: refuse. */
    static uint8_t big[PROTOCOL_MAX_PAYLOAD + 1u];
    memset(big, 0x55, sizeof(big));
    n = frame_build(frame, sizeof(frame), PROTOCOL_TYPE_DATA, 0u, 0u, big,
                    (uint16_t)sizeof(big));
    CHECK_EQ_U32(n, 0u);
}

/* ------------------------------------------------------------------ */
/* trigger_scan: rising edge                                           */
/* ------------------------------------------------------------------ */

static void test_trigger_rise(void)
{
    trigger_cfg_t cfg = { TRIGGER_EDGE_RISE, 2048u, 12u };
    trigger_state_t st;

    /* Classic crossing: arm below 2036, fire at/beyond 2048. */
    trigger_reset(&st);
    {
        const uint16_t s[2] = { 2000u, 2050u };
        CHECK_EQ_U32(trigger_scan(s, 2u, &cfg, &st), 1u);
    }

    /* Noise inside the hysteresis band never arms, so 2050 cannot fire. */
    trigger_reset(&st);
    {
        const uint16_t s[2] = { 2040u, 2050u };
        CHECK_EQ_U32(trigger_scan(s, 2u, &cfg, &st), (uint32_t)-1);
        CHECK(st.armed == false);
    }

    /* Firing sample exactly AT the level counts (>= level). */
    trigger_reset(&st);
    {
        const uint16_t s[2] = { 2000u, 2048u };
        CHECK_EQ_U32(trigger_scan(s, 2u, &cfg, &st), 1u);
    }

    /* A deep dip below arms even if the rise takes several samples. */
    trigger_reset(&st);
    {
        const uint16_t s[4] = { 2035u, 2040u, 2044u, 2060u };
        CHECK_EQ_U32(trigger_scan(s, 4u, &cfg, &st), 3u);
    }

    /* Rising edge at level 0 can never arm (below -12 is impossible):
     * scanner must report "no trigger", not wrap around or crash. */
    trigger_cfg_t cfg0 = { TRIGGER_EDGE_RISE, 0u, 12u };
    trigger_reset(&st);
    {
        const uint16_t s[3] = { 0u, 1000u, 4095u };
        CHECK_EQ_U32(trigger_scan(s, 3u, &cfg0, &st), (uint32_t)-1);
    }
}

/* ------------------------------------------------------------------ */
/* trigger_scan: falling edge                                          */
/* ------------------------------------------------------------------ */

static void test_trigger_fall(void)
{
    trigger_cfg_t cfg = { TRIGGER_EDGE_FALL, 2048u, 12u };
    trigger_state_t st;

    /* Arm above 2060 (strictly), fire at/below 2048. */
    trigger_reset(&st);
    {
        const uint16_t s[2] = { 2100u, 2000u };
        CHECK_EQ_U32(trigger_scan(s, 2u, &cfg, &st), 1u);
    }

    /* 2060 is NOT above level+hysteresis (strict comparison): no arm. */
    trigger_reset(&st);
    {
        const uint16_t s[2] = { 2060u, 2000u };
        CHECK_EQ_U32(trigger_scan(s, 2u, &cfg, &st), (uint32_t)-1);
    }

    /* One count above the band arms; fire exactly at the level. */
    trigger_reset(&st);
    {
        const uint16_t s[2] = { 2061u, 2048u };
        CHECK_EQ_U32(trigger_scan(s, 2u, &cfg, &st), 1u);
    }

    /* Falling edge at level 4095 can never arm (above 4107 impossible). */
    trigger_cfg_t cfg_top = { TRIGGER_EDGE_FALL, 4095u, 12u };
    trigger_reset(&st);
    {
        const uint16_t s[3] = { 4095u, 2048u, 0u };
        CHECK_EQ_U32(trigger_scan(s, 3u, &cfg_top, &st), (uint32_t)-1);
    }
}

/* ------------------------------------------------------------------ */
/* trigger_scan: hysteresis (re-arm behaviour) + incremental scanning  */
/* ------------------------------------------------------------------ */

static void test_trigger_hysteresis_and_incremental(void)
{
    trigger_cfg_t cfg = { TRIGGER_EDGE_RISE, 2048u, 12u };
    trigger_state_t st;

    /*
     * One continuous scan in four batches, like capture_poll() would:
     *   {2000, 2050}   fire at 2050 (index 1)
     *   {2045, 2052}   noise near the level: NO second trigger (this is
     *                  exactly what the 12-count hysteresis is for)
     *   {2030, 2060}   re-arm at 2030 (< 2036), fire again at 2060 (index 1)
     *   {2061}         still high, armed=false -> nothing
     */
    trigger_reset(&st);

    const uint16_t a[2] = { 2000u, 2050u };
    CHECK_EQ_U32(trigger_scan(a, 2u, &cfg, &st), 1u);

    const uint16_t b[2] = { 2045u, 2052u };
    CHECK_EQ_U32(trigger_scan(b, 2u, &cfg, &st), (uint32_t)-1);

    const uint16_t c[2] = { 2030u, 2060u };
    CHECK_EQ_U32(trigger_scan(c, 2u, &cfg, &st), 1u);

    const uint16_t d[1] = { 2061u };
    CHECK_EQ_U32(trigger_scan(d, 1u, &cfg, &st), (uint32_t)-1);

    /* The arming sample may be in one call and the firing sample in the
     * next: state must bridge the gap. */
    trigger_reset(&st);
    const uint16_t dip[1] = { 2000u };
    CHECK_EQ_U32(trigger_scan(dip, 1u, &cfg, &st), (uint32_t)-1);
    CHECK(st.armed == true);
    const uint16_t rise[1] = { 2050u };
    CHECK_EQ_U32(trigger_scan(rise, 1u, &cfg, &st), 0u);
    CHECK(st.armed == false);

    /* Zero hysteresis degrades to a plain level crossing. */
    trigger_cfg_t cfg_h0 = { TRIGGER_EDGE_RISE, 2048u, 0u };
    trigger_reset(&st);
    const uint16_t s[2] = { 2047u, 2048u };
    CHECK_EQ_U32(trigger_scan(s, 2u, &cfg_h0, &st), 1u);
}

/* ------------------------------------------------------------------ */

int main(void)
{
    test_crc_vectors();
    test_frame_build_data();
    test_frame_build_text();
    test_frame_build_status();
    test_frame_build_limits();
    test_trigger_rise();
    test_trigger_fall();
    test_trigger_hysteresis_and_incremental();

    if (checks_failed == 0) {
        printf("host_test: ALL CHECKS PASSED\n");
        return 0;
    }
    printf("host_test: %d check(s) FAILED\n", checks_failed);
    return 1;
}
