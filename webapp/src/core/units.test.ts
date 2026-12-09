import { describe, it, expect } from 'vitest';
import { pinToRealVolts, realToPinVolts, pinVoltsToCounts, countsToVolts } from './units';

describe('front-end mappings', () => {
  it('direct: identity in both directions', () => {
    expect(pinToRealVolts(0.5, 'direct')).toBeCloseTo(0.5);
    expect(realToPinVolts(0.5, 'direct')).toBeCloseTo(0.5);
    expect(pinToRealVolts(realToPinVolts(-2, 'direct'), 'direct')).toBeCloseTo(-2);
  });

  it('v1 divider: pin = in/2, restores ×2', () => {
    expect(realToPinVolts(5, 'v1')).toBeCloseTo(2.5);
    expect(pinToRealVolts(2.5, 'v1')).toBeCloseTo(5);
    expect(realToPinVolts(6.6, 'v1')).toBeCloseTo(3.3); // full scale at the pin
  });

  it('v2 op-amp: pin = 0.32·in + 1.649, both directions', () => {
    expect(realToPinVolts(-5, 'v2')).toBeCloseTo(0.049, 2); // ~0.05 V floor
    expect(realToPinVolts(5, 'v2')).toBeCloseTo(3.249, 2); // ~3.25 V ceiling
    expect(pinToRealVolts(realToPinVolts(2.5, 'v2'), 'v2')).toBeCloseTo(2.5);
  });

  it('guided calibration expected counts: v1 0.5 V gen -> 0.25 V pin -> 310.2 counts', () => {
    // docs/calibration.md §3 worked example: exp = pinV/3.3·4095 (3300 mV rail)
    const pin = realToPinVolts(0.5, 'v1');
    expect(pinVoltsToCounts(pin)).toBeCloseTo(310, 0);
    // 2.5 V gen -> 1.25 V pin -> 1551.1
    expect(pinVoltsToCounts(realToPinVolts(2.5, 'v1'))).toBeCloseTo(1551, 0);
  });

  it('rail override scales counts -> pin volts', () => {
    // 4095 counts at 3360 mV measured rail = 3.360 V at the pin
    expect(countsToVolts(4095, 'direct', 3360)).toBeCloseTo(3.36, 3);
  });
});
