# MRX — a multi-model terminal assistant

> Choose a reasoner, executor and optional tool caller. Standard chat passes text between roles. The opt-in research labs explore neural state transfer.

[![npm version](https://img.shields.io/npm/v/mrx-ai)](https://www.npmjs.com/package/mrx-ai)
[![CI](https://github.com/Varun-SV/mrx/actions/workflows/ci.yml/badge.svg)](https://github.com/Varun-SV/mrx/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen)](https://nodejs.org)

---

[**Explore the interactive website →**](https://varun-sv.github.io/mrx/) · [Documentation](https://varun-sv.github.io/mrx/guide/)

**Start in your terminal** · `npm install -g mrx-ai` → `mrx setup` → `mrx chat`. Open the command palette with `Ctrl+K`. [Terminal guide](docs/TERMINAL.md) · [Settings and API keys](docs/CONFIGURATION.md)

**Research preview** · [Explore recorded transfers](https://varun-sv.github.io/mrx/lab/) · [Run the document lab locally](research/documents/README.md).
Open a file or paste text, then ask questions in your own words. Qwen2.5 Base reads once.
Qwen2.5 Instruct answers from the saved attention keys and values. Watch the transfer,
inspect attention and check the reader's quotes against the source. Run `npm run documents`
from a source checkout after setting up the local models.

The [route lab](research/routes/README.md) tests a GPT-2 to Llama transfer on maps.
The [first experiment](research/latent/README.md) transfers a digit for JSON or XML output.
The [evidence handoff lab](research/handoff/README.md) asks MRX to cite a changing fact
using Cascade AI's scheduler and EviCortex's dated memory. The scripted run needs no model weights.
These experiments run separately from the standard MRX CLI.

## Why mrx?

- **Role separation** — Use a powerful reasoning model (e.g. `qwen3:14b`) for planning and a fast executor model (e.g. `gpt-4o-mini`) for output. Stop paying reasoning prices for every token.
- **Provider-agnostic** — Mix Ollama, OpenAI, Anthropic, Google Gemini, LM Studio, and OpenRouter in the same session. One config file, zero vendor lock-in.
- **Zero lock-in** — Fully open source (MIT). Your config, your models, your data.

---

## Quick Start

Install [MRX from npm](https://www.npmjs.com/package/mrx-ai) with Node.js 22.12 or newer. The terminal settings editor requires **MRX 0.2.0 or newer**.

```bash
npm install -g mrx-ai
mrx --version
mrx setup
mrx check --offline
mrx chat
```

Choose user-wide or project settings, select providers and enter the exact model IDs. Press `Ctrl+S` to review and `Enter` to save. For one answer, run `mrx ask "explain recursion"`.

You can skip setup if Ollama is running with both default models installed. Pull them with `ollama pull qwen3:8b` and `ollama pull llama3.1:8b`. Cloud providers work independently of Ollama.

---

## Other ways to run MRX

### One question with npx

```bash
npx mrx-ai ask "what is the capital of France?"
```

### GitHub Pages build

To try the build from the latest successful Pages deployment, use the command below. It can include changes ahead of the npm release.

```bash
npm i -g https://varun-sv.github.io/mrx/mrx.tgz
```

### Local development
```bash
git clone https://github.com/Varun-SV/mrx.git
cd mrx
npm install
npm run dev -- ask "hello"
```

---

## Configuration

Run `mrx setup` or `mrx config` to edit every setting. In chat, type `/config` or press `Ctrl+P`. Review changes before saving. The next prompt uses the saved settings.

For scripts, choose a scope explicitly or edit the active file. A project file takes precedence over the user-wide file. Each is a complete configuration.

```bash
mrx config path
mrx config set default_mode manual --project
mrx config set models.executor.model llama3.1:8b --project
mrx config get default_mode
mrx config show --json
mrx check --offline
```

You can also edit `./mrx.config.yaml` or `~/.mrx/mrx.config.yaml` directly. Here's a mixed local and cloud example.

```yaml
# mrx.config.yaml
default_mode: think_then_answer

session_memory: true
session_db_path: ~/.mrx/sessions.db

models:
  reasoner:
    provider: ollama
    model: qwen3:14b
    temperature: 0.6
    maxTokens: 8192

  executor:
    provider: openai
    model: gpt-4o-mini
    temperature: 0.7
    maxTokens: 4096

  # Optional — falls back to executor if omitted
  tool_caller:
    provider: openrouter
    model: google/gemini-flash-1.5
    temperature: 0.2
    maxTokens: 2048

tools:
  shell: false
  file_system: true
  web_fetch: true

display:
  show_reasoning: false
  stream: true
```

See [docs/CONFIGURATION.md](docs/CONFIGURATION.md) for every config option.

---

## Providers

| Provider | Env Var | Setup |
|---|---|---|
| **Ollama** | _(none)_ | `ollama pull qwen3:8b` |
| **OpenAI** | `OPENAI_API_KEY` | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| **Anthropic** | `ANTHROPIC_API_KEY` | [console.anthropic.com](https://console.anthropic.com) |
| **Google Gemini** | `GOOGLE_API_KEY` | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) |
| **LM Studio** | _(none)_ | Start server in LM Studio app |
| **OpenRouter** | `OPENROUTER_API_KEY` | [openrouter.ai/keys](https://openrouter.ai/keys) |

For cloud roles, choose **API key** in setup. MRX masks input and recommends Windows Credential Manager, macOS Keychain or Linux Secret Service. Environment variables work too. Plaintext YAML requires an explicit confirmation in setup. Never commit API keys or pass them as command arguments.

See [docs/PROVIDERS.md](docs/PROVIDERS.md) for detailed provider setup.

---

## Interaction Modes

### `think_then_answer` (default)
The **reasoner** writes a conclusion. MRX hands that text to the **executor**, which writes the user-facing answer.

```bash
mrx ask "design a REST API for a todo app" --mode think_then_answer
```

Best for: complex questions, architecture decisions, explanations requiring depth.

### `planner_executor`
The **reasoner** produces a numbered step-by-step plan. The **executor** runs steps in dependency-based waves (independent steps can run in parallel), then synthesizes a final answer.

```bash
mrx ask "refactor this codebase to use async/await" --mode planner_executor
```

Best for: multi-step tasks, code generation, tasks with clear sub-problems.

### `manual`
You choose the model by prefixing your message with `@reasoner`, `@executor`, or `@tool_caller`. No prefix routes to `@executor`.

```bash
mrx chat --mode manual  # then type: @reasoner what's the best architecture for X?
```

Best for: power users who want explicit control over routing. Manual mode currently selects the model but does not dispatch tools; tool execution is wired to `planner_executor`.

See [docs/MODES.md](docs/MODES.md) for ASCII flow diagrams and more examples.

---

## CLI Reference

| Command | Description |
|---|---|
| `mrx setup` / `mrx config` | Guided terminal settings with review and save |
| `mrx config keys` | List settings, types and choices |
| `mrx config path` / `show` / `get <path>` | Find the file or inspect masked settings |
| `mrx config set <path> <value>` / `unset <path>` | Save a value or remove an optional setting |
| `mrx config key <role> --stdin` | Pipe a secret into the OS store |
| `mrx ask <prompt>` | One-shot: send a prompt, print the response |
| `mrx chat` | Start an interactive TUI session |
| `mrx sessions` | List saved sessions |
| `mrx check --offline` | Validate settings locally |
| `mrx check` | Send a small test request to each configured role. Provider charges may apply. |

### `mrx ask` flags

| Flag | Default | Description |
|---|---|---|
| `-m, --mode <mode>` | Saved `default_mode` | Override for this request |
| `-c, --config <path>` | auto-detect | Path to config file |
| `--show-reasoning` | off | Print the reasoning trace |

### `mrx chat` flags

| Flag | Description |
|---|---|
| `-m, --mode <mode>` | Starting interaction mode |
| `-c, --config <path>` | Path to config file |
| `-s, --session <id>` | Resume by ID or its unique 8-character prefix |

---

## TUI Keybindings

| Key | Action |
|---|---|
| `Enter` | Send message |
| `Ctrl+K` / `/` | Search commands / see suggestions |
| `Ctrl+P` / `/config` | Edit settings without leaving chat |
| `Ctrl+O` / `/mode` | Choose a mode for this chat |
| `Ctrl+R` / `/activity` | Expand or collapse role output |
| `Ctrl+J` | Insert a newline |
| `Ctrl+N` / `Ctrl+L` | New chat / browse saved sessions |
| `PgUp` / `PgDn` | Scroll responses |
| `Esc` | Stop generation or close a panel |
| `Ctrl+C` | Quit |

---

## Tools

Tools let models interact with your environment. Enable them in config:

| Tool | Config key | What it does |
|---|---|---|
| Shell | `tools.shell: true` | Run bash commands via `execa` |
| File System | `tools.file_system: true` | Read, write, and list files |
| Web Fetch | `tools.web_fetch: true` | Fetch URLs and extract text |

> ⚠️ **Security note**: `shell: true` executes model-requested bash commands directly, without confirmation. Keep it disabled unless you trust the input and models and are running in a sandboxed environment.

See [docs/TOOLS.md](docs/TOOLS.md) for full tool documentation.

---

## Session History

Enable persistent conversation history with `mrx config set session_memory true` or the following YAML.

```yaml
session_memory: true
session_db_path: ~/.mrx/sessions.db
```

Then list sessions:
```bash
mrx sessions
# a1b2c3d4 My session [think_then_answer] 12 messages

# Resume a session in TUI:
mrx chat --session a1b2c3d4
```

---

## Contributing

See [CONTRIBUTING.md](docs/CONTRIBUTING.md) for development setup, branch conventions, and how to submit a PR.

---

## License

MIT © [Varun S V](https://github.com/Varun-SV)
