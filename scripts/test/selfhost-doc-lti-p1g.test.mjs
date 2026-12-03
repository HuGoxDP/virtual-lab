// scripts/test/selfhost-doc-lti-p1g.test.mjs
//
// P1g / MS-2: self-host doc must warn that a re-run replaces the whole registration,
// and the 403 troubleshooting must tell the admin to list ALL deployment ids.
// Separate file (ADR-0005 test guard). Pattern: selfhost-doc-lti-p1f.test.mjs.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOC = readFileSync(path.join(ROOT, 'docs', 'self-host.md'), 'utf8');

test('self-host doc: step 3b warns that a re-run replaces the whole record and to list all deployment ids', () => {
  assert.match(DOC, /замінює/, 'doc must state a re-run replaces the record');
  assert.match(DOC, /усі deployment id/, 'doc must tell the admin to list all deployment ids');
});

test('self-host doc: 403 troubleshooting no longer says «додайте правильний»', () => {
  assert.ok(
    !DOC.includes('додайте правильний'),
    'the 403 troubleshooting must not suggest adding only the missing deployment id',
  );
});
