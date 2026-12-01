// scripts/test/selfhost-incontainer-detail.test.mjs
//
// HO1j D6 (HO1b3, AC-17, U-8): when the opt-in in-container verify child fails,
// the `backup` step's detail must name the verifier's own line ("not verified:
// …"), not compose's progress chatter on stderr, and the spawned child's env
// must stay scrubbed of compose-interpolated names. These tests drive
// `runCheck` through an injected exec/git/probe harness (no Docker, no git, no
// network). The harness, `run`, `tinyTar` and `writeBackup` helpers are copied
// from `selfhost-incontainer-verify.test.mjs` and extended here (own copy) with
// `verifyResult`, which pins one exact result object for the verify child.
// `node --test`.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { COMPOSE_INTERPOLATED, containerVerifyArgs, parseArgs, runCheck, why } from '../selfhost-check.mjs';
import { VERIFIED_MARKER } from '../lib/verify-backup.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, '..', 'selfhost-check.mjs');
const BACKUP_NAME = '2026-11-23T00-00-00Z';

/** One file entry tar with a valid checksum — the verifier needs headers only. */
function tinyTar(name, content) {
  const BLOCK = 512;
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, 'latin1');
  header.write('0000644', 100, 'latin1');
  header.write('0000000', 108, 'latin1');
  header.write('0000000', 116, 'latin1');
  header.write(`${content.length.toString(8).padStart(11, '0')} `, 124, 'latin1');
  header.write('00000000000 ', 136, 'latin1');
  header.write('        ', 148, 'latin1');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  const body = Buffer.alloc(Math.ceil(content.length / BLOCK) * BLOCK);
  Buffer.from(content).copy(body);
  return Buffer.concat([header, body, Buffer.alloc(BLOCK), Buffer.alloc(BLOCK)]);
}

/** `invalid: true` makes db.sql.gz non-gzip: the host verifier would refuse it. */
function writeBackup(dir, { invalid = false } = {}) {
  mkdirSync(path.join(dir, 'volumes'), { recursive: true });
  writeFileSync(path.join(dir, 'db.sql.gz'),
    invalid ? Buffer.from('not a gzip stream\n') : gzipSync('CREATE TABLE scenarios (id int);\n'));
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ createdAt: '2026-11-23T00:00:00Z' }));
  writeFileSync(path.join(dir, 'volumes', 'archives.tar.gz'), gzipSync(tinyTar('a.txt', 'hi')));
}

/**
 * A green run over fake children. `verifyMode` decides what the in-container
 * verifier does: green (status 0 + marker), no-marker (status 0, no marker),
 * fail (status 1 with a verifier message), spawn-fail (status null + error),
 * abort (aborts the injected controller, then status 130).
 *
 * This copy adds `verifyResult`: when set, the verify child returns that exact
 * object (its status/stdout/stderr/error decide the step), overriding `verifyMode`
 * — so a test pins one child answer and inspects the `backup` step's detail.
 */
function harness({ verifyMode = 'green', verifyResult = null, invalidHostBackup = false, controller = null } = {}) {
  const lock = mkdtempSync(path.join(os.tmpdir(), 'vl-lock-'));
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vl-tmp-'));
  const calls = [];
  const lines = [];
  let rows = 0;
  let backedUpRows = null;
  let backupHostDir = null;
  let verifyIndex = -1;
  let verifyArgs = null;
  let verifyOpts = null;
  let cloneDir = null;

  const exec = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, opts, line: [cmd, ...args].join(' ') });
    if (cmd === 'git' && args[0] === 'clone') {
      cloneDir = args[args.length - 1];
      mkdirSync(cloneDir, { recursive: true });
      writeFileSync(path.join(cloneDir, '.env.example'), readFileSync(path.join(HERE, '..', '..', '.env.example'), 'utf8'));
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'docker' && args.includes('psql')) {
      const sql = args.join(' ');
      if (/insert/i.test(sql)) rows += 1;
      else if (/delete/i.test(sql)) rows = 0;
      else if (/select/i.test(sql)) return { status: 0, stdout: `${rows}\n`, stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'docker' && args.includes('run')) {
      if (args.includes('verify-backup.mjs')) {
        verifyIndex = calls.length - 1;
        verifyArgs = args;
        verifyOpts = opts;
        if (verifyResult) return verifyResult;
        if (verifyMode === 'abort') {
          controller?.abort();
          return { status: 130, stdout: '', stderr: '' };
        }
        if (verifyMode === 'fail') {
          return { status: 1, stdout: 'not verified: volume archive archives.tar.gz is unreadable\n', stderr: '' };
        }
        if (verifyMode === 'spawn-fail') {
          return { status: null, stdout: '', stderr: '', error: new Error('spawn docker ENOENT') };
        }
        if (verifyMode === 'no-marker') {
          return { status: 0, stdout: `newest backup: ${BACKUP_NAME}\n`, stderr: '' };
        }
        writeFileSync(path.join(backupHostDir, BACKUP_NAME, VERIFIED_MARKER), '');
        return { status: 0, stdout: `newest backup: ${BACKUP_NAME}\n`, stderr: '' };
      }
      if (args.includes('restore.mjs')) {
        rows = backedUpRows ?? 0;
        return { status: 0, stdout: 'restore done\n', stderr: '' };
      }
      const mount = args[args.indexOf('-v') + 1];
      backupHostDir = mount.slice(0, mount.lastIndexOf(':'));
      writeBackup(path.join(backupHostDir, BACKUP_NAME), { invalid: invalidHostBackup });
      backedUpRows = rows;
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'npm' && args[0] === 'run') return { status: 0, stdout: '7 passed (2.1s)\n', stderr: '' };
    return { status: 0, stdout: 'abc1234\n', stderr: '' };
  };

  const probe = async () => ({ status: 200, body: { status: 'ok', db: 'connected', build: { version: '1.0.0' } } });
  const cleanup = () => {
    rmSync(lock, { recursive: true, force: true });
    rmSync(tmpRoot, { recursive: true, force: true });
  };
  return {
    lock, tmpRoot, calls, exec, probe, cleanup,
    log: line => lines.push(line), lines,
    cloneDir: () => cloneDir, backupHostDir: () => backupHostDir,
    verifyIndex: () => verifyIndex, verifyArgs: () => verifyArgs, verifyOpts: () => verifyOpts,
  };
}

const run = (h, extra = {}) => runCheck({
  lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log,
  sleep: async () => {}, probe: h.probe, ...extra,
});

// ── DW-2.1 (AC-17): a failed verify names the verifier's line, not compose ──

test('DW-2.1 a failed child keeps compose progress AND the verifier line; both teardown commands run', async () => {
  const child = {
    status: 1,
    stdout: 'FAIL volumes\nnot verified: X\n',
    stderr: ' Container VLCheckDatabase  Running\n',
  };
  const h = harness({ verifyResult: child });
  try {
    const result = await run(h, { verifyInContainer: true });
    assert.equal(result.ok, false);
    assert.equal(result.failed, 'backup');
    const backupStep = result.steps.find(s => s.name === 'backup');
    assert.equal(backupStep.ok, false);
    assert.ok(backupStep.detail.includes('not verified: X'), `detail ${JSON.stringify(backupStep.detail)} lacks the verifier line`);
    assert.equal(h.calls.some(c => c.line.includes('docker update --restart=no')), true, 'the stop teardown ran');
    assert.equal(h.calls.some(c => c.line.includes('down -v')), true, 'the down -v teardown ran');
  } finally { h.cleanup(); }
});

// ── DW-2.2: stdout empty → stderr tail; both empty → why(child); error → message ──

test('DW-2.2 stdout empty reports the stderr tail; both empty falls back to why(child); an error names its message', async () => {
  const stderrOnly = harness({ verifyResult: { status: 1, stdout: '   ', stderr: 'compose progress\nreal reason line\n' } });
  const bothEmpty = { status: 1, stdout: '', stderr: '' };
  const bothEmptyH = harness({ verifyResult: bothEmpty });
  const errored = harness({ verifyResult: { status: null, stdout: '', stderr: '', error: new Error('spawn docker ENOENT') } });
  try {
    const a = await run(stderrOnly, { verifyInContainer: true });
    assert.equal(a.failed, 'backup');
    const aDetail = a.steps.find(s => s.name === 'backup').detail;
    assert.ok(aDetail.includes('real reason line'), `expected the stderr tail, got ${JSON.stringify(aDetail)}`);

    const b = await run(bothEmptyH, { verifyInContainer: true });
    assert.equal(b.failed, 'backup');
    const bDetail = b.steps.find(s => s.name === 'backup').detail;
    assert.equal(bDetail, why(bothEmpty), 'both streams empty → the why(child) fallback (exit status/signal, no printed tail)');

    const c = await run(errored, { verifyInContainer: true });
    assert.equal(c.failed, 'backup');
    assert.ok(c.steps.find(s => s.name === 'backup').detail.includes('ENOENT'), 'the spawn error message reaches the detail');
  } finally { stderrOnly.cleanup(); bothEmptyH.cleanup(); errored.cleanup(); }
});

// ── DW-2.3: a 10 000-char stdout is capped at 300, keeping the last line ──

test('DW-2.3 a 10 000-character stdout is capped at 300 chars and keeps the last line', async () => {
  const stdout = 'A'.repeat(10_000) + '\nnot verified: X\n';
  const h = harness({ verifyResult: { status: 1, stdout, stderr: '' } });
  try {
    const result = await run(h, { verifyInContainer: true });
    assert.equal(result.failed, 'backup');
    const detail = result.steps.find(s => s.name === 'backup').detail;
    assert.ok(detail.length <= 300, `detail is ${detail.length} chars, must be <= 300`);
    assert.ok(detail.includes('not verified: X'), 'the last stdout line survives the cut');
  } finally { h.cleanup(); }
});

// ── DW-2.4 (env clause, fact 11): the verify child env is an object with PATH, no COMPOSE_INTERPOLATED ──

test('DW-2.4 the verify child env is an object with PATH and none of COMPOSE_INTERPOLATED, even when exported in the parent', async () => {
  const exported = new Map();
  for (const name of COMPOSE_INTERPOLATED) {
    exported.set(name, process.env[name]);
    process.env[name] = 'exported-secret-value';
  }
  const h = harness();
  try {
    const result = await run(h, { verifyInContainer: true });
    assert.equal(result.ok, true, `failed at ${result.failed}`);
    const env = h.verifyOpts().env;
    assert.equal(typeof env, 'object', 'the spawned child carries an env object');
    assert.ok(env !== null, 'the child env must not be null');
    assert.ok(
      Object.keys(env).some(k => k.toUpperCase() === 'PATH'),
      `the child env must export PATH (any case); keys: ${Object.keys(env).join(',')}`
    );
    for (const name of COMPOSE_INTERPOLATED) {
      assert.equal(name in env, false, `${name} must not reach the verify child despite being exported in the parent`);
    }
  } finally {
    for (const [name, value] of exported) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    h.cleanup();
  }
});

