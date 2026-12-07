// backend/test/unit/lti-add-registration-order.test.js — BH1-DP (MS-3 AC-39, DEBT -cr7).
//
// replacementNotice is not exported, so the re-run notice is driven through main()
// with injected `io.out`. New file only (test guard): helpers are local copies.
//
// A re-run with the same deployment ids in a different order changes the saved order,
// so it must NOT print "Запис уже збережений без змін."; it must report the order change.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { main } = require('../../scripts/lti-add-registration');

const MOODLE = 'https://m.example';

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

function existingRow(overrides = {}) {
  return {
    issuer: MOODLE,
    clientId: 'c1',
    deploymentIds: ['alpha', 'beta'],
    authLoginUrl: `${MOODLE}/mod/lti/auth.php`,
    authTokenUrl: `${MOODLE}/mod/lti/token.php`,
    jwksUri: `${MOODLE}/mod/lti/certs.php`,
    ...overrides,
  };
}

/** --from-moodle defaults produce the same endpoints as existingRow(). */
function argsInOrder(ids) {
  const argv = ['--from-moodle', MOODLE, '--client-id', 'c1'];
  for (const id of ids) argv.push('--deployment-id', id);
  return argv;
}

test('same deployment ids in a different order reports a change, not "already saved"', async () => {
  const before = existingRow({ deploymentIds: ['alpha', 'beta'] });
  const store = stubStore(before);
  const out = recorder();
  const code = await main(argsInOrder(['beta', 'alpha']), { store, out, err: recorder() });
  assert.equal(code, 0);
  assert.ok(!/Запис уже збережений без змін\./.test(out.text()),
    `a reordered set is a change; got: ${out.text()}`);
  assert.match(out.text(), /порядок/,
    `the notice must report the deployment-id order change: ${out.text()}`);
  assert.equal(store.written.length, 1);
  assert.deepEqual(store.written[0].deploymentIds, ['beta', 'alpha']);
});

test('identical deployment-id order still reports already-saved', async () => {
  const before = existingRow({ deploymentIds: ['alpha', 'beta'] });
  const store = stubStore(before);
  const out = recorder();
  const code = await main(argsInOrder(['alpha', 'beta']), { store, out, err: recorder() });
  assert.equal(code, 0);
  assert.match(out.text(), /Запис уже збережений без змін\./);
});
