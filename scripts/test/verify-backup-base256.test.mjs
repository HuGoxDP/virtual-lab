// scripts/test/verify-backup-base256.test.mjs
//
// HO1k Phase 2 (DEBT -47): GNU tar writes a member >= 8 GiB with a base-256
// size field — the first byte of the 12-byte field carries bit 0x80 and the
// remaining eleven are big-endian. The walker read the field as latin1 and
// rejected anything but octal, so a valid volume tar with one such member
// never earned its marker. 0xff marks a negative size; a value above the
// Number.MAX_SAFE_INTEGER ceiling is not a walkable member. New file only;
// the octal path stays byte-identical and pinned by the walker tests.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { TarWalker } from '../../backup/verify-backup.mjs';

const BLOCK = 512;

/**
 * One tar header block with a hand-built size field. The checksum is computed
 * the way the walker verifies it: the 512-byte sum with bytes 148-155 read as
 * 0x20, stored as six octal digits, NUL, a space. `sizeBytes` are the raw
 * twelve bytes of the field (offsets 124-135).
 */
function headerWithSize(sizeBytes, name = 'big.bin') {
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, 'latin1');
  header.write('0000644', 100, 'latin1');
  header.write('0000000', 108, 'latin1');
  header.write('0000000', 116, 'latin1');
  Buffer.from(sizeBytes).copy(header, 124);
  header.write('00000000000 ', 136, 'latin1');
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += (i >= 148 && i < 156) ? 0x20 : header[i];
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return header;
}

/** The base-256 encoding: top bit set, eleven big-endian bytes. */
function base256Size(value) {
  const bytes = [0x80, ...Buffer.alloc(11)];
  for (let i = 11; value > 0n && i >= 1; i -= 1) {
    bytes[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return bytes;
}

/** The octal encoding the existing walker tests use: digit characters, NUL, a space. */
function octalSize(value) {
  const digits = value.toString(8).padStart(11, '0').split('').map(c => c.charCodeAt(0));
  return digits.concat([0x00, 0x20]);
}

// DW-2.1: a 2^33 size field, pushed alone: the walker accepts it and promises
// to skip the whole body. Fails on base, which says "size field is not octal".
test('a base-256 size of 2^33 is walked with its size and skip', () => {
  const walker = new TarWalker();
  walker.push(headerWithSize(base256Size(8589934592n)));
  assert.equal(walker.error, null, `the header must walk clean: ${walker.error}`);
  assert.equal(walker.lastEntry.size, 8589934592);
  assert.equal(walker.skip, 8589934592, 'the promised body is what still must be skipped');
});

// DW-2.2: a base-256 size of 1000 inside a complete small tar (1000-byte body,
// its padding block, the two trailing zero blocks) walks one entry.
test('a base-256 size of 1000 inside a complete small tar walks one entry', () => {
  const header = headerWithSize(base256Size(1000n), 'a.txt');
  const body = Buffer.alloc(Math.ceil(1000 / BLOCK) * BLOCK);
  Buffer.alloc(1000).fill(0x61).copy(body);
  const tar = Buffer.concat([header, body, Buffer.alloc(BLOCK), Buffer.alloc(BLOCK)]);
  const walker = new TarWalker();
  walker.push(tar);
  assert.deepEqual(walker.end(), { ok: true, entries: 1 });
});

// DW-2.3: a 0xff first byte names the negative-size error; a field whose value
// is >= 2^53 names the too-large one. Both stop the walk on the header block.
test('a negative base-256 size field is a named error', () => {
  const bytes = base256Size(0n);
  bytes[0] = 0xff;
  const walker = new TarWalker();
  walker.push(headerWithSize(bytes));
  assert.equal(walker.error, 'size field is negative at byte 0');
});

test('a base-256 size at 2^53 is too large to walk', () => {
  const walker = new TarWalker();
  walker.push(headerWithSize(base256Size(2n ** 53n)));
  assert.equal(walker.error, 'size field is too large at byte 0');
});

// Edge case: 0x80 plus eleven zero bytes is a base-256 size of zero.
test('a base-256 field of all zeros is size 0', () => {
  const walker = new TarWalker();
  walker.push(headerWithSize(base256Size(0n)));
  assert.equal(walker.error, null, `${walker.error}`);
  assert.equal(walker.lastEntry.size, 0);
  assert.equal(walker.skip, 0);
});

// The octal path stays byte-identical: an octal field carrying a non-octal
// digit is still "not octal"; a plain small octal size still walks.
test('an octal field with a non-octal digit is still "not octal"', () => {
  const walker = new TarWalker();
  walker.push(headerWithSize('19'.padStart(11, '0').split('').map(c => c.charCodeAt(0)).concat([0x20])));
  assert.equal(walker.error, 'size field is not octal at byte 0');
});

test('a small octal size still walks', () => {
  const walker = new TarWalker();
  walker.push(headerWithSize(octalSize(512)));
  assert.equal(walker.error, null, `${walker.error}`);
  assert.equal(walker.lastEntry.size, 512);
});

// A base-256-sized archive through the gzip round trip the verifier performs
// (the sync path): the same walk, compressed.
test('a base-256 tar member survives the gzip round trip', () => {
  const header = headerWithSize(base256Size(512n), 'one.bin');
  const tar = Buffer.concat([header, Buffer.alloc(BLOCK), Buffer.alloc(BLOCK)]);
  const walker = new TarWalker();
  walker.push(gunzipSync(gzipSync(tar)));
  assert.deepEqual(walker.end(), { ok: true, entries: 1 });
});
