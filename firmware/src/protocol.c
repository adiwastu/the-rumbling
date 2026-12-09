/*
 * protocol.c - frame building for the-rumbling. Pure C, no SDK includes:
 * see protocol.h for why. Everything multi-byte is written explicitly
 * little endian, byte by byte, because "little endian" is a wire promise
 * (protocol.md section 2) and we must not depend on the CPU's endianness.
 */

#include "protocol.h"

#include <string.h>

uint16_t crc16_ccitt_false(const uint8_t *data, size_t len)
{
    /* CRC-16/CCITT-FALSE exactly as the pseudo-code in protocol.md 2.2:
     * init 0xFFFF, poly 0x1021, MSB-first, no reflection, no final XOR. */
    uint16_t crc = 0xFFFFu;

    for (size_t i = 0; i < len; i++) {
        crc ^= (uint16_t)((uint16_t)data[i] << 8);
        for (int bit = 0; bit < 8; bit++) {
            if (crc & 0x8000u) {
                crc = (uint16_t)((crc << 1) ^ 0x1021u);
            } else {
                crc = (uint16_t)(crc << 1);
            }
            crc &= 0xFFFFu;
        }
    }
    return crc;
}

size_t frame_build(uint8_t *out, size_t capacity,
                   uint8_t type, uint8_t flags, uint16_t seq,
                   const uint8_t *payload, uint16_t payload_len)
{
    if (payload_len > PROTOCOL_MAX_PAYLOAD) {
        return 0; /* would violate the protocol's payload limit */
    }

    size_t total = PROTOCOL_FRAME_HEADER_SIZE
                 + (size_t)payload_len
                 + PROTOCOL_FRAME_CRC_SIZE;
    if (capacity < total) {
        return 0; /* caller's buffer too small: report "did not fit" */
    }
    if (payload_len > 0 && payload == NULL) {
        return 0; /* defensive: promised a payload but got nothing */
    }

    /* Header. The magic u16 0x5AA5 goes on the wire little endian: A5 5A.
     * The host scans for exactly these two bytes, so the byte order here is
     * load-bearing - do not "simplify" it. */
    out[0] = (uint8_t)(PROTOCOL_MAGIC & 0xFFu);        /* A5 */
    out[1] = (uint8_t)((PROTOCOL_MAGIC >> 8) & 0xFFu); /* 5A */
    out[2] = type;
    out[3] = flags;
    out[4] = (uint8_t)(seq & 0xFFu);
    out[5] = (uint8_t)((seq >> 8) & 0xFFu);
    out[6] = (uint8_t)(payload_len & 0xFFu);
    out[7] = (uint8_t)((payload_len >> 8) & 0xFFu);

    if (payload_len > 0) {
        memcpy(&out[PROTOCOL_FRAME_HEADER_SIZE], payload, payload_len);
    }

    /* CRC covers type .. end of payload (offset 2 .. 8+len). The magic is
     * deliberately excluded so that corrupted header bytes still fail the
     * CRC even if the scanner had to resync past a damaged magic. */
    uint16_t crc = crc16_ccitt_false(&out[2], (size_t)payload_len + 6u);
    out[PROTOCOL_FRAME_HEADER_SIZE + payload_len]      = (uint8_t)(crc & 0xFFu);
    out[PROTOCOL_FRAME_HEADER_SIZE + payload_len + 1u] = (uint8_t)((crc >> 8) & 0xFFu);

    return total;
}

size_t protocol_pack_data_payload(uint8_t *out, size_t capacity,
                                  uint32_t rate_hz, uint16_t trig_idx,
                                  uint16_t vref_mv,
                                  const uint16_t *samples, uint16_t count)
{
    size_t need = PROTOCOL_DATA_HEADER_SIZE + (size_t)count * 2u;
    if (capacity < need) {
        return 0;
    }

    size_t o = 0;
    out[o++] = (uint8_t)(rate_hz & 0xFFu);          /* rate u32, LE */
    out[o++] = (uint8_t)((rate_hz >> 8) & 0xFFu);
    out[o++] = (uint8_t)((rate_hz >> 16) & 0xFFu);
    out[o++] = (uint8_t)((rate_hz >> 24) & 0xFFu);
    out[o++] = (uint8_t)(trig_idx & 0xFFu);         /* trig index u16, LE */
    out[o++] = (uint8_t)((trig_idx >> 8) & 0xFFu);
    out[o++] = (uint8_t)(count & 0xFFu);            /* sample count u16, LE */
    out[o++] = (uint8_t)((count >> 8) & 0xFFu);
    out[o++] = (uint8_t)(vref_mv & 0xFFu);          /* ADC reference mV u16, LE */
    out[o++] = (uint8_t)((vref_mv >> 8) & 0xFFu);

    if (samples != NULL) {
        for (uint16_t i = 0; i < count; i++) {
            out[o++] = (uint8_t)(samples[i] & 0xFFu);        /* sample u16, LE */
            out[o++] = (uint8_t)((samples[i] >> 8) & 0xFFu);
        }
    }

    return o;
}

size_t protocol_pack_status_payload(uint8_t *out, size_t capacity,
                                    uint8_t state, uint8_t flags,
                                    uint16_t dropped, uint32_t uptime_ms)
{
    if (capacity < PROTOCOL_STATUS_PAYLOAD_SIZE) {
        return 0;
    }

    out[0] = state;
    out[1] = flags; /* reserved, always 0 in v1 */
    out[2] = (uint8_t)(dropped & 0xFFu);
    out[3] = (uint8_t)((dropped >> 8) & 0xFFu);
    out[4] = (uint8_t)(uptime_ms & 0xFFu);
    out[5] = (uint8_t)((uptime_ms >> 8) & 0xFFu);
    out[6] = (uint8_t)((uptime_ms >> 16) & 0xFFu);
    out[7] = (uint8_t)((uptime_ms >> 24) & 0xFFu);

    return PROTOCOL_STATUS_PAYLOAD_SIZE;
}
