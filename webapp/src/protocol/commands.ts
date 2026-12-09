/**
 * Host -> device ASCII commands (docs/protocol.md §1) and text reply parser.
 *
 * Commands are one ASCII line per command, terminated by a single `\n` (the
 * transport adds the newline). Every command produces exactly one type-2
 * (text) frame: `OK [key=value...]` or `ERR <reason> [detail]`.
 */

export type TrigMode = 'auto' | 'normal' | 'single' | 'off';
export type TrigEdge = 'rise' | 'fall';
export type GenWave = 'sine' | 'square' | 'tri' | 'saw' | 'dc';

export const TRIG_MODES: readonly TrigMode[] = ['auto', 'normal', 'single', 'off'];
export const TRIG_EDGES: readonly TrigEdge[] = ['rise', 'fall'];
export const GEN_WAVES: readonly GenWave[] = ['sine', 'square', 'tri', 'saw', 'dc'];

export const RATE_MIN = 1000;
export const RATE_MAX = 500000;
export const LEN_MIN = 128;
export const LEN_MAX = 4096;
export const GEN_FREQ_MIN = 0.001;
export const GEN_FREQ_MAX = 10000;
export const GEN_AMP_MAX = 3300; // mV
export const GEN_OFFSET_MAX = 1650; // mV

/** Format a number for the wire: no trailing float dust, no exponent. */
function num(x: number): string {
  if (Number.isInteger(x)) return String(x);
  const s = parseFloat(x.toPrecision(12)).toString();
  return s;
}

/** `hello` - identify the device. Reply: OK name=the-rumbling fw=<v> protocol=1 */
export const hello = (): string => 'hello';

/** `rate <Hz>` - set ADC sample rate (1000..500000). Reply: OK rate=<actual> */
export const rate = (hz: number): string => `rate ${num(hz)}`;

/** `len <samples>` - samples per frame, power of two in 128..4096. */
export const len = (samples: number): string => `len ${samples}`;

/** `trig mode <auto|normal|single|off>` (off = roll/continuous streaming). */
export const trigMode = (mode: TrigMode): string => `trig mode ${mode}`;

/** `trig edge <rise|fall>`. */
export const trigEdge = (edge: TrigEdge): string => `trig edge ${edge}`;

/** `trig level <counts>` - trigger threshold in raw ADC counts, 0..4095. */
export const trigLevel = (counts: number): string => `trig level ${Math.round(counts)}`;

/** `trig pos <percent>` - trigger position inside the frame, 0..90 (%). */
export const trigPos = (percent: number): string => `trig pos ${Math.round(percent)}`;

/** `run` - start continuous capture. */
export const run = (): string => 'run';

/** `stop` - stop capture. */
export const stop = (): string => 'stop';

/** `single` - arm for exactly one frame, then stop. */
export const single = (): string => 'single';

/** `gen wave <sine|square|tri|saw|dc>`. */
export const genWave = (wave: GenWave): string => `gen wave ${wave}`;

/** `gen freq <Hz>` - generator frequency (0.001..10000 accepted). Reply includes actual. */
export const genFreq = (hz: number): string => `gen freq ${num(hz)}`;

/** `gen amp <mV>` - generator peak amplitude in millivolts, 0..3300. */
export const genAmp = (mV: number): string => `gen amp ${Math.round(mV)}`;

/** `gen offset <mV>` - DC offset, -1650..1650 (amp + |offset| clamped to envelope). */
export const genOffset = (mV: number): string => `gen offset ${Math.round(mV)}`;

/** `gen duty <percent>` - square duty cycle, 1..99 (default 50). */
export const genDuty = (percent: number): string => `gen duty ${Math.round(percent)}`;

/** `gen on` - enable generator output. */
export const genOn = (): string => 'gen on';

/** `gen off` - generator drives 0 V (offset released to 0). */
export const genOff = (): string => 'gen off';

/** `gen fast <on|off>` - stretch feature: raw PWM fast square on GP15. */
export const genFast = (on: boolean): string => `gen fast ${on ? 'on' : 'off'}`;

/** `cal gain <f>` - set gain correction (not persisted until `cal save`). */
export const calGain = (f: number): string => `cal gain ${num(f)}`;

/** `cal offset <f>` - set offset correction in ADC counts. */
export const calOffset = (f: number): string => `cal offset ${num(f)}`;

/** `cal save` - write gain+offset to flash. */
export const calSave = (): string => 'cal save';

/** `cal get` - reply: OK gain=<f> offset=<f> */
export const calGet = (): string => 'cal get';

/** `cal reset` - gain = 1.0, offset = 0 (in RAM until `cal save`). */
export const calReset = (): string => 'cal reset';

/** A parsed device text reply. */
export type Reply =
  | { ok: true; values: Record<string, string> }
  | { ok: false; reason: string; detail?: string };

/**
 * Parse one device reply line: `OK`, `OK key=value ...`,
 * `ERR <reason> [detail]`, or anything else (-> `bad_reply`).
 */
export function parseReply(text: string): Reply {
  const t = text.trim();
  if (t === 'OK' || t.startsWith('OK ')) {
    const values: Record<string, string> = {};
    const rest = t.slice(2).trim();
    if (rest) {
      for (const tok of rest.split(/\s+/)) {
        const eq = tok.indexOf('=');
        if (eq > 0) values[tok.slice(0, eq)] = tok.slice(eq + 1);
      }
    }
    return { ok: true, values };
  }
  if (t.startsWith('ERR')) {
    const parts = t.split(/\s+/);
    const reason = parts[1] ?? 'error';
    const detail = parts.length > 2 ? parts.slice(2).join(' ') : undefined;
    return { ok: false, reason, detail };
  }
  return { ok: false, reason: 'bad_reply', detail: t };
}
