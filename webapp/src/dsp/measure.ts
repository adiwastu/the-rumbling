/**
 * Waveform measurements, computed on a frame of samples in VOLTS at the scope
 * input (already mapped through the hardware front-end).
 *
 * Math:
 * - vmin / vmax: plain min/max.
 * - vpp = vmax - vmin.
 * - mean: arithmetic mean.
 * - vrms: sqrt(mean((x - mean)^2)) - AC-coupled RMS (standard deviation), the
 *   choice real DMMs make in AC mode. For DC content use `mean` separately.
 * - frequency: mid-level (vmin+vmax)/2 RISING-edge crossings with linear
 *   interpolation between the two neighboring samples; freq = (n-1) / (t_last - t_first),
 *   i.e. period spacing averaged over n-1 cycles.
 * - period = 1 / freq.
 * - duty: fraction of time the (linearly interpolated) signal is above mid
 *   between the first and last rising crossing. This is exact for square
 *   waves. NaN when there are fewer than 2 crossings or the span is shorter
 *   than one period.
 * - DC input (no crossings): freq / period / duty are NaN; no exceptions.
 */

export interface Measurements {
  vpp: number;
  vmin: number;
  vmax: number;
  mean: number;
  vrms: number;
  freq: number;
  period: number;
  duty: number;
}

export interface MeasureOpts {
  /** Override the mid level used for crossing detection (default (vmin+vmax)/2). */
  mid?: number;
}

export function computeMeasurements(samples: ArrayLike<number>, rate: number, opts: MeasureOpts = {}): Measurements {
  const n = samples.length;
  let vmin = Infinity;
  let vmax = -Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = samples[i];
    if (x < vmin) vmin = x;
    if (x > vmax) vmax = x;
    sum += x;
  }
  const mean = n > 0 ? sum / n : NaN;
  const vpp = vmax - vmin;
  const mid = opts.mid ?? (vmin + vmax) / 2;

  // AC-coupled RMS: sqrt(mean((x - mean)^2)).
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = samples[i] - mean;
    sq += d * d;
  }
  const vrms = n > 0 ? Math.sqrt(sq / n) : NaN;

  // Rising crossings of `mid`, linearly interpolated, in seconds.
  const crossings: number[] = [];
  for (let i = 1; i < n; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (a < mid && b >= mid) {
      const frac = (mid - a) / (b - a);
      crossings.push((i - 1 + frac) / rate);
    }
  }

  let freq = NaN;
  let period = NaN;
  let duty = NaN;
  if (crossings.length >= 2) {
    const tFirst = crossings[0];
    const tLast = crossings[crossings.length - 1];
    const span = tLast - tFirst;
    if (span > 0) {
      freq = (crossings.length - 1) / span;
      period = 1 / freq;
      // Duty is only meaningful across at least one full period.
      if (span >= period) {
        duty = fractionAbove(samples, rate, mid, tFirst, tLast);
      }
    }
  }

  return { vpp, vmin, vmax, mean, vrms, freq, period, duty };
}

/**
 * Fraction of [tStart, tEnd] during which the piecewise-linear reconstruction
 * of `samples` is >= mid.
 */
function fractionAbove(samples: ArrayLike<number>, rate: number, mid: number, tStart: number, tEnd: number): number {
  const n = samples.length;
  const total = tEnd - tStart;
  if (!(total > 0)) return NaN;
  const i0 = Math.max(1, Math.ceil(tStart * rate));
  const i1 = Math.min(n - 1, Math.floor(tEnd * rate) + 1);
  let above = 0;
  for (let i = i0; i <= i1; i++) {
    const ta = (i - 1) / rate;
    const tb = i / rate;
    const lo = Math.max(ta, tStart);
    const hi = Math.min(tb, tEnd);
    if (hi <= lo) continue;
    const ya = samples[i - 1];
    const yb = samples[i];
    const span = tb - ta;
    const fLo = (lo - ta) / span;
    const fHi = (hi - ta) / span;
    const yLo = ya + (yb - ya) * fLo;
    const yHi = ya + (yb - ya) * fHi;
    above += (hi - lo) * aboveFrac(yLo, yHi, mid);
  }
  return above / total;
}

/** Fraction of [0,1] where the linear ramp ya..yb stays >= mid. */
function aboveFrac(ya: number, yb: number, mid: number): number {
  if (ya >= mid && yb >= mid) return 1;
  if (ya < mid && yb < mid) return 0;
  const t = (mid - ya) / (yb - ya);
  return ya >= mid ? t : 1 - t;
}
