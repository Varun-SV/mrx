# Live neural handoff in MRX

Can the reasoner change what the executor says without sending it a word? On a small arithmetic task, **yes**. Can we switch executors, preserve the answer across formats, and outperform a text handoff? The results depend strongly on the pair. See the [experiment report](RESULTS.md) for the measurements and failure cases.

This is a source-only experiment. It runs two frozen, local neural networks in one Python process. The standard MRX modes and npm distribution are unchanged.

[Phase 2 opens a live dashboard](../routes/README.md) where the source reads a map once and only the reader sees follow-up questions.

## Try it

Run from the MRX repository root. Use Python 3.12 with a compatible PyTorch build and a CUDA GPU for the default quantized Llama model. The tested versions are in the [first run](results/llama-gpt2.json). The 4-bit checkpoint also used bitsandbytes 0.49.1.

```shell
python -m pip install -r research/latent/requirements.txt
npm run latent -- live
```

The loader uses the local Hugging Face cache by default. On a machine without the weights, add `--download` before `live` to allow fetching them. You can run `python -m research.latent` in place of `npm run latent --`.

Try these inputs in order. The console streams B's actual first line on each turn.

| Input | What happens |
| --- | --- |
| `3+4` | A reads the expression. B receives a vector and generates a JSON line. |
| `-2` | A uses its previous continuous state as the first operand. B receives a fresh vector. |
| `:xml` | B writes XML from the same saved vector. A does no new work. |
| `:json` | B writes JSON from that vector again. |
| `:reset` | Discard the saved state while keeping both models loaded. |
| `:quit` | End the process. |

Only use **single-digit operands, intermediate values and answers from 0 through 9**. The parser splits addition and subtraction into steps from left to right. It never computes a live answer, so an out-of-range step can silently yield a plausible wrong digit. Worded questions with a one-digit answer are an exploratory test. The models often fail on them.

The defaults are `unsloth/llama-3.2-1b-instruct-unsloth-bnb-4bit` as A and `gpt2` as B. Put model and format options before the subcommand.

```shell
npm run latent -- --format xml ask "3+4-2"
npm run latent -- --executor distilgpt2 --tune-writer live
npm run latent -- --reasoner distilgpt2 --executor gpt2 --device cpu live
```

Changing either checkpoint rebuilds the map in memory at startup. The current adapter needs a Transformers causal decoder that exposes hidden states, accepts input embeddings and cached decoding, and supports the required single-token digits. A must encode each bare digit as one token. B must encode each digit with its preceding space as one token. Remote model code is disabled and checkpoints must use safetensors. Different widths, token IDs, vocabularies and layer counts are allowed. A text-only provider connection cannot supply these tensors.

## What crosses the boundary

```mermaid
flowchart LR
    Q[Question or next operation] --> A[Frozen reasoner A]
    A --> |Hidden state| P[Linear projection]
    P --> |Next operand vector| A
    P --> |One input vector| B[Frozen executor B]
    F[Fixed format examples] --> B
    B --> |Greedy decoding| O[JSON or XML]
```

1. **Fit once per process.** Run A on 54 one-step arithmetic examples in two prompt styles. These 108 labeled examples use right operands 0, 1 or 2. Read the final non-padding position at A's penultimate hidden layer by default. Use `--layer` to run an ablation.
2. **Learn the projection.** Each calibration label selects a pair of target embeddings for the same digit in A and B. Center the activation matrix X and the paired target matrix Y. Fit ridge regression in sample space using the following map, with λ equal to 0.1 times the mean diagonal of Xc Xcᵀ.

   ```text
   Xc = X - mean(X)
   Yc = Y - mean(Y)
   projection(h) = mean(Y) + (h - mean(X)) Xcᵀ (Xc Xcᵀ + λI)⁻¹ Yc
   ```

   Here the means refer to the original matrices and the products use the centered matrices. The implementation solves a linear system. The output splits into an A-width carry vector and a B-width message. For Llama → GPT-2 those widths are 2,048 and 768. The live path skips A's vocabulary head entirely.
3. **Continue the calculation.** For `3+4-2`, A processes `3+4=` after fixed demonstrations. On its next pass A sees the demonstrations, the carry in the operand slot and `-2=`. No intermediate digit is selected. MRX supplies the step boundaries. A does one forward pass per operation.
4. **Write the answer.** B gets ten constant formatting examples followed by `Value:`, one injected vector and ` =>`. Each demonstration shows one possible digit and the requested serialization. The question, arithmetic, reference answer and A's tokens never enter this prompt. B generates the entire response up to a newline, end token or 12 tokens. The software does no correction.

The optional `--tune-writer` learns ten external B-width vectors by teaching B to reproduce the two formats for each digit. It runs 24 Adam updates with a learning rate of 0.02, alternating the vectors with copies blended 30% toward their mean. Only those 7,680 numbers change for DistilGPT-2. Model parameters stay frozen. Fitting uses no evaluation questions. The benchmark gives the decoded-text comparison the same calibrated vectors.

**Scope.** The centered targets span at most nine directions because training has only ten distinct labels. This channel can communicate a task result. It cannot establish that a full reasoning process has moved from A to B. The handoff happens at operation boundaries before B decodes. There is no continuous synchronization of two simultaneous token streams.

## Reproduce the experiments

```shell
python -m unittest research.latent.test_bridge -v
npm run latent -- benchmark --out summary.json --trials examples.jsonl
npm run latent -- --executor distilgpt2 benchmark --out distil.json
npm run latent -- --executor distilgpt2 --tune-writer benchmark --out tuned.json
npm run latent -- --reasoner distilgpt2 --executor gpt2 benchmark --out alternate.json
```

The tests run on CPU with no pretrained weights. The benchmark runs real models. The calibrated run includes an extra set of four-operation chains and the paired uncalibrated controls. `--trials` writes each synthetic or hand-written question, target, raw predictions and both generations for every control. Only the benchmark uses A's output head for comparisons. The interactive console stores state only in process memory. Its prompts and activations bypass MRX session history, tools and network providers.

Use `python -m research.latent` directly for piped input in PowerShell. Some versions of the npm PowerShell wrapper consume flags when reading from a pipeline.

See [bridge.py](bridge.py) for the neural interface, [prompts.py](prompts.py) for its calibration contract and [benchmark.py](benchmark.py) for the interventions and metrics.
