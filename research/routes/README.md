# Neural handoff lab

GPT-2 reads a six-station delivery map once. Llama then answers questions that GPT-2 never sees. Ask from a different station or switch the saved state while keeping the question fixed. The local lab runs both models live. The website lets you explore their recorded predictions.

For free-form questions about your own files, try the [document handoff lab](../documents/README.md).

<!-- recorded-routes -->

## Run the live lab

Use an MRX source checkout, Python 3.12 and a CUDA-capable GPU. Install a CUDA build of PyTorch first. The tested pair uses GPT-2 and a 4-bit Llama 3.2 1B Instruct checkpoint. From the repository root, run the following commands.

```sh
python -m pip install -r research/latent/requirements.txt
npm run routes
```

Open [the local dashboard](http://127.0.0.1:8787/). The first run loads the weights and calibrates the adapter. The default loader uses the local Hugging Face cache. On a new machine use `npm run routes -- --download` to allow fetching the two checkpoints. You can also use `python -m research.routes` directly. Stop the server with Ctrl+C.

1. **Watch the first transfer.** On the default map the correct three-hop route is A → D → F → B. Click the 9 KiB readout to inspect the exact six sentences and the transfer ID.
2. **Ask a new question.** Set the start to C and choose two hops. Click **Ask**. The expected route is C → A → D. Check that the transfer count and ID stay the same. **Run demo** starts a fresh transfer.
3. **Test the cause.** Select **Swap test** to encode a second map and ask the same question on both saved states. The first run adds one transfer. Change the start and repeat the test to reuse both states. The main view keeps the original map.
4. **Remove some help.** Switch from **Steps** to **Generate**. Llama now writes all stations and separators in one completion after the initial arrow. **Free text** sends your question directly to Llama and shows the first line, up to 32 tokens. These answers are often wrong.
5. **Make a new map.** Use **Shuffle** or **Edit** to create another cycle. Select **Transfer map** before asking again. **Session log** shows the questions and predictions in this tab.

The amber grid displays measurements. Each row corresponds to one GPT-2 sentence. Each of 64 columns groups 12 hidden channels. The cell intensity shows the relative deviation in root mean square strength from the six-row mean for that group, scaled for contrast. The moving meshes illustrate the two models. Their positions have no anatomical meaning. The status, timings and streamed answers come from live server events. Pause motion without stopping inference.

## What crosses the boundary

In [phase one](../latent/README.md), A received an arithmetic problem and sent one answer vector. Here A sees six independent statements before any question arrives. We reversed the pair so the instruction-tuned model handles the questions.

1. **Source.** Frozen GPT-2 reads all six sentences in a batch. MRX takes layer 9 at the final period of each sentence, skipping the vocabulary head. The immutable packet contains 6 × 768 bfloat16 values, exactly 9,216 bytes. It contains no text, station IDs, question or answer fields.
2. **Adapter.** A supervised ridge regression maps each activation to two continuous vectors in Llama's input space, one for each end of the connection. Calibration uses 192 single-edge examples across eight sentence patterns. It omits self-links and the six edges A → B, B → C, C → D, D → E, E → F and F → A. Both models keep their original weights.
3. **Reader.** The projected vectors occupy the two station slots in each fixed `From [origin] -> [destination]` row. The adapter never rounds them to a station. Llama receives this embedding prefix plus a new question. The server holds up to 32 prefixes in memory. An opaque key selects a prefix. Clearing the tab forgets its keys and history. Server-side tensors expire on eviction or process exit.
4. **Prediction.** Steps asks Llama for one unrestricted next token per hop, feeding its prediction back as the next start. Generate supplies a question, the starting station and the first arrow. It allows up to `2 × hops − 1` new tokens. The decoder conditions on its own generated tokens, including arrows. In both cases the browser grades only after completion. No reference path corrects a model error.

The server binds to loopback. The two streamed requests are separate. `POST /transfer` accepts only a list of six facts in the `facts` field. `POST /ask` accepts a saved `key` with either `start` and `hops` (optionally `mode: "generate"`) or a free-text `question`. The source is idle during every answer. Both networks run in the same process and the separation is enforced by the data flow. This is a research interface for local use.

## Results

The [saved run](results.json) covers 48 distinct directed cycles, sampled from 120 possible cycles with seed 84913. We shuffled the six statements per map, froze all source packets, then sampled two distinct starting stations per map. Each question asks for three hops. A complete path requires all three stops to match. The final column counts maps where both questions were completely correct.

| Input and decoder | Hop 1 / 96 | Hop 2 / 96 | Hop 3 / 96 | All three / 96 | Both starts / 48 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Neural state, Steps | 96 | 94 | 94 | **94** | 46 |
| Exact text table, Steps | 96 | 95 | 95 | 95 | 47 |
| Swapped state, Steps | 14 | 14 | 18 | 2 | 0 |
| Mean state, Steps | 26 | 11 | 16 | 0 | 0 |
| New sentence patterns, Steps | 25 | 11 | 19 | 0 | 0 |
| Neural state, Generate | 83 | 72 | 57 | **52** | 14 |
| Exact text table, Generate | 85 | 77 | 60 | 56 | 17 |
| Swapped state, Generate | 18 | 17 | 15 | 2 | 0 |
| Three free-text questions | 46 | 3 | 1 | 0 | 0 |

**Does B use the transferred state?** With the same question and the preceding map's state in each eight-map batch, Steps matched the original route twice and the other map's route 92 times. Generate matched the other map 52 times. The mean control averages the eight prefixes. The website compares each prediction with the map actually supplied. The swapped rows above score against the original map to show the effect of changing the input.

**What generalizes?** In a follow-up count, 45 of 96 reference paths traversed at least one of the six omitted connections. Steps got 45 of those paths right and Generate got 23. Changing the source to two unfamiliar sentence patterns broke Steps on every complete path. The free-text test scores the first token for separate one-, two- and three-stop questions, so it also penalizes extra introductory words. The two- and three-stop results were poor.

**How much does prompting help?** We chose the Generate prompt after trying eight variants on 16 other maps with a fixed statement order. It reached 14 of 16 there. The 52 of 96 result uses shuffled statements. The small pilot and benchmark differ in several ways. The two starts share one map, so the 96 examples are correlated. Only three-hop accuracy was benchmarked even though the lab permits one through five hops.

**Latency.** On an RTX 3060, 20 warm single-request trials measured median / 95th percentile times of 34.2 / 40.4 ms to encode and project, 432.9 / 454.3 ms for three Steps predictions and 613.8 / 624.2 ms to Generate. These exclude model loading, calibration, UI telemetry and network time. Device load and batching affect timings and can change predictions.

**Interpretation.** This demonstrates reuse of task-specific relational information. Predicting successive links accounts for the result. The six-name target vocabulary restricts the centered adapter output to at most ten directions. The text control supplies a perfectly transcribed table and was slightly more accurate with far fewer bytes. These results establish neither a performance advantage nor general transfer of reasoning between arbitrary models.

## Reproduce the run

```sh
python -m unittest research.latent.test_bridge research.routes.test_routes -v
python -m research.routes --benchmark --out routes-results.json
```

The tests use CPU tensors without model downloads. The benchmark needs both checkpoints. Run it on an idle device for comparable timings. The checked-in results include the model revisions, maps, predictions, raw generated path completions and controls. The lab reads its **Results** panel from `research/routes/results.json`. The original run used PyTorch 2.10.0+cu130, Transformers 5.17.0, Accelerate 1.12.0 and bitsandbytes 0.49.1.

Read the [neural interface](neural.py), [streaming server](server.py) and [evaluation protocol](benchmark.py). [Interlat](https://aclanthology.org/2026.acl-long.1248/) studies communication through hidden states. [Cache-to-Cache](https://arxiv.org/abs/2510.03215) projects attention caches between models. A useful next experiment would compare both kinds of transfer on unfamiliar names and paraphrases, with a matched text budget and the same questions withheld from the source.
