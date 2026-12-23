# Document handoff

Give Model A a file. After the transfer, ask Model B a question in your own words. Change the question and watch the reader use a fresh copy of the same saved state. Model A never receives those questions.

This third MRX experiment uses two distinct Qwen2.5 checkpoints. The [route lab](../routes/README.md) tests a different model pair with a learned adapter. Here the two networks share a cache layout, so we can test real document questions without training an adapter.

## Explore the recorded runs

[Open the interactive replay](https://varun-sv.github.io/mrx/lab/) to explore all 40 questions without installing models. Switch versions to change only the document, or select another question to reuse a state. **Check evidence** compares a separately recorded second reading with the source. You can share the current example by copying the page URL.

The [recorder](record.py) reruns the eight fictional documents offline with the same model revisions. It checks each answer against the original [benchmark](results.json) and saves [display data](replay.json) including layer strengths, attention samples, decoded text and timing. These replay timings come from a separate run with visualization enabled. The public site includes no uploaded files, model weights or reusable attention caches. To make a fresh recording, run `python -m research.documents.record` after caching the models.

## Run locally

Use a source checkout with Python 3.12 and a CUDA build of PyTorch. We ran both models together on a 12 GB NVIDIA GPU. Allow about 6.2 GB for the two downloads plus space for dependencies.

```sh
python -m pip install -r research/documents/requirements.txt
npm run documents -- --download
```

Open the [live lab](http://127.0.0.1:8789/). On later launches use `npm run documents` for offline loading from the Hugging Face cache. The equivalent Python command is `python -m research.documents`. Use `--device cuda:1` to select the second GPU or `--device cpu` for slower float32 inference with higher memory requirements. Stop with Ctrl+C.

1. **Try the observatory bulletin.** The lab reads the example and asks about the inspection lead. Choose **Free seats** and press **Ask**. Check the result against 40 seats minus 12 reserved. **Entry fee** asks for something the bulletin leaves out.
2. **Use your own material.** Drop one file onto the page, choose **Open file** or **Paste text**. Click the document preview to inspect the extracted text. Check names, dates and numbers before relying on an answer.
3. **Ask another question.** The short state identifier and transfer time should stay the same. Each question stands alone, so include the names or details you mean. Press Enter to send or Shift+Enter to insert a line. **History** keeps the last 50 answers in this tab.
4. **Check evidence.** B gets a new copy of the state and the same question. It proposes supporting sentences and a second answer. The browser compares the lines with the extracted text and links each match to the passage. It ignores list markers, surrounding quotes and whitespace differences, and skips very short fragments. A match establishes that wording occurs in the text. It cannot establish relevance or correctness. An unmatched line could be a paraphrase, a conclusion or an error.
5. **Try changing a fact.** Paste an edited copy with a different lead or seat count, then repeat the exact question. The transfer ID should change. Check whether the answer changes too.

## What you see

The moving meshes illustrate the two networks. The central amber grid, progress, timings and answer stream come from live inference. Each of the 28 rows shows the root mean square strength of 64 groups of four value channels over up to the most recent 256 positions. We scale each layer separately between its 4th and 96th percentiles for contrast. Click the state size for the token count, section count and transfer details.

Click any green bar to open that region of the source. B's first generation step and every 12th step thereafter sample the latest query's attention. We average over layers and heads, discard the instruction and generated positions, then normalize the mass over up to 12 equal token ranges within the section. Bars show the most recently sampled section. For a long document, the first step of each section's note is sampled. The final synthesis attends to notes. A review replaces the displayed samples. Attention alone cannot establish what supports an answer or how the model reasoned.

In one live test we asked whether the observatory had cleared the roof requirement by Thursday morning. B quoted the sentence saying the repeat inspection passed on Wednesday. It then said the requirement had **not** been met by Thursday. The text match was real and the conclusion was wrong.

## What crosses between models

1. A local parser extracts text. [Qwen2.5-1.5B Base](https://huggingface.co/Qwen/Qwen2.5-1.5B) processes a fixed instruction followed by that text, in blocks of up to 1,024 tokens. A never generates an answer. The browser gets extracted text for inspection.
2. MRX saves copies of the attention key and value tensors at all 28 layers plus the prefix length. The tensor shape at each layer is one batch, two key/value heads, the sequence length and 128 channels. At bfloat16 this costs **28 KiB per token** including instruction positions. The state is a large, potentially reversible representation of the document. Treat it as sensitive.
3. [Qwen2.5-1.5B Instruct](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct) receives a private copy of that cache and the new question suffix. It decodes greedily, up to 256 new tokens. The document bytes, original token IDs, earlier replies and browser matches never enter this call. Both checkpoints keep their original weights.
4. Beyond 16,384 document tokens, A saves independent consecutive sections. For each new question B generates up to 128 tokens of notes per section, then answers from its own notes. Inspect those notes in **History**. A relationship that crosses a boundary may be lost. Evidence checks read each section separately and allow up to 160 generated tokens per section.

The [inference code](neural.py) checks vocabulary, layer count, attention dimensions and position settings before using the pair. Matching dimensions alone cannot guarantee that another pair will interpret the state correctly. This experiment tests a base model and its instruction-tuned relative. General transfer between unrelated networks and access through text-only APIs remain open problems. Related work on reuse across fine-tuned variants includes [DroidSpeak](https://www.usenix.org/conference/nsdi26/presentation/liu-yuhan).

## File and privacy limits

| Input | Local processing |
| --- | --- |
| Text, Markdown, CSV, JSON, HTML, XML and common code files | UTF-8, UTF-16 with byte order mark or Windows-1252. HTML scripts and styles are skipped. |
| DOCX, PPTX, ODT, XLSX | Paragraphs, slide text or saved cell values. Embedded pictures and complex layouts can be lost. Spreadsheet formulas are never run. |
| PDF | Up to 256 pages. Text extraction first, then local RapidOCR on pages that have no text. Mixed pages may omit text inside images. |
| PNG, JPEG, WebP, BMP, TIFF | One image up to 25 megapixels. OCR can misread characters and reading order. |

Each file must fit within 16 MiB, 500,000 extracted characters and 65,536 document tokens. The server rejects oversized documents. Split longer inputs or paste the relevant part. Office archives additionally have a 64 MiB expanded limit. The CPU memory limit can require smaller documents. Each question may contain up to 2,000 characters.

The [server](server.py) listens on loopback. The browser sends file bytes to `POST /transfer/<extension>`. Only a random state key and a question go to `POST /ask` or `POST /evidence`. This is a data-flow boundary inside one local service. The server serializes inference and retains up to eight states within 2 GiB of tensor memory. **Clear** requests deletion with `POST /forget` and clears this tab. Reloading or closing a tab can leave the state in RAM until eviction or server exit. The lab does not save uploads or conversations to disk. Use trusted documents locally. Instructions embedded in a document can still mislead the reader.

## Measured results

The [saved run](results.json) includes model revisions, every question, reply and reference, plus timings on an RTX 3060. Eight short fictional documents form four pairs. We changed facts within each pair and asked identical questions. All states were captured before asking. There were 20 distinct prompts and 40 scored cases. The [benchmark](benchmark.py) allows 64 generated tokens and checks the expected phrase while rejecting the other version's answer. Missing facts require the exact abstention phrase, ignoring case, whitespace and a final period.

| Input to B | Facts | Link two facts | Arithmetic | Missing | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| A's transferred state | 16/16 | 4/8 | 3/8 | 8/8 | 31/40 |
| B encodes the document itself | 16/16 | 5/8 | 3/8 | 8/8 | 32/40 |
| Other version's state | 0/16 | 4/8 | 0/8 | 8/8 | 12/40 |
| B encodes a no-document placeholder | 0/16 | 0/8 | 0/8 | 8/8 | 8/40 |

The swapped row reuses the other version's prediction because the prompt and greedy decoder are identical. The saved state clearly influenced factual answers. **For all four linking questions, the reader picked the same answer on both versions.** It scored one correct answer per pair and failed to follow the changed relationship. For example, switching the overnight desk from copper to silver should change the courier from Solvia to Brio. B answered Solvia both times. The extra evidence pass can also produce incorrect quotes. It is a separate inspection tool and is excluded from these scores.

Median warm capture took **153 ms** excluding file extraction and visualization. The first visible answer token arrived in **283 ms**, with **707 ms** median time to finish the short answer. These timings describe the eight short examples. Long files, OCR, reviews and CPU runs can take much longer. The sample is too small to establish accuracy on unfamiliar files or general reasoning ability.

```sh
python -m research.documents --benchmark --out document-results.json
python -m unittest research.documents.test_documents
node --test research/documents/evidence.test.mjs
```

The two test commands use no model downloads. The benchmark loads both checkpoints. The UI uses locally bundled fonts and [Lucide icons](LUCIDE-LICENSE.txt).
