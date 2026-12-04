// backend/test/unit/bulk-live-key.test.js
//
// AC-36 (1), BH1-P1 phase 1: the bulk actions that write (`set-category`, `delete`)
// re-read the caller's key inside their transaction, so a key revoked while the
// request was in flight writes nothing. Stubbed `db.query`; no Postgres.

const test = require('node:test');
const assert = require('node:assert/strict');

const { ACTIONS } = require('../../routes/bulk');

const REVOKED = { rows: [{ revoked_at: new Date() }] };
const LIVE = { rows: [{ revoked_at: null }] };

/** A transaction double that records every statement and answers by SQL text. */
function stubDb(answers) {
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      for (const [pattern, answer] of answers) {
        if (sql.includes(pattern)) return typeof answer === 'function' ? answer(sql, params) : answer;
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

const isKeyRead = sql => sql.includes('FROM publish_keys');
const wrote = (queries, verb) => queries.some(q => q.sql.trim().startsWith(verb));

test('AC-36 (1) bulk delete re-checks the key', async t => {
  await t.test('a revoked key is 403 "Ключ відкликано" and no DELETE is issued', async () => {
    const db = stubDb([['FROM publish_keys', REVOKED], ['DELETE FROM scenarios', { rowCount: 1 }]]);

    await assert.rejects(
      ACTIONS.delete(db, { role: 'moderator', keyId: 7, label: 'mia' }, 'solar-system'),
      err => err.status === 403 && err.message === 'Ключ відкликано'
    );

    assert.ok(isKeyRead(db.queries[0].sql), 'the key is the first statement of the transaction');
    assert.equal(wrote(db.queries, 'DELETE'), false, 'a revoked key must not delete');
    assert.equal(db.queries.length, 1);
  });

  await t.test('a live key deletes', async () => {
    const db = stubDb([['FROM publish_keys', LIVE], ['DELETE FROM scenarios', { rowCount: 1 }]]);

    await ACTIONS.delete(db, { role: 'moderator', keyId: 7, label: 'mia' }, 'solar-system');

    assert.ok(isKeyRead(db.queries[0].sql));
    assert.equal(wrote(db.queries, 'DELETE'), true);
  });
});

test('AC-36 (1) bulk set-category re-checks the key', async t => {
  await t.test('a revoked key is 403 "Ключ відкликано" and no UPDATE is issued', async () => {
    const db = stubDb([
      ['FROM publish_keys', REVOKED],
      ['FROM categories', { rows: [{ label: 'Біологія' }], rowCount: 1 }],
      ['UPDATE scenarios', { rowCount: 1 }],
    ]);

    await assert.rejects(
      ACTIONS['set-category'](db, { role: 'moderator', keyId: 7, label: 'mia' }, 'solar-system', { category: 'biology' }),
      err => err.status === 403 && err.message === 'Ключ відкликано'
    );

    assert.ok(isKeyRead(db.queries[0].sql), 'the key is the first statement of the transaction');
    assert.equal(wrote(db.queries, 'UPDATE'), false, 'a revoked key must not update');
    assert.equal(db.queries.length, 1);
  });

  await t.test('a live key sets the category', async () => {
    const db = stubDb([
      ['FROM publish_keys', LIVE],
      ['FROM categories', { rows: [{ label: 'Біологія' }], rowCount: 1 }],
      ['UPDATE scenarios', { rowCount: 1 }],
    ]);

    await ACTIONS['set-category'](db, { role: 'moderator', keyId: 7, label: 'mia' }, 'solar-system', { category: 'biology' });

    assert.ok(isKeyRead(db.queries[0].sql));
    assert.equal(wrote(db.queries, 'UPDATE'), true);
  });
});

test('AC-36 (1) the bootstrap principal (keyId null) reaches no key query', async () => {
  for (const [action, args] of [
    ['delete', []],
    ['set-category', [{ category: 'biology' }]],
  ]) {
    const db = stubDb([
      ['FROM categories', { rows: [{ label: 'Біологія' }], rowCount: 1 }],
      ['DELETE FROM scenarios', { rowCount: 1 }],
      ['UPDATE scenarios', { rowCount: 1 }],
    ]);

    await ACTIONS[action](db, { role: 'moderator', keyId: null, label: 'bootstrap' }, 'solar-system', ...args);

    assert.equal(db.queries.some(q => isKeyRead(q.sql)), false, `${action} must not read publish_keys for the bootstrap`);
    assert.ok(db.queries.length >= 1);
  }
});
