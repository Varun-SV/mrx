import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseDocument } from 'yaml';
import { DEFAULT_CONFIG } from './defaults.js';
import { MrxConfigSchema } from './schema.js';
import type { MrxConfig } from '../types/index.js';

export function expandPath(p: string): string {
  return /^~(?:[\\/]|$)/.test(p) ? path.join(os.homedir(), p.slice(1)) : p;
}

export interface TargetOptions {
  config?: string;
  global?: boolean;
  project?: boolean;
}

export function configPath(options: TargetOptions = {}): string {
  const { config, global, project } = options;
  if ([config !== undefined, global, project].filter(Boolean).length > 1)
    throw new Error('Choose just one of --global, --project or --config <path>.');
  if (config !== undefined) {
    if (!config.trim()) throw new Error('Specify a configuration file path.');
    return path.resolve(expandPath(config));
  }
  const local = path.resolve('mrx.config.yaml');
  return project || (!global && fs.existsSync(local))
    ? local
    : path.join(os.homedir(), '.mrx', 'mrx.config.yaml');
}

export function validateConfig(value: unknown, file: string): MrxConfig {
  const result = MrxConfigSchema.safeParse(value);
  if (!result.success) {
    // Do not print input values or YAML snippets, which may contain credentials.
    throw new Error(
      `Invalid config at ${file}:\n` +
        result.error.issues
          .map(
            (e) =>
              `  ${e.path.join('.') || 'document'}: ${e.code === 'invalid_enum_value' ? 'choose ' + e.options.join(' | ') : e.message}`,
          )
          .join('\n'),
    );
  }
  return { ...DEFAULT_CONFIG, ...result.data };
}

export function parseConfig(source: string, file: string) {
  try {
    const doc = parseDocument(source, { prettyErrors: false });
    if (doc.errors.length || doc.warnings.length) throw new Error();
    return { doc, value: doc.toJS({ maxAliasCount: 50 }) };
  } catch {
    throw new Error(
      `Invalid config at ${file}. Check YAML syntax, indentation and duplicate keys.`,
    );
  }
}

export interface Snapshot {
  file: string;
  source?: string;
  config: MrxConfig;
}

// Keep paths portable on disk. Expansion happens only at the runtime boundary.
export function readConfig(file: string, required = false): Snapshot {
  if (!fs.existsSync(file)) {
    if (required)
      throw new Error(
        `Config file not found at ${file}. Create it with mrx setup --config <path>.`,
      );
    return { file, config: structuredClone(DEFAULT_CONFIG) };
  }
  const source = fs.readFileSync(file, 'utf8');
  const { value } = parseConfig(source, file);
  return { file, source, config: validateConfig(value, file) };
}

export function runtimeConfig(config: MrxConfig): MrxConfig {
  return { ...config, session_db_path: expandPath(config.session_db_path) };
}

export function loadConfig(explicitPath?: string): MrxConfig {
  return runtimeConfig(
    readConfig(configPath({ config: explicitPath }), explicitPath !== undefined).config,
  );
}
