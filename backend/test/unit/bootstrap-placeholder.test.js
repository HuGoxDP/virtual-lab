// backend/test/unit/bootstrap-placeholder.test.js
//
// AC-36 (2), BH1-P1 phase 2: the documented placeholder `ADMIN_TOKEN` is refused
// outright, so it can never be the moderator credential of a deployed platform.
// The pool is stubbed; no Postgres.

const test = require('node:test');
const assert = require('node:assert/strict');

const { pool } = require('../../db');
const { authenticate, bootstrapPlaceholderError, bootstrapToken, bootstrapTokenWarning } = require('../../auth');

const PLACEHOLDER = 'change-me-before-deploying';
const REAL = 'a'.repeat(40);

function fakeRes() {
  const res = {};
  res.status = code => { res.statusCode = code; return res; };
  res.json = body => { res.body = body; return res; };
  res.set = () => res;
  return res;
}

/** Runs `authenticate` against a request double, with `pool.query` stubbed. */
async function authenticateWith(token, ip) {
  const original = pool.query;
  const calls = [];
  pool.query = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [] }; // no personal key matches
  };
  try {
    const req = {
      secure: true,
      ip,
      headers: { authorization: `Bearer ${token}` },
      get(name) { return this.headers[name.toLowerCase()]; },
    };
    const res = fakeRes();
    let passed = false;
    await authenticate(req, res, () => { passed = true; });
    return { req, res, passed, calls };
  } finally {
    pool.query = original;
  }
}

/** Runs `fn` with ADMIN_TOKEN temporarily set (or deleted when `value` is undefined). */
async function withToken(value, fn) {
  const original = process.env.ADMIN_TOKEN;
  try {
    if (value === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = value;
    return await fn();
  } finally {
    if (original === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = original;
  }
}

test('AC-36 (2) the placeholder ADMIN_TOKEN yields no principal', async t => {
  await t.test('Bearer change-me-before-deploying is 403 and never a principal', async () => {
    await withToken(PLACEHOLDER, async () => {
      const { req, res, passed } = await authenticateWith(PLACEHOLDER, '203.0.113.11');
      assert.equal(passed, false);
      assert.equal(req.principal, undefined);
      assert.equal(res.statusCode, 403);
    });
  });

  await t.test('the placeholder is treated as unset', async () => {
    await withToken(PLACEHOLDER, () => {
      assert.equal(bootstrapToken(), '');
      assert.equal(bootstrapTokenWarning(), null, 'the placeholder error replaces the not-set warning');
    });
  });
});

test('AC-36 (2) bootstrapPlaceholderError names ADMIN_TOKEN', async t => {
  await t.test('non-null for the placeholder, one line naming the variable', async () => {
    await withToken(PLACEHOLDER, () => {
      const error = bootstrapPlaceholderError();
      assert.equal(typeof error, 'string');
      assert.match(error, /ADMIN_TOKEN/);
      assert.equal(error.includes('\n'), false, 'exactly one startup error line');
    });
  });

  await t.test('null for a real token and for an unset one', async () => {
    await withToken(REAL, () => assert.equal(bootstrapPlaceholderError(), null));
    await withToken(undefined, () => assert.equal(bootstrapPlaceholderError(), null));
  });
});

test('AC-36 (2) a real token still resolves to the bootstrap moderator', async () => {
  await withToken(REAL, async () => {
    const { req, passed } = await authenticateWith(REAL, '203.0.113.12');
    assert.equal(passed, true);
    assert.deepEqual(req.principal, { role: 'moderator', keyId: null, label: 'bootstrap' });
  });
});
