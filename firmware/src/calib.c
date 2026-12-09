/*
 * calib.c - flash-backed gain/offset calibration. See calib.h.
 */

#include "calib.h"

#include <math.h>
#include <string.h>

#include "hardware/flash.h"
#include "capture.h"
#include "pico/stdlib.h"

/* ------------------------------------------------------------------ */
/* Storage layout                                                      */
/* ------------------------------------------------------------------ */

/* 0x52554D42 spells 'R','U','M','B' (MSB first) - a marker that says
 * "this sector holds a the-rumbling calibration record". */
#define CALIB_MAGIC       0x52554D42u

typedef struct {
    uint32_t magic;
    float    gain;
    float    offset;
    uint32_t crc32; /* over the 12 bytes above */
} calib_record_t;

/* The last 4 KiB sector of the flash chip. PICO_FLASH_SIZE_BYTES comes
 * from the SDK board header (2 MB on the standard Pico) - deliberately
 * NOT a hardcoded 2097152, so a 4 MB board variant just works. */
#define CALIB_SECTOR_SIZE  FLASH_SECTOR_SIZE /* 4096, from hardware/flash.h */
#define CALIB_FLASH_OFFSET (PICO_FLASH_SIZE_BYTES - CALIB_SECTOR_SIZE)

/* ------------------------------------------------------------------ */
/* RAM state                                                           */
/* ------------------------------------------------------------------ */

static float cal_gain = 1.0f;
static float cal_offset = 0.0f;

/* ------------------------------------------------------------------ */
/* CRC32 (software, bit-serial)                                        */
/* ------------------------------------------------------------------ */

/*
 * Standard CRC-32 (IEEE 802.3: reflected poly 0xEDB88320, init and final
 * XOR 0xFFFFFFFF - the same "crc32" as zlib). Only 12 bytes are hashed
 * per save/load, so a 512-byte lookup table would be a waste of flash:
 * the bit loop costs microseconds at boot/save time.
 */
static uint32_t calib_crc32(const uint8_t *data, size_t len)
{
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; i++) {
        crc ^= data[i];
        for (int bit = 0; bit < 8; bit++) {
            if (crc & 1u) {
                crc = (crc >> 1) ^ 0xEDB88320u;
            } else {
                crc >>= 1;
            }
        }
    }
    return crc ^ 0xFFFFFFFFu;
}

static uint32_t calib_record_crc(const calib_record_t *rec)
{
    /* CRC over everything except the crc field itself. */
    return calib_crc32((const uint8_t *)rec, sizeof(*rec) - sizeof(uint32_t));
}

/* ------------------------------------------------------------------ */
/* Boot-time load                                                      */
/* ------------------------------------------------------------------ */

void calib_init(void)
{
    /* Read straight from the memory-mapped flash (XIP window): flash
     * reads need no special API, just the XIP_BASE offset. memcpy into a
     * local struct avoids any alignment assumption on the source. */
    calib_record_t rec;
    const uint8_t *src = (const uint8_t *)(XIP_BASE + CALIB_FLASH_OFFSET);
    memcpy(&rec, src, sizeof(rec));

    if (rec.magic != CALIB_MAGIC) {
        return; /* never written, or an unrelated tool owns this sector */
    }
    if (rec.crc32 != calib_record_crc(&rec)) {
        return; /* corrupted (e.g. power lost mid-write): fall back */
    }
    if (!isfinite(rec.gain) || rec.gain <= 0.0f || !isfinite(rec.offset)) {
        return; /* sanity: never trust nonsense even if CRC passed */
    }

    cal_gain = rec.gain;
    cal_offset = rec.offset;
}

/* ------------------------------------------------------------------ */
/* Accessors                                                           */
/* ------------------------------------------------------------------ */

bool calib_set_gain(float gain)
{
    if (!isfinite(gain) || gain <= 0.0f) {
        return false;
    }
    cal_gain = gain;
    return true;
}

bool calib_set_offset(float offset)
{
    if (!isfinite(offset)) {
        return false;
    }
    cal_offset = offset;
    return true;
}

float calib_get_gain(void)
{
    return cal_gain;
}

float calib_get_offset(void)
{
    return cal_offset;
}

void calib_reset(void)
{
    cal_gain = 1.0f;
    cal_offset = 0.0f;
}

bool calib_is_active(void)
{
    return cal_gain != 1.0f || cal_offset != 0.0f;
}

uint16_t calib_apply(uint16_t raw)
{
    float v = (float)raw * cal_gain + cal_offset;
    int r = (int)lroundf(v);
    if (r < 0) {
        r = 0;
    } else if (r > 4095) {
        r = 4095;
    }
    return (uint16_t)r;
}

/* ------------------------------------------------------------------ */
/* Flash write                                                         */
/* ------------------------------------------------------------------ */

bool calib_save(void)
{
    /* Freeze acquisition first: flash_range_erase() stalls the XIP bus
     * (all code lives in flash) for tens of milliseconds, and we want the
     * sample stream to have a clean hole, not torn DMA state. The USB
     * stack also runs from flash, so USB hiccups once around this - the
     * host side tolerates gaps (protocol.md sections 3 and 4). */
    capture_pause_for_flash();

    /* Build the record in a full-sector scratch buffer: flash_range_program
     * requires the length to be a multiple of the 256-byte page size, and
     * untouched bytes must be 0xFF (the erased state). */
    static uint8_t sector_buf[CALIB_SECTOR_SIZE];
    memset(sector_buf, 0xFF, sizeof(sector_buf));

    calib_record_t rec;
    rec.magic = CALIB_MAGIC;
    rec.gain = cal_gain;
    rec.offset = cal_offset;
    rec.crc32 = calib_record_crc(&rec);
    memcpy(sector_buf, &rec, sizeof(rec));

    /* IMPORTANT SDK GOTCHA: flash_range_erase/program take an OFFSET from
     * the START of flash (XIP_BASE) - not an absolute address and not a
     * RAM pointer. We built the data in RAM and pass its pointer as data,
     * which is exactly what the SDK expects. */
    flash_range_erase(CALIB_FLASH_OFFSET, CALIB_SECTOR_SIZE);
    flash_range_program(CALIB_FLASH_OFFSET, sector_buf, CALIB_SECTOR_SIZE);

    /* The SDK's flash functions disable interrupts internally for the
     * duration; they restore them on return, so no irq manipulation of
     * our own is needed here. */

    capture_resume_after_flash();

    /* Verify what actually landed in flash: re-read and compare. Cheap,
     * and it turns a failed program into a visible ERR busy reply instead
     * of silently losing the calibration. */
    calib_record_t verify;
    memcpy(&verify, (const uint8_t *)(XIP_BASE + CALIB_FLASH_OFFSET),
           sizeof(verify));
    if (verify.magic != CALIB_MAGIC || verify.crc32 != calib_record_crc(&verify)) {
        return false;
    }
    return true;
}
