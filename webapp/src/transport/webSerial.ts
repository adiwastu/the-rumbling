/**
 * Web Serial transport for the real device (protocol §1/§2).
 *
 * - Requests a port filtered on the Raspberry Pi vendor id (0x2E8A).
 * - Runs a reader loop that feeds a FrameParser; the loop never dies silently:
 *   any error is surfaced through onConnectionChange.
 * - Auto-reconnect: the granted SerialPort object is remembered; the browser
 *   fires `disconnect` when it is unplugged (state shown) and `connect` when
 *   it comes back - the remembered port is then re-opened automatically.
 */

import { FrameParser } from '../protocol/frame';
import type { DeviceFrame, Transport, TransportStats } from './transport';

const USB_VENDOR_PI = 0x2e8a; // Raspberry Pi Ltd

/** Minimal structural types for the Web Serial API (no @types dependency). */
interface SerialOpenOptions {
  baudRate?: number;
  dataBits?: number;
  stopBits?: number;
  parity?: 'none' | 'even' | 'odd';
  bufferSize?: number;
  flowControl?: 'none' | 'hardware';
}

interface SerialPortLike extends EventTarget {
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  open(options: SerialOpenOptions): Promise<void>;
  close(): Promise<void>;
  forget(): Promise<void>;
  setSignals(signals: { dataTerminalReady?: boolean; requestToSend?: boolean; break?: boolean }): Promise<void>;
  getSignals(): Promise<{
    dataCarrierDetect: boolean;
    clearToSend: boolean;
    ringIndicator: boolean;
    dataSetReady: boolean;
    requestToSend: boolean;
    dataTerminalReady: boolean;
  }>;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
}

interface SerialApiLike {
  requestPort(options?: { filters?: Array<{ usbVendorId?: number; usbProductId?: number }> }): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
  addEventListener(type: 'connect' | 'disconnect', listener: (ev: Event) => void, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: 'connect' | 'disconnect', listener: (ev: Event) => void, options?: boolean | EventListenerOptions): void;
}

function getSerialApi(): SerialApiLike | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as unknown as { serial?: SerialApiLike }).serial ?? null;
}

export class WebSerialTransport implements Transport {
  readonly name = 'serial';

  static isSupported(): boolean {
    return getSerialApi() !== null;
  }

  private parser = new FrameParser();
  private frameCbs = new Set<(f: DeviceFrame) => void>();
  private connCbs = new Set<(connected: boolean, why?: string) => void>();
  private serialApi: SerialApiLike;
  private port: SerialPortLike | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private connected = false;
  private keepReading = false;
  private autoReconnect = false;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor() {
    const api = getSerialApi();
    if (!api) throw new Error('Web Serial is not supported by this browser');
    this.serialApi = api;
    this.serialApi.addEventListener('connect', this.handleSerialConnect);
    this.serialApi.addEventListener('disconnect', this.handleSerialDisconnect);
  }

  get stats(): TransportStats {
    return { crcErrors: this.parser.crcErrors, droppedFrames: this.parser.droppedFrames };
  }

  async connect(): Promise<void> {
    if (this.connected) return;
    const port = await this.serialApi.requestPort({ filters: [{ usbVendorId: USB_VENDOR_PI }] });
    this.port = port;
    this.autoReconnect = true;
    await this.openPort(port);
  }

  async disconnect(): Promise<void> {
    this.autoReconnect = false;
    this.keepReading = false;
    try {
      await this.reader?.cancel();
    } catch {
      /* port may already be gone */
    }
    try {
      await this.port?.close();
    } catch {
      /* ignore */
    }
    if (this.connected) {
      this.connected = false;
      this.notifyConn(false, 'disconnected');
    }
  }

  writeLine(cmd: string): Promise<void> {
    const task = this.writeQueue.then(async () => {
      const port = this.port;
      if (!port || !port.writable || !this.connected) throw new Error('serial port not connected');
      const writer = port.writable.getWriter();
      try {
        await writer.write(new TextEncoder().encode(cmd + '\n'));
      } finally {
        try {
          writer.releaseLock();
        } catch {
          /* ignore */
        }
      }
    });
    // Keep the queue alive even when a write fails.
    this.writeQueue = task.catch(() => undefined);
    return task;
  }

  onFrame(cb: (f: DeviceFrame) => void): () => void {
    this.frameCbs.add(cb);
    return () => this.frameCbs.delete(cb);
  }

  onConnectionChange(cb: (connected: boolean, why?: string) => void): () => void {
    this.connCbs.add(cb);
    return () => this.connCbs.delete(cb);
  }

  // ------------------------------------------------------------------ private

  private handleSerialConnect = (ev: Event): void => {
    const port = this.port;
    if (!port || ev.target !== port) return;
    if (!this.autoReconnect || this.connected) return;
    // The remembered port came back: re-open it automatically.
    void this.openPort(port).catch((err) => {
      this.notifyConn(false, `reconnect failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  private handleSerialDisconnect = (ev: Event): void => {
    if (ev.target !== this.port) return;
    // Port object is kept for auto-reconnect; only the state changes.
    if (this.connected) {
      this.connected = false;
      this.keepReading = false;
      this.notifyConn(false, 'device unplugged');
    }
  };

  private async openPort(port: SerialPortLike): Promise<void> {
    await port.open({ baudRate: 115200, bufferSize: 16384 });
    try {
      await port.setSignals({ dataTerminalReady: true, requestToSend: true });
    } catch {
      /* best effort: not all platforms implement setSignals */
    }
    this.parser.reset(); // fresh stream; error counters are preserved
    this.connected = true;
    this.keepReading = true;
    this.notifyConn(true);
    void this.readLoop(port);
  }

  private async readLoop(port: SerialPortLike): Promise<void> {
    try {
      while (this.keepReading && port.readable) {
        const reader = port.readable.getReader();
        this.reader = reader;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value && value.length > 0) {
              const events = this.parser.feed(value);
              if (events.length > 0) {
                for (const f of events) {
                  for (const cb of this.frameCbs) cb(f);
                }
              }
            }
          }
        } finally {
          this.reader = null;
          try {
            reader.releaseLock();
          } catch {
            /* already released */
          }
        }
      }
    } catch (err) {
      // The reader loop must never die without notifying the app.
      if (this.keepReading) {
        this.connected = false;
        this.keepReading = false;
        this.notifyConn(false, err instanceof Error ? err.message : String(err));
      } else {
        this.connected = false;
      }
    }
  }

  private notifyConn(connected: boolean, why?: string): void {
    for (const cb of [...this.connCbs]) cb(connected, why);
  }
}
