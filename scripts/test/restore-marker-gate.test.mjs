// scripts/test/restore-marker-gate.test.mjs
//
// HO1k Phase 1 (DEBT -46/-59): restore.mjs's read-back gate must accept only a
// *regular file* marker — a directory named `verified` (which the verifier's
// settleMarker never produces, its writeFileSync failing on a dir) is not a
// backup the verifier proved readable, so it is refused with its own named
// first line. A valid empty-file marker still passes. New file only.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RESTORE = path.join(ROOT, 'backup', 'restore.mjs');

/**
 * A temp backup root holding one backup dir named `name`. `marker` decides
 * what the `verified` entry is: 'file' (empty regular file), 'dir' (an empty
 * directory) or 'none'. The manifest names no volumes, so a green gate reaches
 * the dry-run listing, which exits 0 without --yes.
 */
function backup(name, marker) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vl-restore-gate-'));
  const dir = path.join(root, name);
  mkdirSync(dir);
  writeFileSync(path.join(dir, 'db.sql.gz'), gzipSync('CREATE TABLE scenarios (id int);\n'));
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
    createdAt: '2026-11-25T00:00:00Z',
    database: { name: 'virtual_lab', host: 'database', port: 5432 },
    volumes: [],
  }));
  if (marker === 'file') writeFileSync(path.join(dir, 'verified'), '');
  else if (marker === 'dir') mkdirSync(path.join(dir, 'verified'));
  return { root, name };
}

function run(root, name) {
  const res = spawnSync(process.execPath, [RESTORE, name], {
    encoding: 'utf8',
    env: { ...process.env, BACKUP_DIR: root },
  });
  assert.ifError(res.error);
  return res;
}

// DW-1.1: a `verified/` directory is refused, named
test('a backup whose verified marker is a directory is refused, named', () => {
  const { root, name } = backup('2026-11-25T00-00-00Z', 'dir');
  try {
    const res = run(root, name);
    assert.equal(res.status, 1, `expected exit 1: stdout=${res.stdout} stderr=${res.stderr}`);
    assert.ok(res.stderr.includes('is not a regular file'),
      `the refusal must name the marker: ${res.stderr}`);
    assert.ok(!res.stdout.includes('dry run'), 'the refusal comes before the dry-run listing');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// DW-1.2: an empty-file marker with a valid manifest reaches the dry run
test('a valid empty-file marker reaches the dry-run output', () => {
  const { root, name } = backup('2026-11-25T00-00-00Z', 'file');
  try {
    const res = run(root, name);
    assert.equal(res.status, 0, `expected exit 0: stderr=${res.stderr}`);
    assert.match(res.stdout, /dry run/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// DW-1.3 (first line): the missing-marker refusal is unchanged
test('a backup without any verified entry is refused as before', () => {
  const { root, name } = backup('2026-11-25T00-00-00Z', 'none');
  try {
    const res = run(root, name);
    assert.equal(res.status, 1, `expected exit 1: stdout=${res.stdout} stderr=${res.stderr}`);
    assert.ok(res.stderr.includes('has no \'verified\' marker'),
      `the missing-marker line must stay: ${res.stderr}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
