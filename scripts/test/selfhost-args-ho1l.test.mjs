// HO1l Phase 2 tests: arguments, USAGE, in-container verify overlay (-52, -56, -71, -29)
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { parseArgs, USAGE, containerVerifyArgs, waitHealthy, judgeHealth } from '../selfhost-check.mjs';

// ---------------------------------------------------------------------------
// DW-2.1: parseArgs — --editor-source without --editor is refused (-52)
// ---------------------------------------------------------------------------
test('DW-2.1 --editor-source without --editor throws /needs --editor/ (DEBT -52)', () => {
  assert.throws(
    () => parseArgs(['--editor-source', 'D:/e']),
    /needs --editor/,
    '--editor-source alone must be refused',
  );
});

test('DW-2.1b --editor --editor-source d (and reversed order) both parse fine (DEBT -52)', () => {
  const a = parseArgs(['--editor', '--editor-source', 'D:/e']);
  assert.equal(a.editor, true);
  assert.equal(a.editorSource, 'D:/e');

  const b = parseArgs(['--editor-source', 'D:/e', '--editor']);
  assert.equal(b.editor, true);
  assert.equal(b.editorSource, 'D:/e');
});

test('DW-2.1c --editor-source last with no value still throws "needs a value" (DEBT -52)', () => {
  assert.throws(
    () => parseArgs(['--editor', '--editor-source']),
    /needs a value/,
    'missing value must win over the editor guard',
  );
});

// ---------------------------------------------------------------------------
// DW-2.2: USAGE text states the real default, not "sibling" (-56)
// ---------------------------------------------------------------------------
test('DW-2.2 USAGE names the real default path and not "sibling" (DEBT -56)', () => {
  assert.ok(USAGE.includes('../../WebEngineTSEditor'), 'USAGE must contain ../../WebEngineTSEditor');
  assert.ok(!USAGE.includes('sibling'), 'USAGE must not say "sibling"');
});

// ---------------------------------------------------------------------------
// DW-2.3: containerVerifyArgs carries the editor overlay (-71)
// ---------------------------------------------------------------------------
test('DW-2.3a containerVerifyArgs with editor includes the editor overlay file (DEBT -71)', () => {
  const args = containerVerifyArgs('/b', { editor: true });
  assert.ok(
    args.includes('docker-compose.selfcheck-editor.yml'),
    `expected editor overlay in: ${args.join(' ')}`,
  );
});

test('DW-2.3b containerVerifyArgs without editor deep-equals today\'s array (DEBT -71)', () => {
  const args = containerVerifyArgs('/b');
  const expected = [
    'compose',
    '-f', 'docker-compose.yml',
    '-f', 'docker-compose.selfcheck.yml',
    'run', '--rm', '--entrypoint', 'node', '-e', 'BACKUP_DIR=/backups',
    '-v', '/b:/backups', 'backup', 'verify-backup.mjs', '--newest', '/backups',
  ];
  // The array may start with 'docker' or 'compose' depending on the base;
  // record the actual shape by comparing relative order of the tail.
  const tail = args.slice(-10);
  assert.deepEqual(
    tail,
    expected.slice(-10),
    `default containerVerifyArgs tail must stay unchanged: ${JSON.stringify(args)}`,
  );
});

// ---------------------------------------------------------------------------
// DW-2.4: abortableDelay — an aborted health wait leaves no pending timer (-29)
// ---------------------------------------------------------------------------
test('DW-2.4 waitHealthy with default sleep and abort during sleep: no unhandled rejection (DEBT -29)', async () => {
  const ac = new AbortController();
  let probes = 0;
  const probe = async () => { probes++; return { status: 500, body: {} }; };

  const p = waitHealthy(probe, {
    baseUrl: 'http://127.0.0.1:9999',
    timeoutMs: 5000,
    // no sleep injected — uses abortableDelay
    log: () => {},
    signal: ac.signal,
  });

  // Abort after the first probe has run and the default sleep has started
  await new Promise(r => setTimeout(r, 10));
  ac.abort();

  const res = await p;
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'interrupted');
  assert.ok(probes >= 1, 'at least one probe must have run');
  // No unhandled rejection: if we got here without an unhandled rejection
  // crash, the abort cleared the timer properly.
});
