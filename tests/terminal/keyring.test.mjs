import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { vault, resolveApiKey, storeName } from '../../dist/config/credentials.js';
import { readConfig } from '../../dist/config/loader.js';
import { editSetting, editKey } from '../../dist/config/settings.js';
import { saveConfig } from '../../dist/config/save.js';

// Explicit local smoke test only. Never reads a user's actual MRX configuration.
test(
  'native credential round trip in ' + storeName,
  { skip: process.env.MRX_TEST_NATIVE_STORE !== '1' },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'mrx-store-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const snap = readConfig(join(dir, 'settings.yaml'));
    const marker = 'synthetic-' + crypto.randomUUID();
    const draft = editKey(
      editSetting({ config: snap.config, pending: {} }, 'models.executor.provider', 'openai'),
      'executor',
      'os',
      marker,
    );
    const entry = vault('openai', draft.config.models.executor.keychainId);
    t.after(() => entry.deleteCredential());
    saveConfig(snap, draft);
    assert.ok(!readFileSync(snap.file, 'utf8').includes(marker));
    const loaded = readConfig(snap.file);
    assert.ok(resolveApiKey(loaded.config.models.executor) === marker);
    const removed = editKey({ config: loaded.config, pending: {} }, 'executor', 'env');
    assert.equal(saveConfig(loaded, removed).warning, '');
    assert.equal(entry.getPassword(), null);
  },
);
