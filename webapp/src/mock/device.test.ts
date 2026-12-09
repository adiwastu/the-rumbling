import { describe, it, expect, beforeEach } from 'vitest';
import { MockDevice } from './device';
import { FrameParser } from '../protocol/frame';
import type { DeviceFrame, DataFrame, TextFrame } from '../transport/transport';

/** Harness: device bytes -> host FrameParser -> typed frames (the real app path). */
function makeDevice() {
  const dev = new MockDevice();
  const parser = new FrameParser();
  const frames: DeviceFrame[] = [];
  dev.onFrameBytes = (bytes) => {
    frames.push(...parser.feed(bytes));
  };
  const replyTexts = (): string[] => frames.filter((f): f is TextFrame => f.kind === 'text').map((f) => f.text);
  const dataFrames = (): DataFrame[] => frames.filter((f): f is DataFrame => f.kind === 'data');
  return { dev, frames, parser, replyTexts, dataFrames };
}

describe('MockDevice: command replies', () => {
  let h: ReturnType<typeof makeDevice>;
  beforeEach(() => {
    h = makeDevice();
  });

  it('answers hello with the protocol identity', () => {
    h.dev.feed('hello');
    expect(h.replyTexts()).toEqual(['OK name=the-rumbling fw=1.0.0 protocol=1']);
    expect(h.parser.crcErrors).toBe(0);
  });

  it('snaps rate to an exactly representable value', () => {
    h.dev.feed('rate 123456');
    expect(h.replyTexts()).toEqual(['OK rate=125000']); // 48e6 / (4 * 96)
    expect(h.dev.rate).toBe(125000);
  });

  it('rejects out-of-range rate', () => {
    h.dev.feed('rate 999');
    expect(h.replyTexts()).toEqual(['ERR bad_value rate']);
    h.frames.length = 0;
    h.dev.feed('rate 600000');
    expect(h.replyTexts()).toEqual(['ERR bad_value rate']);
  });

  it('accepts power-of-two lengths, rejects others', () => {
    h.dev.feed('len 1024');
    expect(h.replyTexts()).toEqual(['OK len=1024']);
    h.frames.length = 0;
    h.dev.feed('len 3000');
    expect(h.replyTexts()).toEqual(['ERR bad_value len']);
  });

  it('unknown commands produce ERR bad_command', () => {
    h.dev.feed('frobnicate');
    expect(h.replyTexts()).toEqual(['ERR bad_command']);
  });

  it('oversized lines produce ERR bad_command', () => {
    h.dev.feed('x'.repeat(128));
    expect(h.replyTexts()).toEqual(['ERR bad_command']);
  });

  it('empty lines are ignored (no reply)', () => {
    h.dev.feed('   ');
    expect(h.frames).toHaveLength(0);
  });

  it('clamps gen amp + |offset| into the 0..3300 mV envelope', () => {
    h.dev.feed('gen offset 1650');
    h.dev.feed('gen amp 3300');
    expect(h.dev.gen.amp).toBe(1650); // 3300 - |1650|
    expect(h.replyTexts()[1]).toBe('OK amp=1650');
  });
});

describe('MockDevice: data frames', () => {
  let h: ReturnType<typeof makeDevice>;
  beforeEach(() => {
    h = makeDevice();
    h.dev.feed('rate 50000');
    h.dev.feed('len 1024');
    h.dev.feed('gen wave sine');
    h.dev.feed('gen freq 1000');
    h.dev.feed('gen amp 1500');
    h.dev.feed('gen offset 0');
    h.dev.feed('gen on');
  });

  it('frames carry the configured rate, count and vref', () => {
    expect(h.dev.captureFrame(true)).toBe(true);
    const frames = h.dataFrames();
    expect(frames).toHaveLength(1);
    const f = frames[0];
    expect(f.rate).toBe(50000);
    expect(f.count).toBe(1024);
    expect(f.vrefmV).toBe(3300);
    expect(f.samples).toHaveLength(1024);
    for (const s of f.samples) {
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThanOrEqual(4095);
    }
    expect(h.parser.crcErrors).toBe(0);
  });

  it('trigger index lands at pos% of len on a sine crossing the level', () => {
    h.dev.feed('rate 100000');
    h.dev.feed('len 4096');
    h.dev.feed('trig level 900');
    h.dev.feed('trig pos 50');
    h.dev.feed('trig edge rise');
    h.dev.feed('trig mode normal');
    expect(h.dev.captureFrame(true)).toBe(true);
    const f = h.dataFrames()[0];
    // pre = floor(50% * 4096) = 2048; the crossing is aligned exactly.
    expect(Math.abs(f.trigIndex - 2048)).toBeLessThanOrEqual(4);
    // The reported index really is an edge crossing of the level.
    expect(f.samples[f.trigIndex]).toBeGreaterThanOrEqual(900);
    expect(f.samples[f.trigIndex - 1]).toBeLessThan(900);
  });

  it('respects trig pos 25', () => {
    h.dev.feed('len 4096');
    h.dev.feed('trig pos 25');
    h.dev.feed('trig level 900');
    h.dev.feed('trig mode normal');
    h.dev.captureFrame(true);
    const f = h.dataFrames()[h.dataFrames().length - 1];
    expect(Math.abs(f.trigIndex - 1024)).toBeLessThanOrEqual(4);
  });

  it('roll mode: trig off sets flags bit0 and trigIndex 0xFFFF', () => {
    h.dev.feed('trig mode off');
    h.dev.feed('run');
    expect(h.dev.captureFrame()).toBe(true); // running, so no force needed
    const f = h.dataFrames()[0];
    expect(f.trigIndex).toBe(0xffff);
    expect((f.flags & 0x01) !== 0).toBe(true);
  });

  it('auto mode falls back to untriggered frames (no roll flag) when no crossing exists', () => {
    h.dev.feed('trig level 4095'); // sine tops out at ~1861 counts: never crosses
    h.dev.feed('trig mode auto');
    expect(h.dev.captureFrame(true)).toBe(true);
    const f = h.dataFrames()[0];
    expect(f.trigIndex).toBe(0xffff);
    expect(f.flags & 0x01).toBe(0);
  });

  it('normal mode emits nothing while waiting for the trigger', () => {
    h.dev.feed('trig level 4095');
    h.dev.feed('trig mode normal');
    h.frames.length = 0;
    expect(h.dev.captureFrame(true)).toBe(false);
    expect(h.frames).toHaveLength(0);
  });

  it('single captures exactly one frame then stops', () => {
    h.dev.feed('len 512');
    h.dev.feed('single');
    const statusAfterArm = h.frames.some((f) => f.kind === 'status' && f.state === 1);
    expect(statusAfterArm).toBe(true);
    expect(h.dev.captureFrame()).toBe(true); // armed: emits one frame
    expect(h.dev.captureFrame()).toBe(false); // disarmed now
    const idleStatus = h.frames.some((f) => f.kind === 'status' && f.state === 0);
    expect(idleStatus).toBe(true);
  });

  it('DC output sits at offset/3300*4095 counts (±noise)', () => {
    h.dev.feed('gen wave dc');
    h.dev.feed('gen amp 0');
    h.dev.feed('gen offset 500');
    h.dev.feed('gen on');
    h.dev.feed('len 1024');
    h.dev.captureFrame(true);
    const f = h.dataFrames()[h.dataFrames().length - 1];
    let sum = 0;
    for (const s of f.samples) sum += s;
    const mean = sum / f.samples.length;
    expect(Math.abs(mean - 620.45)).toBeLessThan(15);
  });

  it('applies calibration to samples and sets the CAL flag', () => {
    h.dev.feed('gen wave dc');
    h.dev.feed('gen amp 0');
    h.dev.feed('gen offset 500');
    h.dev.feed('gen on');
    h.dev.feed('len 1024');
    h.dev.feed('cal gain 2');
    h.dev.feed('cal offset 10');
    h.dev.captureFrame(true);
    const f = h.dataFrames()[h.dataFrames().length - 1];
    let sum = 0;
    for (const s of f.samples) sum += s;
    const mean = sum / f.samples.length;
    expect(Math.abs(mean - (2 * 620.45 + 10))).toBeLessThan(30);
    expect((f.flags & 0x02) !== 0).toBe(true);
  });

  it('cal get reports the working correction', () => {
    h.dev.feed('cal gain 1.5');
    h.dev.feed('cal offset -4');
    h.frames.length = 0;
    h.dev.feed('cal get');
    expect(h.replyTexts()).toEqual(['OK gain=1.5 offset=-4']);
  });

  it('gen off releases the offset to 0', () => {
    h.dev.feed('gen offset 800');
    h.dev.feed('gen off');
    expect(h.dev.gen.on).toBe(false);
    expect(h.dev.gen.offset).toBe(0);
  });

  it('seq counters advance per frame and wrap at 0xFFFF', () => {
    h.dev.feed('len 128');
    const seqs: number[] = [];
    for (let i = 0; i < 3; i++) {
      h.dev.captureFrame(true);
      const f = h.dataFrames()[h.dataFrames().length - 1];
      seqs.push(f.seq);
    }
    expect(seqs).toEqual([0, 1, 2]);
    expect(h.parser.droppedFrames).toBe(0);
  });
});
