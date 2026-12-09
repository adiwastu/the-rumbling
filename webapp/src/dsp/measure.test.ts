import { describe, it, expect } from 'vitest';
import { computeMeasurements } from './measure';

const RATE = 100000; // S/s
const N = 10000; // 100 ms = exactly 100 periods of 1 kHz

function sine1kHz(amplitude = 1): Float64Array {
  const x = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    x[i] = amplitude * Math.sin((2 * Math.PI * 1000 * i) / RATE);
  }
  return x;
}

function square1kHz(duty = 0.5, amplitude = 1): Float64Array {
  const x = new Float64Array(N);
  const high = Math.round(duty * 100); // exact integer split: 100 samples per period
  for (let i = 0; i < N; i++) {
    x[i] = i % 100 < high ? amplitude : -amplitude;
  }
  return x;
}

describe('computeMeasurements: 1 kHz sine @ 100 kS/s', () => {
  const m = computeMeasurements(sine1kHz(1), RATE);

  it('vmax within 1% of the amplitude', () => {
    expect(m.vmax).toBeGreaterThan(0.99);
    expect(m.vmax).toBeLessThanOrEqual(1);
  });

  it('vmin within 1% of the amplitude', () => {
    expect(m.vmin).toBeLessThan(-0.99);
    expect(m.vmin).toBeGreaterThanOrEqual(-1);
  });

  it('vpp within 1%', () => {
    expect(m.vpp).toBeGreaterThan(1.98);
    expect(m.vpp).toBeLessThan(2.02);
  });

  it('mean ~0 (exact periodic window)', () => {
    expect(Math.abs(m.mean)).toBeLessThan(1e-6);
  });

  it('vrms = amplitude/sqrt(2) within 1% (AC-coupled RMS)', () => {
    expect(Math.abs(m.vrms - Math.SQRT1_2)).toBeLessThan(0.01);
  });

  it('frequency 1 kHz within 0.1%', () => {
    expect(Math.abs(m.freq - 1000)).toBeLessThan(1);
  });

  it('period 1 ms within 0.1%', () => {
    expect(Math.abs(m.period - 1e-3)).toBeLessThan(1e-6);
  });

  it('duty ~0.5 for a sine (symmetric around mid)', () => {
    expect(Math.abs(m.duty - 0.5)).toBeLessThan(0.02);
  });
});

describe('computeMeasurements: square with 30% duty', () => {
  const m = computeMeasurements(square1kHz(0.3, 1), RATE);

  it('duty 0.30 (exact on this sampling grid)', () => {
    expect(Math.abs(m.duty - 0.3)).toBeLessThan(0.01);
  });

  it('frequency 1 kHz within 0.1%', () => {
    expect(Math.abs(m.freq - 1000)).toBeLessThan(1);
  });

  it('mean = (2*duty-1)*amplitude = -0.4', () => {
    expect(Math.abs(m.mean + 0.4)).toBeLessThan(1e-9);
  });

  it('vrms = sqrt(0.84) for ±1 V with 30/70 split and -0.4 mean (AC-coupled)', () => {
    // mean((x-mean)^2) = 0.3*(1.4)^2 + 0.7*(0.6)^2 = 0.588 + 0.252 = 0.84
    expect(Math.abs(m.vrms - Math.sqrt(0.84))).toBeLessThan(0.01);
  });

  it('vpp = 2', () => {
    expect(m.vpp).toBeCloseTo(2, 9);
  });
});

describe('computeMeasurements: DC input', () => {
  const m = computeMeasurements(new Float64Array(1000).fill(0.5), RATE);

  it('mean, vmin, vmax, vpp are exact', () => {
    expect(m.mean).toBe(0.5);
    expect(m.vmin).toBe(0.5);
    expect(m.vmax).toBe(0.5);
    expect(m.vpp).toBe(0);
  });

  it('vrms = 0', () => {
    expect(m.vrms).toBe(0);
  });

  it('freq/period/duty are NaN (no crossings)', () => {
    expect(Number.isNaN(m.freq)).toBe(true);
    expect(Number.isNaN(m.period)).toBe(true);
    expect(Number.isNaN(m.duty)).toBe(true);
  });
});

describe('computeMeasurements: fewer than 2 crossings', () => {
  // A single ramp that crosses mid exactly once -> freq/duty NaN.
  const x = new Float64Array(1000);
  for (let i = 0; i < 1000; i++) x[i] = i / 999;
  const m = computeMeasurements(x, RATE);
  it('returns NaN frequency', () => {
    expect(Number.isNaN(m.freq)).toBe(true);
    expect(Number.isNaN(m.duty)).toBe(true);
  });
});
