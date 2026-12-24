import { createRequire } from 'node:module';
import type { ModelConfig, Provider } from '../types/index.js';

export const keyVariables: Partial<Record<Provider, string>> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  google: 'GOOGLE_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
};

export const storeName =
  process.platform === 'win32'
    ? 'Windows Credential Manager'
    : process.platform === 'darwin'
      ? 'macOS Keychain'
      : 'Linux Secret Service';

type Entry = {
  getPassword(): string | null;
  setPassword(secret: string): void;
  deleteCredential(): boolean;
};

export type Vault = (provider: Provider, id: string) => Entry;

// Optional native module. Only load it when the user opts in to a stored key.
export const vault: Vault = (provider, id) => {
  const { Entry } = createRequire(import.meta.url)('@napi-rs/keyring');
  return new Entry(`mrx-ai/${provider}/${id}`, provider, { linux: { store: 'secret-service' } });
};

export function storageError() {
  return new Error(
    `Cannot access ${storeName}. Unlock the credential store or choose an environment variable in mrx setup.`,
  );
}

export function resolveApiKey(model: ModelConfig, storage: Vault = vault): string {
  const variable = keyVariables[model.provider];
  if (!variable) throw new Error('This provider does not require an API key.');
  if (model.keychainId) {
    let key;
    try {
      key = storage(model.provider, model.keychainId).getPassword();
    } catch {
      throw storageError();
    }
    if (!key) throw new Error(`API key missing from ${storeName}. Run mrx setup to replace it.`);
    return key;
  }
  const key = model.apiKey ?? process.env[variable];
  if (!key) throw new Error(`Missing ${model.provider} API key. Set ${variable} or run mrx setup.`);
  return key;
}

export function keySource(model: ModelConfig): string {
  if (model.keychainId) return storeName;
  if (model.apiKey !== undefined) return 'Plain text (masked)';
  const name = keyVariables[model.provider];
  if (!name) return 'No key required';
  return `${name} · ${process.env[name] ? 'set' : 'missing'}`;
}
