/**
 * MockTransport: pairs the in-page MockDevice with the app's Transport
 * interface. The device emits *encoded frame bytes*; the transport runs them
 * back through the host-side FrameParser, so the full protocol path (framing,
 * CRC verification, event typing) is exercised exactly as with real hardware.
 *
 * Streaming pacing: the real device would deliver `rate / len` frames per
 * second; the mock ticks at 20 fps so the UI stays smooth regardless of the
 * configured timebase.
 */

import { FrameParser } from '../protocol/frame';
import { MockDevice } from '../mock/device';
import type { DeviceFrame, Transport, TransportStats } from './transport';

export class MockTransport implements Transport {
  readonly name = 'mock';
  readonly device = new MockDevice();

  private parser = new FrameParser();
  private frameCbs = new Set<(f: DeviceFrame) => void>();
  private connCbs = new Set<(connected: boolean, why?: string) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;

  get stats(): TransportStats {
    return { crcErrors: this.parser.crcErrors, droppedFrames: this.parser.droppedFrames };
  }

  async connect(): Promise<void> {
    if (this.timer !== null) return;
    this.device.onFrameBytes = (data) => {
      const events = this.parser.feed(data);
      for (const f of events) {
        for (const cb of this.frameCbs) cb(f);
      }
    };
    this.timer = setInterval(() => {
      if (this.device.running || this.device.singleArmed) {
        this.device.captureFrame();
      }
    }, 50);
    for (const cb of [...this.connCbs]) cb(true);
  }

  async disconnect(): Promise<void> {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.device.onFrameBytes = null;
    for (const cb of [...this.connCbs]) cb(false, 'mock disconnected');
  }

  async writeLine(cmd: string): Promise<void> {
    // The device answers synchronously via the frame sink; the reply is
    // therefore always emitted before any data frame caused by it (§1).
    this.device.feed(cmd);
  }

  onFrame(cb: (f: DeviceFrame) => void): () => void {
    this.frameCbs.add(cb);
    return () => this.frameCbs.delete(cb);
  }

  onConnectionChange(cb: (connected: boolean, why?: string) => void): () => void {
    this.connCbs.add(cb);
    return () => this.connCbs.delete(cb);
  }
}
