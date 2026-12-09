/**
 * Binary frame protocol, per docs/protocol.md §2.
 *
 * Frame layout (all integers little endian):
 *
 *   offset 0  u16 magic  = 0x5AA5  (on the wire: bytes A5 5A)
 *   offset 2  u8  type   = 1 data | 2 text reply | 3 status
 *   offset 3  u8  flags  = bit0 roll, bit1 calibration applied, rest reserved
 *   offset 4  u16 seq
 *   offset 6  u16 payload length (max 8202)
 *   offset 8  ...payload
 *   offset 8+n u16 crc16 = CRC-16/CCITT-FALSE over bytes [type .. end of payload]
 *                          (the magic bytes are NOT included)
 *
 * Error handling on the host, per §3: on CRC mismatch, insane type/length, the
 * host increments its CRC error counter, discards ONE byte of the candidate
 * frame and scans forward for the next magic.
 */

import type { DeviceFrame } from '../transport/transport';

export const FRAME_MAGIC = 0x5aa5; // wire bytes: A5 5A (little endian)
export const FRAME_TYPE_DATA = 1;
export const FRAME_TYPE_TEXT = 2;
export const FRAME_TYPE_STATUS = 3;
export const MAX_PAYLOAD = 8202; // 10 + 2 * 4096
export const HEADER_SIZE = 8; // magic(2) + type(1) + flags(1) + seq(2) + len(2)
export const MIN_FRAME_SIZE = HEADER_SIZE + 2; // + crc, empty payload

export const STATUS_FLAG_ROLL = 0x01; // frame flags bit0: roll/continuous stream
export const STATUS_FLAG_CAL = 0x02; // frame flags bit1: calibration applied

/** Device states carried by type-3 status frames (§2.5). */
export const DEVICE_STATE_IDLE = 0;
export const DEVICE_STATE_ARMED = 1;
export const DEVICE_STATE_STREAMING = 2;
export const DEVICE_STATE_ERROR = 3;

export const TRIG_INDEX_NONE = 0xffff;

/**
 * CRC-16/CCITT-FALSE lookup table: poly 0x1021, MSB-first, no reflect,
 * no final xor. `crc16Update` with the same table implements §2.2 exactly.
 */
const CRC_TABLE = (() => {
  const t = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 8;
    for (let k = 0; k < 8; k++) {
      c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    }
    t[i] = c;
  }
  return t;
})();

/**
 * Incremental CRC-16/CCITT-FALSE update: fold `bytes[start..end)` into `crc`.
 * Start with 0xFFFF; there is no final xor.
 */
export function crc16Update(crc: number, bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = crc & 0xffff;
  for (let i = start; i < end; i++) {
    c = ((c << 8) & 0xffff) ^ CRC_TABLE[((c >>> 8) ^ bytes[i]) & 0xff];
  }
  return c;
}

/** CRC-16/CCITT-FALSE of a byte string (init 0xFFFF, no reflect, no final xor). */
export function crc16(bytes: Uint8Array): number {
  return crc16Update(0xffff, bytes);
}

/**
 * Reference host-side encoder of the firmware frame format. Used by the mock
 * device and by tests; the real device is the firmware's own encoder.
 */
export function encodeFrame(type: number, flags: number, seq: number, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
  const n = payload.length;
  if (n > MAX_PAYLOAD) throw new Error(`payload too large: ${n} > ${MAX_PAYLOAD}`);
  const frame = new Uint8Array(HEADER_SIZE + n + 2);
  frame[0] = 0xa5;
  frame[1] = 0x5a;
  frame[2] = type & 0xff;
  frame[3] = flags & 0xff;
  frame[4] = seq & 0xff;
  frame[5] = (seq >>> 8) & 0xff;
  frame[6] = n & 0xff;
  frame[7] = (n >>> 8) & 0xff;
  frame.set(payload, 8);
  const crc = crc16(frame.subarray(2, 8 + n));
  frame[8 + n] = crc & 0xff;
  frame[9 + n] = (crc >>> 8) & 0xff;
  return frame;
}

/** u16 little-endian read from a byte array. */
export function readU16(b: Uint8Array, off: number): number {
  return b[off] | (b[off + 1] << 8);
}

/** u32 little-endian read from a byte array. */
export function readU32(b: Uint8Array, off: number): number {
  return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
}

export interface ParserStats {
  crcErrors: number;
  droppedFrames: number;
}

const textDecoder = new TextDecoder('utf-8');

/**
 * Streaming frame parser. Feed arbitrary byte chunks; it scans for the magic,
 * validates sanity, verifies the CRC and emits typed frames. Corrupt frames
 * cost one CRC error and one discarded byte (protocol §3 resync). Gaps in the
 * data-frame seq counter are tracked as a dropped-frame estimate (§3).
 */
export class FrameParser {
  /** Count of frames discarded due to CRC mismatch / insane headers. */
  crcErrors = 0;
  /** Estimated data frames lost (seq gaps), per protocol §3. */
  droppedFrames = 0;

  private buf = new Uint8Array(0);
  private dataSeqSeen = false;
  private lastDataSeq = 0;

  /** Drop any partially buffered bytes; keep the error counters. */
  reset(): void {
    this.buf = new Uint8Array(0);
    this.dataSeqSeen = false;
    this.lastDataSeq = 0;
  }

  getStats(): ParserStats {
    return { crcErrors: this.crcErrors, droppedFrames: this.droppedFrames };
  }

  /** Append bytes and return every complete, CRC-valid frame they contained. */
  feed(chunk: Uint8Array): DeviceFrame[] {
    if (chunk.length === 0) return [];
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf, 0);
    merged.set(chunk, this.buf.length);
    this.buf = merged;
    return this.parseBuffer();
  }

  private parseBuffer(): DeviceFrame[] {
    const buf = this.buf;
    const events: DeviceFrame[] = [];
    let pos = 0;

    for (;;) {
      // Scan forward for the magic (A5 5A).
      let i = -1;
      for (let k = pos; k + 1 < buf.length; k++) {
        if (buf[k] === 0xa5 && buf[k + 1] === 0x5a) {
          i = k;
          break;
        }
      }
      if (i < 0) {
        // No full magic: keep at most the last byte, which may be half a magic.
        pos = Math.max(0, buf.length - 1);
        break;
      }

      // Need the fixed header (magic, type, flags, seq, len).
      if (buf.length - i < HEADER_SIZE) {
        pos = i; // wait for more bytes
        break;
      }

      const type = buf[i + 2];
      const len = readU16(buf, i + 6);

      // Sanity: type must be 1..3 and the length must fit the protocol window.
      // A bad candidate costs one CRC error and ONE byte (protocol §3).
      if (type < FRAME_TYPE_DATA || type > FRAME_TYPE_STATUS || len > MAX_PAYLOAD) {
        this.crcErrors++;
        pos = i + 1;
        continue;
      }

      const total = HEADER_SIZE + len + 2;
      if (buf.length - i < total) {
        pos = i; // wait for the rest of the frame
        break;
      }

      // CRC over [type .. end of payload]; magic excluded.
      const crcGot = readU16(buf, i + HEADER_SIZE + len);
      const crcCalc = crc16(buf.subarray(i + 2, i + HEADER_SIZE + len));
      if (crcCalc !== crcGot) {
        this.crcErrors++;
        pos = i + 1; // drop one byte of the candidate, rescan for next magic
        continue;
      }

      const seq = readU16(buf, i + 4);
      const flags = buf[i + 3];
      const payload = buf.subarray(i + HEADER_SIZE, i + HEADER_SIZE + len);
      const ev = this.buildEvent(type, flags, seq, payload);
      if (ev) events.push(ev);
      pos = i + total;
    }

    if (pos > 0) this.buf = buf.slice(pos);
    return events;
  }

  private buildEvent(type: number, flags: number, seq: number, payload: Uint8Array): DeviceFrame | null {
    switch (type) {
      case FRAME_TYPE_DATA:
        return this.buildData(flags, seq, payload);
      case FRAME_TYPE_TEXT:
        return { kind: 'text', flags, seq, text: textDecoder.decode(payload) };
      case FRAME_TYPE_STATUS: {
        if (payload.length < 8) return null;
        return {
          kind: 'status',
          flags,
          seq,
          state: payload[0],
          dropped: readU16(payload, 2),
          uptimeMs: readU32(payload, 4),
        };
      }
      default:
        return null; // unreachable: type was validated
    }
  }

  private buildData(flags: number, seq: number, payload: Uint8Array): DeviceFrame | null {
    if (payload.length < 10) return null;
    // Seq-gap tracking (§3): a jump in the data-frame counter is a lost frame.
    if (this.dataSeqSeen) {
      const expected = (this.lastDataSeq + 1) & 0xffff;
      if (seq !== expected) {
        this.droppedFrames = (this.droppedFrames + ((seq - expected) & 0xffff)) >>> 0;
      }
    }
    this.dataSeqSeen = true;
    this.lastDataSeq = seq;

    const count = Math.min(readU16(payload, 6), Math.floor((payload.length - 10) / 2));
    const samples = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      samples[i] = readU16(payload, 10 + 2 * i);
    }
    return {
      kind: 'data',
      flags,
      seq,
      rate: readU32(payload, 0),
      trigIndex: readU16(payload, 4),
      count,
      vrefmV: readU16(payload, 8),
      samples,
    };
  }
}
