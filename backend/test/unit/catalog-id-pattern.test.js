// backend/test/unit/catalog-id-pattern.test.js
//
// AC-36 (3), BH1-P1 phase 3: a catalog id created through POST /api/catalog is a
// slug before it reaches any query. Helper-level test; no Postgres, no HTTP.

const test = require('node:test');
const assert = require('node:assert/strict');

const { scenarioIdProblem, SCENARIO_ID_PATTERN } = require('../../catalog-input');

test('AC-36 (3) scenarioIdProblem accepts catalog slugs', async t => {
  await t.test('valid slugs are unchanged (null problem)', () => {
    for (const id of ['solar-system', 'ab', 'a1', 'lab-1', 'x'.repeat(100)]) {
      assert.equal(scenarioIdProblem(id), null, id);
      assert.ok(SCENARIO_ID_PATTERN.test(id), id);
    }
  });

  await t.test('invalid ids are refused with a message naming id', () => {
    for (const id of [
      'Lab 1', 'Моя', 'A-b', 'a', '', 'x'.repeat(101), 42, null, undefined, {},
      '-leading', 'under_score',
    ]) {
      const problem = scenarioIdProblem(id);
      assert.equal(typeof problem, 'string', String(id));
      assert.match(problem, /^id /, String(id));
    }
  });

  await t.test('a non-string is refused, not coerced', () => {
    assert.notEqual(scenarioIdProblem(123), null);
    assert.notEqual(scenarioIdProblem(['solar-system']), null);
  });
});
