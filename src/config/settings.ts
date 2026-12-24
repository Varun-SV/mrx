import { keySource, keyVariables } from './credentials.js';
import { MrxConfigSchema, ProviderSchema } from './schema.js';
import { validateConfig } from './loader.js';
import type { MrxConfig, Role } from '../types/index.js';

export const roles: Role[] = ['reasoner', 'executor', 'tool_caller'];
export const roleNames: Record<Role, string> = {
  reasoner: 'Reasoner',
  executor: 'Executor',
  tool_caller: 'Tool caller',
};
export const modes = MrxConfigSchema.shape.default_mode.options;
export const modeNames = {
  think_then_answer: 'Think → Answer',
  planner_executor: 'Plan → Execute',
  manual: 'Manual',
};
export type Field = {
  path: string;
  label: string;
  hint: string;
  type: 'boolean' | 'text' | 'number' | 'choice' | 'key';
  options?: readonly string[];
  optional?: boolean;
};
function modelFields(role: Role): Field[] {
  const prefix = 'models.' + role + '.';
  return [
    {
      path: prefix + 'provider',
      label: 'Provider',
      type: 'choice',
      options: ProviderSchema.options,
      hint: 'Changing provider clears its endpoint and key. Check the model ID too.',
    },
    {
      path: prefix + 'model',
      label: 'Model ID',
      type: 'text',
      hint: 'Enter the exact model ID from your provider.',
    },
    {
      path: prefix + 'apiKey',
      label: 'API key',
      type: 'key',
      hint: 'Choose a credential source. Key input is always masked.',
    },
    {
      path: prefix + 'baseUrl',
      label: 'Endpoint',
      type: 'text',
      optional: true,
      hint: 'Ollama ends in /api. LM Studio ends in /v1. Leave blank for localhost.',
    },
    {
      path: prefix + 'temperature',
      label: 'Temperature',
      type: 'number',
      optional: true,
      hint: '0 to 2. Lower values make output more predictable. Default 0.7.',
    },
    {
      path: prefix + 'maxTokens',
      label: 'Token limit',
      type: 'number',
      optional: true,
      hint: 'Maximum output tokens per request. Default 4096.',
    },
  ];
}

export const fields: Field[] = [
  {
    path: 'default_mode',
    label: 'Default mode',
    type: 'choice',
    options: modes,
    hint: 'Applies to ask and chat. Plan → Execute can run enabled tools.',
  },
  ...roles.flatMap(modelFields),
  {
    path: 'tools.shell',
    label: 'Shell',
    type: 'boolean',
    hint: 'Runs model commands without confirmation. Enable only in a trusted sandbox.',
  },
  {
    path: 'tools.file_system',
    label: 'File system',
    type: 'boolean',
    hint: 'Allow the executor to read, write and list files in Plan → Execute.',
  },
  {
    path: 'tools.web_fetch',
    label: 'Web fetch',
    type: 'boolean',
    hint: 'Allow network requests in Plan → Execute.',
  },
  {
    path: 'session_memory',
    label: 'Save sessions',
    type: 'boolean',
    hint: 'Store future turns, including role activity, in a local SQLite database.',
  },
  {
    path: 'session_db_path',
    label: 'Database path',
    type: 'text',
    hint: 'Use ~/.mrx/sessions.db or choose a local file.',
  },
  {
    path: 'display.stream',
    label: 'Stream answers',
    type: 'boolean',
    hint: 'Show text as it arrives in Think → Answer and Manual chat.',
  },
  {
    path: 'display.show_reasoning',
    label: 'Expand activity',
    type: 'boolean',
    hint: 'Show the reasoner output and plan steps in chat. Ctrl+R toggles this.',
  },
];

export function fieldFor(path: string): Field {
  const field = fields.find((f) => f.path === path);
  if (!field) throw new Error('Unknown setting. Run mrx config keys to list available paths.');
  return field;
}

export function readSetting(config: MrxConfig, path: string) {
  const field = fieldFor(path);
  if (field.type === 'key') {
    const model = config.models[path.split('.')[1] as Role];
    return model && keySource(model);
  }
  return path
    .split('.')
    .reduce<unknown>((v, k) => (v as Record<string, unknown> | undefined)?.[k], config);
}

export function redactedConfig(config: MrxConfig) {
  const safe = structuredClone(config);
  for (const role of roles) {
    const model = safe.models[role];
    if (!model) continue;
    if (model.apiKey !== undefined) model.apiKey = '[redacted]';
    if (model.keychainId) model.keychainId = '[OS credential]';
    if (model.baseUrl && /[@?#]/.test(model.baseUrl)) model.baseUrl = '[redacted endpoint]';
  }
  return safe;
}

function parseField(field: Field, input: string | undefined) {
  if (input === undefined) {
    if (field.optional) return undefined;
    throw new Error(`${field.label} is required.`);
  }
  const text = input.trim();
  if (!text || /\p{Cc}/u.test(text)) throw new Error(`Enter a valid ${field.label.toLowerCase()}.`);
  if (field.type === 'boolean') {
    if (!['true', 'false'].includes(text)) throw new Error('Choose true or false.');
    return text === 'true';
  }
  if (field.type === 'number') {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text) || !Number.isFinite(Number(text)))
      throw new Error('Enter a valid number.');
    return Number(text);
  }
  if (field.options && !field.options.includes(text))
    throw new Error('Choose ' + field.options.join(' | '));
  if (field.path.endsWith('.baseUrl') && (!/^https?:\/\//i.test(text) || /[@?#]/.test(text)))
    throw new Error('Use an HTTP(S) endpoint without credentials, query or fragment.');
  return text;
}

export interface Draft {
  config: MrxConfig;
  // Only newly entered secrets, indexed by new random identifiers. Never serialized.
  pending: Partial<Record<Role, string>>;
}

export function withToolCaller(draft: Draft, enabled: boolean): Draft {
  const next = structuredClone(draft);
  if (enabled && !next.config.models.tool_caller) {
    const { provider, model } = next.config.models.executor;
    next.config.models.tool_caller = { provider, model };
  }
  if (!enabled) {
    delete next.config.models.tool_caller;
    delete next.pending.tool_caller;
  }
  return next;
}

export function editSetting(draft: Draft, path: string, input?: string): Draft {
  if (path === 'models.tool_caller' && input === undefined) return withToolCaller(draft, false);
  const field = fieldFor(path);
  if (field.type === 'key') {
    if (input !== undefined)
      throw new Error(
        'Use mrx setup or mrx config key <role> --stdin. Never pass API keys as command arguments.',
      );
    return editKey(draft, path.split('.')[1] as Role, 'env');
  }
  const value = parseField(field, input);
  const next =
    path.startsWith('models.tool_caller.') && value !== undefined
      ? withToolCaller(draft, true)
      : structuredClone(draft);
  const parts = path.split('.');
  const leaf = parts.pop()!;
  const target = parts.reduce<Record<string, unknown>>(
    (obj, key) => obj[key] as Record<string, unknown>,
    next.config as unknown as Record<string, unknown>,
  );
  if (!target) throw new Error('Enable the tool caller first.');
  if (leaf === 'provider' && target.provider !== value) {
    delete target.apiKey;
    delete target.keychainId;
    delete target.baseUrl;
    delete next.pending[parts[1] as Role];
  }
  if (
    leaf === 'baseUrl' &&
    value !== undefined &&
    keyVariables[target.provider as keyof typeof keyVariables]
  )
    throw new Error('Custom endpoints are available for Ollama and LM Studio.');
  if (value === undefined) delete target[leaf];
  else target[leaf] = value;
  next.config = validateConfig(next.config, 'settings');
  return next;
}

export function editKey(
  draft: Draft,
  role: Role,
  kind: 'os' | 'env' | 'plain',
  secret?: string,
): Draft {
  const next = structuredClone(draft);
  const model = next.config.models[role];
  if (!model) throw new Error('Configure this role first.');
  delete model.apiKey;
  delete model.keychainId;
  delete next.pending[role];
  if (kind === 'env') return next;
  if (!keyVariables[model.provider]) throw new Error('This provider does not require an API key.');
  if (!secret?.trim() || /\p{Cc}/u.test(secret.trim()))
    throw new Error('Enter a non-empty, single-line key.');
  if (kind === 'os') {
    model.keychainId = crypto.randomUUID();
    next.pending[role] = secret.trim();
  } else model.apiKey = secret.trim();
  return next;
}
