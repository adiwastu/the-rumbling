/**
 * Application orchestration: owns the store, the active transport, the frame
 * pipeline (frames -> volts -> renderer + measurements + roll buffer), the
 * command/reply flow, calibration procedure, exports and keyboard shortcuts.
 */

import * as cmd from '../protocol/commands';
import { parseReply } from '../protocol/commands';
import type { TrigMode } from '../protocol/commands';
import { computeMeasurements } from '../dsp/measure';
import { computeSpectrum, type Spectrum } from '../dsp/fft';
import { pickCapture } from '../core/timebase';
import {
  createInitialStore,
  loadPrefs,
  savePrefs,
  TIME_PER_DIV_OPTIONS,
  VOLTS_PER_DIV_OPTIONS,
} from '../core/state';
import type { AppState, CursorMode, FrontendId, TransportKind } from '../core/state';
import { countsToVolts, voltsToCounts, realToPinVolts, pinVoltsToCounts, clamp } from '../core/units';
import type { DeviceFrame, Transport } from '../transport/transport';
import { WebSerialTransport } from '../transport/webSerial';
import { MockTransport } from '../transport/mock';
import { ScopeRenderer, drawSpectrum, type FrameView } from './canvas';
import { buildHeader, buildSidebar, buildUnsupportedBanner, el, type AppActions } from './panels';

const GEN_MV_MIN = 0;
const GEN_MV_MAX = 3300;
const GEN_OFFSET_MIN = -1650;
const GEN_OFFSET_MAX = 1650;

export class App implements AppActions {
  readonly store = createInitialStore();
  private transport: Transport | null = null;
  private scope: ScopeRenderer;
  private canvas: HTMLCanvasElement;
  private fftCanvas: HTMLCanvasElement;
  private spectrum: Spectrum | null = null;

  /** Latest captured frame (roll mode: newest roll frame). */
  private frame: FrameView | null = null;
  private rollFrames: FrameView[] = [];
  private streamT = 0;

  /** FIFO of commands awaiting replies, for reply -> state correlation. */
  private pendingReplies: string[] = [];
  private throttleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private prefSaveTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private unsubs: Array<() => void> = [];

  // Guided calibration state: mean ADC counts recorded at the two points,
  // plus the counts we EXPECTED at each point (from the active front-end
  // profile + rail entry, docs/calibration.md §3). Storing the expected
  // values at record time keeps the fit valid even if the profile changes
  // between record and apply.
  private calLow = -1;
  private calHigh = -1;
  private calLowExp = 0;
  private calHighExp = 0;

  constructor(root: HTMLElement) {
    // Restore persisted preferences.
    const prefs = loadPrefs();
    const patch: Partial<AppState> = {};
    if (TIME_PER_DIV_OPTIONS.includes(prefs.timePerDiv as number)) patch.timePerDiv = prefs.timePerDiv;
    if (VOLTS_PER_DIV_OPTIONS.includes(prefs.voltsPerDiv as number)) patch.voltsPerDiv = prefs.voltsPerDiv;
    if (typeof prefs.vposDivs === 'number') patch.vposDivs = clamp(prefs.vposDivs, -4, 4);
    if (prefs.frontend === 'direct' || prefs.frontend === 'v1' || prefs.frontend === 'v2') patch.frontend = prefs.frontend;
    if (typeof prefs.railMv === 'number' && prefs.railMv >= 1000 && prefs.railMv <= 5000) patch.railMv = prefs.railMv;
    if (prefs.gen && typeof prefs.gen === 'object') {
      patch.gen = { ...this.store.get().gen, ...prefs.gen };
    }
    if (prefs.cursorsMode) patch.cursors = { ...this.store.get().cursors, mode: prefs.cursorsMode };
    if (typeof prefs.persistence === 'boolean') patch.persistence = prefs.persistence;
    if (typeof prefs.fft === 'boolean') patch.fft = prefs.fft;
    if (Object.keys(patch).length > 0) this.store.set(patch);

    // Layout.
    this.canvas = el('canvas', { id: 'scope-canvas' });
    this.fftCanvas = el('canvas', { id: 'fft-canvas' });
    if (!this.store.get().fft) this.fftCanvas.classList.add('hidden');
    const header = buildHeader(this.store, this);
    const sidebar = buildSidebar(this.store, this);
    const scopeArea = el('div', { class: 'scope-area' }, this.canvas, this.fftCanvas);
    const main = el('main', { class: 'main-layout' }, scopeArea, sidebar.root);
    root.append(header.root, main);

    if (!WebSerialTransport.isSupported()) {
      root.insertBefore(buildUnsupportedBanner(this), main);
    }

    // Scope renderer.
    this.scope = new ScopeRenderer(this.canvas, this.store, {
      onTrigLevelVolts: (v) => this.setTrigLevelVolts(v),
      onDragEnd: () => this.flushTrigLevel(),
      onAfterRender: () => {
        if (this.store.get().fft) drawSpectrum(this.fftCanvas, this.spectrum);
      },
    });
    this.scope.start();

    // Panels follow store changes; prefs are saved debounced.
    for (const sync of sidebar.syncs) this.unsubs.push(this.store.subscribe(sync));
    this.unsubs.push(this.store.subscribe(() => {
      this.fftCanvas.classList.toggle('hidden', !this.store.get().fft);
      if (this.prefSaveTimer) clearTimeout(this.prefSaveTimer);
      this.prefSaveTimer = setTimeout(() => savePrefs(this.store.get()), 250);
    }));

    window.addEventListener('keydown', this.onKey);
  }

  dispose(): void {
    this.scope.stop();
    for (const u of this.unsubs) u();
    if (this.statsTimer) clearInterval(this.statsTimer);
    window.removeEventListener('keydown', this.onKey);
    void this.transport?.disconnect();
  }

  // ------------------------------------------------------------------ actions

  async connect(): Promise<void> {
    const s = this.store.get();
    if (s.conn.connected) return;
    await this.disconnectTransport();
    const kind: TransportKind = s.conn.kind === 'mock' ? 'mock' : 'serial';
    let t: Transport;
    try {
      t = kind === 'mock' ? new MockTransport() : new WebSerialTransport();
    } catch (err) {
      this.store.set({ notice: err instanceof Error ? err.message : String(err) });
      return;
    }
    t.onFrame((f) => this.handleFrame(f));
    t.onConnectionChange((connected, why) => this.onConnChange(connected, why));
    this.transport = t;
    this.store.set({ conn: { ...this.store.get().conn, kind, note: '' }, notice: '' });
    try {
      await t.connect();
    } catch (err) {
      this.transport = null;
      this.store.set({
        notice: `connect failed: ${err instanceof Error ? err.message : String(err)}`,
        conn: { ...this.store.get().conn, connected: false },
      });
    }
  }

  async disconnect(): Promise<void> {
    await this.disconnectTransport();
    this.store.set({ running: false, armed: false });
  }

  setMock(on: boolean): void {
    const s = this.store.get();
    const kind: TransportKind = on ? 'mock' : 'none';
    this.store.set({ conn: { ...s.conn, kind } });
    // Toggle immediately: disconnect the wrong transport, connect the mock.
    if (s.conn.connected) {
      void (async () => {
        await this.disconnectTransport();
        if (on) await this.connect();
      })();
    } else if (on) {
      void this.connect();
    }
  }

  async run(): Promise<void> {
    this.store.set({ running: true });
    await this.send(cmd.run());
  }

  async stop(): Promise<void> {
    this.store.set({ running: false, armed: false });
    await this.send(cmd.stop());
  }

  async single(): Promise<void> {
    await this.send(cmd.single());
  }

  async setTimeDiv(v: number): Promise<void> {
    const s = this.store.get();
    const plan = pickCapture(v);
    // Clamp cursors into the new window.
    const half = plan.window / 2;
    const cursors = {
      ...s.cursors,
      t1: clamp(s.cursors.t1, -half, half),
      t2: clamp(s.cursors.t2, -half, half),
    };
    this.store.set({ timePerDiv: v, cursors });
    if (!this.isConnected()) return;
    // Reconfigure the device: stop, rate, len, trig mode (off = roll), resume.
    await this.send(cmd.stop());
    await this.send(cmd.rate(plan.rate));
    await this.send(cmd.len(plan.len));
    await this.send(cmd.trigMode(plan.mode === 'roll' ? 'off' : (s.trig.mode as TrigMode)));
    if (s.running) await this.send(cmd.run());
    if (plan.mode === 'roll') {
      this.streamT = 0;
      this.rollFrames = [];
    } else if (this.rollFrames.length > 0) {
      this.rollFrames = [];
    }
  }

  setVoltsDiv(v: number): void {
    this.store.set({ voltsPerDiv: v });
  }

  setVpos(divs: number): void {
    this.store.set({ vposDivs: clamp(divs, -4, 4) });
  }

  setFrontend(f: FrontendId): void {
    this.store.set({ frontend: f });
  }

  /** User-measured 3V3 rail in mV (docs/calibration.md §7); clamped to a
   * sane range so a typo cannot wreck every displayed volt. */
  setRailMv(mv: number): void {
    if (!Number.isFinite(mv)) return;
    this.store.set({ railMv: clamp(mv, 1000, 5000) });
  }

  setTrigMode(m: TrigMode): void {
    this.store.update((s) => ({ trig: { ...s.trig, mode: m } }));
    void this.send(cmd.trigMode(m));
  }

  setTrigEdge(e: 'rise' | 'fall'): void {
    this.store.update((s) => ({ trig: { ...s.trig, edge: e } }));
    void this.send(cmd.trigEdge(e));
  }

  setTrigLevelCounts(c: number): void {
    const counts = Math.round(clamp(c, 0, 4095));
    this.store.update((s) => ({ trig: { ...s.trig, levelCounts: counts } }));
    this.throttled('trig-level', 100, () => void this.send(cmd.trigLevel(counts)));
  }

  setTrigLevelVolts(v: number): void {
    const s = this.store.get();
    this.setTrigLevelCounts(voltsToCounts(v, s.frontend));
  }

  private flushTrigLevel(): void {
    const c = this.store.get().trig.levelCounts;
    this.throttled('trig-level', 0, () => void this.send(cmd.trigLevel(c)));
  }

  setTrigPos(p: number): void {
    const pos = Math.round(clamp(p, 0, 90));
    this.store.update((s) => ({ trig: { ...s.trig, pos } }));
    void this.send(cmd.trigPos(pos));
  }

  setGenWave(w: AppState['gen']['wave']): void {
    this.store.update((s) => ({ gen: { ...s.gen, wave: w } }));
    void this.send(cmd.genWave(w));
  }

  setGenFreq(f: number): void {
    // 0.001 Hz..1 MHz accepted (protocol §1.1): the table generator is
    // spec'd 1 Hz..10 kHz, but `gen fast` (stretch) takes the same command
    // up to 1 MHz. The UI slider elsewhere caps at 10 kHz; typing a higher
    // value only makes sense with fast mode on, and the device snaps and
    // reports the actual frequency either way.
    const freq = clamp(f, 0.001, 1e6);
    this.store.update((s) => ({ gen: { ...s.gen, freq } }));
    this.throttled('gen-freq', 150, () => void this.send(cmd.genFreq(freq)));
  }

  setGenAmp(mv: number): void {
    const amp = clamp(mv, GEN_MV_MIN, GEN_MV_MAX);
    this.store.update((s) => ({ gen: { ...s.gen, amp } }));
    void this.send(cmd.genAmp(amp));
  }

  setGenOffset(mv: number): void {
    const offset = clamp(mv, GEN_OFFSET_MIN, GEN_OFFSET_MAX);
    this.store.update((s) => ({ gen: { ...s.gen, offset } }));
    void this.send(cmd.genOffset(offset));
  }

  setGenDuty(p: number): void {
    const duty = Math.round(clamp(p, 1, 99));
    this.store.update((s) => ({ gen: { ...s.gen, duty } }));
    void this.send(cmd.genDuty(duty));
  }

  setGenOn(on: boolean): void {
    this.store.update((s) => ({ gen: { ...s.gen, on } }));
    void this.send(on ? cmd.genOn() : cmd.genOff());
  }

  setGenFast(on: boolean): void {
    this.store.update((s) => ({ gen: { ...s.gen, fast: on } }));
    void this.send(cmd.genFast(on));
  }

  // ------------------------------------------------------------- calibration

  /** Guided step 1: drive a known 0.5 V DC at the pin, record the mean counts. */
  async calMeasureLow(): Promise<void> {
    await this.calRecord(500, 'low');
  }

  /** Guided step 2: drive a known 2.5 V DC at the pin, record the mean counts. */
  async calMeasureHigh(): Promise<void> {
    await this.calRecord(2500, 'high');
  }

  private async calRecord(offsetMv: number, which: 'low' | 'high'): Promise<void> {
    if (!this.isConnected()) return;
    // Neutral calibration so the frames carry raw-ish counts.
    await this.send(cmd.calReset());
    this.store.set({ cal: { gain: 1, offset: 0 } });
    // Generator: DC at the requested voltage AT THE SCOPE INPUT. The pin
    // voltage it produces goes through the active front-end profile
    // (docs/calibration.md §3): pin = s·gen + b — direct: s=1,b=0 (and the
    // mock models exactly this world); v1: s=0.5; v2: s=0.3197,b=1.6493.
    await this.send(cmd.genWave('dc'));
    await this.send(cmd.genAmp(0));
    await this.send(cmd.genOffset(offsetMv));
    await this.send(cmd.genOn());
    const s = this.store.get();
    const pinV = realToPinVolts(offsetMv / 1000, s.frontend);
    const expected = pinVoltsToCounts(pinV, s.railMv);
    this.store.update((st) => ({ gen: { ...st.gen, wave: 'dc', amp: 0, offset: offsetMv, on: true } }));
    await new Promise((r) => setTimeout(r, 400));
    const mean = this.meanCounts();
    if (!Number.isFinite(mean)) {
      this.store.set({ notice: 'calibration: no frame captured yet - start the capture first' });
      return;
    }
    if (which === 'low') {
      this.calLow = mean;
      this.calLowExp = expected;
    } else {
      this.calHigh = mean;
      this.calHighExp = expected;
    }
    this.store.set({ notice: `calibration: ${which} point recorded at ${mean.toFixed(1)} counts (expect ${expected.toFixed(1)})` });
  }

  /** Guided step 3: two-point fit -> cal gain / cal offset / cal save.
   * Fit (docs/calibration.md §3): g = (expHi−expLo)/(cHi−cLo),
   * o = expLo − g·cLo, where exp are expected counts at the pin — the
   * front-end scale is already inside them, so the same algebra covers
   * direct/v1/v2 without touching the device-side contract. */
  async calApplyFit(): Promise<void> {
    if (!this.isConnected()) return;
    if (this.calLow < 0 || this.calHigh < 0 || this.calHigh <= this.calLow) {
      this.store.set({ notice: 'calibration: record both points first (0.5 V then 2.5 V)' });
      return;
    }
    const gain = (this.calHighExp - this.calLowExp) / (this.calHigh - this.calLow);
    const offset = this.calLowExp - gain * this.calLow;
    await this.send(cmd.calGain(gain));
    await this.send(cmd.calOffset(offset));
    await this.send(cmd.calSave());
    this.store.set({ cal: { gain, offset }, notice: `calibration: applied gain=${gain.toFixed(6)} offset=${offset.toFixed(2)} and saved` });
    this.calLow = -1;
    this.calHigh = -1;
  }

  calApplyGain(g: number): void {
    if (!Number.isFinite(g)) return;
    void this.send(cmd.calGain(g));
  }

  calApplyOffset(o: number): void {
    if (!Number.isFinite(o)) return;
    void this.send(cmd.calOffset(o));
  }

  calSave(): void {
    void this.send(cmd.calSave());
  }

  calGet(): void {
    void this.send(cmd.calGet());
  }

  calReset(): void {
    this.store.set({ cal: { gain: 1, offset: 0 } });
    void this.send(cmd.calReset());
  }

  // -------------------------------------------------------------------- view

  setCursorMode(m: CursorMode): void {
    this.store.update((s) => ({ cursors: { ...s.cursors, mode: m } }));
  }

  togglePersistence(on: boolean): void {
    this.store.set({ persistence: on });
  }

  toggleFFT(on: boolean): void {
    this.store.set({ fft: on });
  }

  // ------------------------------------------------------------------ export

  exportPNG(): void {
    const target = document.createElement('canvas');
    const scope = this.canvas;
    const includeFft = this.store.get().fft;
    target.width = scope.width;
    target.height = includeFft ? scope.height + this.fftCanvas.height : scope.height;
    const ctx = target.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#0b0e14';
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.drawImage(scope, 0, 0);
    if (includeFft) ctx.drawImage(this.fftCanvas, 0, scope.height);
    target.toBlob((blob) => {
      if (!blob) return;
      this.downloadBlob(blob, 'the-rumbling.png');
    }, 'image/png');
  }

  exportCSV(): void {
    const f = this.frame;
    if (!f) {
      this.store.set({ notice: 'CSV export: no frame captured yet' });
      return;
    }
    const lines: string[] = ['index,time_s,counts,volts'];
    const n = f.counts.length;
    const trigged = f.trigIndex !== 0xffff && f.trigIndex < n;
    for (let i = 0; i < n; i++) {
      const t = (trigged ? i - f.trigIndex : i) / f.rate;
      lines.push(`${i},${t.toFixed(9)},${f.counts[i]},${f.volts[i].toFixed(6)}`);
    }
    this.downloadBlob(new Blob([lines.join('\n')], { type: 'text/csv' }), 'the-rumbling.csv');
  }

  private downloadBlob(blob: Blob, name: string): void {
    const a = document.createElement('a');
    const url = URL.createObjectURL(blob);
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ------------------------------------------------------------- frame flow

  private isConnected(): boolean {
    return this.transport !== null && this.store.get().conn.connected;
  }

  private onConnChange(connected: boolean, why?: string): void {
    const s = this.store.get();
    if (connected) {
      this.store.set({ conn: { ...s.conn, connected: true, note: why ?? '' }, notice: '' });
      void this.handshake();
      if (this.statsTimer) clearInterval(this.statsTimer);
      this.statsTimer = setInterval(() => this.pollStats(), 1000);
    } else {
      if (this.statsTimer) {
        clearInterval(this.statsTimer);
        this.statsTimer = null;
      }
      this.store.set({
        conn: { ...s.conn, connected: false, note: why ?? '' },
        running: false,
        armed: false,
        notice: why ? `connection closed: ${why}` : s.notice,
      });
    }
  }

  private pollStats(): void {
    const t = this.transport;
    if (!t) return;
    const st = t.stats;
    const s = this.store.get();
    if (st.crcErrors !== s.stats.crcErrors || st.droppedFrames !== s.stats.droppedFrames) {
      this.store.set({ stats: { ...s.stats, crcErrors: st.crcErrors, droppedFrames: st.droppedFrames } });
    }
  }

  /** Identify the device and push the current UI settings into it. */
  private async handshake(): Promise<void> {
    await this.send(cmd.hello());
    const s = this.store.get();
    const plan = pickCapture(s.timePerDiv);
    await this.send(cmd.stop());
    await this.send(cmd.rate(plan.rate));
    await this.send(cmd.len(plan.len));
    await this.send(cmd.trigMode(plan.mode === 'roll' ? 'off' : s.trig.mode));
    await this.send(cmd.trigEdge(s.trig.edge));
    await this.send(cmd.trigLevel(s.trig.levelCounts));
    await this.send(cmd.trigPos(s.trig.pos));
    await this.send(cmd.genWave(s.gen.wave));
    await this.send(cmd.genFreq(s.gen.freq));
    await this.send(cmd.genAmp(s.gen.amp));
    await this.send(cmd.genOffset(s.gen.offset));
    await this.send(cmd.genDuty(s.gen.duty));
    if (s.gen.fast) await this.send(cmd.genFast(true));
    if (s.gen.on) await this.send(cmd.genOn());
    await this.send(cmd.calGet());
    if (s.running) await this.send(cmd.run());
  }

  private handleFrame(f: DeviceFrame): void {
    const s = this.store.get();
    if (f.kind === 'data') {
      const volts = new Float64Array(f.count);
      // Rail override (docs/calibration.md §7): the device reports its
      // nominal 3300 mV in every frame; the user-measured rail replaces it
      // for display once entered (defaults to the device value).
      for (let i = 0; i < f.count; i++) {
        volts[i] = countsToVolts(f.samples[i], s.frontend, s.railMv);
      }
      const roll = (f.flags & 0x01) !== 0;
      const view: FrameView = {
        counts: f.samples,
        volts,
        rate: f.rate,
        trigIndex: f.trigIndex,
        vrefmV: f.vrefmV,
        roll,
        t0: this.streamT,
      };
      this.streamT += f.count / f.rate;
      if (roll) {
        this.rollFrames.push(view);
        this.pruneRoll();
        this.frame = view;
        this.scope.rollFrames = this.rollFrames;
      } else {
        if (this.rollFrames.length > 0) {
          this.rollFrames = [];
          this.scope.rollFrames = this.rollFrames;
        }
        this.frame = view;
      }
      this.scope.currentFrame = view;

      const m = computeMeasurements(volts, f.rate);
      const st = this.transport?.stats ?? { crcErrors: s.stats.crcErrors, droppedFrames: s.stats.droppedFrames };
      this.store.set({
        measurements: m,
        stats: { ...s.stats, crcErrors: st.crcErrors, droppedFrames: st.droppedFrames },
      });
      if (s.fft) this.spectrum = computeSpectrum(volts, f.rate, { window: 'hann', dB: true });
    } else if (f.kind === 'text') {
      this.handleReply(f.text);
    } else {
      // Status frame: 0 idle, 1 armed, 2 streaming, 3 error.
      const running = f.state === 1 || f.state === 2;
      this.store.set({
        running,
        armed: f.state === 1,
        stats: { ...this.store.get().stats, deviceDropped: f.dropped },
        notice: f.state === 3 ? 'device reports error state' : this.store.get().notice,
      });
    }
  }

  private pruneRoll(): void {
    const window = this.store.get().timePerDiv * 10;
    if (this.rollFrames.length === 0) return;
    const last = this.rollFrames[this.rollFrames.length - 1];
    const tEnd = last.t0 + last.volts.length / last.rate;
    let cut = 0;
    while (cut < this.rollFrames.length) {
      const fr = this.rollFrames[cut];
      if (fr.t0 + fr.volts.length / fr.rate >= tEnd - window - 1) break;
      cut++;
    }
    if (cut > 0) {
      this.rollFrames = this.rollFrames.slice(cut);
      this.scope.rollFrames = this.rollFrames;
    }
  }

  // ------------------------------------------------------------ command/reply

  private async send(command: string): Promise<void> {
    this.pendingReplies.push(command);
    if (this.pendingReplies.length > 16) this.pendingReplies.shift();
    const t = this.transport;
    if (!t) return;
    try {
      await t.writeLine(command);
    } catch (err) {
      this.store.set({ notice: `send failed: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  /** Route key: first two tokens for grouped commands (trig/gen/cal). */
  private static routeKey(command: string): string {
    const parts = command.trim().split(/\s+/);
    if (parts.length >= 2 && (parts[0] === 'trig' || parts[0] === 'gen' || parts[0] === 'cal')) {
      return `${parts[0]} ${parts[1]}`;
    }
    return parts[0] ?? '';
  }

  private handleReply(text: string): void {
    const reply = parseReply(text);
    const expected = this.pendingReplies.shift();
    const key = expected ? App.routeKey(expected) : '';
    const s = this.store.get();

    if (!reply.ok) {
      this.store.set({ notice: `device: ${text}` });
      return;
    }
    const v = reply.values;
    switch (key) {
      case 'hello':
        this.store.set({ conn: { ...s.conn, deviceName: v.name ?? 'unknown' } });
        break;
      case 'rate':
        if (v.rate) this.store.set({ actualRate: Number(v.rate) });
        break;
      case 'len':
        if (v.len) this.store.set({ actualLen: Number(v.len) });
        break;
      case 'cal get':
      case 'cal gain':
      case 'cal reset': {
        if (v.gain !== undefined) {
          this.store.set({ cal: { gain: Number(v.gain), offset: v.offset !== undefined ? Number(v.offset) : s.cal.offset } });
        }
        break;
      }
      case 'cal offset':
        if (v.offset !== undefined) {
          this.store.set({ cal: { gain: s.cal.gain, offset: Number(v.offset) } });
        }
        break;
      case 'gen freq':
        if (v.freq !== undefined) this.store.update((st) => ({ gen: { ...st.gen, freq: Number(v.freq) } }));
        break;
      case 'gen amp':
        if (v.amp !== undefined) this.store.update((st) => ({ gen: { ...st.gen, amp: Number(v.amp) } }));
        break;
      case 'gen offset':
        if (v.offset !== undefined) {
          this.store.update((st) => ({
            gen: { ...st.gen, offset: Number(v.offset), amp: v.amp !== undefined ? Number(v.amp) : st.gen.amp },
          }));
        }
        break;
      case 'gen duty':
        if (v.duty !== undefined) this.store.update((st) => ({ gen: { ...st.gen, duty: Number(v.duty) } }));
        break;
      case 'gen off':
        // Device released the offset to 0 (protocol §1.1).
        this.store.update((st) => ({ gen: { ...st.gen, offset: 0, on: false } }));
        break;
      default:
        // Fallback content routing for unsolicited / desynced replies.
        if (v.name) this.store.set({ conn: { ...s.conn, deviceName: v.name } });
        break;
    }
  }

  // ----------------------------------------------------------------- helpers

  private throttled(key: string, delayMs: number, fn: () => void): void {
    const existing = this.throttleTimers.get(key);
    if (existing !== undefined) clearTimeout(existing);
    if (delayMs <= 0) {
      this.throttleTimers.delete(key);
      fn();
      return;
    }
    this.throttleTimers.set(
      key,
      setTimeout(() => {
        this.throttleTimers.delete(key);
        fn();
      }, delayMs),
    );
  }

  private async disconnectTransport(): Promise<void> {
    const t = this.transport;
    this.transport = null;
    if (t) {
      try {
        await t.disconnect();
      } catch {
        /* ignore */
      }
    }
  }

  private meanCounts(): number {
    const f = this.frame;
    if (!f || f.counts.length === 0) return NaN;
    let sum = 0;
    for (let i = 0; i < f.counts.length; i++) sum += f.counts[i];
    return sum / f.counts.length;
  }

  private onKey = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    const s = this.store.get();
    switch (e.key) {
      case ' ':
        e.preventDefault();
        void (s.running ? this.stop() : this.run());
        break;
      case 's':
      case 'S':
        void this.single();
        break;
      case 'p':
      case 'P':
        this.togglePersistence(!s.persistence);
        break;
      case 'f':
      case 'F':
        this.toggleFFT(!s.fft);
        break;
      case 'c':
      case 'C': {
        const order: CursorMode[] = ['off', 'time', 'volt', 'both'];
        const next = order[(order.indexOf(s.cursors.mode) + 1) % order.length];
        this.setCursorMode(next);
        break;
      }
      default:
        break;
    }
  };
}
