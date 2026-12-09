/**
 * Timebase policy: turn a "time per division" setting into a concrete capture
 * plan (sample rate, frame length, trigger vs roll mode).
 *
 * Rules:
 * - The screen window is 10 * timePerDiv seconds wide.
 * - window >= 0.5 s  ->  ROLL mode (protocol: trig mode off + roll flag):
 *   frames of 256 samples; the rate is the canonical rate closest to
 *   (4 frames * 256 samples) / window - i.e. four 256-sample frames cover one
 *   window - clamped to [1000, 20000] S/s, which lands the frame arrival in
 *   the ~8..10 per second range for the fastest roll timebase and keeps
 *   scrolling smooth.
 * - window < 256 us  ->  even the fastest rate (500 kS/s) yields fewer than
 *   128 samples across the window: use 500 kS/s with the largest power-of-two
 *   length (clamped to >= 128) that fits; the renderer stretches/clips.
 * - otherwise        ->  TRIGGERED mode: len = 4096, and the largest canonical
 *   rate whose window spans between 128 and 4096 samples
 *   (128 <= window*rate <= 4096).
 */

export const CANONICAL_RATES = [1000, 2000, 5000, 10000, 20000, 50000, 100000, 250000, 500000] as const;

export const LEN_MIN = 128;
export const LEN_MAX = 4096;
export const ROLL_LEN = 256;
export const ROLL_WINDOW_MIN_S = 0.5;
export const MIN_WINDOW_SAMPLES = 128;
export const MAX_WINDOW_SAMPLES = LEN_MAX;

export interface CapturePlan {
  rate: number;
  len: number;
  mode: 'trig' | 'roll';
  /** Screen window in seconds (10 * timePerDiv). */
  window: number;
}

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

function closestCanonical(target: number): number {
  let best = CANONICAL_RATES[0] as number;
  let bestDist = Infinity;
  for (const r of CANONICAL_RATES) {
    const d = Math.abs(r - target);
    if (d < bestDist) {
      bestDist = d;
      best = r as number;
    }
  }
  return best;
}

/** Pick the capture plan for one of the UI's time/div settings. */
export function pickCapture(timePerDivSec: number): CapturePlan {
  const window = timePerDivSec * 10;

  if (window >= ROLL_WINDOW_MIN_S) {
    // 4 frames x 256 samples per window, clamped to a sane roll rate range.
    const target = clamp((4 * ROLL_LEN) / window, 1000, 20000);
    return { rate: closestCanonical(target), len: ROLL_LEN, mode: 'roll', window };
  }

  const maxRate = CANONICAL_RATES[CANONICAL_RATES.length - 1] as number;
  let rate = -1;
  for (const r of CANONICAL_RATES) {
    const samples = window * r;
    if (samples <= MAX_WINDOW_SAMPLES && samples >= MIN_WINDOW_SAMPLES) rate = r as number;
  }

  if (rate < 0) {
    // Not even 128 samples fit at the fastest rate (window < 256 us):
    // run at 500 kS/s with the biggest power-of-two length that fits.
    const len = clamp(largestPow2LE(window * maxRate), LEN_MIN, LEN_MAX);
    return { rate: maxRate, len, mode: 'trig', window };
  }

  return { rate, len: LEN_MAX, mode: 'trig', window };
}

function largestPow2LE(n: number): number {
  let p = 1;
  while (p * 2 <= n) p *= 2;
  return p;
}
