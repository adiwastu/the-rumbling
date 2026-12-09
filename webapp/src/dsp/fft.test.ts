import { describe, it, expect } from 'vitest';
import { fftInPlace, computeSpectrum } from './fft';

describe('fftInPlace', () => {
  it('transforms an impulse into a flat spectrum', () => {
    const n = 64;
    const re = new Float64Array(n);
    re[0] = 1;
    const im = new Float64Array(n);
    fftInPlace(re, im);
    for (let k = 0; k < n; k++) {
      expect(re[k]).toBeCloseTo(1, 9);
      expect(im[k]).toBeCloseTo(0, 9);
    }
  });

  it('inverts itself (round trip)', () => {
    const n = 128;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      re[i] = Math.sin((2 * Math.PI * 5 * i) / n) + 0.3 * Math.cos((2 * Math.PI * 17 * i) / n);
    }
    const re0 = Float64Array.from(re);
    fftInPlace(re, im);
    // inverse via the conjugate trick: ifft(X) = conj(fft(conj(X))) / N
    for (let i = 0; i < n; i++) im[i] = -im[i];
    fftInPlace(re, im);
    for (let i = 0; i < n; i++) im[i] = -im[i];
    for (let i = 0; i < n; i++) {
      expect(re[i] / n).toBeCloseTo(re0[i], 6);
      expect(im[i] / n).toBeCloseTo(0, 6);
    }
  });

  it('rejects non-power-of-two sizes', () => {
    const re = new Float64Array(100);
    const im = new Float64Array(100);
    expect(() => fftInPlace(re, im)).toThrow();
  });
});

describe('computeSpectrum', () => {
  it('peaks in the correct bin for a windowed sine', () => {
    // rate 1024 S/s, size 1024 -> binHz = 1 Hz; tone at 32 Hz.
    const n = 1024;
    const rate = 1024;
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = Math.sin((2 * Math.PI * 32 * i) / rate);
    const spec = computeSpectrum(x, rate, { window: 'hann', dB: true });
    expect(spec.binHz).toBe(1);
    expect(spec.size).toBe(n);
    let peak = 0;
    for (let k = 1; k < spec.mags.length; k++) {
      if (spec.mags[k] > spec.mags[peak]) peak = k;
    }
    expect(peak).toBe(32);
    // Hann coherent gain halves the amplitude -> ~ -6 dB peak.
    expect(spec.mags[32]).toBeGreaterThan(-7.5);
    expect(spec.mags[32]).toBeLessThan(-5);
    // Leakage bins are far below the peak.
    expect(spec.mags[32]).toBeGreaterThan(spec.mags[16] + 20);
    expect(spec.mags[32]).toBeGreaterThan(spec.mags[48] + 20);
  });

  it('supports linear magnitudes', () => {
    const n = 256;
    const x = new Float64Array(n).fill(1); // DC
    const spec = computeSpectrum(x, 1000, { window: 'none', dB: false });
    expect(spec.mags[0]).toBeCloseTo(1, 6);
  });

  it('uses the largest power of two <= input length by default', () => {
    const x = new Float64Array(3000);
    const spec = computeSpectrum(x, 1000, { window: 'none' });
    expect(spec.size).toBe(2048);
  });
});
