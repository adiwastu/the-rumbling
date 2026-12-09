/*
 * protocol.h - Wire-format frames for the-rumbling, straight from docs/protocol.md.
 *
 * This file (and protocol.c) is PURE C: it includes no SDK headers at all, so the
 * exact same source compiles on the Pico (arm-none-eabi-gcc) and on a desktop
 * (tools/host-test). The device only ever BUILDS frames (it never parses them),
 * but keeping the builders in plain C means the host test can byte-compare
 * against hand-checked golden vectors - our only compiler-less executable check.
 */

#ifndef PROTOCOL_H
#define PROTOCOL_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ------------------------------------------------------------------ */
/* Constants from docs/protocol.md section 2.1                         */
/* ------------------------------------------------------------------ */

/* Frame start marker. Stored as a u16 value 0x5AA5; on the wire (little
 * endian) that is the two bytes A5 5A. The host scans the byte stream for
 * this pair to (re)synchronize. */
#define PROTOCOL_MAGIC             0x5AA5u

/* Frame types. */
#define PROTOCOL_TYPE_DATA         1u  /* sample frames                       */
#define PROTOCOL_TYPE_TEXT         2u  /* ASCII reply to a command            */
#define PROTOCOL_TYPE_STATUS       3u  /* 8-byte device status                */

/* Frame flags byte (bits 2..7 reserved, always 0). */
#define PROTOCOL_FLAG_ROLL         0x01u /* continuous stream, no trigger     */
#define PROTOCOL_FLAG_CAL          0x02u /* per-sample calibration applied    */

/* Trigger index sentinel inside a data payload: "no trigger". */
#define PROTOCOL_TRIG_INDEX_NONE   0xFFFFu

/* Payload limits. A data frame carries 10 bytes of header + 2 * count
 * samples, and count is at most 4096 (len command max), so 8202 bytes. */
#define PROTOCOL_MAX_PAYLOAD       8202u

/* Frame geometry (bytes). */
#define PROTOCOL_FRAME_HEADER_SIZE  8u  /* magic(2) type(1) flags(1) seq(2) len(2) */
#define PROTOCOL_FRAME_CRC_SIZE     2u  /* CRC-16/CCITT-FALSE, little endian       */
/* Largest possible frame on this protocol version: header + max payload + CRC. */
#define PROTOCOL_FRAME_MAX_SIZE \
    (PROTOCOL_FRAME_HEADER_SIZE + PROTOCOL_MAX_PAYLOAD + PROTOCOL_FRAME_CRC_SIZE) /* 8212 */

/* Type-1 data payload: rate u32, trigIdx u16, count u16, vref u16, then samples. */
#define PROTOCOL_DATA_HEADER_SIZE  10u

/* Type-3 status payload is exactly 8 bytes (section 2.5). */
#define PROTOCOL_STATUS_PAYLOAD_SIZE 8u

/* Status frame "state" byte values (section 2.5). */
#define PROTOCOL_STATUS_STATE_IDLE      0u
#define PROTOCOL_STATUS_STATE_ARMED     1u
#define PROTOCOL_STATUS_STATE_STREAMING 2u
#define PROTOCOL_STATUS_STATE_ERROR     3u

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/*
 * CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final XOR.
 * Known-answer test (also in protocol.md): the 9 ASCII bytes "123456789"
 * must give 0x29B1, and the empty string must give 0xFFFF (the init value).
 *
 * Bitwise (no lookup table) on purpose: it is called once per frame, not
 * once per sample, and a 256-entry table would cost 512 bytes of flash for
 * no measurable gain here.
 */
uint16_t crc16_ccitt_false(const uint8_t *data, size_t len);

/*
 * Build one complete frame into out[]:
 *
 *   [0..1] magic 0x5AA5, little endian (bytes A5 5A)
 *   [2]    type
 *   [3]    flags
 *   [4..5] seq, little endian
 *   [6..7] payload_len, little endian
 *   [8..]  payload (copied)
 *   [..+2] CRC over bytes [2 .. 8+payload_len) - the magic is NOT covered
 *
 * Returns the total frame size, or 0 if the payload is too large for the
 * protocol or the buffer is too small for the frame. Returning 0 instead of
 * panicking means callers can treat "didn't fit" the same as "USB busy".
 */
size_t frame_build(uint8_t *out, size_t capacity,
                   uint8_t type, uint8_t flags, uint16_t seq,
                   const uint8_t *payload, uint16_t payload_len);

/*
 * Pack a type-1 data payload (section 2.3):
 *   rate u32 | trig_idx u16 | count u16 | vref_mv u16 | count * u16 samples
 * All fields little endian, written byte-by-byte so the result is identical
 * on any CPU. `samples` must point at `count` already-calibrated 12-bit
 * values (0..4095); packing does not transform them.
 * Returns the payload size (10 + 2*count) or 0 if it does not fit.
 */
size_t protocol_pack_data_payload(uint8_t *out, size_t capacity,
                                  uint32_t rate_hz, uint16_t trig_idx,
                                  uint16_t vref_mv,
                                  const uint16_t *samples, uint16_t count);

/*
 * Pack a type-3 status payload (section 2.5), exactly 8 bytes:
 *   state u8 | flags u8 (0) | dropped u16 | uptime_ms u32
 * Returns 8, or 0 if capacity is too small.
 */
size_t protocol_pack_status_payload(uint8_t *out, size_t capacity,
                                    uint8_t state, uint8_t flags,
                                    uint16_t dropped, uint32_t uptime_ms);

#ifdef __cplusplus
}
#endif

#endif /* PROTOCOL_H */
