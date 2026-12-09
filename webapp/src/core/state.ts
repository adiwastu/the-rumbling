/**
 * Tiny observable store (~50 lines, no external state library) plus the
 * application state shape and localStorage preference persistence.
 */

import type { TrigEdge, TrigMode, GenWave } from '../protocol/commands';

export type Listener = () => void;

export class Store<T extends object> {
  private st: T;
  private subs = new Set<Listener>();

  constructor(initial: T) {
    this.st = initial;
  }

  get(): T {
    return this.st;
  }

  /** Shallow-merge a patch and notify subscribers. */
  set(patch: Partial<T>): T {
    this.st = { ...this.st, ...patch };
    for (const fn of [...this.subs]) fn();
    return this.st;
  }

  update(fn: (state: T) => Partial<T>): void {
    this.set(fn(this.st));
  }

  subscribe(fn: Listener): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
}

export type FrontendId = 'v1' | 'v2';
export type CursorMode = 'off' | 'time' | 'volt' | 'both';
export type TransportKind = 'none' | 'serial' | 'mock';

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

export const EMPTY_MEASUREMENTS: Measurements = {
  vpp: NaN,
  vmin: NaN,
  vmax: NaN,
  mean: NaN,
  vrms: NaN,
  freq: NaN,
  period: NaN,
  duty: NaN,
};

export interface AppState {
  conn: { connected: boolean; kind: TransportKind; deviceName: string; note: string };
  stats: { crcErrors: number; droppedFrames: number; deviceDropped: number };
  running: boolean;
  armed: boolean;
  /** Seconds per horizontal division (screen window = 10 * this). */
  timePerDiv: number;
  /** Volts per vertical division. */
  voltsPerDiv: number;
  /** Vertical position in divisions (-4..4). */
  vposDivs: number;
  /** Hardware front-end version (volt mapping). */
  frontend: FrontendId;
  /** Actual values the device reported. */
  actualRate: number;
  actualLen: number;
  trig: { mode: TrigMode; edge: TrigEdge; levelCounts: number; pos: number };
  gen: { wave: GenWave; freq: number; amp: number; offset: number; duty: number; on: boolean; fast: boolean };
  cal: { gain: number; offset: number };
  /** Cursors: t in seconds relative to screen center, v in volts relative to center. */
  cursors: { mode: CursorMode; t1: number; t2: number; v1: number; v2: number };
  persistence: boolean;
  fft: boolean;
  measurements: Measurements;
  notice: string;
}

export const TIME_PER_DIV_OPTIONS = [2e-5, 5e-5, 1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3, 1e-2, 2e-2, 5e-2, 1e-1, 2e-1, 5e-1, 1, 2];

export const VOLTS_PER_DIV_OPTIONS = [0.05, 0.1, 0.2, 0.5, 1, 2];

export function createInitialStore(): Store<AppState> {
  return new Store<AppState>({
    conn: { connected: false, kind: 'none', deviceName: '', note: '' },
    stats: { crcErrors: 0, droppedFrames: 0, deviceDropped: 0 },
    running: false,
    armed: false,
    timePerDiv: 1e-3,
    voltsPerDiv: 0.5,
    vposDivs: 0,
    frontend: 'v1',
    actualRate: 0,
    actualLen: 0,
    trig: { mode: 'auto', edge: 'rise', levelCounts: 2048, pos: 50 },
    gen: { wave: 'sine', freq: 1000, amp: 1500, offset: 0, duty: 50, on: false, fast: false },
    cal: { gain: 1, offset: 0 },
    cursors: { mode: 'off', t1: -0.00025, t2: 0.00025, v1: -0.5, v2: 0.5 },
    persistence: false,
    fft: false,
    measurements: { ...EMPTY_MEASUREMENTS },
    notice: '',
  });
}

// ------------------------------------------------------------------ prefs

const PREFS_KEY = 'the-rumbling.prefs';

interface Prefs {
  timePerDiv?: number;
  voltsPerDiv?: number;
  vposDivs?: number;
  frontend?: FrontendId;
  gen?: AppState['gen'];
  cursorsMode?: CursorMode;
  persistence?: boolean;
  fft?: boolean;
}

export function savePrefs(s: AppState): void {
  try {
    const prefs: Prefs = {
      timePerDiv: s.timePerDiv,
      voltsPerDiv: s.voltsPerDiv,
      vposDivs: s.vposDivs,
      frontend: s.frontend,
      gen: s.gen,
      cursorsMode: s.cursors.mode,
      persistence: s.persistence,
      fft: s.fft,
    };
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* private mode / quota: prefs are best-effort */
  }
}

export function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    const p = JSON.parse(raw) as Prefs;
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}
