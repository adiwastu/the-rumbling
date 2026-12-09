import { describe, it, expect } from 'vitest';
import { pickCapture, CANONICAL_RATES } from './timebase';

/** Exactly the UI's time/div list. */
const UI_TIME_PER_DIV = [2e-5, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3, 1e-2, 2e-2, 5e-2, 1e-1, 2e-1, 5e-1, 1, 2];

const canonical = new Set<number>(CANONICAL_RATES);

describe('pickCapture: every UI time/div yields a valid plan', () => {
  for (const t of UI_TIME_PER_DIV) {
    it(`${(t * 1e6).toFixed(0)} µs/div -> valid rate/len/mode`, () => {
      const plan = pickCapture(t);
      expect(canonical.has(plan.rate)).toBe(true);
      expect(plan.len).toBeGreaterThanOrEqual(128);
      expect(plan.len).toBeLessThanOrEqual(4096);
      expect(Math.log2(plan.len)).toBeCloseTo(Math.round(Math.log2(plan.len)), 10); // power of two
      expect(plan.mode).toBe(t * 10 >= 0.5 ? 'roll' : 'trig');
      expect(plan.window).toBeCloseTo(t * 10, 12);
    });
  }
});

describe('pickCapture: specific plans', () => {
  it('20 µs/div: fastest rate, minimum length (window < 256 µs)', () => {
    const p = pickCapture(2e-5);
    expect(p).toMatchObject({ rate: 500000, len: 128, mode: 'trig' });
  });

  it('100 µs/div: 500 kS/s, full 4096 frame', () => {
    const p = pickCapture(1e-4);
    expect(p).toMatchObject({ rate: 500000, len: 4096, mode: 'trig' });
  });

  it('1 ms/div: 250 kS/s (500 kS/s would span 5000 > 4096 samples)', () => {
    const p = pickCapture(1e-3);
    expect(p).toMatchObject({ rate: 250000, len: 4096, mode: 'trig' });
  });

  it('20 ms/div: 20 kS/s', () => {
    const p = pickCapture(2e-2);
    expect(p).toMatchObject({ rate: 20000, len: 4096, mode: 'trig' });
  });

  it('50 ms/div: roll mode, 2 kS/s, 256-sample frames (~8 frames/s)', () => {
    const p = pickCapture(5e-2);
    expect(p).toMatchObject({ rate: 2000, len: 256, mode: 'roll' });
  });

  it('all roll timebases keep rate within [1000, 20000]', () => {
    for (const t of [5e-2, 1e-1, 2e-1, 5e-1, 1, 2]) {
      const p = pickCapture(t);
      expect(p.mode).toBe('roll');
      expect(p.len).toBe(256);
      expect(p.rate).toBeGreaterThanOrEqual(1000);
      expect(p.rate).toBeLessThanOrEqual(20000);
    }
  });

  it('frame duration always covers the screen window (triggered mode)', () => {
    for (const t of [2e-5, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3, 1e-2, 2e-2]) {
      const p = pickCapture(t);
      expect(p.mode).toBe('trig');
      expect(p.len / p.rate).toBeGreaterThanOrEqual(t * 10 - 1e-12);
    }
  });
});
