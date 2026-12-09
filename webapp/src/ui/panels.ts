/**
 * Control panel DOM builders: header (connect/status/export), capture,
 * trigger, generator, calibration (guided + manual), measurements, view and
 * about panels. All wiring goes through the AppActions interface implemented
 * by ui/app.ts; each builder registers a cheap sync() closure on the store so
 * controls follow external changes (e.g. dragging the trigger marker).
 */

import type { AppState, Store, FrontendId, CursorMode } from '../core/state';
import { TIME_PER_DIV_OPTIONS, VOLTS_PER_DIV_OPTIONS } from '../core/state';
import type { TrigMode, TrigEdge, GenWave } from '../protocol/commands';
import { countsToVolts, fmtVolts, fmtHz, fmtSeconds } from '../core/units';

export interface AppActions {
  connect(): void;
  disconnect(): void;
  setMock(on: boolean): void;
  run(): void;
  stop(): void;
  single(): void;
  setTimeDiv(v: number): void;
  setVoltsDiv(v: number): void;
  setVpos(divs: number): void;
  setFrontend(f: FrontendId): void;
  setRailMv(mv: number): void;
  setTrigMode(m: TrigMode): void;
  setTrigEdge(e: TrigEdge): void;
  setTrigLevelCounts(c: number): void;
  setTrigPos(p: number): void;
  setGenWave(w: GenWave): void;
  setGenFreq(f: number): void;
  setGenAmp(mv: number): void;
  setGenOffset(mv: number): void;
  setGenDuty(p: number): void;
  setGenOn(on: boolean): void;
  setGenFast(on: boolean): void;
  calMeasureLow(): void;
  calMeasureHigh(): void;
  calApplyFit(): void;
  calApplyGain(g: number): void;
  calApplyOffset(o: number): void;
  calSave(): void;
  calGet(): void;
  calReset(): void;
  setCursorMode(m: CursorMode): void;
  togglePersistence(on: boolean): void;
  toggleFFT(on: boolean): void;
  exportPNG(): void;
  exportCSV(): void;
}

type Attrs = Record<string, string | number | boolean | ((e: Event) => void)>;

const PROP_KEYS = new Set(['value', 'checked', 'disabled', 'selected', 'min', 'max', 'step', 'type', 'id', 'name', 'title', 'className']);

/** Tiny DOM builder. `onclick`-style attrs become event listeners. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') {
      node.addEventListener(k.startsWith('on') ? k.slice(2).toLowerCase() : k, v as EventListener);
      continue;
    }
    if (k === 'text') {
      node.textContent = String(v);
    } else if (PROP_KEYS.has(k)) {
      (node as unknown as Record<string, unknown>)[k] = v;
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const c of children) {
    if (c !== null && c !== undefined) node.append(c);
  }
  return node;
}

function panel(title: string, ...children: Array<Node | string>): HTMLElement {
  return el('section', { class: 'panel' }, el('h2', { class: 'panel-title', text: title }), ...children);
}

function row(label: string, ...controls: Array<Node | string>): HTMLElement {
  return el('label', { class: 'row' }, el('span', { class: 'row-label', text: label }), ...controls);
}

function button(label: string, onclick: () => void, cls = 'btn'): HTMLButtonElement {
  return el('button', { class: cls, type: 'button', onclick, text: label });
}

function select(options: Array<{ value: string; label: string }>, current: string, oninput: (v: string) => void): HTMLSelectElement {
  const sel = el('select', { class: 'ctl' }, ...options.map((o) => el('option', { value: o.value, text: o.label })));
  sel.value = current;
  sel.addEventListener('change', () => oninput(sel.value));
  return sel;
}

function selectFromIndex(options: readonly number[], currentIndex: number, oninput: (v: number) => void, format: (v: number) => string): HTMLSelectElement {
  return select(
    options.map((v, i) => ({ value: String(i), label: format(v) })),
    String(currentIndex),
    (s) => oninput(options[Number(s)]),
  );
}

function fmtTimeDiv(v: number): string {
  if (v >= 1) return `${v} s`;
  if (v >= 1e-3) return `${v * 1e3} ms`;
  return `${v * 1e6} µs`;
}

function fmtVoltsDiv(v: number): string {
  return v >= 1 ? `${v} V` : `${Math.round(v * 1e3)} mV`;
}

// ------------------------------------------------------------------ header

export function buildHeader(store: Store<AppState>, actions: AppActions): { root: HTMLElement; sync: () => void } {
  const connBtn = button('Connect', () => actions.connect(), 'btn btn-primary');
  const discBtn = button('Disconnect', () => actions.disconnect(), 'btn');
  const mockCheck = el('input', { type: 'checkbox', id: 'mock-toggle' });
  mockCheck.addEventListener('change', () => actions.setMock(mockCheck.checked));
  const statusText = el('span', { class: 'status-text', text: 'not connected' });
  const noticeText = el('span', { class: 'notice', text: '' });

  const root = el(
    'header',
    { class: 'app-header' },
    el(
      'div',
      { class: 'brand' },
      el('h1', { text: 'The Rumbling' }),
      el('span', { class: 'tagline', text: 'The ground shakes. Your signal shows up on screen.' }),
    ),
    el(
      'div',
      { class: 'toolbar' },
      connBtn,
      discBtn,
      el('label', { class: 'mock-toggle', for: 'mock-toggle' }, mockCheck, el('span', { text: 'Use mock device' })),
      el('span', { class: 'dot', id: 'conn-dot' }),
      statusText,
      button('PNG', () => actions.exportPNG(), 'btn btn-small'),
      button('CSV', () => actions.exportCSV(), 'btn btn-small'),
    ),
  );
  const statusLine = el('div', { class: 'status-line' }, statusText, noticeText);
  const wrapper = el('div', { class: 'header-wrap' }, root, statusLine);

  const sync = (): void => {
    const s = store.get();
    connBtn.disabled = s.conn.connected;
    discBtn.disabled = !s.conn.connected;
    mockCheck.checked = s.conn.kind === 'mock';
    const dot = document.getElementById('conn-dot');
    if (dot) dot.className = s.conn.connected ? 'dot on' : 'dot';
    const bits: string[] = [];
    if (s.conn.connected) {
      bits.push(`connected: ${s.conn.deviceName || s.conn.kind}`);
    } else {
      bits.push(s.conn.kind === 'mock' ? 'mock device selected' : 'not connected');
    }
    bits.push(`CRC errors: ${s.stats.crcErrors}`);
    bits.push(`dropped frames: ${s.stats.droppedFrames + s.stats.deviceDropped}`);
    if (s.actualRate > 0) bits.push(`${(s.actualRate / 1000).toFixed(s.actualRate >= 100000 ? 0 : 1)} kS/s`);
    statusText.textContent = bits.join(' · ');
    noticeText.textContent = s.notice;
  };
  return { root: wrapper, sync };
}

/** Prominent banner when Web Serial is unavailable. */
export function buildUnsupportedBanner(actions: AppActions): HTMLElement {
  return el(
    'div',
    { class: 'banner' },
    el(
      'strong',
      { text: 'Web Serial is not available in this browser. ' },
    ),
    el(
      'span',
      {
        text: 'Web Serial requires Chrome/Edge (or another Chromium browser) over HTTPS or localhost. ',
      },
    ),
    button('Use mock device instead', () => {
      actions.setMock(true);
      actions.connect();
    }, 'btn btn-primary btn-small'),
  );
}

// ------------------------------------------------------------------ sidebar

export function buildSidebar(store: Store<AppState>, actions: AppActions): { root: HTMLElement; syncs: Array<() => void> } {
  const syncs: Array<() => void> = [];
  const root = el('aside', { class: 'sidebar' });

  // ---- Capture
  {
    const runBtn = button('Run', () => actions.run(), 'btn btn-run');
    const stopBtn = button('Stop', () => actions.stop(), 'btn btn-stop');
    const singleBtn = button('Single', () => actions.single(), 'btn');
    const timeSel = selectFromIndex(TIME_PER_DIV_OPTIONS, 5, (v) => actions.setTimeDiv(v), fmtTimeDiv);
    const voltSel = selectFromIndex(VOLTS_PER_DIV_OPTIONS, 3, (v) => actions.setVoltsDiv(v), fmtVoltsDiv);
    const vpos = el('input', { type: 'range', min: -4, max: 4, step: 0.1, value: 0, class: 'ctl' });
    vpos.addEventListener('input', () => actions.setVpos(Number(vpos.value)));
    const feSel = select(
      [
        { value: 'direct', label: 'direct (no front end / mock)' },
        { value: 'v1', label: 'v1: 0–6.6 V divider (×2)' },
        { value: 'v2', label: 'v2: ±5 V op-amp (÷0.32)' },
      ],
      'direct',
      (v) => actions.setFrontend(v as FrontendId),
    );
    const p = panel(
      'Capture',
      el('div', { class: 'btn-row' }, runBtn, stopBtn, singleBtn),
      row('Time / div', timeSel),
      row('Volts / div', voltSel),
      row('Vertical pos', vpos),
      row('Front end', feSel),
    );
    root.append(p);
    syncs.push(() => {
      const s = store.get();
      runBtn.disabled = !s.conn.connected || s.running;
      stopBtn.disabled = !s.conn.connected || !s.running;
      singleBtn.disabled = !s.conn.connected;
      timeSel.selectedIndex = TIME_PER_DIV_OPTIONS.indexOf(s.timePerDiv);
      voltSel.selectedIndex = VOLTS_PER_DIV_OPTIONS.indexOf(s.voltsPerDiv);
      if (document.activeElement !== vpos) vpos.value = String(s.vposDivs);
      feSel.value = s.frontend;
    });
  }

  // ---- Trigger
  {
    const modeSel = select(
      [
        { value: 'auto', label: 'auto' },
        { value: 'normal', label: 'normal' },
        { value: 'single', label: 'single' },
        { value: 'off', label: 'off (roll)' },
      ],
      'auto',
      (v) => actions.setTrigMode(v as TrigMode),
    );
    const edgeSel = select(
      [
        { value: 'rise', label: 'rising' },
        { value: 'fall', label: 'falling' },
      ],
      'rise',
      (v) => actions.setTrigEdge(v as TrigEdge),
    );
    const levelSlider = el('input', { type: 'range', min: 0, max: 4095, step: 1, value: 2048, class: 'ctl wide' });
    levelSlider.addEventListener('input', () => actions.setTrigLevelCounts(Number(levelSlider.value)));
    const levelLabel = el('span', { class: 'hint', text: '' });
    const posSlider = el('input', { type: 'range', min: 0, max: 90, step: 1, value: 50, class: 'ctl' });
    posSlider.addEventListener('input', () => actions.setTrigPos(Number(posSlider.value)));
    const posLabel = el('span', { class: 'hint', text: '50%' });
    root.append(
      panel(
        'Trigger',
        row('Mode', modeSel),
        row('Edge', edgeSel),
        row('Level', levelSlider),
        el('div', { class: 'hint-row' }, levelLabel, ' (marker on screen is draggable)'),
        row('Position', posSlider),
        el('div', { class: 'hint-row' }, posLabel, ' of frame is pre-trigger'),
      ),
    );
    syncs.push(() => {
      const s = store.get();
      modeSel.value = s.trig.mode;
      edgeSel.value = s.trig.edge;
      if (document.activeElement !== levelSlider) levelSlider.value = String(s.trig.levelCounts);
      levelLabel.textContent = `${s.trig.levelCounts} counts = ${fmtVolts(countsToVolts(s.trig.levelCounts, s.frontend, s.railMv))}`;
      if (document.activeElement !== posSlider) posSlider.value = String(s.trig.pos);
      posLabel.textContent = `${s.trig.pos}%`;
    });
  }

  // ---- Generator
  {
    const onBtn = button('Output ON', () => actions.setGenOn(true), 'btn btn-run');
    const offBtn = button('OFF', () => actions.setGenOn(false), 'btn btn-stop');
    const waveSel = select(
      [
        { value: 'sine', label: 'sine' },
        { value: 'square', label: 'square' },
        { value: 'tri', label: 'triangle' },
        { value: 'saw', label: 'sawtooth' },
        { value: 'dc', label: 'DC' },
      ],
      'sine',
      (v) => actions.setGenWave(v as GenWave),
    );
    const freqNum = el('input', { type: 'number', class: 'ctl num', min: 0.001, max: 1000000, step: 0.1, value: 1000, title: '1 Hz – 10 kHz (table mode); up to 1 MHz with fast square + filter-bypass jumper' });
    freqNum.addEventListener('change', () => {
      const f = Number(freqNum.value);
      if (Number.isFinite(f)) actions.setGenFreq(f);
    });
    const freqSlider = el('input', { type: 'range', min: 0, max: 4, step: 0.01, value: 3, class: 'ctl wide' }); // log10 1Hz..10kHz
    freqSlider.addEventListener('input', () => {
      const f = Math.round(Math.pow(10, Number(freqSlider.value)) * 100) / 100;
      if (freqNum !== document.activeElement) freqNum.value = String(f);
      actions.setGenFreq(f);
    });
    const amp = el('input', { type: 'number', class: 'ctl num', min: 0, max: 3300, step: 10, value: 1500 });
    amp.addEventListener('change', () => actions.setGenAmp(Number(amp.value)));
    const offset = el('input', { type: 'number', class: 'ctl num', min: -1650, max: 1650, step: 10, value: 0 });
    offset.addEventListener('change', () => actions.setGenOffset(Number(offset.value)));
    const duty = el('input', { type: 'number', class: 'ctl num', min: 1, max: 99, step: 1, value: 50 });
    duty.addEventListener('change', () => actions.setGenDuty(Number(duty.value)));
    const fast = el('input', { type: 'checkbox' });
    fast.addEventListener('change', () => actions.setGenFast(fast.checked));
    root.append(
      panel(
        'Generator',
        el('div', { class: 'btn-row' }, onBtn, offBtn),
        row('Wave', waveSel),
        row('Frequency', el('span', { class: 'stack' }, freqNum, freqSlider)),
        row('Amplitude (mV)', amp),
        row('Offset (mV)', offset),
        row('Duty (%)', duty),
        el('label', { class: 'row check' }, fast, el('span', { text: 'Fast square (stretch, GP15 jumper)' })),
      ),
    );
    syncs.push(() => {
      const s = store.get();
      onBtn.disabled = !s.conn.connected || s.gen.on;
      offBtn.disabled = !s.conn.connected || !s.gen.on;
      waveSel.value = s.gen.wave;
      if (freqNum !== document.activeElement) freqNum.value = String(s.gen.freq);
      if (freqSlider !== document.activeElement) freqSlider.value = String(Math.log10(Math.max(1, s.gen.freq)));
      if (amp !== document.activeElement) amp.value = String(s.gen.amp);
      if (offset !== document.activeElement) offset.value = String(s.gen.offset);
      if (duty !== document.activeElement) duty.value = String(s.gen.duty);
      duty.disabled = s.gen.wave !== 'square';
      fast.checked = s.gen.fast;
    });
  }

  // ---- Calibration
  {
    const statusLine = el('div', { class: 'hint', text: 'gain ?, offset ?' });
    const bLow = button('1 · Set 0.5 V DC, measure', () => actions.calMeasureLow(), 'btn btn-small');
    const bHigh = button('2 · Set 2.5 V DC, measure', () => actions.calMeasureHigh(), 'btn btn-small');
    const bFit = button('3 · Compute fit, apply + save', () => actions.calApplyFit(), 'btn btn-small btn-primary');
    const gainIn = el('input', { type: 'number', class: 'ctl num', step: 0.000001, value: 1 });
    const offsetIn = el('input', { type: 'number', class: 'ctl num', step: 0.5, value: 0 });
    const applyBtn = button('Apply manual', () => {
      actions.calApplyGain(Number(gainIn.value));
      actions.calApplyOffset(Number(offsetIn.value));
    }, 'btn btn-small');
    const saveBtn = button('Save to flash', () => actions.calSave(), 'btn btn-small');
    const resetBtn = button('Reset', () => actions.calReset(), 'btn btn-small');
    const getBtn = button('Read (cal get)', () => actions.calGet(), 'btn btn-small');
    const railIn = el('input', { type: 'number', class: 'ctl num', min: 1000, max: 5000, step: 1, value: 3300, title: 'Measured 3V3 rail (pin 36), mV — see docs/calibration.md §7' });
    railIn.addEventListener('change', () => actions.setRailMv(Number(railIn.value)));
    root.append(
      panel(
        'Calibration',
        statusLine,
        el('div', { class: 'cal-steps' }, bLow, bHigh, bFit),
        el(
          'div',
          { class: 'hint-row' },
          'Guided: gen DC 0.5 V -> record, DC 2.5 V -> record, two-point fit -> cal gain/offset + save.',
        ),
        el('div', { class: 'btn-row' }, gainIn, offsetIn, applyBtn),
        el('div', { class: 'btn-row' }, saveBtn, resetBtn, getBtn),
        row('Rail (pin 36, mV)', railIn),
      ),
    );
    syncs.push(() => {
      const s = store.get();
      statusLine.textContent = `gain ${s.cal.gain}, offset ${s.cal.offset} counts${s.conn.connected ? '' : ' (not connected)'}`;
      if (gainIn !== document.activeElement) gainIn.value = String(s.cal.gain);
      if (offsetIn !== document.activeElement) offsetIn.value = String(s.cal.offset);
      if (railIn !== document.activeElement) railIn.value = String(s.railMv);
      const ok = s.conn.connected;
      bLow.disabled = !ok;
      bHigh.disabled = !ok;
      bFit.disabled = !ok;
      saveBtn.disabled = !ok;
      resetBtn.disabled = !ok;
      getBtn.disabled = !ok;
      applyBtn.disabled = !ok;
    });
  }

  // ---- Measurements
  {
    const cells: Record<string, HTMLElement> = {};
    const keys = ['vpp', 'vmax', 'vmin', 'mean', 'vrms', 'freq', 'period', 'duty'] as const;
    const labels: Record<(typeof keys)[number], string> = {
      vpp: 'Vpp',
      vmax: 'Vmax',
      vmin: 'Vmin',
      mean: 'Mean',
      vrms: 'Vrms (AC)',
      freq: 'Frequency',
      period: 'Period',
      duty: 'Duty',
    };
    const grid = el('div', { class: 'meas-grid' }, ...keys.map((k) => {
      const val = el('span', { class: 'meas-val', text: '---' });
      cells[k] = val;
      return el('div', { class: 'meas-cell' }, el('span', { class: 'meas-key', text: labels[k] }), val);
    }));
    root.append(panel('Measurements', grid));
    syncs.push(() => {
      const m = store.get().measurements;
      cells.vpp.textContent = fmtVolts(m.vpp);
      cells.vmax.textContent = fmtVolts(m.vmax);
      cells.vmin.textContent = fmtVolts(m.vmin);
      cells.mean.textContent = fmtVolts(m.mean);
      cells.vrms.textContent = fmtVolts(m.vrms);
      cells.freq.textContent = fmtHz(m.freq);
      cells.period.textContent = fmtSeconds(m.period);
      cells.duty.textContent = Number.isFinite(m.duty) ? `${(m.duty * 100).toFixed(1)} %` : '---';
    });
  }

  // ---- View
  {
    const persist = el('input', { type: 'checkbox', id: 'persist-toggle' });
    persist.addEventListener('change', () => actions.togglePersistence(persist.checked));
    const fft = el('input', { type: 'checkbox', id: 'fft-toggle' });
    fft.addEventListener('change', () => actions.toggleFFT(fft.checked));
    const curSel = select(
      [
        { value: 'off', label: 'off' },
        { value: 'time', label: 'time' },
        { value: 'volt', label: 'voltage' },
        { value: 'both', label: 'both' },
      ],
      'off',
      (v) => actions.setCursorMode(v as CursorMode),
    );
    root.append(
      panel(
        'View',
        el('label', { class: 'row check', for: 'persist-toggle' }, persist, el('span', { text: 'Persistence (decay)' })),
        el('label', { class: 'row check', for: 'fft-toggle' }, fft, el('span', { text: 'FFT stretch view' })),
        row('Cursors', curSel),
        el('div', { class: 'hint-row' }, 'Keys: Space run/stop · S single · P persistence · F FFT · C cursors'),
      ),
    );
    syncs.push(() => {
      const s = store.get();
      persist.checked = s.persistence;
      fft.checked = s.fft;
      curSel.value = s.cursors.mode;
    });
  }

  // ---- About
  {
    const limits: Array<[string, string]> = [
      ['ADC resolution', '12 bit, ~9 effective bits (ENOB ≈ 8.7–9.3)'],
      ['Max sample rate', '500 kS/s'],
      ['Usable analog bandwidth', '~50–100 kHz'],
      ['Input range (v1)', '0 – 6.6 V (positive only, 2:1 divider)'],
      ['Input range (v2)', '±5 V (DC coupled, op-amp, 1 MΩ)'],
      ['Absolute pin maximum', '0 – 3.3 V at any GPIO'],
      ['USB', 'Full-speed 12 Mbps; sustained >250 kS/s can outrun FS USB'],
      ['Generator', '1 Hz – 10 kHz (PWM+DMA+RC); stretch: fast square to 1 MHz'],
    ];
    root.append(
      panel(
        'About / hard limits',
        el(
          'div',
          { class: 'about' },
          el('p', { class: 'tagline2', text: 'The ground shakes. Your signal shows up on screen.' }),
          el('p', { class: 'warn', text: 'NEVER probe mains-connected circuits: the scope ground is your USB/mains earth. Probe only battery or isolated supplies. Inputs must stay within the front-end range.' }),
          el(
            'table',
            { class: 'limits' },
            ...limits.map(([k, v]) => el('tr', {}, el('td', { text: k }), el('td', { text: v }))),
          ),
        ),
      ),
    );
  }

  return { root, syncs };
}
