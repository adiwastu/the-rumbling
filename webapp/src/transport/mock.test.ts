import { describe, it, expect } from 'vitest';
import { MockTransport } from './mock';
import type { DataFrame, TextFrame, DeviceFrame } from './transport';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('MockTransport integration (device bytes -> host FrameParser -> frames)', () => {
  it('connects, answers commands, streams on run, stops cleanly', async () => {
    const t = new MockTransport();
    const frames: DeviceFrame[] = [];
    let connEvents = 0;
    let discEvents = 0;
    t.onConnectionChange((c) => (c ? connEvents++ : discEvents++));
    t.onFrame((f) => frames.push(f));

    await t.connect();
    expect(connEvents).toBe(1);
    expect(t.name).toBe('mock');

    await t.writeLine('hello');
    const texts = frames.filter((f): f is TextFrame => f.kind === 'text');
    expect(texts[0].text).toBe('OK name=the-rumbling fw=1.0.0 protocol=1');

    await t.writeLine('rate 100000');
    await t.writeLine('len 128');
    await t.writeLine('gen on');
    await t.writeLine('run');
    await sleep(250); // mock ticks at 20 fps
    const data = frames.filter((f): f is DataFrame => f.kind === 'data');
    expect(data.length).toBeGreaterThanOrEqual(2);
    const last = data[data.length - 1];
    expect(last.rate).toBe(100000);
    expect(last.count).toBe(128);
    expect(last.vrefmV).toBe(3300);

    await t.writeLine('stop');
    const atStop = frames.length; // stop status frame already queued
    await sleep(150);
    expect(frames.length).toBe(atStop); // nothing streams while stopped

    await t.disconnect();
    expect(discEvents).toBe(1);
    expect(t.stats.crcErrors).toBe(0);
    expect(t.stats.droppedFrames).toBe(0);
  }, 5000);

  it('streams roll frames in trig mode off', async () => {
    const t = new MockTransport();
    const data: DataFrame[] = [];
    t.onFrame((f) => {
      if (f.kind === 'data') data.push(f);
    });
    await t.connect();
    await t.writeLine('trig mode off');
    await t.writeLine('len 256');
    await t.writeLine('run');
    await sleep(250);
    expect(data.length).toBeGreaterThanOrEqual(2);
    for (const f of data) {
      expect(f.trigIndex).toBe(0xffff);
      expect((f.flags & 0x01) !== 0).toBe(true);
    }
    await t.disconnect();
  }, 5000);
});
