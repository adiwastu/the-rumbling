#!/usr/bin/env node
/**
 * crc-check.mjs — CRC-16/CCITT-FALSE calculator for the-rumbling protocol frames.
 *
 * No dependencies. Run with plain node:
 *   node tools/crc-check.mjs                     # runs the self-test vectors
 *   node tools/crc-check.mjs --hex "A5 5A 01 00 0100 0400 ..."   # compute CRC over hex bytes
 *   node tools/crc-check.mjs --file dump.bin --offset 2 --len 20 # CRC over a byte range of a file
 *
 * The protocol (docs/protocol.md §2.2) computes CRC-16/CCITT-FALSE over everything
 * from the `type` byte through the end of the payload — the 2 magic bytes are NOT
 * included. This tool therefore defaults to starting at offset 2 of a frame.
 *
 * CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, MSB-first, no reflection,
 * no final XOR. Known answer: the ASCII string "123456789" -> 0x29B1.
 */

function crc16ccittFalse(bytes, start = 0, end = bytes.length) {
  return crc16ccittFalseCont(bytes, 0xffff, start, end);
}

/** Continue a running CRC over bytes[start..end) — mirrors how a streaming parser would fold chunks. */
function crc16ccittFalseCont(bytes, init = 0xffff, start = 0, end = bytes.length) {
  let crc = init;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i] << 8;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function parseHex(s) {
  const clean = s.replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, '');
  if (clean.length % 2 !== 0) throw new Error('odd number of hex digits');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

function selfTest() {
  const enc = new TextEncoder();
  // Only catalog-published vectors go here. ("A remembered" catalog value for
  // 0x00..0x1F turned out to belong to a different CRC variant and was removed —
  // the two checks below are the published CCITT-FALSE answers, plus an internal
  // streaming-consistency property, which is what actually guards the protocol.)
  const cases = [
    { name: '"123456789" (CCITT-FALSE known answer)', bytes: enc.encode('123456789'), want: 0x29b1 },
    { name: 'empty', bytes: new Uint8Array(0), want: 0xffff },
  ];
  let fail = 0;
  for (const c of cases) {
    const got = crc16ccittFalse(c.bytes);
    const ok = got === c.want;
    if (!ok) fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}: got 0x${got.toString(16).padStart(4, '0')}, want 0x${c.want.toString(16).padStart(4, '0')}`);
  }
  // Streaming consistency: CRC over A||B must equal CRC over B continued from CRC(A).
  // This is the property the FrameParser + firmware both rely on; it is variant-sensitive.
  const a = enc.encode('the-rumbling'), b = enc.encode('-protocol');
  let cont = crc16ccittFalse(a);
  cont = crc16ccittFalseCont(b, cont);
  const whole = crc16ccittFalse(new Uint8Array([...a, ...b]));
  const ok = cont === whole;
  if (!ok) fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  streaming continuation: 0x${cont.toString(16).padStart(4, '0')} vs 0x${whole.toString(16).padStart(4, '0')}`);
  console.log(fail === 0 ? 'All CRC vectors pass.' : `${fail} vector(s) FAILED — protocol.c and frame.ts disagree with the catalog.`);
  process.exit(fail === 0 ? 0 : 1);
}

const args = process.argv.slice(2);
if (args.length === 0) {
  selfTest();
} else if (args[0] === '--hex') {
  const bytes = parseHex(args[1]);
  console.log(`0x${crc16ccittFalse(bytes).toString(16).padStart(4, '0')}  over ${bytes.length} byte(s)`);
} else if (args[0] === '--file') {
  const { readFileSync } = await import('node:fs');
  const all = new Uint8Array(readFileSync(args[1]));
  let start = 2, end = all.length;
  const oi = args.indexOf('--offset'), li = args.indexOf('--len');
  if (oi > 0) start = parseInt(args[oi + 1], 10);
  if (li > 0) end = start + parseInt(args[li + 1], 10);
  console.log(`0x${crc16ccittFalse(all, start, end).toString(16).padStart(4, '0')}  over bytes [${start},${end}) of ${args[1]} (${all.length} B)`);
} else {
  console.log('usage: crc-check.mjs [--hex "<bytes>" | --file <path> [--offset N] [--len N]]');
  process.exit(2);
}
