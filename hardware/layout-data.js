/*
 * layout-data.js — single source of truth for the the-rumbling v2 perfboard.
 *
 * Consumed by:
 *   - hardware/perfboard-layout.html (2D top view + isometric view)
 *   - tools/layout-check.mjs         (electrical validation vs the netlists)
 *
 * ALL coordinates are perfboard holes: [col, row], 0-based, 2.54 mm pitch.
 * Board: 28 cols x 21 rows = 71.1 x 52.1 mm hole field -> use a 72x54 mm board.
 *
 * Reference frame: Pico USB connector at the LEFT. Pico pin numbering:
 * top row (y=6) left-to-right = pins 1..20, bottom row (y=15) = pins 21..40.
 * (This matches the pinmap.md diagram rotated so the long edge is horizontal.)
 *
 * Point-to-point wiring rules encoded here:
 *   - Every PART LEAD, CONNECTOR PIN, JUMPER PIN and PICO PIN occupies exactly
 *     one hole with exactly one net. Two different nets NEVER share a hole.
 *   - WIRES are insulated point-to-point jumpers on the UNDERSIDE. Only their
 *     ENDPOINTS occupy holes; a wire passing "through" a hole's position makes
 *     no contact (this is how real perfboard wiring works).
 *   - BUS wires (GND top/bottom, 3V3) claim every hole along their row, which
 *     is how components connect to them (lead plugged into a bus hole).
 */

'use strict';

const BOARD = { cols: 28, rows: 21, pitch: 2.54 }; // -> 71.1 x 52.1 mm hole field

// Net palette (UI + validator).
const NETS = {
  gnd:       { label: 'GND',        color: '#8a9bb0' },
  v33:       { label: '+3V3',       color: '#e06666' },
  input_hi:  { label: 'IN+ (hi-Z)', color: '#f6c945' },
  mid:       { label: 'mid (after R1a)', color: '#d9a521' },
  node_x:    { label: 'nodeX (sum node)', color: '#f2903b' },
  vb_raw:    { label: 'VB raw (2.42 V)', color: '#b573e0' },
  vb_buf:    { label: 'VB buffered', color: '#8f5cc7' },
  buf_out:   { label: 'buffer out -> ADC', color: '#4fc3f7' },
  adc_pin:   { label: 'ADC pin (GP26)', color: '#22d3ee' },
  g_pwm:     { label: 'GEN PWM (GP15)', color: '#f472b6' },
  g_filtered:{ label: 'GEN pre-filter', color: '#ec4899' },
  g_f1:      { label: 'GEN filter node 1', color: '#db2777' },
  g_out:     { label: 'GEN out (post-filter/bypass)', color: '#9d174d' },
};

// Pico pin -> hole. Top row y=6: pin p (1..20) at x = p+1. Bottom row y=15:
// pin p (21..40) at x = p-19.
function picoHole(pin) {
  if (pin >= 1 && pin <= 20) return [pin + 1, 6];
  if (pin >= 21 && pin <= 40) return [pin - 19, 15];
  throw new Error('bad pico pin ' + pin);
}

// Physical Pico outline for drawing (21 x 51 mm body over 2x20 headers on
// 6 mm standoffs — parts taller than ~3 mm must NOT sit under cols 2..21,
// rows 6..15; the layout respects that).
const PICO_BODY = { x0: 1.2, y0: 5.6, x1: 21.8, y1: 15.4, label: 'Raspberry Pi Pico (2x20 female header)' };

/*
 * Parts. `holes` maps pin numbers/leads to [col,row]; the second entry of
 * `draw` is the footprint box to render (in hole coordinates, fractional ok).
 * V2 front end (hardware/front-end-v2.md) + generator (hardware/generator.md).
 * Diodes are 2x 1N5819 (DO-41) — the perfboard-friendly alternative to the
 * BAT54S SOT-23 (same clamp topology: D_low anode->GND, D_high cathode->3V3).
 */
const PARTS = [
  {
    id: 'U1', label: 'U1 MCP6002 (DIP-8, use a socket)', type: 'dip8',
    holes: { 1: [23, 8], 2: [23, 9], 3: [23, 10], 4: [23, 11], 5: [26, 11], 6: [26, 10], 7: [26, 9], 8: [26, 8] },
    body: { x0: 22.2, y0: 7.2, x1: 26.8, y1: 11.8 },
  },
  {
    id: 'R1a', label: 'R1a 1M (input -> mid)', type: 'axial',
    holes: { 1: [27, 13], 2: [27, 16] }, body: { x0: 26.8, y0: 12.5, x1: 27.2, y1: 16.5 },
  },
  {
    id: 'R1b', label: 'R1b 1M (mid -> nodeX, J2 bypasses)', type: 'axial',
    holes: { 1: [25, 9], 2: [25, 12] }, body: { x0: 24.7, y0: 8.5, x1: 25.3, y1: 12.5 },
  },
  {
    id: 'R2a', label: 'R2a 470k (nodeX -> VB) — mount upright', type: 'axial',
    holes: { 1: [24, 13], 2: [22, 13] }, body: { x0: 21.5, y0: 12.7, x1: 24.5, y1: 13.3 },
  },
  {
    id: 'R3', label: 'R3 1k (buffer -> ADC pin)', type: 'axial',
    holes: { 1: [22, 8], 2: [21, 8] }, body: { x0: 20.5, y0: 7.7, x1: 22.5, y1: 8.3 },
  },
  {
    id: 'R5', label: 'R5 13k (3V3 -> VB raw)', type: 'axial',
    holes: { 1: [25, 19], 2: [25, 16] }, body: { x0: 24.7, y0: 15.5, x1: 25.3, y1: 19.5 },
  },
  {
    id: 'R6', label: 'R6 36k (VB raw -> GND)', type: 'axial',
    holes: { 1: [24, 16], 2: [24, 20] }, body: { x0: 23.7, y0: 15.5, x1: 24.3, y1: 20.5 },
  },
  {
    id: 'R7', label: 'R7 1k (gen filter stage 1)', type: 'axial',
    holes: { 1: [25, 7], 2: [25, 4] }, body: { x0: 24.7, y0: 3.5, x1: 25.3, y1: 7.5 },
  },
  {
    id: 'R8', label: 'R8 1k (gen filter stage 2)', type: 'axial',
    holes: { 1: [27, 4], 2: [27, 7] }, body: { x0: 26.8, y0: 3.5, x1: 27.2, y1: 7.5 },
  },
  {
    id: 'D_low', label: 'D_low 1N5819 (clamp: nodeX<-0.3 -> GND; band = cathode)', type: 'diode',
    holes: { k: [26, 14], a: [26, 16] }, body: { x0: 25.7, y0: 13.5, x1: 26.3, y1: 16.5 },
  },
  {
    id: 'D_high', label: 'D_high 1N5819 (clamp: nodeX>3.6 -> 3V3; band = cathode)', type: 'diode',
    holes: { a: [26, 17], k: [26, 19] }, body: { x0: 26.3, y0: 16.5, x1: 25.7, y1: 19.5 },
  },
  {
    id: 'C2', label: 'C2 100n (ADC pin charge reservoir)', type: 'radial',
    holes: { 1: [22, 10], 2: [22, 12] }, body: { x0: 21.5, y0: 9.5, x1: 22.5, y1: 12.5 },
  },
  {
    id: 'C3', label: 'C3 100n (U1 VDD decoupling)', type: 'radial',
    holes: { 1: [22, 18], 2: [22, 17] }, body: { x0: 21.5, y0: 16.5, x1: 22.5, y1: 18.5 },
  },
  {
    id: 'C4', label: 'C4 8.2n C0G (gen filter stage 1)', type: 'radial',
    holes: { 1: [26, 4], 2: [26, 2] }, body: { x0: 25.5, y0: 1.5, x1: 26.5, y1: 4.5 },
  },
  {
    id: 'C5', label: 'C5 8.2n C0G (gen filter stage 2)', type: 'radial',
    holes: { 1: [26, 12], 2: [26, 13] }, body: { x0: 25.5, y0: 11.5, x1: 26.5, y1: 13.5 },
  },
  {
    id: 'J1', label: 'J1 SCOPE INPUT (2-pos 5.08 terminal block)', type: 'terminal2',
    holes: { 1: [27, 9], 2: [27, 11] }, body: { x0: 26.3, y0: 8.2, x1: 27.7, y1: 11.8 },
  },
  {
    id: 'J2', label: 'J2 RANGE (shunt ON = +/-5 V; OFF = high range)', type: 'header2',
    holes: { 1: [24, 10], 2: [24, 12] }, body: { x0: 23.6, y0: 9.6, x1: 24.4, y1: 12.4 },
    shunt: { a: [24, 10], b: [24, 12] },
  },
  {
    id: 'J3', label: 'J3 FILTER BYPASS (shunt on 2-3 = filtered; 1-2 = raw fast square)', type: 'header3',
    holes: { 1: [23, 5], 2: [23, 6], 3: [23, 7] }, body: { x0: 22.6, y0: 4.6, x1: 23.4, y1: 7.4 },
    shunt: { a: [23, 6], b: [23, 7] },
  },
  {
    id: 'J4', label: 'J4 GENERATOR OUT (2-pos 5.08 terminal block)', type: 'terminal2',
    holes: { 1: [22, 2], 2: [22, 4] }, body: { x0: 21.3, y0: 1.2, x1: 22.7, y1: 4.8 },
  },
];

/*
 * Underside point-to-point wiring (insulated wire jumpers). `bus: true`
 * wires claim EVERY hole along their straight run (they are bare-bus style
 * rows: components plug into them).
 */
const WIRES = [
  // ---- buses ----
  { net: 'gnd', bus: true, pts: [[0, 0], [27, 0]], label: 'GND bus (top)' },
  { net: 'gnd', bus: true, pts: [[0, 20], [27, 20]], label: 'GND bus (bottom)' },
  { net: 'v33', bus: true, pts: [[0, 19], [27, 19]], label: '+3V3 bus' },
  // ---- ground stars: the Pico's own GND pins tie the three buses together ----
  { net: 'gnd', pts: [[9, 15], [9, 0]], label: 'Pico GND pin28 -> top bus' },
  { net: 'gnd', pts: [[14, 15], [14, 20]], label: 'Pico AGND pin33 -> bottom bus' },
  { net: 'gnd', pts: [[23, 11], [23, 20]], label: 'U1 VSS -> bottom bus' },
  { net: 'gnd', pts: [[22, 12], [23, 20]], label: 'C2 -> bottom bus' },
  { net: 'gnd', pts: [[27, 11], [27, 20]], label: 'J1 shell -> bottom bus' },
  { net: 'gnd', pts: [[22, 17], [23, 20]], label: 'C3 -> bottom bus' },
  { net: 'gnd', pts: [[26, 16], [26, 20]], label: 'D_low anode -> bottom bus' },
  { net: 'gnd', pts: [[26, 13], [26, 20]], label: 'C5 -> bottom bus' },
  { net: 'gnd', pts: [[26, 2], [26, 0]], label: 'C4 -> top bus' },
  { net: 'gnd', pts: [[22, 4], [22, 0]], label: 'J4 shell -> top bus' },
  // ---- 3V3 ----
  { net: 'v33', pts: [[17, 15], [17, 19]], label: 'Pico 3V3 OUT pin36 -> bus' },
  { net: 'v33', pts: [[26, 8], [26, 19]], label: 'U1 VDD -> bus (passes under the socket)' },
  { net: 'v33', pts: [[22, 18], [22, 19]], label: 'C3 -> bus' },
  // ---- front end signal path ----
  { net: 'input_hi', pts: [[27, 9], [27, 13]], label: 'J1 -> R1a' },
  { net: 'mid', pts: [[27, 16], [25, 9]], label: 'R1a -> R1b/J2' },
  { net: 'mid', pts: [[25, 9], [24, 10]], label: 'R1b -> J2.1' },
  { net: 'node_x', pts: [[25, 12], [23, 10]], label: 'R1b -> U1 pin3 (+)' },
  { net: 'node_x', pts: [[25, 12], [24, 13]], label: 'R1b -> R2a' },
  { net: 'node_x', pts: [[25, 12], [24, 12]], label: 'R1b -> J2.2' },
  { net: 'node_x', pts: [[25, 12], [26, 14]], label: 'R1b -> D_low cathode' },
  { net: 'node_x', pts: [[26, 17], [26, 14]], label: 'D_high anode -> nodeX' },
  { net: 'vb_buf', pts: [[26, 10], [26, 9]], label: 'U1B unity loop (6-7)' },
  { net: 'vb_buf', pts: [[22, 13], [26, 10]], label: 'R2a -> VB buffer' },
  { net: 'vb_raw', pts: [[25, 16], [24, 16]], label: 'R5 -> R6' },
  { net: 'vb_raw', pts: [[25, 16], [26, 11]], label: 'VB raw -> U1 pin5 (+)' },
  { net: 'buf_out', pts: [[23, 8], [23, 9]], label: 'U1A unity loop (1-2)' },
  { net: 'buf_out', pts: [[23, 8], [22, 8]], label: 'U1 out -> R3' },
  { net: 'adc_pin', pts: [[21, 8], [22, 10]], label: 'R3 -> C2' },
  { net: 'adc_pin', pts: [[21, 8], [12, 15]], label: 'ADC -> Pico GP26 pin31 (runs under socket)' },
  // ---- generator ----
  { net: 'g_pwm', pts: [[21, 6], [23, 6]], label: 'GP15 pin20 -> J3 common' },
  { net: 'g_filtered', pts: [[23, 7], [25, 7]], label: 'J3 -> R7' },
  { net: 'g_f1', pts: [[25, 4], [26, 4]], label: 'R7 -> C4' },
  { net: 'g_f1', pts: [[26, 4], [27, 4]], label: 'C4 -> R8' },
  { net: 'g_out', pts: [[27, 7], [26, 12]], label: 'R8 -> C5/J4' },
  { net: 'g_out', pts: [[26, 12], [22, 2]], label: 'filter out -> J4 centre' },
  { net: 'g_out', pts: [[23, 5], [22, 2]], label: 'J3 bypass tap -> J4 centre' },
];

// Netlist expected by the validator (mirrors front-end-v2.md S3 + generator.md).
const EXPECTED_NETS = {
  gnd: [
    'J1.2', 'R6.2', 'D_low.a', 'C2.2', 'C3.2', 'U1.4',
    'C4.2', 'C5.2', 'J4.2',
    'PICO.28', 'PICO.33',
  ],
  v33: ['R5.1', 'D_high.k', 'C3.1', 'U1.8', 'PICO.36'],
  input_hi: ['J1.1', 'R1a.1'],
  mid: ['R1a.2', 'R1b.1', 'J2.1'],
  node_x: ['R1b.2', 'R2a.1', 'J2.2', 'D_low.k', 'D_high.a', 'U1.3'],
  vb_raw: ['R5.2', 'R6.1', 'U1.5'],
  vb_buf: ['U1.6', 'U1.7', 'R2a.2'],
  buf_out: ['U1.1', 'U1.2', 'R3.1'],
  adc_pin: ['R3.2', 'C2.1', 'PICO.31'],
  g_pwm: ['PICO.20', 'J3.2'],
  g_filtered: ['J3.3', 'R7.1'],
  g_f1: ['R7.2', 'C4.1', 'R8.1'],
  g_out: ['R8.2', 'C5.1', 'J4.1', 'J3.1'],
};

// Default shunt positions called out on the diagram.
const SHUNTS = [
  { id: 'J2', note: 'ON (±5 V range)', a: [24, 10], b: [24, 12], color: '#f6c945' },
  { id: 'J3', note: 'pins 2-3 (filtered)', a: [23, 6], b: [23, 7], color: '#f472b6' },
];

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { BOARD, NETS, PICO_BODY, PARTS, WIRES, EXPECTED_NETS, SHUNTS, picoHole };
}
