'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const EXTENSION_DIR = path.resolve(__dirname, '..');
const PUBLIC_ORIGIN = 'https://vt.0798520.xyz';
const manifest = JSON.parse(fs.readFileSync(path.join(EXTENSION_DIR, 'manifest.json'), 'utf8'));

test('public release trusts its workbench and injects the pairing bridge there', () => {
  const match = `${PUBLIC_ORIGIN}/*`;
  assert.ok(manifest.host_permissions.includes(match));

  const bridge = manifest.content_scripts.find((entry) =>
    entry.js && entry.js.includes('pair.js') && entry.js.includes('xiaoe-workbench.js'));
  assert.ok(bridge, 'the workbench bridge content script must exist');
  assert.ok(bridge.matches.includes(match));
  assert.ok(bridge.matches.includes('http://127.0.0.1:8765/*'), 'keep local development pairing');
});

test('fresh public installs open the public workbench instead of a local-only address', () => {
  for (const filename of ['background.js', 'options.js', 'popup.js']) {
    const source = fs.readFileSync(path.join(EXTENSION_DIR, filename), 'utf8');
    assert.match(source, /https:\/\/vt\.0798520\.xyz/);
  }
});
