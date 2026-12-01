// scripts/test/install-windows-acl.test.mjs
//
// HO1i Phase 1 (DW-1.1 .. DW-1.6): the Windows installer locks down the .env
// IT creates (AC-21), leaves an existing .env alone (U-11), fails closed when
// the DACL cannot be changed, never writes a secret into a file that still
// carries the folder ACL, and says the environment overrides .env.
//
// Black-box through install.ps1 / install.cmd with the fake docker of
// install-harness.mjs (no daemon). Off Windows, or without stock Windows
// PowerShell 5.1, every behavioural test returns early - no skip/todo
// (DW-1.6 is static and runs on every host). icacls and Get-Acl are the
// oracles; both are called through powershell.exe with the path in an env
// var, so quoting (the sandbox path has a space) cannot interfere.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ROOT, POWERSHELL, canRun, makeSandbox, runInstaller } from './install-harness.mjs';

const SYSTEM32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const ICACLS = path.join(SYSTEM32, 'icacls.exe');

// A hostile environment must not add NOTE lines to the runs that do not
// assert them (DW-1.1 .. DW-1.4): clear the three keys the installer reads
// from the environment, exactly as the plan's test-hygiene note prescribes.
const QUIET_ENV = { DB_PASSWORD: '', ADMIN_TOKEN: '', FRONTEND_PORT: '' };

// BUILTIN\Users, NT AUTHORITY\Authenticated Users and Everyone, as ACE text
// in icacls output: the entry always ends with ':(', and a bare 'Users'
// would also match the sandbox path (%TEMP% lives under C:\Users\...).
const WIDE_ENTRY = /(^|[\\\s])(Users|Authenticated Users|Everyone):\(/m;

/**
 * icacls, by its full System32 path. Status is the verdict, and a status the
 * caller did not expect is a bug in the test itself (a silently mis-applied
 * setup ACE once made a whole test measure nothing), so it is asserted here.
 */
function runIcacls(args, { expectOk = true } = {}) {
  const r = spawnSync(ICACLS, args, { encoding: 'utf8' });
  if (expectOk) {
    assert.equal(r.status, 0, `icacls ${args.join(' ')} -> status ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/** The SID of the account running the installer (never a name: locale-proof). */
function currentUserSid() {
  const r = spawnSync(POWERSHELL, [
    '-NoProfile',
    '-Command',
    '[Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
  ], { encoding: 'utf8' });
  assert.equal(r.status, 0, `failed to get current user SID: ${r.stderr}`);
  return r.stdout.trim();
}

/**
 * readAcl(file) -> { protected, sddl, rules:[{sid, type, inherited}] }.
 * Rules are resolved to SIDs (GetAccessRules(..., [SecurityIdentifier])), so
 * a Ukrainian or German Windows reports the same thing an English one does.
 */
function readAcl(targetPath) {
  const script = `
    $d = Get-Acl -LiteralPath $env:VL_ACL_PATH
    $rules = @($d.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object {
      [PSCustomObject]@{
        Sid = $_.IdentityReference.Value
        Type = $_.AccessControlType.ToString()
        Inherited = [bool]$_.IsInherited
      }
    })
    [PSCustomObject]@{
      Protected = [bool]$d.AreAccessRulesProtected
      Sddl = $d.Sddl
      Rules = $rules
    } | ConvertTo-Json -Compress -Depth 4
  `;
  const r = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, VL_ACL_PATH: targetPath },
  });
  assert.equal(r.status, 0, `Get-Acl failed: ${r.stderr}`);
  const parsed = JSON.parse(r.stdout.trim());
  // ConvertTo-Json keeps PowerShell's PascalCase; the contract here is the
  // plan's lowercase readAcl shape: {protected, sddl, rules:[{sid, type,
  // inherited}]}.
  return {
    protected: parsed.Protected,
    sddl: parsed.Sddl,
    rules: (parsed.Rules ?? []).map((r) => ({ sid: r.Sid, type: r.Type, inherited: r.Inherited })),
  };
}

/**
 * Make normal inheritance dangerous: a file created afterwards would be
 * readable by Users, Authenticated Users and Everyone (the posture of a
 * folder such as C:\virtual-lab). Exactly what /inheritance:r must strip.
 */
function widenFolder(dir) {
  runIcacls([dir, '/grant',
    '*S-1-5-32-545:(OI)(CI)(RX)',   // BUILTIN\Users
    '*S-1-5-11:(OI)(CI)(RX)',       // NT AUTHORITY\Authenticated Users
    '*S-1-1-0:(OI)(CI)(R)']);       // Everyone
}

/**
 * Make icacls itself fail on a new file in dir, with no seam in the installer
 * (research fact 4): an inheritable, inherit-only deny of WRITE_DAC for this
 * user, plus an inheritable OWNER RIGHTS (*S-1-3-4) grant of (M) that
 * suppresses the owner's implicit WRITE_DAC. icacls /inheritance:r then exits
 * 5 (access denied) while the file itself stays creatable and writable.
 * {strand: true} also denies DELETE on the dir, so the installer's cleanup
 * cannot remove the temp file and it can be inspected.
 */
function denyAclChange(dir, { strand = false } = {}) {
  // One parens, not two: '(OI)(IO)(WDAC),DE' is not a valid ACE - the DE
  // belongs inside the permission list - so icacls rejects the whole
  // argument with exit 87 and NO deny is set at all, and the test then
  // silently measures nothing. runIcacls asserts status 0 so that cannot
  // happen again.
  runIcacls([dir, '/deny', `*${currentUserSid()}:(OI)(IO)(WDAC${strand ? ',DE' : ''})`]);
  if (strand) {
    runIcacls([dir, '/deny', `*${currentUserSid()}:(DC)`]);
  }
  runIcacls([dir, '/grant', '*S-1-3-4:(OI)(IO)(M)']); // OWNER RIGHTS
}

/** Drop those ACEs again (best effort: needed before any cleanup). */
function undeny(dir) {
  runIcacls([dir, '/remove:d', `*${currentUserSid()}`], { expectOk: false });
  runIcacls([dir, '/remove:g', '*S-1-3-4'], { expectOk: false });
}

/** icacls lists no ACE entry for Users / Authenticated Users / Everyone. */
function assertNoWideEntries(icaclsText) {
  assert.equal(
    WIDE_ENTRY.test(icaclsText),
    false,
    `icacls output must not list Users/Authenticated Users/Everyone:\n${icaclsText}`,
  );
}

// DW-1.1 (AC-21 ACL, created): in a folder whose inheritance would widen the
// file, the created .env is protected and carries exactly the three Allow
// ACEs, none inherited, plus exactly the two docker calls.
test('install.ps1 ACL DW-1.1: created .env gets a restricted ACL via both routes', () => {
  if (!canRun()) return; // not Windows / no PowerShell 5.1
  const expected = [currentUserSid(), 'S-1-5-18', 'S-1-5-32-544'].sort();

  for (const via of ['cmd', 'powershell']) {
    const sandbox = makeSandbox();
    try {
      widenFolder(sandbox.dir);
      const run = runInstaller(sandbox, { via, env: { ...QUIET_ENV } });
      assert.equal(run.status, 0, `via ${via}: stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
      const envPath = path.join(sandbox.dir, '.env');
      assert.ok(fs.existsSync(envPath), '.env must be created');

      const acl = readAcl(envPath);
      assert.equal(acl.protected, true, 'inheritance must be removed (protected)');
      assert.equal(acl.rules.length, 3, `exactly three ACEs expected, got ${JSON.stringify(acl.rules)}`);
      for (const rule of acl.rules) {
        assert.equal(rule.type, 'Allow', `every ACE must be Allow, got ${rule.type}`);
        assert.equal(rule.inherited, false, `no ACE may be inherited, got ${JSON.stringify(rule)}`);
      }
      assert.deepEqual(acl.rules.map((r) => r.sid).sort(), expected, 'exactly the three AC-21 identities');

      assertNoWideEntries(runIcacls([envPath]).stdout);
      assert.deepEqual(run.dockerCalls, ['info', 'compose up -d --build'], 'exactly the two docker calls');
    } finally {
      sandbox.cleanup();
    }
  }
});

// DW-1.2 (AC-21 / U-11, existing): a pre-existing .env in a WIDENED folder
// keeps its bytes, its mtime and its SDDL - its rules still include
// BUILTIN\Users - and compose still runs.
test('install.ps1 ACL DW-1.2: a pre-existing .env keeps its bytes, mtime and ACL', () => {
  if (!canRun()) return;
  const sandbox = makeSandbox();
  try {
    widenFolder(sandbox.dir);
    const content = '# наявний .env, створений вручну\r\nFRONTEND_PORT=8123\r\nDB_PASSWORD=\r\n';
    const envPath = path.join(sandbox.dir, '.env');
    fs.writeFileSync(envPath, content, 'utf8');
    const before = fs.readFileSync(envPath);
    const beforeMtime = fs.statSync(envPath).mtimeMs;
    const beforeAcl = readAcl(envPath);
    assert.ok(beforeAcl.rules.some((r) => r.sid === 'S-1-5-32-545'), 'the widened folder must give Users read first');

    const run = runInstaller(sandbox, { env: { ...QUIET_ENV } });
    assert.equal(run.status, 0, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);

    assert.deepEqual(fs.readFileSync(envPath), before, 'the .env bytes must be identical');
    assert.equal(fs.statSync(envPath).mtimeMs, beforeMtime, 'the .env mtime must be unchanged');
    const afterAcl = readAcl(envPath);
    assert.equal(afterAcl.sddl, beforeAcl.sddl, 'the .env SDDL must be identical');
    assert.deepEqual(afterAcl.rules.map((r) => r.sid).sort(), beforeAcl.rules.map((r) => r.sid).sort());
    assert.deepEqual(run.dockerCalls, ['info', 'compose up -d --build'], 'compose still runs');
  } finally {
    // No deny was applied here - widening only grants - so nothing to undo;
    // the wider sandbox ACL does not block its own removal.
    sandbox.cleanup();
  }
});

// DW-1.3 (D5 fail closed): icacls cannot restrict the DACL -> exit 1,
// FAILED: with no .env, no temp leftover, no compose, no PowerShell native
// error and no secret anywhere in the output.
test('install.ps1 ACL DW-1.3: fails closed when the ACL cannot be restricted', () => {
  if (!canRun()) return;
  const sandbox = makeSandbox();
  try {
    denyAclChange(sandbox.dir);
    const run = runInstaller(sandbox, { env: { ...QUIET_ENV } });
    const all = `${run.stdout}\n${run.stderr}`;
    assert.equal(run.status, 1, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    assert.ok(all.includes('FAILED:'), 'stdout+stderr must print FAILED:');
    assert.ok(all.includes('could not restrict access to the new .env'), 'must name the ACL failure');
    assert.ok(all.includes('no .env was created'), 'must state that no .env was created');
    assert.equal(fs.existsSync(path.join(sandbox.dir, '.env')), false, '.env must not exist');
    assert.equal(/RemoteException|NativeCommandError/.test(all), false, 'no PowerShell native error');
    assert.deepEqual(run.dockerCalls, ['info'], 'only docker info may be called');
    assert.equal(all.includes('.env.install-'), false, 'the failure line must not leak the temp name');
    assert.equal(/[0-9a-f]{64}/.test(all), false, `no secret in the output:\n${all}`);
    const left = fs.readdirSync(sandbox.dir).filter((f) => f.includes('.env.install-'));
    assert.equal(left.length, 0, 'no temp file may remain');
  } finally {
    undeny(sandbox.dir);
    sandbox.cleanup();
  }
});

// DW-1.4 (D3 ordering): when the temp file cannot even be deleted, exactly
// one stranded .env.install-*.tmp remains and it is 0 bytes - proof that the
// secret bytes are written only after the lock-down.
test('install.ps1 ACL DW-1.4: a stranded temp file holds no secret (0 bytes)', () => {
  if (!canRun()) return;
  const sandbox = makeSandbox();
  try {
    denyAclChange(sandbox.dir, { strand: true });
    const run = runInstaller(sandbox, { env: { ...QUIET_ENV } });
    assert.equal(run.status, 1, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
    assert.equal(fs.existsSync(path.join(sandbox.dir, '.env')), false, '.env must not exist');

    const stranded = fs.readdirSync(sandbox.dir).filter((f) => f.startsWith('.env.install-') && f.endsWith('.tmp'));
    assert.equal(stranded.length, 1, 'exactly one stranded temp file must exist');
    assert.equal(fs.statSync(path.join(sandbox.dir, stranded[0])).size, 0, 'the stranded temp file must be 0 bytes');
    assert.deepEqual(run.dockerCalls, ['info'], 'only docker info may be called');
  } finally {
    undeny(sandbox.dir);
    // Best effort: restore inheritance on the stranded file so the sandbox
    // can be removed. A failure here must not mask the test's verdict.
    for (const tf of fs.readdirSync(sandbox.dir).filter((f) => f.startsWith('.env.install-'))) {
      runIcacls([path.join(sandbox.dir, tf), '/inheritance:e'], { expectOk: false });
      fs.rmSync(path.join(sandbox.dir, tf), { force: true });
    }
    sandbox.cleanup();
  }
});

// DW-1.5 (AC-21 NOTE): a set DB_PASSWORD / ADMIN_TOKEN gives one ASCII NOTE
// line per key naming the key only and saying it overrides .env - with a
// created and with an existing .env. The values never reach the output, and
// an empty value gives no NOTE at all.
test('install.ps1 ACL DW-1.5: env override NOTE names the key, never the value', () => {
  if (!canRun()) return;
  for (const existing of [false, true]) {
    const sandbox = makeSandbox({
      existingEnv: existing ? '# наявний .env\r\nFRONTEND_PORT=8123\r\nDB_PASSWORD=\r\nADMIN_TOKEN=\r\n' : undefined,
    });
    try {
      const dummy = existing
        ? { db: 'existing-run-db-secret', admin: 'existing-run-admin-secret' }
        : { db: 'created-run-db-secret', admin: 'created-run-admin-secret' };
      const run = runInstaller(sandbox, { env: { DB_PASSWORD: dummy.db, ADMIN_TOKEN: dummy.admin } });
      assert.equal(run.status, 0, `stdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
      for (const [key, value] of [['DB_PASSWORD', dummy.db], ['ADMIN_TOKEN', dummy.admin]]) {
        assert.match(
          run.stdout,
          new RegExp(`^NOTE: ${key} is set in the environment; compose uses it instead of the \\.env value\\. The environment value overrides \\.env\\.\\r?$`, 'm'),
          `a NOTE line for ${key} is required (existing .env: ${existing})`,
        );
        assert.equal(run.stdout.includes(value), false, `${key} value must not be printed`);
        assert.equal(run.stderr.includes(value), false, `${key} value must not reach stderr`);
        assert.equal(run.dockerCalls.some((c) => c.includes(value)), false, `${key} value must not reach docker`);
      }
      for (const ch of run.stdout) {
        assert.ok(ch.charCodeAt(0) < 128, `stdout must be ASCII, got ${JSON.stringify(ch)}`);
      }
    } finally {
      sandbox.cleanup();
    }
  }

  // An empty environment value gets no NOTE (the F3 pin's "cleared" case).
  const cleared = makeSandbox();
  try {
    const run = runInstaller(cleared, { env: { DB_PASSWORD: '', ADMIN_TOKEN: '', FRONTEND_PORT: '' } });
    assert.equal(run.status, 0);
    assert.equal(run.stdout.includes('NOTE:'), false, `an empty value must print no NOTE:\n${run.stdout}`);
  } finally {
    cleared.cleanup();
  }
});

// DW-1.6 (static, every platform, no early return): pure ASCII, SID grants by
// the full System32 icacls path, no Set-Acl / SetAccessControl / Read-Host,
// and the secret bytes are written only after the lock-down in source order.
test('install.ps1 ACL DW-1.6: install.ps1 is pure ASCII and uses the SID grants', () => {
  const content = fs.readFileSync(path.join(ROOT, 'install.ps1'), 'utf8');
  for (let i = 0; i < content.length; i++) {
    assert.ok(content.charCodeAt(i) < 128, `install.ps1 must be pure ASCII, code ${content.charCodeAt(i)} at ${i}`);
  }
  assert.ok(content.includes('System32\\icacls.exe'), 'icacls must be called by its System32 path');
  assert.ok(content.includes('/inheritance:r'), 'inheritance must be removed');
  assert.ok(content.includes('*S-1-5-18:(F)'), 'SYSTEM must be granted by SID');
  assert.ok(content.includes('*S-1-5-32-544:(F)'), 'Administrators must be granted by SID');
  assert.equal(content.includes('Set-Acl'), false, 'no Set-Acl');
  assert.equal(content.includes('SetAccessControl'), false, 'no SetAccessControl');
  assert.equal(content.includes('Read-Host'), false, 'no Read-Host');
  const writeIdx = content.indexOf('WriteAllBytes($tmpPath, $outBytes)');
  const inheritIdx = content.indexOf('/inheritance:r');
  assert.ok(writeIdx > inheritIdx, 'the secret bytes must be written after the lock-down');
});