# Interaction Modes

Pick a default with `mrx setup` or `mrx config set default_mode manual`. Both `ask` and `chat` honor the saved setting. Override it with `--mode`, or open `/mode` with **Ctrl+O** during chat. Press **Ctrl+R** to expand the model's returned role output. The [terminal guide](TERMINAL.md) covers all shortcuts.

These three modes exchange text. The neural handoff experiments are separate, opt-in research tools.

---

## `think_then_answer`

**Best for:** Complex questions, architecture decisions, anything that benefits from careful reasoning before answering.

### How it works

```
User message
     │
     ▼
┌────────────────────┐
│   REASONER model   │  ← Produces <thinking>...</thinking> + conclusion
└────────────────────┘
     │
     │  conclusion (no raw thinking)
     ▼
┌────────────────────┐
│   EXECUTOR model   │  ← Produces the final user-facing response
└────────────────────┘
     │
     ▼
User sees final response
(+ reasoning if show_reasoning: true)
```

### Algorithm
1. Send the user's message to the **reasoner** model with a system prompt requesting `<thinking>` tags.
2. Extract the `<thinking>` block as the `reasoning` output.
3. Strip the thinking block; pass only the conclusion to the **executor** as context.
4. The executor produces the final response (streamed if `display.stream: true`).

### Example
```bash
mrx ask "what are the trade-offs between SQL and NoSQL for a social network?" \
  --mode think_then_answer --show-reasoning
```

---

## `planner_executor`

**Best for:** Multi-step tasks, code generation, tasks with clear sub-problems that benefit from a plan.

### How it works

```
User message
     │
     ▼
┌────────────────────┐
│   REASONER model   │  ← Produces numbered plan: 1. X  2. Y  3. Z
└────────────────────┘
     │
     ├─ Wave 1: independent steps ──► EXECUTOR calls in parallel
     └─ Wave 2: dependent steps ────► EXECUTOR with prior results
                       │
                       ▼
               EXECUTOR synthesizes
               all step results into
               final cohesive answer
```

### Algorithm
1. Send the user message to the **reasoner** with a prompt requesting a numbered list of steps (no preamble, no markdown).
2. Parse the numbered steps from the reasoner's output.
3. Group steps into execution waves using explicit references such as `step 1` in the numbered plan. Independent steps can execute in parallel; a step referencing an earlier incomplete step waits for a later wave. Each executor call receives the original query, full plan, and available prior results. Tools are available in this mode.
4. After all steps complete, send a synthesis prompt to the **executor**.
5. Return the synthesis as the final response.

### Example
```bash
mrx ask "create a Node.js REST API for managing todo items with tests" \
  --mode planner_executor
```

---

## `manual`

**Best for:** Power users who want explicit control over which model handles each message.

### How it works

```
User message
     │
     ├─ starts with @reasoner ──► REASONER model
     ├─ starts with @executor ──► EXECUTOR model
     ├─ starts with @tool_caller ─► TOOL_CALLER model
     └─ no prefix ──────────────► EXECUTOR model (default)
```

> Manual mode currently selects a model but does not dispatch tools. `@tool_caller` routes to the configured tool-caller model (or executor fallback). Actual tool execution is wired to `planner_executor`.

### Prefix syntax
| Prefix | Routes to |
|---|---|
| `@reasoner <message>` | Reasoner model |
| `@executor <message>` | Executor model |
| `@tool_caller <message>` | Tool caller model (falls back to executor) |
| _(no prefix)_ | Executor model |

### Example
```bash
mrx chat
# In TUI:
> @reasoner analyze the trade-offs between microservices and monoliths
> @executor write a one-page summary of microservices benefits
> @tool_caller read the file ./architecture.md and summarize it
```
