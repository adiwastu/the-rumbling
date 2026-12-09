/**
 * Transport abstraction: anything that turns ASCII command lines into device
 * frames. The device -> host direction is always binary frames (protocol §2),
 * parsed into the DeviceFrame union below.
 */

export interface DataFrame {
  kind: 'data';
  /** Raw frame flags: bit0 roll, bit1 calibration applied. */
  flags: number;
  seq: number;
  /** Actual sample rate in S/s as configured on the device. */
  rate: number;
  /** Trigger index into `samples`; 0xFFFF = no trigger (roll / not found). */
  trigIndex: number;
  count: number;
  /** ADC reference voltage in mV (default 3300). */
  vrefmV: number;
  /** 12-bit calibrated ADC counts, 0..4095. */
  samples: Uint16Array;
}

export interface TextFrame {
  kind: 'text';
  flags: number;
  seq: number;
  /** ASCII reply line, no trailing newline ("OK ..." / "ERR ..."). */
  text: string;
}

export interface StatusFrame {
  kind: 'status';
  flags: number;
  seq: number;
  /** 0=idle, 1=armed, 2=streaming, 3=error. */
  state: number;
  /** Frames the device discarded because the host stopped reading. */
  dropped: number;
  /** Device uptime in ms. */
  uptimeMs: number;
}

export type DeviceFrame = DataFrame | TextFrame | StatusFrame;

export interface TransportStats {
  crcErrors: number;
  droppedFrames: number;
}

export interface Transport {
  /** Human-readable transport name ("serial", "mock"). */
  readonly name: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  /** Send one ASCII command line (transport appends the `\n`). */
  writeLine(cmd: string): Promise<void>;
  /** Subscribe to device frames; returns an unsubscribe function. */
  onFrame(cb: (f: DeviceFrame) => void): () => void;
  /** Subscribe to connection state changes; returns an unsubscribe function. */
  onConnectionChange(cb: (connected: boolean, why?: string) => void): () => void;
  /** Live parser counters (CRC errors, seq-gap drops). */
  readonly stats: TransportStats;
}
