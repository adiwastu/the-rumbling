#!/usr/bin/env node
/**
 * layout-check.mjs — electrical validation of hardware/layout-data.js.
 *
 * Proves the perfboard layout implements the hand-verified netlists:
 *   1. Every netlist pin resolves to a placed hole.
 *   2. No hole is claimed by two different nets (component leads, jumper
 *      pins, Pico pins).
 *   3. No component lead sits in a bus row belonging to a different net.
 *   4. Union-find connectivity: every netlist pin of a net is reachable
 *      through that net's lead holes + wire endpoints + bus coverage.
 *   5. No wire endpoint sits on a hole belonging to a different net.
 *   6. Wire endpoints land inside the board.
 *
 * Bus wires claim every hole along their straight axis-parallel run (they
 * are the solder bus rows); ordinary wires claim only their endpoints —
 * insulated pass-throughs over foreign holes are legal by design.
 *
 * Run: node tools/layout-check.mjs
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { BOARD, NETS, PARTS, WIRES, EXPECTED_NETS, picoHole } = require('../hardware/layout-data.js');

let failures = 0;
const fail = (msg) => { failures++; console.log('FAIL ' + msg); };
const ok = (msg) => console.log('ok   ' + msg);

const key = ([c, r]) => `${c},${r}`;

// ---- 1. hole -> net from the expected netlist -------------------------
const holeNet = new Map();          // "c,r" -> net
const pinHole = new Map();          // "PART.pin" -> [c,r]
const partById = new Map(PARTS.map((p) => [p.id, p]));

for (const [net, pins] of Object.entries(EXPECTED_NETS)) {
  for (const pinRef of pins) {
    const [pid, pn] = pinRef.split('.');
    let hole;
    if (pid === 'PICO') hole = picoHole(Number(pn));
    else {
      const part = partById.get(pid);
      if (!part) { fail(`netlist references unknown part ${pid}`); continue; }
      hole = part.holes[pn];
    }
    if (!hole) { fail(`missing hole for ${pinRef}`); continue; }
    const k = key(hole);
    if (!pinHole.has(pinRef)) pinHole.set(pinRef, hole);
    const owner = holeNet.get(k);
    if (owner === undefined) holeNet.set(k, net);
    else if (owner !== net) fail(`hole ${k} claimed by ${owner} AND ${net} (${pinRef})`);
  }
}
ok(`resolved ${pinHole.size} netlist pins to holes`);

// ---- 2. bus coverage --------------------------------------------------
const busClaims = []; // {k, net}
for (const w of WIRES.filter((w) => w.bus)) {
  const [[c0, r0], [c1, r1]] = w.pts;
  if (c0 !== c1 && r0 !== r1) { fail(`bus wire ${w.label} is not axis-parallel`); continue; }
  if (c0 === c1) {
    for (let r = Math.min(r0, r1); r <= Math.max(r0, r1); r++) busClaims.push({ k: key([c0, r]), net: w.net });
  } else {
    for (let c = Math.min(c0, c1); c <= Math.max(c0, c1); c++) busClaims.push({ k: key([c, r0]), net: w.net });
  }
}
for (const { k, net } of busClaims) {
  const owner = holeNet.get(k);
  if (owner !== undefined && owner !== net) {
    fail(`bus ${net} covers hole ${k} owned by ${net === owner ? 'same' : owner}`);
  } else if (owner === undefined) {
    holeNet.set(k, net); // free bus holes belong to the bus net
  }
}
ok(`bus rows processed (${busClaims.length} hole claims)`);

// ---- 3. wires: endpoints valid, endpoints on own net ------------------
for (const w of WIRES) {
  const pts = w.pts;
  for (const [i, p] of pts.entries()) {
    if (p[0] < 0 || p[0] >= BOARD.cols || p[1] < 0 || p[1] >= BOARD.rows) {
      fail(`wire "${w.label}" endpoint ${key(p)} outside board`);
    }
    if (w.bus) continue; // bus wires already checked hole-by-hole
    const owner = holeNet.get(key(p));
    if (owner === undefined) {
      // endpoint in free space: a wire must terminate on a lead/bus hole
      fail(`wire "${w.label}" endpoint ${key(p)} is not on any lead/bus hole`);
    } else if (owner !== w.net) {
      fail(`wire "${w.label}" (${w.net}) endpoint ${key(p)} belongs to ${owner}`);
    }
    void i;
  }
}
ok('wire endpoints checked');

// ---- 4. union-find connectivity --------------------------------------
const parent = new Map();
const find = (x) => {
  let r = x;
  while (parent.get(r) !== r) r = parent.get(r); // find the root
  while (parent.get(x) !== r) { const n = parent.get(x); parent.set(x, r); x = n; } // compress
  return r;
};
const union = (a, b) => { parent.set(find(a), find(b)); };
for (const k of holeNet.keys()) parent.set(k, k);

for (const w of WIRES) {
  if (w.bus) {
    const [[c0, r0], [c1, r1]] = w.pts;
    if (c0 === c1) {
      for (let r = Math.min(r0, r1); r < Math.max(r0, r1); r++) union(key([c0, r]), key([c0, r + 1]));
    } else {
      for (let c = Math.min(c0, c1); c < Math.max(c0, c1); c++) union(key([c, r0]), key([c + 1, r0]));
    }
  } else {
    union(key(w.pts[0]), key(w.pts[1]));
  }
}

// Every non-bus wire with more than 2 points would need poly support; all
// current wires are 2-point segments — assert that assumption.
for (const w of WIRES) {
  if (!w.bus && w.pts.length !== 2) fail(`wire "${w.label}" is not a 2-point segment (validator limitation)`);
}

// ---- 4b. Pico internal ties ------------------------------------------
// The Pico's ground pins are one net INSIDE the module (GND 3/8/13/18/23/38
// and AGND 33 are common on the board), so buses tied through different
// Pico ground pins are genuinely connected.
const PICO_GND_PINS = [3, 8, 13, 18, 23, 28, 33, 38];
{
  // Only pins used by the layout participate; unused spare GND pins are fine.
  const keys = PICO_GND_PINS.map((p) => key(picoHole(p))).filter((k) => parent.has(k));
  if (keys.length < 2) {
    fail('fewer than two Pico ground pins are wired to the layout — buses cannot tie');
  }
  for (let i = 1; i < keys.length; i++) union(keys[0], keys[i]);
}
ok('pico internal ground ties applied');

for (const [net, pins] of Object.entries(EXPECTED_NETS)) {
  const roots = new Set();
  let missing = 0;
  for (const pinRef of pins) {
    const hole = pinHole.get(pinRef);
    if (!hole) { missing++; continue; }
    const k = key(hole);
    if (!parent.has(k)) fail(`pin ${pinRef} (${k}) has no connectivity node`);
    roots.add(find(k));
  }
  if (missing) continue;
  if (roots.size !== 1) {
    fail(`net ${net} is split into ${roots.size} disconnected groups (${[...roots].join(' vs ')})`);
  } else {
    ok(`net ${net} connected (${pins.length} pins)`);
  }
}

// ---- 5. nothing extra: every claimed lead hole must be in the netlist --
for (const part of PARTS) {
  for (const [pn, hole] of Object.entries(part.holes)) {
    if (!hole) { fail(`part ${part.id} pin ${pn} has no hole`); continue; }
    const k = key(hole);
    if (!holeNet.has(k)) fail(`part ${part.id}.${pn} at ${k} is not in any netlist net`);
  }
}

console.log(failures === 0 ? '\nlayout-check: ALL CHECKS PASSED' : `\nlayout-check: ${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
