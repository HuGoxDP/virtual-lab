// scripts/test/selfhost-report-ho1l.test.mjs
//
// HO1l Phase 1 (DEBT -42, -43, -44, -45, -26, -55): interrupt and failure
// reporting. -42: an interrupted up spawns no log dump. -43: a smoke spawn
// error reaches the step detail. -44: a down spawn failure names the error
// (not "exited null"), and a later removeDir failure does not mask it.
// -45: an editor stack's cleanup hint names SELFCHECK_EDITOR_SOURCE.
// -26: why() shows both stderr and stdout tails. -55: the stray // File:
// comment is gone. All tests fail on the base before the fix.
//
// node --test, fake exec/git/probe/sleep - no Docker, no network.

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { editorSourceHint, runCheck, why } from '../selfhost-check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..', '..');

function tinyTar(name, content) {
  const BLOCK = 512;
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, 'latin1');
  header.write('0000644', 100, 'latin1');
  header.write('0000000', 108, 'latin1');
  header.write('0000000', 116, 'latin1');
  header.write(content.length.toString(8).padStart(11, '0') + ' ', 124, 'latin1');
  header.write('00000000000 ', 136, 'latin1');
  header.write('        ', 148, 'latin1');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
  const body = Buffer.alloc(Math.ceil(content.length / BLOCK) * BLOCK);
  Buffer.from(content).copy(body);
  return Buffer.concat([header, body, Buffer.alloc(BLOCK), Buffer.alloc(BLOCK)]);
}

function makeBackup(dir) {
  mkdirSync(path.join(dir, 'volumes'), { recursive: true });
  writeFileSync(path.join(dir, 'db.sql.gz'), gzipSync('CREATE TABLE scenarios (id int);\n'));
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ createdAt: '2026-11-30T00:00:00Z' }));
  writeFileSync(path.join(dir, 'volumes', 'archives.tar.gz'), gzipSync(tinyTar('a.txt', 'hi')));
  return dir;
}

function harness({ onCall = () => {}, override = () => null } = {}) {
  const lock = mkdtempSync(path.join(os.tmpdir(), 'vl-lock-'));
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vl-tmp-'));
  const seen = [];
  const lines = [];
  let rows = 0;
  let backedUpRows = null;

  const exec = (cmd, args, opts = {}) => {
    const line = [cmd, ...args].join(' ');
    seen.push(line);
    onCall(line);
    const forced = override(line);
    if (forced) return forced;
    if (cmd === 'git' && args[0] === 'clone') {
      const cloneDir = args[args.length - 1];
      mkdirSync(cloneDir, { recursive: true });
      writeFileSync(path.join(cloneDir, '.env.example'), readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8'));
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'docker' && args.includes('psql')) {
      const sql = args.join(' ');
      if (/insert/i.test(sql)) rows += 1;
      else if (/delete/i.test(sql)) rows = 0;
      else if (/select/i.test(sql)) return { status: 0, stdout: rows + '\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'docker' && args.includes('run')) {
      if (args.includes('restore.mjs')) { rows = backedUpRows ?? 0; return { status: 0, stdout: 'restore done\n', stderr: '' }; }
      const mount = args[args.indexOf('-v') + 1];
      const hostDir = mount.slice(0, mount.lastIndexOf(':'));
      mkdirSync(hostDir, { recursive: true });
      makeBackup(path.join(hostDir, '2026-11-30T00-00-00Z'));
      backedUpRows = rows;
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'npm' && args[0] === 'run') return { status: 0, stdout: '7 passed (2.1s)\n', stderr: '' };
    return { status: 0, stdout: 'abc1234\n', stderr: '' };
  };

  const probe = async () => ({ status: 200, body: { status: 'ok', db: 'connected', build: { version: '1.0.0' } } });
  const log = l => lines.push(l);
  const cleanup = () => {
    rmSync(lock, { recursive: true, force: true });
    rmSync(tmpRoot, { recursive: true, force: true });
  };
  return { lock, tmpRoot, seen, lines, exec, probe, log, cleanup };
}

test('DW-1.1 an abort + failed up: no docker compose logs spawn; failed=interrupted (DEBT -42)', async () => {
  const controller = new AbortController();
  const h = harness({
    onCall: line => { if (line.includes(' up -d --build')) controller.abort(); },
    override: line => (line.includes(' up -d --build') ? { status: 1, stdout: '', stderr: '' } : null),
  });
  try {
    const run = await runCheck({
      lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
      probe: h.probe, signal: controller.signal,
    });
    assert.equal(run.failed, 'interrupted');
    assert.ok(run.steps.some(s => s.name === 'up'), 'the up step is still recorded');
    const logSpawns = h.seen.filter(l => l.includes('logs') && l.includes('--tail'));
    assert.equal(logSpawns.length, 0, 'an interrupted up must not spawn a log dump: ' + JSON.stringify(logSpawns));
  } finally { h.cleanup(); }
});

test('DW-1.2 a smoke with a spawn error: the detail names the error message (DEBT -43)', async () => {
  const h = harness({
    override: line => {
      if (line.includes('smoke')) return { status: null, error: new Error('spawnSync npm ETIMEDOUT'), stdout: '  1) a > b\n' };
      return null;
    },
  });
  try {
    const run = await runCheck({
      lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
      probe: h.probe,
    });
    assert.equal(run.failed, 'smoke');
    const smokeStep = run.steps.find(s => s.name === 'smoke');
    assert.ok(smokeStep.detail.includes('ETIMEDOUT'), 'the spawn error must reach the detail: ' + JSON.stringify(smokeStep.detail));
  } finally { h.cleanup(); }
});

test('DW-1.3a a down with status null + error ENOENT: detail has "failed: ENOENT", not "exited null" (DEBT -44)', async () => {
  const h = harness({
    override: line => {
      if (line.includes('down -v')) return { status: null, error: new Error('ENOENT') };
      return null;
    },
  });
  try {
    const run = await runCheck({
      lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
      probe: h.probe,
    });
    const teardownStep = run.steps.find(s => s.name === 'teardown');
    assert.ok(teardownStep, 'the teardown step must be present');
    assert.ok(teardownStep.detail.includes('ENOENT'), 'the detail must name the spawn error: ' + JSON.stringify(teardownStep.detail));
    assert.ok(!teardownStep.detail.includes('exited null'), 'the detail must not say "exited null": ' + JSON.stringify(teardownStep.detail));
  } finally { h.cleanup(); }
});

test('DW-1.3b a down with status 2: the detail says "exited 2" (DEBT -44)', async () => {
  const h = harness({
    override: line => {
      if (line.includes('down -v')) return { status: 2, stdout: '', stderr: '' };
      return null;
    },
  });
  try {
    const run = await runCheck({
      lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
      probe: h.probe,
    });
    const teardownStep = run.steps.find(s => s.name === 'teardown');
    assert.ok(teardownStep.detail.includes('exited 2'), 'the detail must say "exited 2": ' + JSON.stringify(teardownStep.detail));
  } finally { h.cleanup(); }
});

test('DW-1.3c down ok, removeDir throws: detail has the removeDir error (DEBT -44, plan amendment D2b)', async () => {
  // Plan amendment: a down failure plus a throwing removeDir cannot happen —
  // HO1f3 skips removeDir when down fails (the clone is kept for manual
  // cleanup). Case (a): down spawn failure -> ENOENT (DW-1.3a).
  // Case (b): down ok + removeDir throws -> EPERM text only (this test).
  let removeDirCalled = false;
  const h = harness({});
  const run = await runCheck({
    lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
    probe: h.probe,
    removeDir: dir => {
      removeDirCalled = true;
      throw new Error('EPERM: operation not permitted');
    },
  });
  assert.ok(removeDirCalled, 'down ok: removeDir must be called');
  const teardownStep = run.steps.find(s => s.name === 'teardown');
  assert.ok(teardownStep, 'teardown step must be present when removeDir throws');
  assert.ok(teardownStep.detail.includes('EPERM'), 'the removeDir failure must appear: ' + JSON.stringify(teardownStep.detail));
  h.cleanup();
});

test('DW-1.4 editorSourceHint: editor+source gives the hint line; no editor gives null (DEBT -45)', () => {
  const hint = editorSourceHint({ editor: true, editorSource: 'D:/ed' });
  assert.ok(hint.includes('SELFCHECK_EDITOR_SOURCE'), 'the hint must name the env var: ' + hint);
  assert.ok(hint.includes('D:/ed'), 'the hint must name the source dir: ' + hint);
  assert.equal(editorSourceHint({ editor: false }), null, 'no editor gives null');
  assert.equal(editorSourceHint({ editor: true }), null, 'editor without a source gives null');
});

test('DW-1.5 why(): both stderr and stdout tails appear; empty input gives empty string (DEBT -26)', () => {
  const both = why({ stderr: ' Container x Running\n', stdout: 'FAIL volumes\n' });
  assert.ok(both.includes('Container x Running'), 'stderr tail must appear: ' + JSON.stringify(both));
  assert.ok(both.includes('FAIL volumes'), 'stdout tail must appear: ' + JSON.stringify(both));
  assert.equal(why({}), '', 'no error, no streams gives empty string');
  const stdoutOnly = why({ stdout: 'some stdout tail' });
  assert.ok(stdoutOnly.includes('some stdout tail'));
});

test('DW-1.6 the stray "// File: selfhost-check.mjs" comment is removed (DEBT -55)', () => {
  const src = readFileSync(path.join(HERE, '..', 'selfhost-check.mjs'), 'utf8');
  assert.ok(!src.includes('// File: selfhost-check.mjs'), 'the stray File comment must be gone');
});
