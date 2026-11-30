// scripts/test/verify-backup-zero-padding.test.mjs
//
// HO1e2 (AC-27, U-9): the stream verifier accepts exactly the trailing data
// `gunzipSync` accepts — a valid gzip member followed by zero bytes verifies —
// and changes nothing else. Matrix: dump and archive × three member sizes ×
// six padding lengths × both import paths (DW-1.1/DW-1.2), boundary-exact
// shapes under the test-only chunk knobs (DW-1.3), negatives that must fail
// identically in both paths with no marker (DW-1.4), and a first-write error
// hang guard (DW-1.7). Fixtures are built in os.tmpdir() and removed after.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { verifyBackup, verifyBackupStream } from '../../backup/verify-backup.mjs';
import * as lib from '../lib/verify-backup.mjs';

const BLOCK = 512;
const PADS = [0, 100, 65535, 65536, 70000, 200000];
const TIMEOUT = 20000;
const SQL = 'CREATE TABLE t (id int);\n';

/** A tar with one file entry, built by hand (same shape as the Phase-3 oracle). */
function tinyTar(name, content) {
  const bodyBytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, 'latin1');
  header.write('0000644', 100, 'latin1');
  header.write('0000000', 108, 'latin1');
  header.write('0000000', 116, 'latin1');
  header.write(`${bodyBytes.length.toString(8).padStart(11, '0')} `, 124, 'latin1');
  header.write('00000000000 ', 136, 'latin1');
  header.write('        ', 148, 'latin1');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  const body = Buffer.alloc(Math.ceil(bodyBytes.length / BLOCK) * BLOCK);
  bodyBytes.copy(body);
  return Buffer.concat([header, body, Buffer.alloc(BLOCK), Buffer.alloc(BLOCK)]);
}

function tmp() {
  return mkdtempSync(path.join(os.tmpdir(), 'vl-zeropad-'));
}

function zeros(n) {
  return Buffer.alloc(n);
}

function writeManifest(dir, volumes = []) {
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ createdAt: '2026-11-30T00:00:00Z', volumes }));
}

/** A backup dir whose dump and archive are both good; one file gets replaced per case. */
function backupDir() {
  const dir = tmp();
  mkdirSync(path.join(dir, 'volumes'), { recursive: true });
  writeFileSync(path.join(dir, 'db.sql.gz'), gzipSync(SQL));
  writeManifest(dir);
  writeFileSync(path.join(dir, 'volumes', 'archives.tar.gz'), gzipSync(tinyTar('a.txt', 'hello')));
  return dir;
}

const LOCATIONS = [
  { name: 'dump', file: dir => path.join(dir, 'db.sql.gz') },
  { name: 'archive', file: dir => path.join(dir, 'volumes', 'archives.tar.gz') },
];

// --- member builders (each returns one gzipped member Buffer) ----------------

/** Small member: the padding starts inside the first 64 KiB read chunk. */
function smallDumpMember() {
  return gzipSync(SQL);
}
function smallArchiveMember() {
  return gzipSync(tinyTar('a.txt', 'hello'));
}

/**
 * Member whose compressed length is exactly 65536, so the padding starts at
 * the 64 KiB read-chunk boundary. Level 0 stores, so the output is
 * 18 + k + 5 per 65535-byte block and grows monotonically in k — search k.
 */
function storedKFor(target) {
  const base = gzipSync(randomBytes(1), { level: 0 }).length - 1;
  const guess = target - base;
  for (let k = Math.max(1, guess - 8); k <= guess + 8; k += 1) {
    if (gzipSync(randomBytes(k), { level: 0 }).length === target) return k;
  }
  throw new Error(`no stored payload makes the gzip length ${target}`);
}

function exactDumpMember() {
  const k = storedKFor(65536);
  // Same inflated length k as the searched random payload, so the stored
  // output is exactly 65536 too — and it still names a table.
  const content = Buffer.concat([Buffer.from(SQL), randomBytes(k - SQL.length)]);
  const gz = gzipSync(content, { level: 0 });
  assert.equal(gz.length, 65536);
  return gz;
}

function exactArchiveMember() {
  // A tar is a multiple of 512 bytes, which level 0 can never land on 65536,
  // so search a fixed random body size under default compression: with the
  // body drawn once, the output grows ~1 byte per input byte and crosses
  // every length in the window.
  const R = randomBytes(70000);
  const len = s => gzipSync(tinyTar('f.bin', R.subarray(0, s))).length;
  for (let s = 65100; s <= 65700; s += 1) {
    const gz = gzipSync(tinyTar('f.bin', R.subarray(0, s)));
    if (gz.length === 65536) return gz;
  }
  throw new Error('no archive member hits compressed length 65536');
}

/** ~1 MiB-inflated compressible member: the padding starts after the first chunk. */
function bigDumpMember() {
  const gz = gzipSync(SQL + randomBytes(1 << 20).toString('hex'));
  assert.ok(gz.length > 65536, 'padding must start after the first read chunk');
  return gz;
}
function bigArchiveMember() {
  const gz = gzipSync(tinyTar('big.bin', SQL + randomBytes(1 << 20).toString('hex')));
  assert.ok(gz.length > 65536, 'padding must start after the first read chunk');
  return gz;
}

const BUILDERS = {
  dump: { small: smallDumpMember, exact64k: exactDumpMember, big: bigDumpMember },
  archive: { small: smallArchiveMember, exact64k: exactArchiveMember, big: bigArchiveMember },
};
const SIZES = ['small', 'exact64k', 'big'];
const memberCache = new Map();
function member(loc, size) {
  const key = `${loc}/${size}`;
  if (!memberCache.has(key)) memberCache.set(key, BUILDERS[loc][size]());
  return memberCache.get(key);
}

// --- DW-1.1 / DW-1.2 ----------------------------------------------------------

describe('DW-1.1/DW-1.2: member + N zero bytes verifies identically (sync, stream, lib-stream)', () => {
  for (const loc of LOCATIONS) {
    for (const size of SIZES) {
      test(`${loc.name} member (${size}) x N in {${PADS.join(',')}}`, { timeout: TIMEOUT }, async () => {
        const gz = member(loc.name, size);
        for (const n of PADS) {
          const dir = backupDir();
          try {
            writeFileSync(loc.file(dir), Buffer.concat([gz, zeros(n)]));
            const sync = verifyBackup(dir);
            assert.ok(sync.ok, `sync not ok at N=${n}: ${sync.error}`);
            assert.ok(existsSync(path.join(dir, 'verified')), `marker missing after sync at N=${n}`);
            const streamed = await verifyBackupStream(dir);
            assert.deepStrictEqual(streamed, sync, `stream != sync at N=${n}`);
            assert.ok(existsSync(path.join(dir, 'verified')), `marker missing after stream at N=${n}`);
            const viaLib = await lib.verifyBackupStream(dir);
            assert.deepStrictEqual(viaLib, sync, `lib stream != sync at N=${n}`);
            assert.ok(existsSync(path.join(dir, 'verified')), `marker missing after lib stream at N=${n}`);
          } finally {
            rmSync(dir, { recursive: true, force: true });
          }
        }
      });
    }
  }

  test('the lib re-exports the same function objects', () => {
    assert.equal(lib.verifyBackupStream, verifyBackupStream);
    assert.equal(lib.verifyBackup, verifyBackup);
  });
});

// --- DW-1.3 -------------------------------------------------------------------

describe('DW-1.3: zero run ending exactly on a 16-byte read boundary', () => {
  const KNOBS = [{ highWaterMark: 16 }, { highWaterMark: 16, chunkSize: 64 }];
  const TAILS = ['second member', '0xff garbage'];
  for (const knobs of KNOBS) {
    for (const tail of TAILS) {
      test(`${JSON.stringify(knobs)} + ${tail}`, { timeout: TIMEOUT }, async () => {
        const gz = gzipSync(SQL);
        const z = 16 - (gz.length % 16); // zeros ending exactly on a 16-byte boundary
        const tailBuf = tail === 'second member' ? gzipSync('CREATE TABLE u (id int);\n') : Buffer.from([0xff]);
        const dir = backupDir();
        try {
          writeFileSync(path.join(dir, 'db.sql.gz'), Buffer.concat([gz, zeros(z), tailBuf]));
          const sync = verifyBackup(dir);
          assert.ok(sync.ok, `sync not ok: ${sync.error}`);
          const streamed = await verifyBackupStream(dir, knobs);
          assert.deepStrictEqual(streamed, sync);
          const detail = r => r.checks.find(c => c.name === 'dump gunzips').detail;
          // First member only, and the dump bytes detail is equal in both paths.
          assert.equal(detail(streamed), `${Buffer.byteLength(SQL)} bytes of SQL`);
          assert.equal(detail(streamed), detail(sync));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });
    }
  }
});

// --- DW-1.4 (U-9 negatives) ----------------------------------------------------

describe('DW-1.4: negatives fail identically in both paths, no marker', () => {
  // A member with real deflate data, so a cut at byte 20 lands inside it.
  const member = () => gzipSync(SQL + randomBytes(2048).toString('hex'));
  const SHAPES = [
    { name: 'member + 0xff', file: () => Buffer.concat([member(), Buffer.from([0xff])]) },
    { name: 'member + 0x1f', file: () => Buffer.concat([member(), Buffer.from([0x1f])]) },
    { name: '10 zero bytes + member', file: () => Buffer.concat([zeros(10), member()]) },
    { name: 'member cut in its deflate data + 100 zeros', file: () => Buffer.concat([member().subarray(0, 20), zeros(100)]) },
    { name: 'non-gzip file', file: () => Buffer.from('not gzip at all') },
  ];
  for (const loc of LOCATIONS) {
    for (const shape of SHAPES) {
      test(`${loc.name}: ${shape.name}`, { timeout: TIMEOUT }, async () => {
        const dir = backupDir();
        try {
          writeFileSync(loc.file(dir), shape.file());
          const sync = verifyBackup(dir);
          assert.equal(sync.ok, false, 'sync unexpectedly ok');
          assert.ok(!existsSync(path.join(dir, 'verified')), 'marker present after failing sync');
          const streamed = await verifyBackupStream(dir);
          assert.deepStrictEqual(streamed, sync);
          assert.equal(streamed.ok, false);
          assert.ok(!existsSync(path.join(dir, 'verified')), 'marker present after failing stream');
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });
    }
  }

  test('gunzip error on the very first write (0xff-only, highWaterMark 16) resolves — no hang', { timeout: TIMEOUT }, async () => {
    const dir = backupDir();
    try {
      writeFileSync(path.join(dir, 'db.sql.gz'), Buffer.alloc(64, 0xff));
      const sync = verifyBackup(dir);
      const streamed = await verifyBackupStream(dir, { highWaterMark: 16 });
      assert.deepStrictEqual(streamed, sync);
      assert.equal(streamed.ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
