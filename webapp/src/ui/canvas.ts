/**
 * Canvas 2D oscilloscope renderer.
 *
 * - 10 x 8 division grid on a dark background, amber trace (#fbbf24).
 * - Trigger level marker: horizontal orange dashed line, draggable (updates
 *   the store via the onTrigLevelVolts hook).
 * - Time cursors (2 vertical) and voltage cursors (2 horizontal), draggable,
 *   with dt / dV / 1/dt readouts; cursor mode cycles off -> time -> volt -> both.
 * - Roll mode: scrolling rendering of the roll frame buffer, mapped by time.
 * - Persistence mode: previous frames decay - the trace is drawn onto an
 *   offscreen canvas that fades via a translucent black fill each redraw and
 *   is composited under the current trace.
 *
 * Rendering is driven by requestAnimationFrame; per-frame work is kept small
 * by precomputing the pixel mapping and drawing a min/max envelope when there
 * are more samples than pixels (points outside the clip are skipped).
 */

import type { AppState, Store } from '../core/state';
import { countsToVolts, clamp, fmtVolts, fmtSeconds, fmtHz, fmtSignedSeconds } from '../core/units';

export interface FrameView {
  /** Calibrated ADC counts (as received). */
  counts: Uint16Array;
  /** Real volts at the scope input (front-end mapped). */
  volts: Float64Array;
  rate: number;
  /** Trigger index; 0xFFFF = none. */
  trigIndex: number;
  vrefmV: number;
  /** True when the frame came in roll mode (flags bit0). */
  roll: boolean;
  /** Stream time (seconds) of the first sample; used for roll scrolling. */
  t0: number;
}

export interface ScopeHooks {
  /** Called while the trigger marker is dragged with the new level in volts. */
  onTrigLevelVolts(v: number): void;
  /** Called when any drag ends (e.g. to flush throttled device commands). */
  onDragEnd(): void;
  /** Optional: called at the end of every rendered frame (FFT view). */
  onAfterRender?(): void;
}

const COLORS = {
  bg: '#0b0e14',
  grid: '#151b27',
  gridCenter: '#232c3e',
  border: '#2a3245',
  label: '#5b6b82',
  trace: '#fbbf24',
  traceGhost: 'rgba(251, 191, 36, 0.7)',
  trig: '#f97316',
  cursorT: '#38bdf8',
  cursorV: '#34d399',
  readout: '#a8b6c8',
};

const PAD = { left: 48, right: 12, top: 12, bottom: 24 };

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type DragKind = 'trig' | 't1' | 't2' | 'v1' | 'v2';

export class ScopeRenderer {
  currentFrame: FrameView | null = null;
  /** Roll-mode frame buffer (ordered oldest -> newest). */
  rollFrames: FrameView[] = [];

  private ctx: CanvasRenderingContext2D;
  private off: HTMLCanvasElement;
  private offCtx: CanvasRenderingContext2D;
  private offWasUsed = false;
  private raf = 0;
  private dpr = 1;
  private drag: DragKind | null = null;
  private plot: Rect = { x: 0, y: 0, w: 0, h: 0 };
  // Hit-test geometry cached from the last render (CSS px).
  private trigY = -1;
  private cursorX = [0, 0];
  private cursorY = [0, 0];
  private scratchX = new Float64Array(65536);
  private scratchY = new Float64Array(65536);

  constructor(
    private canvas: HTMLCanvasElement,
    private store: Store<AppState>,
    private hooks: ScopeHooks,
  ) {
    this.ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    this.off = document.createElement('canvas');
    this.offCtx = this.off.getContext('2d') as CanvasRenderingContext2D;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
  }

  start(): void {
    const loop = (): void => {
      try {
        this.render();
      } finally {
        this.raf = requestAnimationFrame(loop);
      }
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
  }

  // ----------------------------------------------------------------- rendering

  private render(): void {
    const canvas = this.canvas;
    const s = this.store.get();
    const cssW = Math.max(240, canvas.clientWidth);
    const cssH = Math.max(180, canvas.clientHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pxW = Math.round(cssW * this.dpr);
    const pxH = Math.round(cssH * this.dpr);
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW;
      canvas.height = pxH;
      this.off.width = pxW;
      this.off.height = pxH;
    }
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, cssW, cssH);

    const plot: Rect = {
      x: PAD.left,
      y: PAD.top,
      w: cssW - PAD.left - PAD.right,
      h: cssH - PAD.top - PAD.bottom,
    };
    this.plot = plot;

    this.drawGrid(ctx, plot, s);

    if (s.persistence) {
      // Fade the offscreen history and draw the current trace onto it.
      this.offWasUsed = true;
      this.offCtx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.offCtx.fillStyle = 'rgba(11, 14, 20, 0.14)';
      this.offCtx.fillRect(0, 0, cssW, cssH);
      this.drawTrace(this.offCtx, plot, s, COLORS.traceGhost);
      ctx.drawImage(this.off, 0, 0, cssW, cssH);
    } else if (this.offWasUsed) {
      this.offCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.offCtx.clearRect(0, 0, this.off.width, this.off.height);
      this.offWasUsed = false;
    }

    this.drawTrace(ctx, plot, s, COLORS.trace);
    this.drawTriggerMarker(ctx, plot, s);
    this.drawCursors(ctx, plot, s);
    this.hooks.onAfterRender?.();
  }

  private voltToY(v: number, plot: Rect, s: AppState): number {
    const vposVolts = s.vposDivs * s.voltsPerDiv;
    return plot.y + plot.h / 2 - ((v - vposVolts) / s.voltsPerDiv) * (plot.h / 8);
  }

  private yToVolt(y: number, plot: Rect, s: AppState): number {
    const vposVolts = s.vposDivs * s.voltsPerDiv;
    return vposVolts + ((plot.y + plot.h / 2 - y) / (plot.h / 8)) * s.voltsPerDiv;
  }

  private drawGrid(ctx: CanvasRenderingContext2D, plot: Rect, s: AppState): void {
    ctx.lineWidth = 1;
    // Vertical lines: 10 columns.
    for (let i = 0; i <= 10; i++) {
      const x = Math.round(plot.x + (i / 10) * plot.w) + 0.5;
      ctx.strokeStyle = i === 5 ? COLORS.gridCenter : COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.h);
      ctx.stroke();
    }
    // Horizontal lines: 8 rows.
    for (let j = 0; j <= 8; j++) {
      const y = Math.round(plot.y + (j / 8) * plot.h) + 0.5;
      ctx.strokeStyle = j === 4 ? COLORS.gridCenter : COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.w, y);
      ctx.stroke();
    }
    ctx.strokeStyle = COLORS.border;
    ctx.strokeRect(plot.x + 0.5, plot.y + 0.5, plot.w - 1, plot.h - 1);

    // Labels: volts on the left (every 2 divisions), time on the bottom.
    ctx.fillStyle = COLORS.label;
    ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const vposVolts = s.vposDivs * s.voltsPerDiv;
    for (let j = 0; j <= 8; j += 2) {
      const y = plot.y + (j / 8) * plot.h;
      const v = vposVolts + (4 - j) * s.voltsPerDiv;
      ctx.fillText(fmtVolts(v).replace(/ (mV|V|µV)$/, ''), plot.x - 6, y);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 10; i += 2) {
      const x = plot.x + (i / 10) * plot.w;
      const t = (i - 5) * s.timePerDiv;
      ctx.fillText(fmtSignedSeconds(t), x, plot.y + plot.h + 6);
    }
    // Settings caption, top right.
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.fillText(
      `${fmtSeconds(s.timePerDiv)}/div · ${fmtVolts(s.voltsPerDiv)}/div${s.vposDivs !== 0 ? ` · pos ${s.vposDivs.toFixed(1)} div` : ''}`,
      plot.x + plot.w - 4,
      plot.y + 4,
    );
  }

  /** Draw the current frame (triggered display) or the roll buffer. */
  private drawTrace(ctx: CanvasRenderingContext2D, plot: Rect, s: AppState, color: string): void {
    if (s.trig.mode === 'off' || (this.currentFrame?.roll ?? false)) {
      this.drawRollTrace(ctx, plot, s, color);
    } else if (this.currentFrame) {
      this.drawTriggeredTrace(ctx, plot, s, color);
    }
  }

  private drawTriggeredTrace(ctx: CanvasRenderingContext2D, plot: Rect, s: AppState, color: string): void {
    const f = this.currentFrame as FrameView;
    const n = f.volts.length;
    if (n < 2) return;
    // The frame is mapped across the full plot width; the trigger index sits
    // at trigPos percent (timebase keeps frame duration ~= screen window).
    this.drawSamples(ctx, n, (i) => plot.x + (i / (n - 1)) * plot.w, (i) => this.voltToY(f.volts[i], plot, s), plot, color);
  }

  private drawRollTrace(ctx: CanvasRenderingContext2D, plot: Rect, s: AppState, color: string): void {
    const frames = this.rollFrames;
    if (frames.length === 0) return;
    const last = frames[frames.length - 1];
    const window = s.timePerDiv * 10;
    const tEnd = last.t0 + last.volts.length / last.rate;
    const tStart = tEnd - window;

    let m = 0;
    const cap = this.scratchX.length;
    outer: for (const fr of frames) {
      const dur = fr.volts.length / fr.rate;
      if (fr.t0 + dur < tStart) continue;
      for (let i = 0; i < fr.volts.length; i++) {
        const t = fr.t0 + i / fr.rate;
        if (t < tStart) continue;
        if (m >= cap) break outer;
        this.scratchX[m] = plot.x + ((t - tStart) / window) * plot.w;
        this.scratchY[m] = this.voltToY(fr.volts[i], plot, s);
        m++;
      }
    }
    if (m >= 2) this.drawSampleArrays(ctx, m, plot, color);
  }

  private yClamp(plot: Rect, y: number): number {
    // Allow some overshoot beyond the plot so the clip looks like a scope.
    const margin = plot.h;
    return clamp(y, plot.y - margin, plot.y + plot.h + margin);
  }

  /** Polyline / min-max envelope through an accessor pair. */
  private drawSamples(
    ctx: CanvasRenderingContext2D,
    n: number,
    xOf: (i: number) => number,
    yOf: (i: number) => number,
    plot: Rect,
    color: string,
  ): void {
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';

    ctx.beginPath();
    if (n <= plot.w) {
      let drawing = false;
      for (let i = 0; i < n; i++) {
        const x = xOf(i);
        if (x < plot.x - 1 || x > plot.x + plot.w + 1) {
          drawing = false;
          continue;
        }
        const y = this.yClamp(plot, yOf(i));
        if (!drawing) {
          ctx.moveTo(x, y);
          drawing = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
    } else {
      // More samples than pixels: min/max envelope per pixel column.
      let col = -1;
      let minY = Infinity;
      let maxY = -Infinity;
      let drawing = false;
      for (let i = 0; i < n; i++) {
        const cx = Math.floor(xOf(i) - plot.x);
        if (cx !== col) {
          if (minY !== Infinity) {
            const px = plot.x + col + 0.5;
            if (!drawing) {
              ctx.moveTo(px, minY);
              drawing = true;
            } else {
              ctx.lineTo(px, minY);
            }
            ctx.lineTo(px, maxY);
          } else {
            drawing = false;
          }
          col = cx;
          minY = Infinity;
          maxY = -Infinity;
        }
        if (cx < -1 || cx > plot.w + 1) continue;
        const y = this.yClamp(plot, yOf(i));
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (minY !== Infinity) {
        const px = plot.x + col + 0.5;
        if (drawing) ctx.lineTo(px, minY);
        else ctx.moveTo(px, minY);
        ctx.lineTo(px, maxY);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawSampleArrays(ctx: CanvasRenderingContext2D, m: number, plot: Rect, color: string): void {
    const xs = this.scratchX;
    const ys = this.scratchY;
    this.drawSamples(ctx, m, (i) => xs[i], (i) => ys[i], plot, color);
  }

  private drawTriggerMarker(ctx: CanvasRenderingContext2D, plot: Rect, s: AppState): void {
    const levelV = countsToVolts(s.trig.levelCounts, s.frontend, s.railMv);
    const y = this.voltToY(levelV, plot, s);
    this.trigY = y;
    if (y < plot.y - 12 || y > plot.y + plot.h + 12) return;
    ctx.save();
    ctx.strokeStyle = COLORS.trig;
    ctx.lineWidth = 1;
    ctx.setLineDash([7, 5]);
    ctx.beginPath();
    ctx.moveTo(plot.x, y + 0.5);
    ctx.lineTo(plot.x + plot.w, y + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
    // Handle at the left edge.
    ctx.fillStyle = COLORS.trig;
    ctx.beginPath();
    ctx.moveTo(plot.x + 1, y);
    ctx.lineTo(plot.x + 10, y - 6);
    ctx.lineTo(plot.x + 10, y + 6);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#0b0e14';
    ctx.font = 'bold 9px ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('T', plot.x + 6, y + 0.5);
    ctx.restore();
  }

  private drawCursors(ctx: CanvasRenderingContext2D, plot: Rect, s: AppState): void {
    const c = s.cursors;
    const showT = c.mode === 'time' || c.mode === 'both';
    const showV = c.mode === 'volt' || c.mode === 'both';
    const window = s.timePerDiv * 10;
    const centerX = plot.x + plot.w / 2;

    if (showT) {
      for (let k = 0; k < 2; k++) {
        const t = k === 0 ? c.t1 : c.t2;
        const x = centerX + (t / window) * plot.w;
        this.cursorX[k] = x;
        if (x < plot.x - 2 || x > plot.x + plot.w + 2) continue;
        ctx.save();
        ctx.strokeStyle = COLORS.cursorT;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, plot.y);
        ctx.lineTo(Math.round(x) + 0.5, plot.y + plot.h);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = COLORS.cursorT;
        ctx.fillRect(x - 5, plot.y + 1, 10, 12);
        ctx.fillStyle = '#0b0e14';
        ctx.font = 'bold 9px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(k + 1), x, plot.y + 3);
        ctx.restore();
      }
    }
    if (showV) {
      for (let k = 0; k < 2; k++) {
        const v = k === 0 ? c.v1 : c.v2;
        const y = this.voltToY(v + s.vposDivs * s.voltsPerDiv, plot, s);
        this.cursorY[k] = y;
        if (y < plot.y - 2 || y > plot.y + plot.h + 2) continue;
        ctx.save();
        ctx.strokeStyle = COLORS.cursorV;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(plot.x, Math.round(y) + 0.5);
        ctx.lineTo(plot.x + plot.w, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = COLORS.cursorV;
        ctx.fillRect(plot.x + plot.w - 13, y - 6, 12, 12);
        ctx.fillStyle = '#0b0e14';
        ctx.font = 'bold 9px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(k + 1), plot.x + plot.w - 7, y + 0.5);
        ctx.restore();
      }
    }

    // Readouts.
    const parts: string[] = [];
    if (showT) {
      const dt = Math.abs(c.t2 - c.t1);
      parts.push(`Δt ${fmtSeconds(dt)}`, `1/Δt ${fmtHz(1 / dt)}`);
    }
    if (showV) {
      parts.push(`ΔV ${fmtVolts(Math.abs(c.v2 - c.v1))}`);
    }
    if (parts.length > 0) {
      const text = parts.join('   ');
      ctx.save();
      ctx.font = '11px ui-monospace, Menlo, Consolas, monospace';
      const w = ctx.measureText(text).width + 12;
      ctx.fillStyle = 'rgba(11, 14, 20, 0.85)';
      ctx.fillRect(plot.x + 8, plot.y + 8, w, 18);
      ctx.strokeStyle = COLORS.border;
      ctx.strokeRect(plot.x + 8.5, plot.y + 8.5, w - 1, 17);
      ctx.fillStyle = COLORS.readout;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, plot.x + 14, plot.y + 17.5);
      ctx.restore();
    }
  }

  // ------------------------------------------------------------- interaction

  private onPointerDown = (e: PointerEvent): void => {
    const s = this.store.get();
    const x = e.offsetX;
    const y = e.offsetY;
    const c = s.cursors;
    const showT = c.mode === 'time' || c.mode === 'both';
    const showV = c.mode === 'volt' || c.mode === 'both';

    // Priority: trigger marker, then the closest cursor handle.
    if (this.trigY >= 0 && Math.abs(y - this.trigY) <= 7) {
      this.drag = 'trig';
      this.canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (showT) {
      const d1 = Math.abs(x - this.cursorX[0]);
      const d2 = Math.abs(x - this.cursorX[1]);
      const d = Math.min(d1, d2);
      if (d <= 7) {
        this.drag = d1 <= d2 ? 't1' : 't2';
        this.canvas.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    if (showV) {
      const d1 = Math.abs(y - this.cursorY[0]);
      const d2 = Math.abs(y - this.cursorY[1]);
      const d = Math.min(d1, d2);
      if (d <= 7) {
        this.drag = d1 <= d2 ? 'v1' : 'v2';
        this.canvas.setPointerCapture(e.pointerId);
        e.preventDefault();
      }
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.drag) return;
    const s = this.store.get();
    const plot = this.plot;
    const x = clamp(e.offsetX, plot.x, plot.x + plot.w);
    const y = clamp(e.offsetY, plot.y, plot.y + plot.h);

    if (this.drag === 'trig') {
      const v = this.yToVolt(y, plot, s);
      this.hooks.onTrigLevelVolts(v);
      return;
    }
    const window = s.timePerDiv * 10;
    if (this.drag === 't1' || this.drag === 't2') {
      const t = clamp(((x - plot.x) / plot.w - 0.5) * window, -window / 2, window / 2);
      const cursors = { ...s.cursors, [this.drag]: t };
      this.store.set({ cursors });
      return;
    }
    const vRel = clamp(this.yToVolt(y, plot, s) - s.vposDivs * s.voltsPerDiv, -4 * s.voltsPerDiv, 4 * s.voltsPerDiv);
    const cursors = { ...s.cursors, [this.drag]: vRel };
    this.store.set({ cursors });
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.drag) return;
    this.drag = null;
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already released */
    }
    this.hooks.onDragEnd();
  };
}

/**
 * Draw the FFT stretch view on its own canvas: linear frequency axis,
 * dB magnitude axis, amber spectrum line.
 */
export function drawSpectrum(
  canvas: HTMLCanvasElement,
  spec: { mags: Float64Array; binHz: number } | null,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = Math.max(240, canvas.clientWidth);
  const cssH = Math.max(120, canvas.clientHeight);
  const pxW = Math.round(cssW * dpr);
  const pxH = Math.round(cssH * dpr);
  if (canvas.width !== pxW || canvas.height !== pxH) {
    canvas.width = pxW;
    canvas.height = pxH;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, cssW, cssH);

  const padL = 40;
  const padB = 18;
  const w = cssW - padL - 8;
  const h = cssH - 8 - padB;

  ctx.strokeStyle = COLORS.border;
  ctx.strokeRect(padL + 0.5, 4.5, w - 1, h - 1);

  if (!spec || spec.mags.length < 2) {
    ctx.fillStyle = COLORS.label;
    ctx.font = '11px ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('no data', padL + w / 2, 4 + h / 2);
    return;
  }

  const mags = spec.mags;
  const nyq = (mags.length - 1) * spec.binHz;
  const dbMin = -100;
  const dbMax = 10;
  const yOf = (db: number): number => 4 + ((dbMax - clamp(db, dbMin, dbMax)) / (dbMax - dbMin)) * h;
  const xOf = (k: number): number => padL + (k / (mags.length - 1)) * w;

  // Grid: every 10% of the band, dB lines every 20 dB.
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  for (let i = 1; i < 10; i++) {
    const x = padL + (i / 10) * w;
    ctx.beginPath();
    ctx.moveTo(x, 4);
    ctx.lineTo(x, 4 + h);
    ctx.stroke();
  }
  for (let db = dbMin + 20; db < dbMax; db += 20) {
    const y = Math.round(yOf(db)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + w, y);
    ctx.stroke();
  }

  ctx.strokeStyle = COLORS.trace;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  let started = false;
  for (let k = 0; k < mags.length; k++) {
    const x = xOf(k);
    const y = yOf(mags[k]);
    if (!started) {
      ctx.moveTo(x, y);
      started = true;
    } else {
      ctx.lineTo(x, y);
    }
  }
  ctx.stroke();

  // Axis labels.
  ctx.fillStyle = COLORS.label;
  ctx.font = '10px ui-monospace, Menlo, Consolas, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const nTicks = 5;
  for (let i = 0; i <= nTicks; i++) {
    const f = (i / nTicks) * nyq;
    ctx.fillText(fmtHz(f), padL + (i / nTicks) * w, 4 + h + 4);
  }
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let db = dbMin; db <= dbMax; db += 20) {
    ctx.fillText(`${db}`, padL - 4, yOf(db));
  }
}
