// backend/test/unit/catalog-put-label.test.js
//
// AC-36 (4), BH1-P1 phase 4: a PUT that changes a scenario's category and leaves
// `categoryLabel` out (an author always does, a moderator may) keeps `category_label`
// in step with the category's own label. An explicit `categoryLabel` still wins.
// Helper-level test with a stubbed `db`; no Postgres.

const test = require('node:test');
const assert = require('node:assert/strict');

const { needsLabelSync, syncCategoryLabel } = require('../../routes/catalog-admin');

/** A transaction double that records every statement and answers by SQL text. */
function stubDb(answers = []) {
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      for (const [pattern, answer] of answers) {
        if (sql.includes(pattern)) return answer;
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

test('AC-36 (4) needsLabelSync only fires when the caller left the label out', async t => {
  await t.test('a category with no label syncs (author and label-less moderator)', () => {
    assert.equal(needsLabelSync('biology', undefined), true);
    assert.equal(needsLabelSync('biology', null), false, 'an explicit null is not "left out"');
  });

  await t.test('an explicit categoryLabel wins, and no category change never syncs', () => {
    assert.equal(needsLabelSync('biology', 'Біологія'), false, 'DW-4.2 explicit label wins');
    assert.equal(needsLabelSync(undefined, undefined), false, 'no category change writes nothing');
  });
});

test('AC-36 (4) syncCategoryLabel copies the category label onto the row (DW-4.1)', async () => {
  const db = stubDb([
    ['FROM categories', { rows: [{ label: 'Біологія' }], rowCount: 1 }],
    ['UPDATE scenarios SET category_label', { rowCount: 1 }],
  ]);

  await syncCategoryLabel(db, 'solar-system', 'biology');

  const select = db.queries.find(q => q.sql.includes('FROM categories'));
  assert.ok(select, 'reads the category label');
  assert.deepEqual(select.params, ['biology']);

  const update = db.queries.find(q => q.sql.includes('UPDATE scenarios SET category_label'));
  assert.ok(update, 'writes the label back to the scenario');
  assert.deepEqual(update.params, ['solar-system', 'Біологія']);
});

test('AC-36 (4) syncCategoryLabel leaves the row untouched without a category row', async () => {
  const db = stubDb([
    ['FROM categories', { rows: [], rowCount: 0 }],
  ]);

  await syncCategoryLabel(db, 'solar-system', 'not-yet-created');

  assert.equal(
    db.queries.some(q => q.sql.includes('UPDATE scenarios')),
    false,
    'no category label to copy, so no write'
  );
});
