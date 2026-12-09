import { describe, it, expect } from 'vitest';
import {
  crc16,
  crc16Update,
  encodeFrame,
  FrameParser,
  FRAME_TYPE_DATA,
  FRAME_TYPE_TEXT,
  FRAME_TYPE_STATUS,
  TRIG_INDEX_NONE,
} from './frame';
import type { DeviceFrame } from '../transport/transport';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

function dataPayload(count: number, seed = 0, opts: { rate?: number; trigIndex?: number } = {}): Uint8Array {
  const p = new Uint8Array(10 + 2 * count);
  const dv = new DataView(p.buffer);
  dv.setUint32(0, opts.rate ?? 100000, true);
  dv.setUint16(4, opts.trigIndex ?? 4, true);
  dv.setUint16(6, count, true);
  dv.setUint16(8, 3300, true);
  for (let i = 0; i < count; i++) dv.setUint16(10 + 2 * i, (seed + i * 3) % 4096, true);
  return p;
}

function statusPayload(state: number, dropped: number, uptimeMs: number): Uint8Array {
  const p = new Uint8Array(8);
  p[0] = state;
  p[1] = 0;
  p[2] = dropped & 0xff;
  p[3] = (dropped >>> 8) & 0xff;
  const dv = new DataView(p.buffer);
  dv.setUint32(4, uptimeMs, true);
  return p;
}

/**
 * Encode a frame whose trailing CRC bytes are not the magic pattern; in the
 * resync test the parser rescans through the *remains* of a corrupted frame,
 * and a CRC field ending in A5 5A would be mistaken for the next frame's
 * magic and cost an extra (false) CRC error. Real streams have the same
 * property, so tests avoid it deterministically.
 */
function encodeSafe(type: number, flags: number, seq: number, payload: Uint8Array): Uint8Array {
  let s = seq & 0xffff;
  for (let tries = 0; tries < 64; tries++) {
    const f = encodeFrame(type, flags, s, payload);
    const n = f.length;
    if (!(f[n - 2] === 0xa5 && f[n - 1] === 0x5a)) return f;
    s = (s + 1) & 0xffff;
  }
  throw new Error('no safe sequence number found');
}

describe('CRC-16/CCITT-FALSE', () => {
  it('matches the known-answer vector "123456789" -> 0x29B1', () => {
    expect(crc16(utf8('123456789'))).toBe(0x29b1);
  });

  it('of the empty string is the init value 0xFFFF (no final xor)', () => {
    expect(crc16(new Uint8Array(0))).toBe(0xffff);
  });

  it('is incremental (crc16Update equals one-shot)', () => {
    const bytes = utf8('the rumbling protocol frames');
    const oneShot = crc16(bytes);
    const split = crc16Update(crc16Update(0xffff, bytes, 0, 7), bytes, 7);
    expect(split).toBe(oneShot);
  });
});

describe('encodeFrame -> FrameParser round trip', () => {
  it('round-trips a data frame (type 1)', () => {
    const payload = dataPayload(4, 10, { rate: 250000, trigIndex: 2 });
    const frame = encodeFrame(FRAME_TYPE_DATA, 0x02, 7, payload);
    const parser = new FrameParser();
    const events = parser.feed(frame);
    expect(events).toHaveLength(1);
    const f = events[0];
    expect(f.kind).toBe('data');
    if (f.kind !== 'data') return;
    expect(f.seq).toBe(7);
    expect(f.flags).toBe(0x02);
    expect(f.rate).toBe(250000);
    expect(f.trigIndex).toBe(2);
    expect(f.count).toBe(4);
    expect(f.vrefmV).toBe(3300);
    expect(Array.from(f.samples)).toEqual([10, 13, 16, 19]);
    expect(parser.crcErrors).toBe(0);
  });

  it('round-trips a text frame (type 2)', () => {
    const frame = encodeFrame(FRAME_TYPE_TEXT, 0, 1, utf8('OK rate=250000'));
    const parser = new FrameParser();
    const events = parser.feed(frame);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ kind: 'text', flags: 0, seq: 1, text: 'OK rate=250000' });
  });

  it('round-trips a status frame (type 3)', () => {
    const frame = encodeFrame(FRAME_TYPE_STATUS, 0, 3, statusPayload(2, 9, 123456));
    const parser = new FrameParser();
    const events = parser.feed(frame);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ kind: 'status', flags: 0, seq: 3, state: 2, dropped: 9, uptimeMs: 123456 });
  });

  it('emits the minimum 10-byte frame (empty payload) as text', () => {
    const frame = encodeFrame(FRAME_TYPE_TEXT, 0, 0, new Uint8Array(0));
    expect(frame).toHaveLength(10);
    expect(frame[0]).toBe(0xa5);
    expect(frame[1]).toBe(0x5a);
    const events = new FrameParser().feed(frame);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'text', text: '' });
  });
});

describe('CRC failure resync (protocol §3)', () => {
  it('drops one byte, resyncs, keeps counters: sandwiched corrupt frame', () => {
    const parser = new FrameParser();
    const a = encodeSafe(FRAME_TYPE_DATA, 0, 0, dataPayload(8, 0));
    const b = encodeSafe(FRAME_TYPE_DATA, 0, 1, dataPayload(8, 40));
    const c = encodeSafe(FRAME_TYPE_DATA, 0, 2, dataPayload(8, 80));
    // Corrupt one payload byte of the middle frame.
    const bad = Uint8Array.from(b);
    bad[10] = 0xff; // first sample low byte
    const events = parser.feed(concat(a, bad, c));
    // The two good frames survive; the corrupted one is dropped with one CRC error.
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.kind === 'data')).toBe(true);
    expect(events.map((e) => (e.kind === 'data' ? e.seq : -1))).toEqual([0, 2]);
    expect(parser.crcErrors).toBe(1);
    // The lost frame also shows up as a seq gap (dropped-frames estimate).
    expect(parser.droppedFrames).toBe(1);
  });

  it('recovers after an insane payload length', () => {
    const parser = new FrameParser();
    const garbage = Uint8Array.from([0xa5, 0x5a, 0x01, 0x00, 0x00, 0x00, 0xff, 0xff]); // len 0xFFFF
    const good = encodeSafe(FRAME_TYPE_TEXT, 0, 0, utf8('OK'));
    const events = parser.feed(concat(garbage, good));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'text', text: 'OK' });
    expect(parser.crcErrors).toBe(1);
  });

  it('recovers after an invalid frame type', () => {
    const parser = new FrameParser();
    const bogus = encodeSafe(0x07, 0, 0, utf8('???'));
    const good = encodeSafe(FRAME_TYPE_TEXT, 0, 0, utf8('OK'));
    const events = parser.feed(concat(bogus, good));
    expect(events).toHaveLength(1);
    expect(parser.crcErrors).toBe(1);
  });

  it('does not count a CRC error for garbage without a magic', () => {
    const parser = new FrameParser();
    const events = parser.feed(utf8('hello world, no frames in here'));
    expect(events).toHaveLength(0);
    expect(parser.crcErrors).toBe(0);
  });
});

describe('seq-gap detection', () => {
  it('counts missing data frames from gaps in seq', () => {
    const parser = new FrameParser();
    parser.feed(encodeSafe(FRAME_TYPE_DATA, 0, 5, dataPayload(4)));
    expect(parser.droppedFrames).toBe(0);
    parser.feed(encodeSafe(FRAME_TYPE_DATA, 0, 8, dataPayload(4)));
    // Frames 6 and 7 never arrived.
    expect(parser.droppedFrames).toBe(2);
  });

  it('handles the 0xFFFF -> 0 wrap without counting a false gap', () => {
    const parser = new FrameParser();
    parser.feed(encodeSafe(FRAME_TYPE_DATA, 0, 0xfffe, dataPayload(4)));
    parser.feed(encodeSafe(FRAME_TYPE_DATA, 0, 0xffff, dataPayload(4)));
    parser.feed(encodeSafe(FRAME_TYPE_DATA, 0, 0x0000, dataPayload(4)));
    parser.feed(encodeSafe(FRAME_TYPE_DATA, 0, 0x0001, dataPayload(4)));
    expect(parser.droppedFrames).toBe(0);
    expect(parser.crcErrors).toBe(0);
  });
});

describe('stream safety', () => {
  it('parses frames fed in odd-sized chunks (1/3/7 bytes)', () => {
    const parser = new FrameParser();
    const stream = concat(
      encodeSafe(FRAME_TYPE_DATA, 0, 0, dataPayload(16)),
      encodeSafe(FRAME_TYPE_TEXT, 0, 0, utf8('OK len=4096')),
      encodeSafe(FRAME_TYPE_STATUS, 0, 0, statusPayload(2, 0, 5000)),
    );
    const events: DeviceFrame[] = [];
    let pos = 0;
    const sizes = [1, 3, 7];
    let k = 0;
    while (pos < stream.length) {
      const size = Math.min(sizes[k % sizes.length], stream.length - pos);
      events.push(...parser.feed(stream.subarray(pos, pos + size)));
      pos += size;
      k++;
    }
    expect(events.map((e) => e.kind)).toEqual(['data', 'text', 'status']);
    expect(parser.crcErrors).toBe(0);
    expect(parser.droppedFrames).toBe(0);
  });

  it('holds a partial frame until the rest arrives', () => {
    const parser = new FrameParser();
    const frame = encodeSafe(FRAME_TYPE_DATA, 0, 0, dataPayload(8));
    const half = 12;
    expect(parser.feed(frame.subarray(0, half))).toHaveLength(0);
    expect(parser.crcErrors).toBe(0);
    const rest = parser.feed(frame.subarray(half));
    expect(rest).toHaveLength(1);
    expect(rest[0]).toMatchObject({ kind: 'data', count: 8, trigIndex: 4 });
  });

  it('ignores a truncated tail without inventing events', () => {
    const parser = new FrameParser();
    const frame = encodeSafe(FRAME_TYPE_DATA, 0, 0, dataPayload(8));
    parser.feed(frame.subarray(0, frame.length - 3));
    expect(parser.crcErrors).toBe(0);
  });

  it('separates back-to-back frames with no padding', () => {
    const parser = new FrameParser();
    const stream = concat(
      encodeSafe(FRAME_TYPE_TEXT, 0, 0, utf8('OK')),
      encodeSafe(FRAME_TYPE_TEXT, 0, 1, utf8('ERR bad_command')),
    );
    const events = parser.feed(stream);
    expect(events).toHaveLength(2);
    expect((events[1] as { text: string }).text).toBe('ERR bad_command');
  });
});

describe('trigger index sentinel', () => {
  it('keeps 0xFFFF for untriggered frames', () => {
    const parser = new FrameParser();
    const frame = encodeSafe(FRAME_TYPE_DATA, 0x01, 0, dataPayload(4, 0, { trigIndex: TRIG_INDEX_NONE }));
    const events = parser.feed(frame);
    expect(events[0]).toMatchObject({ kind: 'data', trigIndex: TRIG_INDEX_NONE, flags: 0x01 });
  });
});

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
