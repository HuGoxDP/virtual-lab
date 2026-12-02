// scripts/test/restore-hint-cmd.test.mjs
//
// HO1k Phase 1 (DEBT -69): the "verify it first" hint is POSIX single-quoted,
// which cmd.exe does not understand — a spaced name pasted into cmd.exe
// splits at the space. When the name needed quoting, one extra line tells the
// Windows admin to write it in double quotes instead. The two POSIX lines
// stay byte-identical (restore-hint-quoting.test.mjs pins them). New file only.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RESTORE = path.join(ROOT, 'backup', 'restore.mjs');

/** Spawn restore.mjs against an unverified backup in a temp BACKUP_DIR. */
function refusal(name) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vl-restore-cmd-'));
  try {
    mkdirSync(path.join(root, name));
    const res = spawnSync(process.execPath, [RESTORE, name], {
      encoding: 'utf8',
      env: { ...process.env, BACKUP_DIR: root },
    });
    assert.ifError(res.error);
    return res;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// DW-1.3: a spaced name carries the cmd.exe line in its own quotes
test('a spaced name adds a cmd.exe line with double quotes', () => {
  const name = '2026 11 25';
  const res = refusal(name);
  assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.ok(res.stderr.includes('(cmd.exe: write the name in double quotes: "2026 11 25")'),
    `the cmd.exe line must name the quoted form: ${res.stderr}`);
});

// DW-1.3: a plain timestamp name stays byte-identical to the base hint
test('a plain name carries no cmd.exe line', () => {
  const name = '2026-11-25T00-00-00Z';
  const res = refusal(name);
  assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.ok(!res.stderr.includes('cmd.exe'),
    `a safe name needs no quoting hint: ${res.stderr}`);
});

// Review amendment 1: the cmd.exe line is printed only when the name contains no `"`
test('a name without a quote never gets a cmd.exe line', () => {
  const name = '2026 11 25';
  const res = refusal(name);
  assert.equal(res.status, 1, `${res.stdout}${res.stderr}`);
  assert.equal((res.stderr.match(/cmd\.exe/g) ?? []).length, 1,
    `exactly one cmd.exe line: ${res.stderr}`);
  assert.ok(!res.stderr.includes('""'), 'no doubled quotes in the hint');
});
