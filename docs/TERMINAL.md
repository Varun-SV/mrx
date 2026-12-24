# Terminal guide

MRX is a multi-model assistant. A **reasoner** prepares a conclusion or plan, an **executor** responds, and an optional **tool caller** can be addressed directly in Manual mode. These roles exchange text. The [neural research labs](../research/documents/README.md) run separately.

## First session

Use **MRX 0.2.0 or later**. If `mrx --version` shows an earlier version, the setup command is unavailable. Install the prebuilt archive from GitHub Pages with Node.js 22.12 or newer.

```bash
npm i -g https://varun-sv.github.io/mrx/mrx.tgz
mrx --version
mrx setup
mrx check --offline
mrx chat
```

1. Choose **User-wide** for a personal default, or **This project** for the current directory.
2. Pick a mode. **Think → Answer** is the default. **Manual** calls one role per turn. **Plan → Execute** can run enabled tools without confirmation.
3. Choose each role’s provider and enter its model ID. Ollama and LM Studio use a running model server. For cloud providers, choose **API key** and a [credential source](CONFIGURATION.md). The tool caller can reuse the executor.
4. Review **Tools** and **Chat**. Session history is off by default. Turning it on stores future turns and role activity in local SQLite.
5. Press **Ctrl+S** to review, then **Enter** to write the file. **Esc** returns to editing. From the editor, **Esc** lets you discard changes.

The wizard also accepts `mrx setup --global`, `mrx setup --project` and `mrx setup --config ./custom.yaml`. Navigate with **↑ ↓**, press **Enter** to edit, and move between sections with **Tab**, **Shift+Tab** or **← →**. Clear a text field with **Ctrl+U** from its end. An empty optional field restores the provider default.

**Check the connection** with `mrx check` when ready. It sends a short test to each configured role and can incur API charges. `mrx check --offline` validates the file without reading keys or contacting models.

## Work in chat

Start typing a question, or open **Ctrl+K** and filter the commands. In Think → Answer, the header switches from the reasoner to the executor as each provider request starts. Expand activity to read the model’s returned text and plan steps. Visibility is a display preference. It does not change what gets stored when session history is on.

| Action | Command | Keys |
|---|---|---|
| Search commands | `/` then Enter | Ctrl+K |
| Edit the active configuration | `/config` | Ctrl+P |
| Choose a different file | `/config project` or `/config global` | |
| Change mode for this conversation | `/mode` | Ctrl+O |
| Expand or collapse role activity | `/activity` | Ctrl+R |
| New conversation | `/new` | Ctrl+N |
| Find a saved session | `/sessions` | Ctrl+L |
| Keyboard reference | `/help` | |
| Leave chat | `/quit` | Ctrl+C |

Saving in chat keeps the conversation and applies settings to subsequent prompts. The chosen file is active for this chat. When you relaunch, normal [file precedence](CONFIGURATION.md) applies. If you change providers, subsequent prompts can send conversation history to the new provider. Start a new conversation first to keep histories separate.

## Edit, navigate and stop

- **Enter** sends. **Ctrl+J** inserts a line break. Use `//` at the beginning to send a literal slash.
- **← →** move the cursor. **Ctrl+A** and **Ctrl+E** jump to the start and end. **Ctrl+W** deletes a word, **Ctrl+U** clears text to the left, and **Ctrl+D** deletes the next character.
- **↑ ↓** recall prompts and restore a pending draft. **Tab** completes the first matching slash command.
- **PgUp** and **PgDn** scroll through long responses. **Esc** returns to the latest message.
- During generation, **Esc** requests cancellation and restores the prompt for editing. A request already received by a provider may still incur charges. Tool actions already performed cannot be undone.
- If a terminal intercepts a shortcut, use the slash command instead.

## Resume work

```bash
mrx config set session_memory true
mrx chat
mrx sessions
mrx chat --session a1b2c3d4
```

Replace the example prefix with a session ID from `mrx sessions`. Use `/sessions` to filter by name or ID. Turning history off leaves the existing database in place.

See [configuration and API keys](CONFIGURATION.md), [providers](PROVIDERS.md) and [routing modes](MODES.md).
