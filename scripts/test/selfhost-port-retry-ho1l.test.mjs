// HO1l Phase 3 tests: port probe retry (-37, -50)
import { test } from 'node:test';
import assert from 'node:assert';
import { createServer } from 'node:net';
import { portFree } from '../selfhost-check.mjs';

/**
 * Find a free port by binding port 0, reading the assigned port, then
 * releasing the handle.
 */
async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// DW-3.1: a port released after 50 ms is reported free by the retry (-37)
// Plan amendment #6: release after 50 ms, not 150 ms.
// ---------------------------------------------------------------------------
test('DW-3.1 a listener released after 50 ms: portFree with retries resolves true (DEBT -37)', async () => {
  const port = await freePort();
  const srv = createServer();
  await new Promise((resolve, reject) => {
    srv.listen(port, '0.0.0.0', resolve);
    srv.on('error', reject);
  });
  // Release the holder after 50 ms
  const releaseTimer = setTimeout(() => srv.close(), 50);
  // Retry with enough attempts to cover the 50 ms release window
  const free = await portFree(port, { attempts: 4, delayMs: 100 });
  clearTimeout(releaseTimer);
  assert.equal(free, true, `port ${port} should be free after the holder releases at 50 ms`);
});

// ---------------------------------------------------------------------------
// DW-3.2: a listener held for the whole test → false; sleep called attempts-1 times
// ---------------------------------------------------------------------------
test('DW-3.2 a listener held throughout: portFree returns false, sleep called attempts-1 times (DEBT -50)', async () => {
  const port = await freePort();
  const srv = createServer();
  await new Promise((resolve, reject) => {
    srv.listen(port, '0.0.0.0', resolve);
    srv.on('error', reject);
  });

  let sleepCalls = 0;
  const fakeSleep = async (ms) => { sleepCalls++; };
  const attempts = 3;
  const free = await portFree(port, { attempts, delayMs: 1, sleep: fakeSleep });
  srv.close();

  assert.equal(free, false, 'a held port must be reported busy');
  assert.equal(sleepCalls, attempts - 1, `sleep should be called ${attempts - 1} times, got ${sleepCalls}`);
});

test('DW-3.2b attempts: 1 gives one probe, no sleep (DEBT -50)', async () => {
  const port = await freePort();
  let sleepCalls = 0;
  const fakeSleep = async () => { sleepCalls++; };
  // A free port returns true on the first probe with no sleep
  const free = await portFree(port, { attempts: 1, sleep: fakeSleep });
  assert.equal(free, true, 'a free port should return true on the first probe');
  assert.equal(sleepCalls, 0, 'attempts: 1 must not call sleep');
});

// ---------------------------------------------------------------------------
// DW-3.3: existing port tests stay green (they call portFree(port) with no
// opts — the default attempts: 3 / delayMs: 100 applies, but a truly free
// port returns on the first probe so behaviour is unchanged).
// ---------------------------------------------------------------------------
test('DW-3.3 a genuinely free port returns true with default opts (no regression)', async () => {
  const port = await freePort();
  const free = await portFree(port);
  assert.equal(free, true);
});
