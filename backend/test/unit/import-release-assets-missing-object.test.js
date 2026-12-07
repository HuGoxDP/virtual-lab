// backend/test/unit/import-release-assets-missing-object.test.js
//
// BH1-P2 / AC-37: a release with a missing object must exit non-zero and
// register no manifest_url for that scenario, even when the rest of the release
// still imports. NEW file — the existing `import-release-assets.test.js` stays
// byte-identical. Runs the real script with `--stage-only`, so no Docker and no
// API are involved: the staged `<id>.json` is exactly what registration feeds
// from (`registerManifests(imported.map(id))`), so "no manifest staged" is "no
// manifest_url registered".

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);
const SCRIPT = path.join(__dirname, '../../scripts/import-release-assets.mjs');

/** Writes one content-addressed object into the release and returns its manifest url. */
async function putObject(release, contents, ext) {
  const sha = crypto.createHash('sha256').update(contents).digest('hex');
  const url = `objects/${sha.slice(0, 2)}/${sha}.${ext}`;
  await fsp.mkdir(path.join(release, path.dirname(url)), { recursive: true });
  await fsp.writeFile(path.join(release, url), contents);
  return url;
}

/** A runnable streaming manifest with one scene, as build-manifest.mjs writes it. */
async function putScenario(release, id) {
  const script = await putObject(release, `export default class ${id.replace(/\W/g, '')} {}`, 'js');
  const scene = await putObject(release, JSON.stringify({ version: 1 }), 'json');
  const manifest = {
    schema: 1,
    id,
    entry: 'scripts/Scenario.js',
    scripts: [{ path: 'scripts/Scenario.js', url: script }],
    assets: [{ path: 'assets/scenes/main.scene.json', lods: [{ level: 0, url: scene }] }],
  };
  await fsp.writeFile(path.join(release, `${id}.scenario.json`), JSON.stringify(manifest));
  return { script, scene };
}

/** Runs the import; resolves with the exit code and output whether it succeeded or not. */
async function importRelease(release, out) {
  try {
    const { stdout, stderr } = await run(
      process.execPath, [SCRIPT, '--release', release, '--out', out, '--stage-only'],
      { env: { ...process.env, ADMIN_TOKEN: '' } }
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

async function exists(p) {
  try { await fsp.access(p); return true; } catch { return false; }
}

test('a release with a missing object exits non-zero and stages no manifest for it', async (t) => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'vl-import-missing-object-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const release = path.join(root, 'release');
  const out = path.join(root, 'staged');
  await fsp.mkdir(release, { recursive: true });

  await putScenario(release, 'good');
  const broken = await putScenario(release, 'broken');

  // Break exactly one object of `broken`: remove the script object from disk
  // while its url stays in the manifest. The manifest is still in a format the
  // player reads; only the object is gone — the case the importer used to
  // import anyway (writing a manifest that points at nothing).
  await fsp.rm(path.join(release, broken.script));

  const { code, stdout, stderr } = await importRelease(release, out);

  // AC-37: exit non-zero even though `good` still imports.
  assert.equal(
    code, 1,
    `expected exit 1, got ${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`
  );

  // The problem list is still printed.
  assert.match(stderr, /missing object/);

  // No manifest for the broken scenario — nothing to register a manifest_url from.
  assert.equal(await exists(path.join(out, 'broken.json')), false,
    'broken.json must not be staged (no manifest_url may be registered)');

  // The rest of the release is still imported.
  assert.equal(await exists(path.join(out, 'good.json')), true,
    'good.json should still be staged');
});
