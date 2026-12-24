import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stringify } from 'yaml';
import { DEFAULT_CONFIG } from '../../src/config/defaults.js';
import {
  configPath,
  loadConfig,
  readConfig,
  parseConfig,
  type Snapshot,
} from '../../src/config/loader.js';
import { keySource, resolveApiKey, storeName, type Vault } from '../../src/config/credentials.js';
import {
  editKey,
  editSetting,
  fieldFor,
  fields,
  readSetting,
  redactedConfig,
  withToolCaller,
  type Draft,
} from '../../src/config/settings.js';
import { saveConfig } from '../../src/config/save.js';

function memoryVault() {
  const db = new Map<string, string>();
  const factory: Vault = (_, id) => ({
    getPassword: () => db.get(id) ?? null,
    setPassword: (s) => {
      db.set(id, s);
    },
    deleteCredential: () => db.delete(id),
  });
  return { db, factory };
}

describe('terminal settings', () => {
  let dir: string;
  let snap: Snapshot;
  let draft: Draft;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrx-settings-'));
    snap = readConfig(path.join(dir, 'mrx.config.yaml'));
    draft = { config: snap.config, pending: {} };
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('resolves distinct files, rejects conflicting targets and requires explicit runtime paths', () => {
    expect(configPath({ global: true })).toBe(path.join(os.homedir(), '.mrx', 'mrx.config.yaml'));
    expect(configPath({ project: true })).toBe(path.resolve('mrx.config.yaml'));
    expect(configPath({ config: '~/my.yaml' })).toBe(path.join(os.homedir(), 'my.yaml'));
    expect(() => configPath({ config: ' ' })).toThrow();
    expect(() => configPath({ project: true, global: true })).toThrow();
    expect(() => loadConfig(snap.file)).toThrow(/not found/);
    expect(() => parseConfig('foo: [token-123', 'bad')).toThrow(/Invalid config/);
    expect(() => parseConfig('foo: [token-123', 'bad')).not.toThrow(/token-123/);
  });
  it('describes and type checks every editable path without mutating defaults', () => {
    draft = withToolCaller(draft, true);
    for (const f of fields) {
      expect(fieldFor(f.path)).toBe(f);
      const current = readSetting(draft.config, f.path);
      if (f.type === 'key') {
        expect(current).toBe('No key required');
        continue;
      }
      const input =
        f.type === 'boolean'
          ? String(!current)
          : f.type === 'number'
            ? '1'
            : (f.options?.[0] ??
              (f.path.endsWith('.baseUrl') ? 'http://localhost:8080/api' : 'test'));
      if (f.path.endsWith('.baseUrl')) continue;
      const next = editSetting(draft, f.path, input);
      expect(String(readSetting(next.config, f.path))).toBe(input);
    }
    expect(
      readSetting(
        editSetting(draft, 'models.executor.baseUrl', 'http://localhost:1234/v1').config,
        'models.executor.baseUrl',
      ),
    ).toBe('http://localhost:1234/v1');
    expect(DEFAULT_CONFIG.models.tool_caller).toBeUndefined();
    expect(editSetting(draft, 'models.tool_caller').config.models.tool_caller).toBeUndefined();
    expect(
      editSetting(draft, 'models.reasoner.temperature').config.models.reasoner.temperature,
    ).toBeUndefined();
    expect(
      editSetting(draft, 'models.executor.temperature', '.25').config.models.executor.temperature,
    ).toBe(0.25);
  });
  it.each([
    ['__proto__.bad', 'yes'],
    ['default_mode', 'auto'],
    ['session_memory', '1'],
    ['tools.shell', 'YES'],
    ['models.executor.temperature', '2.5'],
    ['models.executor.maxTokens', 'NaN'],
    ['models.executor.maxTokens', '1.5'],
    ['models.reasoner.model', '  '],
    ['models.executor.apiKey', 'sample'],
    ['models.reasoner.baseUrl', 'https://user:pass@host'],
    ['models.executor.baseUrl', 'file:///tmp/test'],
    ['models.executor.provider', undefined],
  ])('rejects invalid %s without saving', (key, value) => {
    expect(() => editSetting(draft, key as string, value)).toThrow();
    expect(fs.existsSync(snap.file)).toBe(false);
  });
  it('keeps paths, comments and unrecognized sections intact across a validated save', () => {
    fs.writeFileSync(snap.file, '# important\n' + stringify(DEFAULT_CONFIG) + 'extra: retained\n');
    const loaded = readConfig(snap.file);
    const next = editSetting(
      { config: loaded.config, pending: {} },
      'models.tool_caller.model',
      'new-model',
    );
    const saved = saveConfig(loaded, next).snapshot;
    expect(saved.source).toContain('# important');
    expect(saved.source).toContain('extra: retained');
    expect(saved.source).toContain('~/.mrx/sessions.db');
    expect(loadConfig(saved.file).models.tool_caller?.model).toBe('new-model');
    expect(loadConfig(saved.file).session_db_path).toBe(
      path.join(os.homedir(), '.mrx', 'sessions.db'),
    );
    saveConfig(saved, editSetting(next, 'models.tool_caller'));
    expect(loadConfig(saved.file).models.tool_caller).toBeUndefined();
    if (process.platform !== 'win32') expect(fs.statSync(saved.file).mode & 0o777).toBe(0o600);
  });
  it('keeps secrets out of YAML, reads them on demand, rotates and clears on provider change', () => {
    const { db, factory } = memoryVault();
    const first = editKey(
      editSetting(draft, 'models.reasoner.provider', 'openai'),
      'reasoner',
      'os',
      'first-secret',
    );
    const a = saveConfig(snap, first, factory).snapshot;
    expect(a.source).not.toContain('first-secret');
    expect(resolveApiKey(a.config.models.reasoner, factory)).toBe('first-secret');
    expect(keySource(a.config.models.reasoner)).toBe(storeName);
    expect(JSON.stringify(redactedConfig(a.config))).not.toContain(
      a.config.models.reasoner.keychainId,
    );
    const second = editKey(first, 'reasoner', 'os', 'second-secret');
    const b = saveConfig(a, second, factory).snapshot;
    expect([...db.values()]).toEqual(['second-secret']);
    expect(() => resolveApiKey(a.config.models.reasoner, factory)).toThrow(/missing/);
    saveConfig(b, editSetting(second, 'models.reasoner.provider', 'google'), factory);
    expect(db.size).toBe(0);
    expect(keySource(loadConfig(b.file).models.reasoner)).toContain('GOOGLE_API_KEY');
  });
  it('masks legacy keys, respects environment selection and never copies credentials to another role', () => {
    const next = editKey(
      editSetting(draft, 'models.executor.provider', 'openai'),
      'executor',
      'plain',
      'sample-secret',
    );
    expect(resolveApiKey(next.config.models.executor)).toBe('sample-secret');
    expect(JSON.stringify(redactedConfig(next.config))).not.toContain('sample-secret');
    expect(readSetting(next.config, 'models.executor.apiKey')).toContain('masked');
    expect(withToolCaller(next, true).config.models.tool_caller?.apiKey).toBeUndefined();
    expect(
      editSetting(next, 'models.executor.apiKey').config.models.executor.apiKey,
    ).toBeUndefined();
    expect(() => editKey(next, 'executor', 'os', '  ')).toThrow();
    expect(() => editKey(draft, 'executor', 'os', 'token')).toThrow();
    expect(() => editKey(draft, 'tool_caller', 'os', 'token')).toThrow();
    expect(() => editSetting(next, 'models.executor.baseUrl', 'https://example.org')).toThrow();
    expect(() => resolveApiKey(draft.config.models.executor)).toThrow();
    const before = process.env.OPENAI_API_KEY;
    try {
      process.env.OPENAI_API_KEY = 'synthetic';
      const model = editKey(next, 'executor', 'env').config.models.executor;
      expect(resolveApiKey(model)).toBe('synthetic');
      delete process.env.OPENAI_API_KEY;
      expect(() => resolveApiKey(model)).toThrow(/OPENAI_API_KEY/);
    } finally {
      if (before !== undefined) process.env.OPENAI_API_KEY = before;
    }
  });
  it('rolls back new credentials on write conflicts and never falls back to plain text', () => {
    const { db, factory } = memoryVault();
    const next = editKey(
      editSetting(draft, 'models.executor.provider', 'anthropic'),
      'executor',
      'os',
      'key123',
    );
    const locked = () => {
      throw new Error('key123');
    };
    expect(() => saveConfig(snap, next, locked)).toThrow(/Cannot access/);
    expect(() => resolveApiKey(next.config.models.executor, locked)).toThrow(/Cannot access/);
    expect(fs.readdirSync(dir)).toEqual([]);
    fs.writeFileSync(snap.file, 'another process wrote this');
    expect(() => saveConfig(snap, next, factory)).toThrow(/changed on disk/);
    expect(db.size).toBe(0);
    expect(fs.readFileSync(snap.file, 'utf8')).toBe('another process wrote this');
  });
});
