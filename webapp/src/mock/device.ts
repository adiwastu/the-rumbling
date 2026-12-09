/**
 * MockDevice: an in-page implementation of the SAME protocol as the firmware
 * (docs/protocol.md). It parses ASCII command lines, keeps the full capture /
 * generator / calibration state and produces protocol frames WITH correct
 * CRC-16/CCITT-FALSE via `encodeFrame`.
 *
 * Output contract: `onFrameBytes` receives *encoded* frame bytes, exactly as
 * they would travel over USB CDC. Unit tests drive the device with `feed(line)`
 * and inspect the sink; `MockTransport` runs the bytes back through the host
 * `FrameParser`, so the app's parse path (incl. CRC verification) is exercised
 * end to end.
 *
 * Waveform model (generator):
 *   pin_volts = amp * shape(t) + offset            [shape in -1..+1, dc: offset only]
 *   counts    = clamp(round(volts / 3.3 * 4095), 0, 4095) + Gaussian-ish noise (~2 counts)
 *   calibrated= clamp(round(raw * cal.gain + cal.offset), 0, 4095)   (protocol §1.2)
 *
 * Trigger simulation is honest: the device synthesizes an extended window,
 * searches for the configured edge crossing of `trig level` with a hysteresis
 * of 12 counts, and cuts the frame so the trigger lands at `trig pos` percent
 * of `len`. Normal/single modes emit nothing until a trigger is found; auto
 * mode falls back to untriggered frames (trigIndex 0xFFFF, no roll flag);
 * trig mode off streams roll frames (trigIndex 0xFFFF, flags bit0 set).
 */

import {
  encodeFrame,
  FRAME_TYPE_DATA,
  FRAME_TYPE_TEXT,
  FRAME_TYPE_STATUS,
  STATUS_FLAG_CAL,
  STATUS_FLAG_ROLL,
  TRIG_INDEX_NONE,
} from '../protocol/frame';
import type { TrigEdge, TrigMode, GenWave } from '../protocol/commands';

export const MOCK_NAME = 'the-rumbling';
export const MOCK_FW_VERSION = '1.0.0';
export const MOCK_PROTOCOL_VERSION = 1;

const ADC_VREF_MV = 3300;
const ADC_COUNTS_MAX = 4095;
const TRIG_HYSTERESIS_COUNTS = 12;
const MAX_LINE_CHARS = 127;
const STATUS_HEARTBEAT_MS = 2000;

const encoder = new TextEncoder();

/** Trim float dust for reply values: 1000 -> "1000", 1000.5 -> "1000.5". */
function fmtNum(x: number): string {
  if (Number.isInteger(x)) return String(x);
  return String(parseFloat(x.toFixed(6)));
}

export class MockDevice {
  /** Frame sink: receives fully encoded frame bytes (magic+payload+CRC). */
  onFrameBytes: ((data: Uint8Array) => void) | null = null;

  // Capture state (protocol defaults where the spec has them).
  rate = 100000;
  len = 4096;
  trigMode: TrigMode = 'auto';
  trigEdge: TrigEdge = 'rise';
  trigLevel = 2048;
  trigPos = 50;
  running = false;
  singleArmed = false;

  gen = {
    wave: 'sine' as GenWave,
    freq: 1000,
    amp: 1500, // mV peak
    offset: 0, // mV
    duty: 50, // % (square only)
    on: false,
    fast: false,
  };

  cal = { gain: 1, offset: 0 };
  calSaved = false;

  /** Signal time of the next nominal frame start, in seconds. */
  simTime = 0;
  /** Frames the device itself dropped (kept at 0 in the mock; host never stalls). */
  deviceDropped = 0;

  private dataSeq = 0;
  private textSeq = 0;
  private statusSeq = 0;
  private startedAtMs = Date.now();
  private lastStatusAtMs = 0;

  // ------------------------------------------------------------------ input

  /**
   * Feed one ASCII command line (no trailing newline). Emits exactly one
   * type-2 text frame reply per non-empty line (protocol §1.3); empty lines
   * are ignored, lines longer than 127 chars are a bad_command error.
   */
  feed(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_LINE_CHARS) {
      this.sendText('ERR bad_command');
      return;
    }
    const tok = trimmed.split(/\s+/);
    const c0 = tok[0];

    switch (c0) {
      case 'hello':
        this.sendText(`OK name=${MOCK_NAME} fw=${MOCK_FW_VERSION} protocol=${MOCK_PROTOCOL_VERSION}`);
        return;

      case 'rate': {
        const hz = Number(tok[1]);
        if (!Number.isFinite(hz) || hz < 1000 || hz > 500000) {
          this.sendText('ERR bad_value rate');
          return;
        }
        // Snap to an exactly representable rate: 48 MHz / ((INT+1) * 96) (§1.4).
        const int = Math.min(65535, Math.max(0, Math.round(48e6 / (96 * hz)) - 1));
        this.rate = 48e6 / ((int + 1) * 96);
        this.sendText(`OK rate=${Math.round(this.rate)}`);
        return;
      }

      case 'len': {
        const n = Number(tok[1]);
        if (!Number.isInteger(n) || n < 128 || n > 4096 || (n & (n - 1)) !== 0) {
          this.sendText('ERR bad_value len');
          return;
        }
        this.len = n;
        this.sendText(`OK len=${n}`);
        return;
      }

      case 'trig': {
        const sub = tok[1];
        if (sub === 'mode') {
          const m = tok[2];
          if (m !== 'auto' && m !== 'normal' && m !== 'single' && m !== 'off') {
            this.sendText('ERR bad_value mode');
            return;
          }
          this.trigMode = m;
          this.sendText(`OK mode=${m}`);
          if (this.running) this.emitStatus(this.currentState());
          return;
        }
        if (sub === 'edge') {
          const e = tok[2];
          if (e !== 'rise' && e !== 'fall') {
            this.sendText('ERR bad_value edge');
            return;
          }
          this.trigEdge = e;
          this.sendText(`OK edge=${e}`);
          return;
        }
        if (sub === 'level') {
          const v = Number(tok[2]);
          if (!Number.isInteger(v) || v < 0 || v > ADC_COUNTS_MAX) {
            this.sendText('ERR bad_value level');
            return;
          }
          this.trigLevel = v;
          this.sendText(`OK level=${v}`);
          return;
        }
        if (sub === 'pos') {
          const v = Number(tok[2]);
          if (!Number.isInteger(v) || v < 0 || v > 90) {
            this.sendText('ERR bad_value pos');
            return;
          }
          this.trigPos = v;
          this.sendText(`OK pos=${v}`);
          return;
        }
        this.sendText('ERR bad_command');
        return;
      }

      case 'run':
        this.running = true;
        this.singleArmed = false;
        this.emitStatus(this.currentState());
        this.sendText('OK');
        return;

      case 'stop':
        this.running = false;
        this.singleArmed = false;
        this.emitStatus(0);
        this.sendText('OK');
        return;

      case 'single':
        this.singleArmed = true;
        this.emitStatus(1);
        this.sendText('OK');
        return;

      case 'gen': {
        const sub = tok[1];
        if (sub === 'wave') {
          const w = tok[2];
          if (w !== 'sine' && w !== 'square' && w !== 'tri' && w !== 'saw' && w !== 'dc') {
            this.sendText('ERR bad_value wave');
            return;
          }
          this.gen.wave = w;
          this.sendText(`OK wave=${w}`);
          return;
        }
        if (sub === 'freq') {
          const f = Number(tok[2]);
          // Device contract (protocol §1.1 + firmware): 0.001 Hz..1 MHz.
          // The table generator is spec'd 1 Hz..10 kHz; above that the
          // value is only meaningful with `gen fast`, but the device
          // accepts and snaps either way (snapping handled at synthesis).
          if (!Number.isFinite(f) || f < 0.001 || f > 1e6) {
            this.sendText('ERR bad_value freq');
            return;
          }
          this.gen.freq = Math.max(0.001, Math.min(1e6, Math.round(f * 1000) / 1000));
          this.sendText(`OK freq=${fmtNum(this.gen.freq)}`);
          return;
        }
        if (sub === 'amp') {
          const mv = Number(tok[2]);
          if (!Number.isFinite(mv) || mv < 0 || mv > 3300) {
            this.sendText('ERR bad_value amp');
            return;
          }
          // Envelope: amp + |offset| <= 3300 mV (§1.1).
          this.gen.amp = Math.min(mv, 3300 - Math.abs(this.gen.offset));
          this.sendText(`OK amp=${fmtNum(this.gen.amp)}`);
          return;
        }
        if (sub === 'offset') {
          const mv = Number(tok[2]);
          if (!Number.isFinite(mv) || mv < -1650 || mv > 1650) {
            this.sendText('ERR bad_value offset');
            return;
          }
          this.gen.offset = mv;
          this.gen.amp = Math.min(this.gen.amp, 3300 - Math.abs(mv));
          this.sendText(`OK offset=${fmtNum(this.gen.offset)} amp=${fmtNum(this.gen.amp)}`);
          return;
        }
        if (sub === 'duty') {
          const p = Number(tok[2]);
          if (!Number.isInteger(p) || p < 1 || p > 99) {
            this.sendText('ERR bad_value duty');
            return;
          }
          this.gen.duty = p;
          this.sendText(`OK duty=${p}`);
          return;
        }
        if (sub === 'on') {
          this.gen.on = true;
          this.sendText('OK');
          return;
        }
        if (sub === 'off') {
          this.gen.on = false;
          this.gen.offset = 0; // offset released to 0 (§1.1)
          this.sendText('OK');
          return;
        }
        if (sub === 'fast') {
          const v = tok[2];
          if (v !== 'on' && v !== 'off') {
            this.sendText('ERR bad_value fast');
            return;
          }
          this.gen.fast = v === 'on';
          this.sendText(`OK fast=${v}`);
          return;
        }
        this.sendText('ERR bad_command');
        return;
      }

      case 'cal': {
        const sub = tok[1];
        if (sub === 'gain') {
          const g = Number(tok[2]);
          if (!Number.isFinite(g) || g <= 0 || g > 10) {
            this.sendText('ERR bad_value gain');
            return;
          }
          this.cal.gain = g;
          this.sendText(`OK gain=${fmtNum(g)}`);
          return;
        }
        if (sub === 'offset') {
          const o = Number(tok[2]);
          if (!Number.isFinite(o) || o < -1000 || o > 1000) {
            this.sendText('ERR bad_value offset');
            return;
          }
          this.cal.offset = o;
          this.sendText(`OK offset=${fmtNum(o)}`);
          return;
        }
        if (sub === 'save') {
          this.calSaved = true;
          this.sendText('OK');
          return;
        }
        if (sub === 'get') {
          this.sendText(`OK gain=${fmtNum(this.cal.gain)} offset=${fmtNum(this.cal.offset)}`);
          return;
        }
        if (sub === 'reset') {
          this.cal.gain = 1;
          this.cal.offset = 0;
          this.sendText('OK');
          return;
        }
        this.sendText('ERR bad_command');
        return;
      }

      case 'trigx': // deliberately unknown below
      default:
        this.sendText('ERR bad_command');
        return;
    }
  }

  // ---------------------------------------------------------------- capture

  /**
   * Synthesize and emit one data frame from the current state, advancing
   * simulated time. Returns true if a frame was emitted.
   *
   * Without `force`, only emits while running or single-armed - exactly like
   * the real device streaming only after `run` / `single`.
   */
  captureFrame(force = false): boolean {
    if (!force && !this.running && !this.singleArmed) return false;

    const len = this.len;
    const rate = this.rate;
    let emitted = false;
    let trigIndexOut = TRIG_INDEX_NONE;
    let flags = 0;

    if (this.trigMode === 'off') {
      // Roll mode: continuous stream, no trigger, flags bit0 set (§5.4).
      const samples = this.makeCounts(len, this.simTime);
      this.simTime += len / rate;
      trigIndexOut = TRIG_INDEX_NONE;
      flags = STATUS_FLAG_ROLL;
      this.emitData(samples, trigIndexOut, flags);
      emitted = true;
    } else {
      const pre = Math.min(len - 1, Math.floor((this.trigPos / 100) * len));
      const guard = Math.max(64, len >> 2);
      // Extended window: nominal frame at i = 0..len-1, plus guard samples
      // before and after so a trigger can be searched around the target.
      const iMin = -pre - guard;
      const total = len + 2 * guard;
      const counts = this.makeCounts(total, this.simTime + iMin / rate);

      // Honest trigger search: armed/hysteresis edge detector, then pick the
      // crossing closest to the position that puts the frame start at i = 0.
      const level = this.trigLevel;
      const hyst = TRIG_HYSTERESIS_COUNTS;
      const rise = this.trigEdge === 'rise';
      const wantTarget = pre + guard; // array index of the ideal crossing
      let best = -1;
      let bestDist = Infinity;
      let armed = false;
      for (let a = 1; a < total; a++) {
        const s = counts[a];
        const p = counts[a - 1];
        if (rise) {
          if (!armed) {
            if (s < level - hyst) armed = true;
          } else if (p < level && s >= level) {
            armed = false;
            const d = Math.abs(a - wantTarget);
            if (d < bestDist) {
              bestDist = d;
              best = a;
            }
          }
        } else {
          if (!armed) {
            if (s > level + hyst) armed = true;
          } else if (p > level && s <= level) {
            armed = false;
            const d = Math.abs(a - wantTarget);
            if (d < bestDist) {
              bestDist = d;
              best = a;
            }
          }
        }
      }

      if (best >= 0) {
        // Frame starts `pre` samples before the crossing. The crossing must
        // stay inside the generated window; clamp otherwise ("≈" case).
        const c = Math.min(pre + 2 * guard, Math.max(pre, best));
        const start = c - pre;
        const samples = counts.subarray(start, start + len);
        this.simTime += (start + len) / rate;
        trigIndexOut = pre;
        flags = 0;
        this.emitData(samples, trigIndexOut, flags);
        emitted = true;
      } else {
        // No crossing found: normal/single keep waiting (no frame); auto
        // falls back to an untriggered frame without the roll flag.
        if (this.trigMode === 'normal') return false;
        // Anchor the fallback frame at the start of the generated window
        // (any alignment is valid for an untriggered frame).
        const samples = counts.subarray(0, len);
        this.simTime += len / rate;
        trigIndexOut = TRIG_INDEX_NONE;
        flags = 0;
        this.emitData(samples, trigIndexOut, flags);
        emitted = true;
      }
    }

    if (emitted) {
      if (this.singleArmed) {
        this.singleArmed = false;
        this.running = false;
        this.emitStatus(0);
      } else if (this.trigMode === 'single' && this.running) {
        // trig mode 'single': one frame per arm, then stop.
        this.running = false;
        this.emitStatus(0);
      } else if (this.running) {
        this.maybeHeartbeat();
      }
    }
    return emitted;
  }

  // ----------------------------------------------------------------- private

  /** Signal voltage at the ADC pin at time t (seconds since boot). */
  private sampleVolts(t: number): number {
    const g = this.gen;
    if (!g.on) return 0;
    if (g.wave === 'dc') return g.offset / 1000;
    let ph = (t * g.freq) % 1;
    if (ph < 0) ph += 1;
    let shape: number;
    switch (g.wave) {
      case 'sine':
        shape = Math.sin(2 * Math.PI * ph);
        break;
      case 'square':
        shape = ph < g.duty / 100 ? 1 : -1;
        break;
      case 'tri':
        shape = ph < 0.5 ? ph * 4 - 1 : 3 - ph * 4;
        break;
      case 'saw':
      default:
        shape = 2 * ph - 1;
        break;
    }
    return (g.amp / 1000) * shape + g.offset / 1000;
  }

  /** ~N(0, 2) "Gaussian-ish" ADC noise in counts (sum of 3 uniforms). */
  private noise(): number {
    return (Math.random() + Math.random() + Math.random() - 1.5) * 4;
  }

  /** Convert pin volts -> 12-bit counts with noise, then apply calibration (§1.2). */
  private makeCounts(n: number, tStart: number): Uint16Array {
    const out = new Uint16Array(n);
    const applyCal = this.cal.gain !== 1 || this.cal.offset !== 0;
    for (let i = 0; i < n; i++) {
      const v = this.sampleVolts(tStart + i / this.rate);
      let c = Math.round((v / 3.3) * ADC_COUNTS_MAX) + Math.round(this.noise());
      if (c < 0) c = 0;
      else if (c > ADC_COUNTS_MAX) c = ADC_COUNTS_MAX;
      if (applyCal) {
        c = Math.round(c * this.cal.gain + this.cal.offset);
        if (c < 0) c = 0;
        else if (c > ADC_COUNTS_MAX) c = ADC_COUNTS_MAX;
      }
      out[i] = c;
    }
    return out;
  }

  private currentState(): number {
    if (!this.running) return 0;
    return this.trigMode === 'auto' || this.trigMode === 'off' ? 2 : 1;
  }

  private maybeHeartbeat(): void {
    const now = Date.now();
    if (now - this.lastStatusAtMs >= STATUS_HEARTBEAT_MS) {
      this.emitStatus(this.currentState());
    }
  }

  private emitData(samples: Uint16Array, trigIndex: number, flags: number): void {
    const n = samples.length;
    const payload = new Uint8Array(10 + 2 * n);
    const dv = new DataView(payload.buffer);
    dv.setUint32(0, Math.round(this.rate), true);
    dv.setUint16(4, trigIndex, true);
    dv.setUint16(6, n, true);
    dv.setUint16(8, ADC_VREF_MV, true);
    for (let i = 0; i < n; i++) {
      dv.setUint16(10 + 2 * i, samples[i], true);
    }
    let f = flags;
    if (this.cal.gain !== 1 || this.cal.offset !== 0) f |= STATUS_FLAG_CAL;
    this.emit(FRAME_TYPE_DATA, f, payload, this.dataSeq++);
  }

  private sendText(text: string): void {
    this.emit(FRAME_TYPE_TEXT, 0, encoder.encode(text), this.textSeq++);
  }

  private emitStatus(state: number): void {
    this.lastStatusAtMs = Date.now();
    const payload = new Uint8Array(8);
    payload[0] = state;
    payload[1] = 0;
    payload[2] = this.deviceDropped & 0xff;
    payload[3] = (this.deviceDropped >>> 8) & 0xff;
    const uptime = Math.max(0, Date.now() - this.startedAtMs) >>> 0;
    payload[4] = uptime & 0xff;
    payload[5] = (uptime >>> 8) & 0xff;
    payload[6] = (uptime >>> 16) & 0xff;
    payload[7] = (uptime >>> 24) & 0xff;
    this.emit(FRAME_TYPE_STATUS, 0, payload, this.statusSeq++);
  }

  private emit(type: number, flags: number, payload: Uint8Array, seq: number): void {
    const bytes = encodeFrame(type, flags, seq & 0xffff, payload);
    this.onFrameBytes?.(bytes);
  }
}
