// scripts/test/install-windows-acl-doc.test.mjs
//
// HO1i Phase 2 (DW-2.1, DW-2.2, DW-2.3): the Windows one-command install
// subsection shows `.\install.cmd` for PowerShell right beside the cmd block,
// and the ACL paragraph now tells the Phase-1 truth (a created `.env` is
// private, an existing one is untouched, an ACL-less filesystem stops the
// run). DW-2.3 guards the scope: every hunk this branch adds to
// docs/self-host.md must lie inside that subsection.
// Pattern: install-windows-doc.test.mjs - fs reads + node:test, section
// slicing; DW-2.3 shells out to git and returns early when this task's pinned
// commits are absent from the checkout. No Docker, no powershell: the windows
// pins run on every host.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DOC_PATH = path.join(ROOT, 'docs', 'self-host.md');
const DOC = readFileSync(DOC_PATH, 'utf8').replace(/\r\n/g, '\n');
const NEW_HEADING = '### Windows: встановлення однією командою (install.cmd)';
const NEXT_HEADING = '### Перший модератор';
// DW-2.3 scope: HO1i's own commits only, pinned by sha (Phase 1 = 1683c59,
// Phase 2 = fef948c). The assertion's intent is that THIS task's doc change
// touches only the Windows subsection; measuring merge-base..HEAD would also
// count hunks of any other branch co-landed with this one that edits
// docs/self-host.md (e.g. P1g's LTI section, which legitimately lies outside
// the subsection). Alone on the branch both ranges coincide; in a batch
// merge they do not, so the range is pinned to this task's own commits.
const OWN_FIRST = '1683c59'; // HO1i Phase 1
const OWN_LAST = 'fef948c'; // HO1i Phase 2
const OWN_RANGE = `${OWN_FIRST}^..${OWN_LAST}`;

/** The body of one `## <title…>` section, up to the next `## ` heading. */
function slice(doc, title) {
  const start = doc.indexOf(`## ${title}`);
  assert.notEqual(start, -1, `section "## ${title}" must exist`);
  const rest = doc.slice(start + 1);
  const next = rest.search(/^## /m);
  return {
    start,
    end: next === -1 ? doc.length : start + 1 + next,
    body: next === -1 ? doc.slice(start) : doc.slice(start, start + 1 + next),
  };
}

/** The Windows install subsection: from its `###` heading to the next `###`. */
function windowsSubsection() {
  const install = slice(DOC, 'Встановлення');
  const headingAt = install.body.indexOf(NEW_HEADING);
  assert.notEqual(headingAt, -1, 'the Windows install subsection must exist');
  const endAt = install.body.indexOf(NEXT_HEADING);
  assert.notEqual(endAt, -1, '### Перший модератор must still exist');
  assert.ok(headingAt < endAt, 'the Windows subsection must come before ### Перший модератор');
  return { section: install.body, sub: install.body.slice(headingAt, endAt) };
}

/** The text inside an opening ```<lang> fence and its closing ``` fence.
 * Fences here are indented (inside a numbered list step), so match the
 * fence on its own line with optional leading whitespace. */
function fencedBlock(text, lang) {
  const m = text.match(new RegExp('\\n\\s*`{3}' + lang + '\\n([\\s\\S]*?)\\n\\s*`{3}'));
  assert.ok(m, `a \`\`\`${lang} block must exist`);
  return m[1];
}

// DW-2.1: the powershell block sits right beside the cmd block, before the
// double-click paragraph, and `.\install.cmd` leaks nowhere outside the section.
test('self-host doc: `.\install.cmd` in a powershell block beside the cmd block, before double-click', () => {
  const { sub } = windowsSubsection();

  const batBlock = fencedBlock(sub, 'bat');
  assert.equal(batBlock.trim(), 'install.cmd', 'the cmd block must contain only `install.cmd`');

  const psBlock = fencedBlock(sub, 'powershell');
  assert.equal(psBlock.trim(), '.\\install.cmd', 'the powershell block must contain only `.\install.cmd`');

  const batAt = sub.indexOf('\`\`\`bat\n');
  const psAt = sub.indexOf('\`\`\`powershell\n');
  assert.ok(psAt > batAt, 'the powershell block must come after the cmd block');

  const dblClickAt = sub.search(/Подвійний клік/);
  assert.notEqual(dblClickAt, -1, 'the double-click paragraph must still exist');
  assert.ok(psAt < dblClickAt, 'the powershell block must come before the double-click paragraph');

  // `.\install.cmd` appears nowhere outside the Windows subsection.
  const before = DOC.slice(0, windowsSubsectionStart());
  const after = DOC.slice(windowsSubsectionEnd());
  assert.equal(before.includes('.\\install.cmd'), false, 'no `.\install.cmd` before the subsection');
  assert.equal(after.includes('.\\install.cmd'), false, 'no `.\install.cmd` after the subsection');
});

function windowsSubsectionStart() {
  return DOC.indexOf(NEW_HEADING);
}
function windowsSubsectionEnd() {
  return DOC.indexOf(NEXT_HEADING, DOC.indexOf(NEW_HEADING));
}

// DW-2.2: the ACL paragraph now states the Phase-1 truth and drops the stale
// "the installer does not touch the ACL" claim.
test('self-host doc: the ACL paragraph tells the new truth and drops the stale claim', () => {
  const { sub } = windowsSubsection();

  // The new ACL claims (AC-26 support): the created .env is private, an ACL-less
  // filesystem stops the run.
  for (const needle of ['SYSTEM', 'Administrators', 'icacls .env', 'FAILED:', 'FAT32', 'exFAT']) {
    assert.ok(sub.includes(needle), `the subsection must mention ${needle}`);
  }

  // The F2 pin keeps all of these in the subsection.
  for (const needle of ['ACL', 'Users', 'icacls']) {
    assert.ok(sub.includes(needle), `the subsection must still contain ${needle}`);
  }

  // The stale claim is gone.
  assert.equal(
    sub.includes('Інсталятор ACL **не змінює**'),
    false,
    'the stale "the installer does not change the ACL" claim must be removed',
  );

  // An existing .env is stated to be left alone, ACL included (наявний + ACL
  // within one paragraph).
  const paragraphs = sub.split(/\n{2,}/);
  assert.ok(
    paragraphs.some((p) => p.toLowerCase().includes('наявний') && p.includes('ACL')),
    'a paragraph must state that an existing .env is not changed, ACL included',
  );
});

// ---- DW-2.3: the doc change stays inside the Windows subsection ----

/** The 1-based line number of a character offset in DOC. */
function lineOf(offset) {
  return DOC.slice(0, offset).split('\n').length;
}

/** The pinned range of this task's own commits, or `null` when those shas are
 * absent (a sandbox without the full history): nothing to range-check then.
 * Pinning the range — rather than merge-base..HEAD — keeps the check on this
 * task's doc change when another branch that also edits docs/self-host.md is
 * co-landed with it in a batch merge. */
function ownRange() {
  for (const sha of [OWN_FIRST, OWN_LAST]) {
    const probe = spawnSync('git', ['rev-parse', '--verify', '--quiet', `${sha}^{commit}`], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    if (probe.status !== 0) return null;
  }
  return OWN_RANGE;
}

test('self-host doc: every hunk of the branch diff lies inside the Windows subsection', () => {
  const range = ownRange();
  if (range === null) return; // this task's commits are absent: nothing to range-check

  const startOffset = DOC.indexOf(NEW_HEADING);
  const endOffset = DOC.indexOf(NEXT_HEADING, startOffset);
  assert.notEqual(endOffset, -1, '### Перший модератор must still exist');
  const startLine = lineOf(startOffset);
  const endLine = lineOf(endOffset);

  const diff = spawnSync('git', ['diff', '-U0', range, '--', 'docs/self-host.md'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(diff.status, 0, `git diff ${range} must succeed:\n${diff.stderr}`);

  let hunks = 0;
  for (const line of diff.stdout.split('\n')) {
    if (!line.startsWith('@@')) continue;
    const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
    assert.ok(m, `the hunk header must parse: ${line}`);
    hunks += 1;
    const oldStart = Number(m[1]);
    const oldLen = m[2] === undefined ? 1 : Number(m[2]);
    const newStart = Number(m[3]);
    const newLen = m[4] === undefined ? 1 : Number(m[4]);
    for (const [side, head, len] of [['old', oldStart, oldLen], ['new', newStart, newLen]]) {
      if (len === 0) continue; // a zero-length side owns no lines of its own
      assert.ok(
        startLine <= head && head + len - 1 <= endLine,
        `hunk ${hunks} (${side} side) must lie inside the Windows subsection ` +
          `(lines ${startLine}..${endLine}), so no other section is touched: ${line}`,
      );
    }
  }
});
