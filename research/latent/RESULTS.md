# Can MRX pass a result between two running neural networks?

**Yes, for a narrow task.** A live activation from Llama 3.2 changed GPT-2's answer even though GPT-2 never saw the question. With the matching activation, GPT-2 answered 185 of 200 arithmetic chains correctly in both JSON and XML. Swapping the activation with another request's reduced that to 14. Passing the digit as text scored 200.

Keep the existing MRX text path as the default. This experiment establishes that the receiver uses the signal. General reasoning transfer and a speed advantage remain unproven.

## Live example

In a local session, entering `3+4` produced `{"answer": 7}`. Entering `-2` next produced `{"answer": 5}`. Switching to `:xml` produced `<answer>5</answer>` without another forward pass through Llama. The second calculation consumed a continuous carry vector. The printed line was never fed back.

The [run guide](README.md) describes how to reproduce that interaction and lists the limits of the inputs.

## What changed when the executor changed?

Each cell counts questions answered correctly **in both formats**. A malformed response, a wrong value or a disagreement between formats fails that question. All rows here use the same frozen 4-bit Llama 3.2 1B Instruct as A. B generates every response token.

| Executor and input | 2 operations / 100 | 3 operations / 100 | 4 operations / 100 | Worded / 20 |
| --- | ---: | ---: | ---: | ---: |
| [GPT-2, neural](results/llama-gpt2.json) | 93 | 92 | — | 5 |
| GPT-2, swapped neural signal | 8 | 6 | — | 1 |
| GPT-2, decoded digit | 100 | 100 | — | 16 |
| [DistilGPT-2, neural](results/llama-distilgpt2.json) | 10 | 10 | 11 | 0 |
| [DistilGPT-2, calibrated neural](results/llama-distilgpt2-tuned.json) | 94 | 92 | 87 | 5 |
| DistilGPT-2, calibrated with swapped signal | 10 | 6 | 9 | 1 |
| DistilGPT-2, calibrated with decoded digit | 100 | 100 | 100 | 16 |

The four-operation set was added after the first runs. Its uncalibrated DistilGPT-2 value comes from the paired `untuned` control in the calibrated run. Dashes mean the condition was never measured.

[Inspect the 320 inputs and generated lines](results/predictions.csv). Each row contains the reference digit, A's decoded comparison and the main neural, swapped and text outputs. The `donor_row` column is the one-based data row used for the swap, excluding the header. Blank GPT-2 columns on four-operation chains indicate an unmeasured condition. Other blanks indicate a failed digit handoff.

**Format and content can separate.** GPT-2 generated valid JSON and XML on all 200 arithmetic items. It got 195 right in JSON and 186 in XML. The two formats gave different digits 15 times. For example, given the same vector for `9-5+4`, GPT-2 wrote 7 in JSON and 6 in XML. Both missed 8. A format validator alone would accept both.

**The executor needs its own calibration.** DistilGPT-2 struggled to copy even an ordinary digit in the fixed prompt. Training ten external input vectors on 20 digit-format pairs raised joint accuracy from 11 to 87 on 100 fresh four-operation chains. This adjustment improved the text comparison too. It teaches B how to read the digit in these two formats. The vectors have never been trained on a four-operation calculation.

**The main failure is transfer outside calibration.** On 20 worded questions, Llama's direct answer token was correct 16 times. The neural interface to GPT-2 and the calibrated interface to DistilGPT-2 each got only five right in both formats. A single-digit range alone does not make a task compatible.

**Changing the reasoner matters too.** With GPT-2 still writing, [DistilGPT-2 as the reasoner](results/distilgpt2-gpt2.json) scored 15/200 on the same two- and three-operation chains, compared with 16/200 after swapping messages and 25/200 with decoded digits. The source model itself struggled with arithmetic. Rebuilding the projection for a compatible architecture does not guarantee useful transfer.

## Does the receiver actually use A?

The reference pair below is Llama → GPT-2. Counts combine the two- and three-operation sets.

| Intervention | Both correct / 200 | What it tests |
| --- | ---: | --- |
| Matching state | 185 | End-to-end behavior |
| Rotate the final state by one request within each batch | 14 | Does B follow another request's state? |
| Replace each message with the calibration mean | 20 | Can the prompt alone predict the answer? |
| Rotate the first intermediate carry before continuing A | 32 | Is the first step used later? |
| Fit and use the same map at A's layer 8 | 12 | Does a shallower state work here? |
| Present the full expression to A in one pass | 52 | How much does explicit step decomposition help? |
| Decode A's top token at every step and pass the digit | 200 | How much accuracy does the continuous handoff cost? |

The first two rows also passed a direct intervention check. After rotating the messages, both output strings matched the donor's original strings on all 200 items, including its mistakes. Eighteen donors happened to have the same correct digit as the original request. The carry swap can create invalid intermediate arithmetic, which limits how much it can tell us about reasoning quality.

On the unsplit expressions A's own top token was correct on 94 of 200, compared with 200 of 200 after splitting the steps. The parser supplies valuable structure. The improvement over a single pass cannot be attributed to the neural link alone.

## Is it interactive?

On a local RTX 3060, the first GPT-2 token arrived after a median **329 ms**. Generating the full JSON line took **488 ms** at the median and **768 ms** at the 95th percentile. The equivalent text control took **494 ms** and **770 ms**. That gap is too small to claim a speedup.

These are 30 warm two-operation requests per condition, batch size one, alternating order after a warm-up. They include parsing, both models, the interface and decoding through the line boundary. They exclude model loading, fitting and terminal I/O. GPU load varied during the later runs. Compare methods within each run and repeat timings on an idle device before using them for a latency target.

## Protocol and limits

- The projection uses 108 labeled prompts, all with right operands in 0–2. Evaluation uses right operands in 3–9 and excludes the four arithmetic demonstrations at each step. Every intermediate value is a digit. No chain revisits a value. Each arithmetic set has ten cases per final digit.
- Each set is a deterministic sample with seed 7301. Two original chains also appeared in exploratory prompts. The original sets guided the decision to calibrate DistilGPT-2. The four-operation set is the fresh follow-up. Shared subexpressions limit independence. The 20 worded questions are small, hand-written diagnostics.
- Accuracy uses batches of 20, greedy decoding, the first line stripped of outer whitespace and exact comparison against the requested serialization. Floating-point kernels can change individual answers at other batch sizes. The comparison decodes A's unrestricted top token at each step. A non-digit fails. A valid digit selects the corresponding A and B input embeddings, including calibrated B embeddings when enabled. MRX's production providers were outside the benchmark.
- Neither base network trains. Ten labeled targets limit the centered linear projection to at most nine independent directions. A continuous encoding of a small answer set is enough to explain these results. B has no access to how A arrived at a value. The experiment cannot show that knowledge, an open-ended plan or a general reasoning process moved between models.

## Research basis and next test

[Coconut](https://arxiv.org/abs/2412.06769) motivates feeding a hidden representation back into a reasoner. [Interlat](https://aclanthology.org/2026.acl-long.1248/) studies communication using hidden states across agents. [Cache-to-Cache](https://arxiv.org/abs/2510.03215) provides an alternative for sharing richer information through attention caches. [Draft-KV](https://arxiv.org/abs/2609.34754) motivates the mismatched-message control. These are precedents for inference-time transfer. The numbers above are local MRX measurements.

**The next test should prevent A from knowing the final answer.** Give A a small graph of fictional package routes. Freeze its message, then reveal the destination question to B alone. Ask two different questions of the same saved message, varying the requested format independently. A single encoded answer cannot serve both questions reliably.

[Phase 2 results](../routes/README.md) cover the first map experiment, including state swaps, new wording and multiple questions on a frozen state. Independent output format tests remain open.

Compare a sequence of projected hidden states, a projected attention cache, an equal-byte text summary and full text. Hold back new node names, paths, prompt wordings and one model pair. Measure exact answers, format compliance, changes under message swaps, bytes moved, first-token latency and peak memory. A useful interface should preserve both answers when only the format changes and respond predictably when the source graph changes. Adoption in MRX also requires a measurable advantage over text at comparable answer quality.
