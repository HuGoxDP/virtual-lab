// backend/test/unit/lti-add-registration-p1g.test.js — P1g (MS-2).
//
// Parser hardening and visible re-run for lti-add-registration.js.
// New tests only (test guard). Helpers are local copies — never imported from another test file.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { parseArgs, fromMoodle, main } = require('../../scripts/lti-add-registration');

const MOODLE = 'https://m.example';

function stubStore(existing) {
  const written = [];
  const store = {
    written,
    async saveRegistration(row) { written.push(row); },
    async getRegistration(issuer, clientId) {
      if (existing && existing.issuer === issuer && existing.clientId === clientId) {
        return existing;
      }
      return written.find(r => r.issuer === issuer && r.clientId === clientId) || null;
    },
  };
  return store;
}

/** A writable-stream-shaped recorder: only write(string), nothing else. */
function recorder() {
  const chunks = [];
  return {
    chunks,
    write(s) {
      assert.equal(typeof s, 'string', 'write must receive a string');
      chunks.push(s);
      return true;
    },
    text() { return chunks.join(''); },
  };
}

function baseArgs(extra = []) {
  return [
    '--from-moodle', MOODLE,
    '--client-id', 'c1',
    '--deployment-id', '1',
    ...extra,
  ];
}

function fullArgs(issuer) {
  return [
    '--issuer', issuer, '--client-id', 'c1', '--deployment-id', '1',
    '--auth-login-url', `${issuer}/mod/lti/auth.php`,
    '--auth-token-url', `${issuer}/mod/lti/token.php`,
    '--jwks-uri', `${issuer}/mod/lti/certs.php`,
  ];
}

// ── Phase 1: parser fixes (-64, -65, -66, -67) ─────────────────────────

test('DW-1.1: bare inherited names are unknown flags', () => {
  for (const word of ['constructor', '__proto__', 'toString']) {
    assert.throws(
      () => parseArgs([word, 'x']),
      /unknown flag: /,
      `${word} must be refused as an unknown flag`,
    );
  }
});

test('DW-1.2: an all-empty --deployment-id list exits 2, names the flag, saves nothing', async () => {
  const store = stubStore();
  const err = recorder();
  const code = await main(
    [...baseArgs(), '--deployment-id', ','],
    { store, out: recorder(), err },
  );
  assert.equal(code, 2);
  assert.match(err.text(), /--deployment-id/);
  assert.equal(store.written.length, 0);
});

test('DW-1.3: fromMoodle trims and strips trailing slashes; padded run stores clean endpoints', async () => {
  assert.deepEqual(fromMoodle('  https://m.example/  '), fromMoodle('https://m.example'));

  const store = stubStore();
  const code = await main(
    ['--from-moodle', '  https://m.example/  ', '--client-id', 'c1', '--deployment-id', '1'],
    { store, out: recorder(), err: recorder() },
  );
  assert.equal(code, 0);
  assert.equal(store.written.length, 1);
  assert.equal(store.written[0].authLoginUrl, 'https://m.example/mod/lti/auth.php');
});

test('DW-1.4: --deployment-id a, stores ["a"]; --deployment-id= exits 2', async () => {
  const storeA = stubStore();
  const codeA = await main(
    [...baseArgs(), '--deployment-id', 'a,'],
    { store: storeA, out: recorder(), err: recorder() },
  );
  assert.equal(codeA, 0);
  assert.deepEqual(storeA.written[0].deploymentIds, ['1', 'a']);

  const storeEmpty = stubStore();
  const errEmpty = recorder();
  const codeEmpty = await main(
    [...baseArgs(), '--deployment-id='],
    { store: storeEmpty, out: recorder(), err: errEmpty },
  );
  assert.equal(codeEmpty, 2);
  assert.match(errEmpty.text(), /--deployment-id/);
  assert.equal(storeEmpty.written.length, 0);
});

test('DW-1.5: header comment no longer claims --issuer overrides for a different public host', () => {
  const scriptPath = path.join(__dirname, '..', '..', 'scripts', 'lti-add-registration.js');
  // The header is wrapped prose in // comments: strip the comment markers, then collapse
  // line breaks before looking for the sentence.
  const source = fs
    .readFileSync(scriptPath, 'utf8')
    .replace(/^[ \t]*\/\/[ \t]?/gm, '')
    .replace(/\s+/g, ' ');
  assert.ok(
    !source.includes('overrides it for a Moodle behind a different public host'),
    'the misleading header comment must be gone',
  );
  assert.ok(
    /sub-path issuer on the same host/.test(source) && /share the issuer origin/.test(source),
    'the header must say the issuer is a sub-path issuer on that host and endpoints share its origin',
  );
});

// ── Phase 2: visible re-run (-39, -57) ──────────────────────────────────

function existingRow(overrides = {}) {
  return {
    issuer: MOODLE,
    clientId: 'c1',
    deploymentIds: ['1', '2'],
    authLoginUrl: `${MOODLE}/mod/lti/auth.php`,
    authTokenUrl: `${MOODLE}/mod/lti/token.php`,
    jwksUri: `${MOODLE}/mod/lti/certs.php`,
    ...overrides,
  };
}

test('DW-2.1: re-run over existing row reports removed deployment ids and still saves', async () => {
  const before = existingRow({ deploymentIds: ['1', '2'] });
  const store = stubStore(before);
  const out = recorder();
  const code = await main(
    baseArgs(), // deployment-id 1 only
    { store, out, err: recorder() },
  );
  assert.equal(code, 0);
  assert.match(out.text(), /deployment_id, яких більше немає: 2/);
  assert.equal(store.written.length, 1);
  assert.deepEqual(store.written[0].deploymentIds, ['1']);
});

test('DW-2.2: differing endpoint is reported by db field name', async () => {
  const before = existingRow({ authLoginUrl: `${MOODLE}/old/auth.php` });
  const store = stubStore(before);
  const out = recorder();
  const code = await main(baseArgs(), { store, out, err: recorder() });
  assert.equal(code, 0);
  assert.match(out.text(), /змінено: auth_login_url/);
});

test('DW-2.3: first run has no notice (pre-change lines); rejecting getRegistration fails real run, no save', async () => {
  // first run on an empty stub store → no notice
  const store = stubStore();
  const out = recorder();
  const err = recorder();
  const code = await main(baseArgs(), { store, out, err });
  assert.equal(code, 0);
  assert.equal(err.chunks.length, 0);
  const text = out.text();
  assert.ok(!/вже існує/.test(text), 'first run must not print replacement notice');
  assert.ok(!/яких більше немає/.test(text), 'first run must not print removed ids');
  assert.ok(!/змінено:/.test(text), 'first run must not print changed fields');
  // pre-change shape: saved confirmation lines
  assert.deepEqual(out.chunks, [
    `Реєстрацію збережено: issuer ${MOODLE}, client_id c1\n`,
    'deployment_id: 1\n',
    'Перевірте запуск із Moodle («Select content»). Деталі — docs/self-host.md.\n',
  ]);

  // rejecting getRegistration → the existing failure path (the CLI wrapper answers
  // «failed: …» / exit 1); nothing is saved because the read happens before the write.
  const failingStore = {
    written: [],
    async saveRegistration(row) { this.written.push(row); },
    async getRegistration() { throw new Error('db down'); },
  };
  await assert.rejects(
    () => main(baseArgs(), { store: failingStore, out: recorder(), err: recorder() }),
    /db down/,
  );
  assert.equal(failingStore.written.length, 0);
});

test('DW-2.4: dry-run over an existing row prints the notice and writes nothing', async () => {
  const before = existingRow({ deploymentIds: ['1', '2'] });
  const store = stubStore(before);
  const out = recorder();
  const code = await main([...baseArgs(), '--dry-run'], { store, out, err: recorder() });
  assert.equal(code, 0);
  assert.equal(store.written.length, 0);
  assert.match(out.text(), /Запис для цього issuer і client_id вже існує і буде замінено\./);
  assert.match(out.text(), /deployment_id, яких більше немає: 2/);
  // amendment 1: chunk 0 stays the JSON
  assert.equal(JSON.parse(out.chunks[0]).dryRun, true);
});

test('amendment 2: dry-run getRegistration failure prints message and exits 0, no save', async () => {
  const failingStore = {
    written: [],
    async saveRegistration(row) { this.written.push(row); },
    async getRegistration() { throw new Error('db down'); },
  };
  const out = recorder();
  const err = recorder();
  const code = await main([...baseArgs(), '--dry-run'], { store: failingStore, out, err });
  assert.equal(code, 0);
  assert.equal(failingStore.written.length, 0);
  assert.match(err.text(), /Не вдалося перевірити наявний запис: db down/);
  // still a dry-run: JSON printed
  assert.equal(JSON.parse(out.chunks[0]).dryRun, true);
});

test('identical re-run reports already-saved and still saves', async () => {
  const before = existingRow({ deploymentIds: ['1'] });
  const store = stubStore(before);
  const out = recorder();
  const code = await main(baseArgs(), { store, out, err: recorder() });
  assert.equal(code, 0);
  assert.match(out.text(), /Запис уже збережений без змін\./);
  assert.equal(store.written.length, 1);
});
