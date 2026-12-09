import { describe, it, expect } from 'vitest';
import {
  hello,
  rate,
  len,
  trigMode,
  trigEdge,
  trigLevel,
  trigPos,
  run,
  stop,
  single,
  genWave,
  genFreq,
  genAmp,
  genOffset,
  genDuty,
  genOn,
  genOff,
  genFast,
  calGain,
  calOffset,
  calSave,
  calGet,
  calReset,
  parseReply,
} from './commands';

describe('command builders (protocol §1.1)', () => {
  it('builds every command line exactly', () => {
    expect(hello()).toBe('hello');
    expect(rate(1000)).toBe('rate 1000');
    expect(rate(500000)).toBe('rate 500000');
    expect(len(4096)).toBe('len 4096');
    expect(trigMode('auto')).toBe('trig mode auto');
    expect(trigMode('normal')).toBe('trig mode normal');
    expect(trigMode('single')).toBe('trig mode single');
    expect(trigMode('off')).toBe('trig mode off');
    expect(trigEdge('rise')).toBe('trig edge rise');
    expect(trigEdge('fall')).toBe('trig edge fall');
    expect(trigLevel(0)).toBe('trig level 0');
    expect(trigLevel(2048)).toBe('trig level 2048');
    expect(trigLevel(4095)).toBe('trig level 4095');
    expect(trigPos(0)).toBe('trig pos 0');
    expect(trigPos(50)).toBe('trig pos 50');
    expect(trigPos(90)).toBe('trig pos 90');
    expect(run()).toBe('run');
    expect(stop()).toBe('stop');
    expect(single()).toBe('single');
    expect(genWave('sine')).toBe('gen wave sine');
    expect(genWave('square')).toBe('gen wave square');
    expect(genWave('tri')).toBe('gen wave tri');
    expect(genWave('saw')).toBe('gen wave saw');
    expect(genWave('dc')).toBe('gen wave dc');
    expect(genOn()).toBe('gen on');
    expect(genOff()).toBe('gen off');
    expect(calSave()).toBe('cal save');
    expect(calGet()).toBe('cal get');
    expect(calReset()).toBe('cal reset');
  });

  it('formats fractional frequencies without float dust', () => {
    expect(genFreq(1000)).toBe('gen freq 1000');
    expect(genFreq(1000.5)).toBe('gen freq 1000.5');
    expect(genFreq(0.001)).toBe('gen freq 0.001');
  });

  it('formats booleans and floats', () => {
    expect(genFast(true)).toBe('gen fast on');
    expect(genFast(false)).toBe('gen fast off');
    expect(calGain(1.000123)).toBe('cal gain 1.000123');
    expect(calOffset(-2.5)).toBe('cal offset -2.5');
    expect(genOffset(-1650)).toBe('gen offset -1650');
    expect(genDuty(30)).toBe('gen duty 30');
    expect(genAmp(3300)).toBe('gen amp 3300');
  });
});

describe('reply parser (protocol §1.3)', () => {
  it('parses bare OK', () => {
    const r = parseReply('OK');
    expect(r).toEqual({ ok: true, values: {} });
  });

  it('parses OK with key=value pairs', () => {
    const r = parseReply('OK rate=250000');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.values).toEqual({ rate: '250000' });
  });

  it('parses the hello reply', () => {
    const r = parseReply('OK name=the-rumbling fw=1.0.0 protocol=1');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.values.name).toBe('the-rumbling');
      expect(r.values.fw).toBe('1.0.0');
      expect(r.values.protocol).toBe('1');
    }
  });

  it('parses the cal get reply', () => {
    const r = parseReply('OK gain=1.000123 offset=-2.5');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.values.gain).toBe('1.000123');
      expect(r.values.offset).toBe('-2.5');
    }
  });

  it('parses ERR lines with reasons', () => {
    expect(parseReply('ERR bad_command')).toEqual({ ok: false, reason: 'bad_command', detail: undefined });
    const r = parseReply('ERR bad_value level');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).toBe('bad_value');
      expect(r.detail).toBe('level');
    }
    expect(parseReply('ERR not_armed')).toEqual({ ok: false, reason: 'not_armed', detail: undefined });
    expect(parseReply('ERR busy')).toEqual({ ok: false, reason: 'busy', detail: undefined });
  });

  it('flags non-reply text as bad_reply', () => {
    const r = parseReply('hello?');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('bad_reply');
  });
});
