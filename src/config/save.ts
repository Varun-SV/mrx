import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { stringify } from 'yaml';
import { parseConfig, validateConfig, type Snapshot } from './loader.js';
import { roles, type Draft } from './settings.js';
import { vault, storageError, type Vault, storeName } from './credentials.js';
import type { MrxConfig } from '../types/index.js';

// Patch only changed leaves so comments, unknown settings and portable paths survive.
function renderConfig(snapshot: Snapshot, config: MrxConfig) {
  if (snapshot.source === undefined) return stringify(config);
  const { doc } = parseConfig(snapshot.source, snapshot.file);
  function update(before: unknown, after: unknown, keys: string[]) {
    if (before === after) return;
    if (after === undefined) doc.deleteIn(keys);
    else if (before && typeof before === 'object' && after && typeof after === 'object') {
      const a = before as Record<string, unknown>;
      const b = after as Record<string, unknown>;
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)]))
        update(a[key], b[key], [...keys, key]);
    } else doc.setIn(keys, after);
  }
  try {
    update(snapshot.config, config, []);
    const output = doc.toString({ lineWidth: 0 });
    if (
      !isDeepStrictEqual(
        validateConfig(parseConfig(output, snapshot.file).value, snapshot.file),
        config,
      )
    )
      throw new Error();
    return output;
  } catch {
    throw new Error(
      'Cannot safely update this YAML. Expand aliases or use a separate configuration file.',
    );
  }
}

export function saveConfig(snapshot: Snapshot, draft: Draft, storage: Vault = vault) {
  const { file, source } = snapshot;
  const config = validateConfig(draft.config, file);
  const output = renderConfig(snapshot, config);
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.mrx-${crypto.randomUUID()}.tmp`);
  const created: ReturnType<Vault>[] = [];
  let warning = '';
  try {
    fs.writeFileSync(tmp, output, { flag: 'wx', mode: 0o600 });
    for (const role of roles) {
      const model = config.models[role];
      if (!model?.keychainId || model.keychainId === snapshot.config.models[role]?.keychainId)
        continue;
      const key = draft.pending[role];
      if (!key) throw new Error('Missing credential. Re-enter the API key.');
      try {
        const entry = storage(model.provider, model.keychainId);
        entry.setPassword(key);
        created.push(entry);
        if (entry.getPassword() !== key) throw new Error();
      } catch {
        throw storageError();
      }
    }
    // A concurrent edit must never be silently overwritten by an open settings screen.
    if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())
      throw new Error(
        'Edit the target file directly with --config instead of replacing a symbolic link.',
      );
    if ((fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined) !== source)
      throw new Error('Configuration changed on disk. Reopen settings to load the latest version.');
    fs.renameSync(tmp, file);
  } catch (error) {
    for (const entry of created) {
      try {
        entry.deleteCredential();
      } catch {
        warning = `Check ${storeName} for an unused mrx-ai entry.`;
      }
    }
    if (warning) throw new Error(`Could not save settings. ${warning}`);
    throw error;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  // Retire replaced entries only after the new config is safely on disk.
  for (const role of roles) {
    const old = snapshot.config.models[role];
    if (!old?.keychainId || roles.some((r) => config.models[r]?.keychainId === old.keychainId))
      continue;
    try {
      storage(old.provider, old.keychainId).deleteCredential();
    } catch {
      warning = `Saved. Remove the previous ${role} key from ${storeName} manually.`;
    }
  }
  return { snapshot: { file, source: output, config }, warning };
}
