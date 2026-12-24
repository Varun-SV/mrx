# Configuration Reference

Use [MRX 0.2.0 or newer](TERMINAL.md). Run `mrx setup` to configure every setting in the terminal. In `mrx chat`, use `/config` or **Ctrl+P**. **Tab** moves through roles, tools and display settings. **Ctrl+S** opens review. Press **Enter** there to save. The [terminal guide](TERMINAL.md) covers all shortcuts.

## Files and precedence

MRX reads the first applicable file. Each file contains a complete configuration.

1. An explicit `--config <path>`
2. `./mrx.config.yaml` in the current directory
3. `~/.mrx/mrx.config.yaml` for the current user
4. Built-in defaults using Ollama with `qwen3:8b` and `llama3.1:8b`

An explicit file must exist for chat, ask, check and read commands. Setup and write commands can create it. Use `--project`, `--global` or `--config <path>` to pick a destination. Without a flag, script commands target the project file if present, otherwise the user file. New files start from built-in defaults. User secrets do not get copied into new projects.

Inspect the configuration and tool settings before running MRX in an unfamiliar directory. Keep private files out of version control.

## Scriptable settings

```bash
mrx config path
mrx config keys
mrx config show --json
mrx config get models.executor.model
mrx config set default_mode manual --project
mrx config set models.executor.provider ollama --project
mrx config set models.executor.model llama3.1:8b --project
mrx config set models.executor.temperature 0.4 --project
mrx config set tools.shell false --project
mrx config set session_memory true --global
mrx config unset models.executor.temperature --project
mrx check --offline
```

- `show` prints masked YAML or JSON. `get` reads one path. An unset optional field causes a nonzero exit. `keys` lists accepted fields and choices.
- `set` validates the result before replacing the file. Use `true` or `false` for toggles. Unknown paths, invalid numbers and malformed YAML fail without overwriting the original.
- `unset` removes optional fields. `mrx config unset models.tool_caller` restores the executor fallback. Setting a tool-caller model or provider creates the role from the executor’s provider and model ID without copying credentials.
- Changing a provider clears the old endpoint and credential. Update the model ID to one your new provider serves. Only Ollama and LM Studio accept custom endpoints.
- `mrx check --offline` checks syntax and settings without reading keys or contacting providers. `mrx check` sends a small, potentially billable request per configured role.

## API keys

Select a cloud provider in **Reasoner**, **Executor** or **Tool caller**, then open **API key**. Input is masked. To migrate an inline key, select the operating system store, re-enter the key and save.

| Source | How it works |
|---|---|
| OS credential store (recommended) | Windows Credential Manager, macOS Keychain or Linux Secret Service holds the secret. Only a generated `keychainId` reference goes into YAML. |
| Environment | Set the provider variable in the environment that starts MRX. This is the default when neither key field exists. |
| Plain text in YAML | Choose this explicitly and confirm the warning. Anyone who can read the file can read the key, including through backups or source control. |

The [keyring binding](https://github.com/Brooooooklyn/keyring-node) is optional. Linux requires a running, unlocked Secret Service implementation for persistent storage. If the store or native module is unavailable, the save fails. Choose environment lookup for a headless server. A missing stored key also requires an explicit choice of another source.

Use `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_API_KEY` or `OPENROUTER_API_KEY`. Ollama and LM Studio need no cloud key.

For automation, pipe a single-line secret from an existing secret manager into `mrx config key executor --stdin --global` after configuring a cloud executor. Substitute `reasoner` or `tool_caller` for the other roles. Use setup to type a key privately. Never put a secret in a command argument.

```bash
mrx config get models.executor.apiKey --global
mrx config unset models.executor.apiKey --global
```

The first command reports the source only. The second switches back to environment lookup and removes the role’s configured key. Replacing a key, switching providers or removing a role also retires its old credential after saving. Treat references as local to that file and user. Copying a file with a reference can couple its key lifecycle to the original. Deleting a file manually can leave an unused `mrx-ai/` entry in your OS store.

## Full Schema

```yaml
# Interaction mode to use when none is specified on the command line
# Options: planner_executor | think_then_answer | manual
default_mode: think_then_answer       # default: think_then_answer

# Persist conversation history to a SQLite database
session_memory: false                  # default: false
session_db_path: ~/.mrx/sessions.db   # default: ~/.mrx/sessions.db
                                       # ~ is expanded to $HOME

models:
  reasoner:
    provider: ollama                   # required: openai | anthropic | google | ollama | lmstudio | openrouter
    model: qwen3:8b                    # required: model name (provider-specific)
    baseUrl: http://localhost:11434/api  # optional: custom endpoint (ollama/lmstudio)
    temperature: 0.6                   # optional: 0.0–2.0 (default: 0.7)
    maxTokens: 8192                    # optional: max output tokens (default: 4096)

  executor:
    provider: ollama
    model: llama3.1:8b
    temperature: 0.7
    maxTokens: 4096

  # Optional model for @tool_caller in Manual mode
  tool_caller:
    provider: openrouter
    model: google/gemini-flash-1.5
    temperature: 0.2
    maxTokens: 2048

tools:
  shell: false        # Allow bash command execution (default: false)
  file_system: true   # Read/write/list files (default: true)
  web_fetch: true     # Fetch URLs (default: true)

display:
  show_reasoning: false  # Expand role activity in chat (default: false)
  stream: true           # Stream tokens as they arrive (default: true)
```

---

## Field Reference

### `default_mode`
- Type: `'planner_executor' | 'think_then_answer' | 'manual'`
- Default: `'think_then_answer'`
- The interaction mode used when none is specified via `--mode`.

### `session_memory`
- Type: `boolean`
- Default: `false`
- When `true`, conversation history is persisted to SQLite at `session_db_path`.

### `session_db_path`
- Type: `string` (path, `~` expanded)
- Default: `~/.mrx/sessions.db`
- Path to the SQLite database file. Parent directory is created automatically.

### `models.reasoner` / `models.executor` / `models.tool_caller`
Each model config accepts:

| Field | Type | Required | Description |
|---|---|---|---|
| `provider` | string enum | ✅ | One of the 6 supported providers |
| `model` | string | ✅ | Model identifier (e.g. `gpt-4o`, `llama3.1:8b`) |
| `baseUrl` | URL string | ❌ | Custom endpoint (Ollama/LM Studio) |
| `keychainId` | UUID | ❌ | Generated by MRX for an OS-stored credential |
| `apiKey` | string | ❌ | Plaintext key. Mutually exclusive with `keychainId`. Overrides the provider variable. |
| `temperature` | number 0–2 | ❌ | Sampling temperature (default: 0.7) |
| `maxTokens` | positive integer | ❌ | Max output tokens (default: 4096) |

`tool_caller` is optional and falls back to `executor` if absent. This role routes `@tool_caller` prompts in Manual mode. Plan → Execute supplies enabled tools to the executor.

### `tools`
- `shell`: `boolean` — enables the `run_shell` tool. Default `false` (off by default for safety).
- `file_system`: `boolean` — enables `read_file`, `write_file`, `list_directory`. Default `true`.
- `web_fetch`: `boolean` — enables `web_fetch`. Default `true`.

### `display`
- `show_reasoning`: `boolean` — expand the returned role text and plan steps in chat. Default `false`.
- `stream`: `boolean` — stream replies in Think → Answer and Manual chat. Plan → Execute reports step progress. Default `true`.
