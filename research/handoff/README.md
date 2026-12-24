# Can MRX cite the right version of a changing fact?

A fictional project named Lumen announces Dublin as its launch city, then moves the launch to Oslo. A second project uses the same name and says Tokyo. Ask the same question at three dates. Can the reader use the right source for each answer and leave a gap when the project has said nothing?

This is a source-only experiment. It keeps the three repositories independently installable and uses one scheduler for the whole run.

## Run the experiment

Use Node.js 22.22.2 or later, Python 3.12 or later and Git. From the MRX checkout, run the following in a POSIX shell. The extra packages stay under `research/`. On Windows, activate the virtual environment with `research\.local\handoff\Scripts\Activate.ps1` in PowerShell.

```sh
npm ci
npm install --prefix research/handoff --no-save --ignore-scripts cascade-ai@1.4.0
python -m venv research/.local/handoff
. research/.local/handoff/bin/activate
python -m pip install "git+https://github.com/Varun-SV/EviCortex.git@48e16d64fceb65014a71c84bff14fe979dfc4e1d"

npm run handoff
npm run handoff -- --withhold
npm run test:handoff
```

The default run needs no API key or model download. It starts a temporary Python process over stdio and a scripted Ollama endpoint on a random loopback port. The endpoint reads the structured facts and echoes the reasoner's selection through the executor. This exercises the provider adapter and both MRX roles. **It measures whether the evidence survives the handoff. Model accuracy is still an open question.**

### Expected results

| Date at midnight UTC | With evidence | Source | With evidence withheld |
| --- | --- | --- | --- |
| 2024-12-01 | Abstain | None | Abstain |
| 2025-02-01 | Dublin | `brief/v1` | Abstain |
| 2025-04-01 | Oslo | `brief/v2` | Abstain |

An abstention appears as a null city and citation. The last date is the exact moment the old claim expires. Compare source names and quotes across runs because the in-memory database assigns fresh evidence IDs on every launch. The tests also check both provider requests for the other project's city.

To try real inference, start Ollama locally with MRX's default models (`qwen3:8b` and `llama3.1:8b`) already installed. Run `npm run handoff -- --ollama` and `npm run handoff -- --ollama --withhold`. Both use `127.0.0.1:11434`, temperature zero, empty history and disabled MRX tools. The lab uses no user config. Count invalid JSON, unsupported answers and missed facts as failures. The command exits with an error in those cases.

## What crosses each boundary

1. [Cascade AI](https://github.com/Varun-SV/Cascade-AI) compiles a fixed graph and schedules three independent recall requests, then one timeline task. Its MCP client talks to a single [local fixture](memory.py). The Python server processes requests serially, so the first scheduling wave implies no speedup.
2. [EviCortex](https://github.com/Varun-SV/EviCortex) stores the original and the correction with an explicit `supersedes` link. Its read-only toolkit binds the session to `lab/alpha`. Each dated capsule has a 128-token cap using EviCortex's estimate of one token per three UTF-8 bytes. The report's `tokens` covers the capsule alone. With `--withhold`, the same lookups run and MRX sees only the date and format version.
3. [MRX](../../src/engine/modes/thinkThenAnswer.ts) receives all three capsules in date order for one `think_then_answer` call. The [lab](handoff.mjs) checks the final array against each date. A city needs a matching fact and an ID from that fact. Only then does the host expand the ID and verify the claim's subject, predicate, value and validity interval. Expanded quotes stay out of the model input.

A successful expansion shows that the stored claim supports the answer. A person still needs to check whether the claim accurately interprets its source. All dates are visible in one prompt, so this setup tests citation selection across dates. It cannot establish what a model would have known with later information hidden.

## What would justify closer integration?

Run a held-out set of corrections, conflicts and missing facts. Compare the same reader with dated capsules, an equal-budget transcript and withheld evidence. Keep the model versions, prompts and scoring fixed. Report answer accuracy, correctly supported citations, abstentions, cross-project leaks, latency and total model tokens separately.

Keep the projects separate while those results are unknown. Any cross-project disclosure or accepted out-of-date citation should block wider use. If the same failure occurs in one component alone, fix it there first. If the integration improves supported answers at an acceptable cost, the next experiment is a small reusable adapter. A repository merger would need a separate reason, such as a demonstrated need for coordinated releases.
