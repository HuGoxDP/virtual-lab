// scripts/test/selfhost-interrupt-message.test.mjs
//
// HO1j (MS-2, AC-18, AC-26 wiring, U-8): a rejection of the injected `sleep`
// is never swallowed. `waitHealthy` rejects with the SAME error object with
// and without a `signal` (on the base the signal path resolved it into
// another loop, DEBT D-20261124T1857Z-32), a synchronously throwing sleep
// too. The abort listener is still added BEFORE `sleep()` runs — the order
// that keeps "abort -> interrupted" true when the sleep rejects on that very
// signal — and is removed exactly once on every exit (resolve, abort, reject,
// sync throw), so the per-second loop cannot accumulate listeners (DEBT -34).
// An abort still ends `interrupted`, with no wall-clock assertion (DEBT -33),
// and a rejection arriving a tick after the abort is handled, never an
// unhandledRejection. The new `interruptMessage` names the temp folder the
// admin must delete before `up` and is exactly `manualTeardownCommand` after
// it. The isMain block has no test seam, so its wiring (clone target before
// the clone child, upStarted before the up child, editor reaching the
// message) is checked statically (DW-1.6). DW-1.5: an abort together with a
// non-zero child status is `interrupted` — never a named step failure — in
// the backup run, the restore child, `npm ci`, `playwright install` and the
// smoke. `node --test`, fake exec/git/probe/sleep — no Docker, no network,
// no real signals.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { COMPOSE_INTERPOLATED, interruptMessage, manualTeardownCommand, runCheck, waitHealthy, why } from '../selfhost-check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..', '..');

// ─── DW-1.1 (AC-18): the rejection reaches the caller, same object ───

test('waitHealthy: a rejecting sleep rejects with the same error, with and without a signal (DW-1.1)', async () => {
  const err = new Error('sleep exploded');
  const probe = async () => ({ status: 503 });
  const opts = { baseUrl: 'http://x', timeoutMs: 2500, sleep: () => Promise.reject(err), log: () => {} };
  // No signal: the base already propagates — pinned so U-8 cannot change it.
  await assert.rejects(waitHealthy(probe, opts), thrown => thrown === err);
  // With a signal: the base swallowed this into yet another loop iteration.
  await assert.rejects(waitHealthy(probe, { ...opts, signal: new AbortController().signal }), thrown => thrown === err);
});

test('waitHealthy: a sleep that throws synchronously rejects with the same error too (DW-1.1)', async () => {
  const err = new Error('sleep threw');
  const boom = () => { throw err; };
  const probe = async () => ({ status: 503 });
  const opts = { baseUrl: 'http://x', timeoutMs: 2500, sleep: boom, log: () => {} };
  await assert.rejects(waitHealthy(probe, opts), thrown => thrown === err);
  await assert.rejects(waitHealthy(probe, { ...opts, signal: new AbortController().signal }), thrown => thrown === err);
});

// ─── DW-1.2 (DEBT -34): adds equal removes on every exit ───

/** A counting stand-in for AbortSignal (same shape as selfhost-listener-count.test.mjs). */
function countingSignal() {
  const emitter = new EventEmitter();
  return {
    aborted: false,
    addCount: 0,
    removeCount: 0,
    addEventListener(type, listener) {
      assert.equal(type, 'abort');
      this.addCount += 1;
      emitter.on(type, listener);
    },
    removeEventListener(type, listener) {
      assert.equal(type, 'abort');
      this.removeCount += 1;
      emitter.off(type, listener);
    },
    abort() {
      this.aborted = true;
      emitter.emit('abort');
    },
    liveCount: () => emitter.listenerCount('abort'),
  };
}

import { EventEmitter } from 'node:events';

const healthy = { status: 200, body: { status: 'ok', db: 'connected', build: { version: '1' } } };

test('DW-1.2 resolve: each sleep registers and removes exactly one abort listener', async () => {
  const signal = countingSignal();
  let attempts = 0;
  const probe = async () => { attempts += 1; return attempts < 3 ? { status: 503 } : healthy; };
  const result = await waitHealthy(probe, { baseUrl: 'http://x', sleep: async () => {}, signal, log: () => {} });
  assert.equal(result.ok, true);
  assert.equal(signal.addCount, 2, 'one listener per failing attempt');
  assert.equal(signal.removeCount, signal.addCount, 'no listener may survive the resolve exit');
  assert.equal(signal.liveCount(), 0);
});

test('DW-1.2 abort: the pending listener is removed when the wait is interrupted', async () => {
  const signal = countingSignal();
  let finishSleep;
  const sleep = () => new Promise(resolve => { finishSleep = resolve; });
  const pending = waitHealthy(async () => ({ status: 503 }), {
    baseUrl: 'http://x', timeoutMs: 300_000, sleep, signal, log: () => {},
  });
  await new Promise(resolve => setImmediate(resolve)); // let the first attempt park in the sleep
  assert.equal(typeof finishSleep, 'function', 'the first attempt is parked in the injected sleep');
  assert.equal(signal.addCount, 1);
  signal.abort();
  finishSleep();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'interrupted');
  assert.equal(signal.removeCount, signal.addCount, 'the abort exit must remove its listener too');
  assert.equal(signal.liveCount(), 0);
});

test('DW-1.2 reject: a rejecting sleep removes its listener and rejects with the same error', async () => {
  const signal = countingSignal();
  const err = new Error('sleep rejected');
  await assert.rejects(
    waitHealthy(async () => ({ status: 503 }), {
      baseUrl: 'http://x', timeoutMs: 20_000, sleep: () => Promise.reject(err), signal, log: () => {},
    }),
    thrown => thrown === err,
  );
  assert.equal(signal.addCount, 1, 'the listener was added before sleep() ran');
  assert.equal(signal.removeCount, 1, 'the reject exit must remove the listener');
  assert.equal(signal.liveCount(), 0);
});

test('DW-1.2 sync throw: a sleep that throws synchronously removes its listener and rejects (DEBT -34)', async () => {
  const signal = countingSignal();
  const err = new Error('sleep threw');
  const boom = () => { throw err; };
  await assert.rejects(
    waitHealthy(async () => ({ status: 503 }), {
      baseUrl: 'http://x', timeoutMs: 20_000, sleep: boom, signal, log: () => {},
    }),
    thrown => thrown === err,
  );
  assert.equal(signal.addCount, 1, 'the listener was added before sleep() ran');
  assert.equal(signal.removeCount, 1, 'the synchronous throw must not leak the listener');
  assert.equal(signal.liveCount(), 0);
});

// ─── DW-1.3 (DEBT -33/-35): the abort still wins, and no unhandled rejection ───

test('DW-1.3 an abort during a never-resolving sleep is interrupted, with no wall-clock assertion', async () => {
  const signal = countingSignal();
  let finishSleep;
  const sleep = () => new Promise(resolve => { finishSleep = resolve; });
  const pending = waitHealthy(async () => ({ status: 503 }), {
    baseUrl: 'http://x', timeoutMs: 300_000, sleep, signal, log: () => {},
  });
  await new Promise(resolve => setImmediate(resolve));
  signal.abort();
  finishSleep();
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'interrupted');
});

test('DW-1.3 a sleep that rejects on the abort is still interrupted, not a failure', async () => {
  // The sleep registers its own abort listener AFTER sleepInterruptible's, so
  // our listener settles first and the wait resolves: the reject that follows
  // is a handled no-op. This is the order fact 2 pins.
  const signal = countingSignal();
  const err = new Error('sleep aborted itself');
  const sleep = () => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(err), { once: true });
  });
  const pending = waitHealthy(async () => ({ status: 503 }), {
    baseUrl: 'http://x', timeoutMs: 300_000, sleep, signal, log: () => {},
  });
  await new Promise(resolve => setImmediate(resolve)); // the first attempt parks in the sleep
  signal.abort(); // the sleep rejects on this very signal — our listener settles first
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'interrupted');
});

test('DW-1.3 a rejection one tick after the abort raises no unhandledRejection', async () => {
  const unhandled = [];
  const onUnhandled = err => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const signal = countingSignal();
    const err = new Error('late rejection');
    let finishSleep;
    const sleep = () => new Promise((resolve, reject) => { finishSleep = { resolve, reject }; });
    const pending = waitHealthy(async () => ({ status: 503 }), {
      baseUrl: 'http://x', timeoutMs: 300_000, sleep, signal, log: () => {},
    });
    await new Promise(resolve => setImmediate(resolve));
    signal.abort(); // resolves the wait and removes the listener
    const result = await pending;
    assert.equal(result.reason, 'interrupted');
    finishSleep.reject(err); // arrives after the wait already resolved
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.deepEqual(unhandled, [], `the late rejection must be handled, got: ${unhandled.map(e => e?.message)}`);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

// ─── DW-1.4 (AC-18): interruptMessage's two shapes ───

test('interruptMessage: before up, one line naming the temp folder and the clone, no docker (DW-1.4)', () => {
  // path.join, never a literal separator: the suite runs on Windows too.
  const workdir = path.join(os.tmpdir(), 'vl-selfcheck-abc123');
  const cloneDir = path.join(workdir, 'app');
  const msg = interruptMessage({ cloneDir, upStarted: false, https: false });
  assert.equal(msg.includes('\n'), false, 'exactly one line');
  assert.ok(msg.includes(cloneDir), 'the clone dir is named');
  assert.ok(msg.includes(path.dirname(cloneDir)), 'the folder to delete is named');
  assert.equal(path.dirname(cloneDir), workdir, 'the folder to delete is the mkdtemp dir, the clone is its child');
  assert.equal(msg.includes('docker'), false, 'nothing was started: no compose command exists yet');
  // https cannot matter before up: no overlay was ever passed to a child.
  assert.equal(interruptMessage({ cloneDir, upStarted: false, https: true }), msg);
  // The defaults are the pre-up shape.
  assert.equal(interruptMessage({ cloneDir }), msg);
});

test('interruptMessage: after up it is exactly manualTeardownCommand, https/editor overlays included (DW-1.4)', () => {
  const cloneDir = path.join(os.tmpdir(), 'vl-selfcheck-abc123', 'app');
  for (const https of [false, true]) {
    assert.equal(interruptMessage({ cloneDir, upStarted: true, https }), manualTeardownCommand({ https, cloneDir }));
  }
  assert.equal(interruptMessage({ cloneDir, upStarted: true, editor: true }), manualTeardownCommand({ editor: true, cloneDir }));
  assert.equal(interruptMessage({ cloneDir, upStarted: true, https: true, editor: true }),
    manualTeardownCommand({ https: true, editor: true, cloneDir }));
  // The post-up text carries the same overlays the up carried, so `down -v` covers what was started.
  const httpsOn = interruptMessage({ cloneDir, upStarted: true, https: true });
  assert.ok(httpsOn.includes('docker-compose.https.yml'));
  const editorOn = interruptMessage({ cloneDir, upStarted: true, editor: true });
  assert.ok(editorOn.includes('docker-compose.selfcheck-editor.yml'));
});

// ─── DW-1.6: the isMain wiring, statically (no test seam exists) ───

test('isMain wiring: the clone target is set before the clone child, upStarted before the up child, editor reaches interruptMessage (DW-1.6)', () => {
  const src = readFileSync(path.join(HERE, '..', 'selfhost-check.mjs'), 'utf8');
  const main = src.slice(src.indexOf('const isMain ='));
  assert.ok(main.includes('if (isMain)'), 'the isMain block was found in the source');

  // The git wrapper: the target exists before the clone child runs.
  const gitStart = main.indexOf('git: (cmd, args, childOpts)');
  assert.notEqual(gitStart, -1, 'runCheck gets a git wrapper');
  const gitBlock = main.slice(gitStart, main.indexOf('exec: (cmd, args, childOpts)'));
  assert.ok(gitBlock.includes("args[0] === 'clone'"), 'the target comes from the clone line');
  assert.ok(gitBlock.includes('upStarted: false'), 'the clone does not imply a started stack');
  const setTarget = gitBlock.indexOf('teardownTarget = {');
  const spawnClone = gitBlock.indexOf('runCommand(');
  assert.ok(setTarget !== -1 && spawnClone !== -1 && setTarget < spawnClone,
    'the clone target must be set BEFORE the clone child runs');

  // The exec wrapper: upStarted flips before the up child runs.
  const execStart = main.indexOf('exec: (cmd, args, childOpts)');
  assert.notEqual(execStart, -1, 'runCheck gets an exec wrapper');
  const execBlock = main.slice(execStart, main.indexOf('});', execStart));
  assert.ok(execBlock.includes("args.includes('up')"), 'the wrapper watches the up child');
  const flagUp = execBlock.indexOf('upStarted: true');
  const spawnUp = execBlock.indexOf('runCommand(');
  assert.ok(flagUp !== -1 && spawnUp !== -1 && flagUp < spawnUp,
    'upStarted must flip BEFORE the up child runs');

  // command(): prints from the moment the clone dir exists, and never names a
  // temp folder the teardown already removed.
  const commandStart = main.indexOf('command: () => {');
  assert.notEqual(commandStart, -1, 'installSignalHandlers gets a command() closure');
  const commandBlock = main.slice(commandStart, main.indexOf('const result = await runCheck'));
  assert.ok(commandBlock.includes('interruptMessage('), 'the second signal prints interruptMessage');
  assert.match(commandBlock, /interruptMessage\(\{[^}]*editor: opts\.editor/, 'the editor overlay must reach the message');
  assert.ok(commandBlock.includes('existsSync(path.dirname('), 'the pre-up path checks the clone dir still exists');
  assert.ok(commandBlock.includes('!teardownTarget.upStarted'), 'the existence guard applies only before up');
});

// ─── DW-1.5 (DEBT -35): abort + non-zero status in every step ───

/** Same hand-built tar as selfhost-check.test.mjs: headers with valid checksums. */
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

/** A backup directory that passes verifyBackup (same shape as the green-run tests). */
function makeBackup(dir) {
  mkdirSync(path.join(dir, 'volumes'), { recursive: true });
  writeFileSync(path.join(dir, 'db.sql.gz'), gzipSync('CREATE TABLE scenarios (id int);\n'));
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ createdAt: '2026-11-23T00:00:00Z' }));
  writeFileSync(path.join(dir, 'volumes', 'archives.tar.gz'), gzipSync(tinyTar('a.txt', 'hi')));
  return dir;
}

/**
 * The green-run harness (copied from selfhost-interrupt.test.mjs, never
 * imported from a test file), with `onCall` fired on every exec — a test
 * aborts the signal from inside it, the way a real Ctrl+C lands while a child
 * is running — and `override` making that same child return the way a terminal
 * SIGINT leaves it (status 130, or null + SIGINT).
 */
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
      else if (/select/i.test(sql)) return { status: 0, stdout: `${rows}\n`, stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'docker' && args.includes('run')) {
      if (args.includes('restore.mjs')) { rows = backedUpRows ?? 0; return { status: 0, stdout: 'restore done\n', stderr: '' }; }
      const mount = args[args.indexOf('-v') + 1];
      const hostDir = mount.slice(0, mount.lastIndexOf(':'));
      mkdirSync(hostDir, { recursive: true });
      makeBackup(path.join(hostDir, '2026-11-23T00-00-00Z'));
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

test('DW-1.5 abort + non-zero child in the backup run, the restore child, npm ci, playwright install and smoke is interrupted, with teardown', async () => {
  const cases = [
    ['the backup run', 'BACKUP_RUN_ONCE=1', { status: 130, stdout: '', stderr: '' }],
    ['the restore child', 'restore.mjs', { status: null, signal: 'SIGINT', stdout: '', stderr: '' }],
    ['npm ci', 'npm ci', { status: 130, stdout: '', stderr: '' }],
    ['playwright install', 'playwright install', { status: 130, stdout: '', stderr: '' }],
    ['the smoke', '--silent smoke', { status: 130, stdout: '', stderr: '' }],
  ];
  for (const [label, abortOn, result] of cases) {
    const controller = new AbortController();
    const h = harness({
      onCall: line => { if (line.includes(abortOn)) controller.abort(); },
      override: line => (line.includes(abortOn) ? result : null),
    });
    try {
      const run = await runCheck({
        lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
        probe: h.probe, signal: controller.signal,
      });
      assert.equal(run.failed, 'interrupted', `${label}: the abort must win over the non-zero status`);
      assert.equal(h.seen.filter(l => l.startsWith('docker update') || l.includes('down -v')).length, 2, `${label}: both teardown commands run`);
      // Snapshot before cleanup: the temp dir is gone when the run returns.
      assert.deepEqual(readdirSync(h.tmpRoot), [], `${label}: the temp dir is gone`);
    } finally { h.cleanup(); }
  }
});
// ─── DW-2.1–DW-2.4 (AC-17, HO1b3): the failed verify child's own words ───
// The runCheck harness above is used as-is (copied, never imported): only the
// `override` seam and a wrapping `exec` feed it the verifier's streams.

test('DW-2.1 a chatty compose: the failed in-container verify detail names the reason, not the progress line; teardown ran', async () => {
  const chatty = { status: 1, stdout: 'FAIL volumes\nnot verified: X\n', stderr: ' Container VLCheckDatabase  Running\n' };
  const h = harness({ override: line => (line.includes('verify-backup.mjs') ? chatty : null) });
  try {
    const run = await runCheck({
      lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
      probe: h.probe, verifyInContainer: true,
    });
    assert.equal(run.failed, 'backup');
    const backup = run.steps.find(s => s.name === 'backup');
    assert.equal(backup.ok, false);
    assert.ok(backup.detail.includes('not verified: X'), `detail must name the verifier's reason: ${backup.detail}`);
    // The reason comes LAST: even with a chatty compose, the verifier's
    // "not verified:" line is the tail of the detail, not its head.
    assert.equal(backup.detail.endsWith('not verified: X'), true, `the reason must be the detail's tail, not compose's progress line: ${backup.detail}`);
    assert.equal(h.seen.filter(l => l.startsWith('docker update') || l.includes('down -v')).length, 2, 'both teardown commands run');
    assert.deepEqual(readdirSync(h.tmpRoot), [], 'the temp dir is gone');
  } finally { h.cleanup(); }
});

test('DW-2.2 the detail is the stderr tail when stdout is empty, why() when both are empty, and error.message when set', async () => {
  const cases = [
    ['stderr only', { status: 1, stdout: '', stderr: 'Container VLCheckDatabase  Stopped\n' }, (d) => d.includes('Container VLCheckDatabase  Stopped')],
    ['both empty', { status: 2, stdout: '', stderr: '' }, (d, res) => d === why(res)],
    ['spawn error', { status: null, stdout: '', stderr: '', error: new Error('spawn docker ENOENT') }, (d) => d.includes('spawn docker ENOENT')],
    ['error plus output', { status: 1, stdout: 'not verified: Y\n', stderr: '', error: new Error('timed out') }, (d) => d.includes('timed out') && d.includes('not verified: Y')],
  ];
  for (const [label, child, check] of cases) {
    const h = harness({ override: line => (line.includes('verify-backup.mjs') ? child : null) });
    try {
      const run = await runCheck({
        lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
        probe: h.probe, verifyInContainer: true,
      });
      assert.equal(run.failed, 'backup', label);
      const detail = run.steps.find(s => s.name === 'backup').detail;
      assert.ok(check(detail, child), `${label}: detail=${JSON.stringify(detail)}`);
    } finally { h.cleanup(); }
  }
});

test('DW-2.3 a 10 000-character stdout is capped at 300 characters and keeps the not verified line', async () => {
  const child = { status: 1, stdout: `${'x'.repeat(10_000)}\nnot verified: X\n`, stderr: ' Container VLCheckDatabase  Running\n' };
  const h = harness({ override: line => (line.includes('verify-backup.mjs') ? child : null) });
  try {
    const run = await runCheck({
      lock: h.lock, tmpRoot: h.tmpRoot, exec: h.exec, git: h.exec, log: h.log, sleep: async () => {},
      probe: h.probe, verifyInContainer: true,
    });
    const detail = run.steps.find(s => s.name === 'backup').detail;
    assert.ok(detail.length <= 300, `detail capped at 300, got ${detail.length}`);
    assert.ok(detail.includes('not verified: X'), `the cap keeps the end of stdout: ${detail.slice(-60)}`);
  } finally { h.cleanup(); }
});

test('DW-2.4 the verify child env is an object with PATH (any case) and none of the COMPOSE_INTERPOLATED names (fact 11)', async () => {
  const saved = {};
  for (const name of COMPOSE_INTERPOLATED) { saved[name] = process.env[name]; process.env[name] = 'host-value'; }
  let verifyOpts = null;
  const h = harness({});
  try {
    const exec = (cmd, args, opts = {}) => {
      if ([cmd, ...args].join(' ').includes('verify-backup.mjs')) verifyOpts = opts;
      return h.exec(cmd, args, opts);
    };
    await runCheck({
      lock: h.lock, tmpRoot: h.tmpRoot, exec, git: h.exec, log: h.log, sleep: async () => {},
      probe: h.probe, verifyInContainer: true,
    });
    assert.ok(verifyOpts && typeof verifyOpts.env === 'object' && verifyOpts.env !== null, 'env must be an object');
    assert.ok(Object.keys(verifyOpts.env).some(k => k.toUpperCase() === 'PATH'), 'PATH (any case) is present');
    for (const name of COMPOSE_INTERPOLATED) assert.equal(name in verifyOpts.env, false, `${name} must be scrubbed`);
  } finally {
    for (const name of COMPOSE_INTERPOLATED) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; }
    h.cleanup();
  }
});
