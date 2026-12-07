// scripts/test/editor-redirect-proto.test.mjs
//
// BH1-P2 / AC-37: the `/editor` -> `/editor/` redirect must keep `https` behind
// a TLS proxy that sends `X-Forwarded-Proto: https`. It must read the platform's
// existing scheme map (`map $http_x_forwarded_proto $vl_forwarded_proto` in
// nginx.conf, the same one 10-https-redirect.sh renders), so redirecting to
// https does not then hit the server block's `if ($vl_forwarded_proto = http)`
// and bounce a second time. NEW file. `node --test`, no Docker, no network.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const NGINX = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'nginx');
const EDITOR = readFileSync(path.join(NGINX, 'editor.conf'), 'utf8');
const NGINX_CONF = readFileSync(path.join(NGINX, 'nginx.conf'), 'utf8');

/**
 * Evaluates the real `map $http_x_forwarded_proto $vl_forwarded_proto` for one
 * request: header value as the last proxy sent it, scheme as nginx sees it.
 */
function forwardedProto(headerValue, scheme) {
  const m = NGINX_CONF.match(/map\s+\$http_x_forwarded_proto\s+\$vl_forwarded_proto\s*\{([^}]*)\}/);
  assert.ok(m, 'nginx.conf must define the $vl_forwarded_proto map');
  const entries = m[1].split(';').map(s => s.trim()).filter(Boolean).map(s => s.split(/\s+/));
  const header = (headerValue ?? '').trim().toLowerCase();
  let chosen;
  for (const [key, value] of entries) {
    if (key.toLowerCase() === header) { chosen = value; break; }
  }
  if (chosen === undefined) {
    const def = entries.find(([k]) => k === 'default');
    chosen = def ? def[1] : '$scheme';
  }
  return chosen.replace('$scheme', scheme);
}

/** The Location one `/editor` request gets, taken from the real location block. */
function editorRedirectLocation(headerValue, scheme) {
  const m = EDITOR.match(/location\s*=\s*\/editor\s*\{([^}]*)\}/);
  assert.ok(m, 'editor.conf must define `location = /editor`');
  const ret = m[1].match(/return\s+301\s+(\S+);/);
  assert.ok(ret, 'the /editor location must return 301');
  return ret[1]
    .replace('$vl_forwarded_proto', forwardedProto(headerValue, scheme))
    .replace('$scheme', scheme)
    .replace('$http_host', 'example.test');
}

test('the /editor redirect keeps https behind a TLS proxy (X-Forwarded-Proto: https)', () => {
  // Proxy terminates TLS: nginx sees $scheme=http, the header says https.
  const loc = editorRedirectLocation('https', 'http');
  assert.equal(loc, 'https://example.test/editor/');
});

test('a direct http request still redirects to http (unchanged for the plain stack)', () => {
  const loc = editorRedirectLocation('', 'http');
  assert.equal(loc, 'http://example.test/editor/');
});

test('behind the https proxy the server-block https redirect does not fire twice', () => {
  // 10-https-redirect.sh renders `if ($vl_forwarded_proto = http) { return 301 ... }`.
  // With the header https the map yields https, so that condition is false after
  // the editor redirect — a single redirect, not two.
  assert.equal(forwardedProto('https', 'http'), 'https');
  assert.notEqual(forwardedProto('https', 'http'), 'http');
});
