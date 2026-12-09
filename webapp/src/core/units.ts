/**
 * Unit conversions between raw ADC counts, pin volts and real (front-end
 * mapped) volts, plus display formatting helpers.
 *
 * Front-end mapping (protocol §1.2, docs/calibration.md, hardware docs):
 * - direct: signal wired to the pin (mock world) -> real = pin
 * - v1: 0-6.6 V resistive divider  -> real = pin * 2
 * - v2: +/-5 V op-amp front end    -> real = (pin - 1.6493) / 0.3197
 *   (nominal E24 values: 470k/1M weighted divider off a buffered 2.4245 V
 *   bias — hardware/front-end-v2.md §4; the exact slope is 0.31973 and the
 *   offset 1.64931 V, both removed by device calibration anyway)
 */

import type { FrontendId } from './state';

export const ADC_COUNTS_MAX = 4095;
export const DEFAULT_VREF_MV = 3300;

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** counts -> volts at the ADC pin (before front-end mapping). */
export function countsToPinVolts(counts: number, vrefmV: number = DEFAULT_VREF_MV): number {
  return (counts / ADC_COUNTS_MAX) * (vrefmV / 1000);
}

/** volts at the ADC pin -> counts. */
export function pinVoltsToCounts(pinV: number, vrefmV: number = DEFAULT_VREF_MV): number {
  return Math.round(clamp((pinV / (vrefmV / 1000)) * ADC_COUNTS_MAX, 0, ADC_COUNTS_MAX));
}

/** Pin volts -> real volts at the scope input. */
export function pinToRealVolts(pinV: number, frontend: FrontendId): number {
  if (frontend === 'direct') return pinV;
  return frontend === 'v1' ? pinV * 2 : (pinV - 1.6493) / 0.3197;
}

/** Real volts at the scope input -> pin volts. */
export function realToPinVolts(v: number, frontend: FrontendId): number {
  if (frontend === 'direct') return v;
  return frontend === 'v1' ? v / 2 : v * 0.3197 + 1.6493;
}

/** counts -> real volts at the scope input. */
export function countsToVolts(counts: number, frontend: FrontendId, vrefmV: number = DEFAULT_VREF_MV): number {
  return pinToRealVolts(countsToPinVolts(counts, vrefmV), frontend);
}

/** Real volts at the scope input -> ADC counts. */
export function voltsToCounts(v: number, frontend: FrontendId, vrefmV: number = DEFAULT_VREF_MV): number {
  return pinVoltsToCounts(realToPinVolts(v, frontend), vrefmV);
}

// ------------------------------------------------------------------ formatting

export function fmtVolts(v: number): string {
  if (!Number.isFinite(v)) return '---';
  const a = Math.abs(v);
  if (a < 0.001) return `${(v * 1e6).toFixed(0)} µV`;
  if (a < 1) return `${(v * 1e3).toFixed(1)} mV`;
  return `${v.toFixed(3)} V`;
}

export function fmtSeconds(s: number): string {
  if (!Number.isFinite(s)) return '---';
  const a = Math.abs(s);
  if (a >= 1) return `${s.toFixed(a >= 10 ? 1 : 3)} s`;
  if (a >= 1e-3) return `${(s * 1e3).toFixed(a >= 0.1 ? 1 : 2)} ms`;
  if (a >= 1e-6) return `${(s * 1e6).toFixed(1)} µs`;
  return `${(s * 1e9).toFixed(0)} ns`;
}

export function fmtHz(hz: number): string {
  if (!Number.isFinite(hz) || hz <= 0) return '---';
  if (hz >= 1e6) return `${(hz / 1e6).toFixed(3)} MHz`;
  if (hz >= 1000) return `${(hz / 1000).toFixed(2)} kHz`;
  return `${hz.toFixed(1)} Hz`;
}

/** Signed seconds for cursor/time/div labels. */
export function fmtSignedSeconds(s: number): string {
  return (s >= 0 ? '+' : '') + fmtSeconds(s);
}
