/*
 * calib.h - per-device calibration (gain + offset) with flash persistence.
 *
 * Applied to every sample on its way out of the capture ring (protocol.md
 * section 1.2):
 *
 *     calibrated = clamp(round(raw * gain + offset), 0, 4095)
 *
 * Storage: one record in the LAST 4 KiB flash sector, far away from the
 * firmware image (the SDK reserves flash from the start; PICO_FLASH_SIZE_BYTES
 * comes from the board header, so this also works on a 4 MB Pico variant).
 */

#ifndef CALIB_H
#define CALIB_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Load+validate the flash record at boot (magic + CRC32). On any mismatch
 * the factory defaults are used: gain 1.0, offset 0. */
void calib_init(void);

/* In-RAM corrections (protocol.md `cal gain` / `cal offset`). Not
 * persisted until calib_save(). */
bool calib_set_gain(float gain);   /* must be finite and > 0 */
bool calib_set_offset(float offset); /* must be finite */
float calib_get_gain(void);
float calib_get_offset(void);

/* In-RAM reset to defaults (`cal reset`); flash untouched until save. */
void calib_reset(void);

/* Write the current values to flash (`cal save`). Pauses capture around
 * the erase/program stall, then resumes it. Returns false on the rare
 * failure paths (=> protocol ERR busy). */
bool calib_save(void);

/* True when gain != 1.0 or offset != 0: drives the frame flag bit
 * PROTOCOL_FLAG_CAL so the host knows the counts are corrected. */
bool calib_is_active(void);

/* Apply the correction to one raw 12-bit sample. Hot path: called once
 * per sample per frame, kept branch-light and allocation-free. */
uint16_t calib_apply(uint16_t raw);

#ifdef __cplusplus
}
#endif

#endif /* CALIB_H */
