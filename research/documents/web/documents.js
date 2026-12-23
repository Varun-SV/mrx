import { createField } from './field.js';
import { matchLines } from './evidence.js';

const $ = (id) => document.getElementById(id);
const field = createField($('field'), 28);
const formats =
  'txt text md markdown rst html htm xml csv tsv json jsonl log yaml yml tex py js sql docx pptx xlsx odt pdf jpg jpeg png webp bmp tif tiff'.split(
    ' ',
  );
$('file').accept = formats.map((f) => '.' + f).join(',');
const example =
  "Larkspur observatory | Operations bulletin\nThe telescope can move only after the roof passes inspection. The green team is in charge of the roof inspection. The blue team looks after the visitor desk. Mira Cole leads the green team and Arun Park leads the blue team.\nThe inspection failed on Monday because a roof sensor was broken. Tuesday's repair fixed the problem and a repeat inspection passed on Wednesday.\nThe new viewing room has 40 seats. Twelve are reserved for school groups.";
const examples = [
  ['Inspection lead', 'Who do I need to talk to about inspecting the roof?'],
  ['Free seats', 'How many places can people outside the school groups book?'],
  ['Entry fee', 'What does it cost to get in?'],
];
const defaults = [
  ['Summary', 'Can you summarize this in three short bullet points?'],
  ['Key facts', 'What are the most important facts and figures here?'],
  ['Explain simply', 'Explain the main idea to a beginner in two sentences.'],
];
const displayTime = (n) =>
  n == null ? '—' : n >= 1000 ? (n / 1000).toFixed(2) + ' s' : Math.round(n) + ' ms';
const size = (n) =>
  n >= 1048576 ? (n / 1048576).toFixed(2) + ' MiB' : (n / 1024).toFixed(1) + ' KiB';
const add = (parent, tag, text, cls) => {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  parent.append(el);
  return el;
};
let state = null,
  busy = false,
  ready = false,
  active = null,
  questions = [],
  focusPart = 0;
let queued = null;
let reviewController = null;
function message(text) {
  $('notice').hidden = !text;
  $('notice').textContent = text || '';
}
function status(mode, label, data) {
  $('statusText').textContent = label;
  $('stage').dataset.mode = mode;
  field.update(mode, data);
}
function controls() {
  const canAsk = ready && !busy && !!state?.key;
  for (const id of ['open', 'paste', 'sample', 'empty', 'clear']) $(id).disabled = busy;
  $('question').disabled = !canAsk;
  $('send').disabled = !canAsk || !$('question').value.trim();
  $('send').hidden = !!active;
  $('stop').hidden = !active;
  $('historyLabel').textContent = 'History' + (questions.length ? ' · ' + questions.length : '');
  $('history').disabled = !questions.length;
  $('evidence').disabled =
    !canAsk || !questions.length || questions[0].question !== $('asked').textContent;
  $('clear').hidden = !state && !queued;
  $('sample').hidden = !!state?.sample;
  $('inspect').disabled = !state?.parts.length;
  for (const button of $('prompts').children) button.disabled = !canAsk;
}
function showOutput(q, text) {
  $('asked').hidden = !q;
  $('asked').textContent = q;
  $('answer').textContent = text;
  $('usage').textContent = '';
  $('firstTime').textContent = $('answerTime').textContent = '—';
}
function prompts(items) {
  $('prompts').replaceChildren();
  for (const [label, query] of items) {
    const button = add($('prompts'), 'button', label);
    button.title = query;
    button.onclick = () => {
      $('question').value = query;
      resizeInput();
      $('question').focus();
    };
  }
}
function meter(values) {
  const numbers = values || Array(12).fill(0);
  const largest = Math.max(...numbers, 0.00001);
  $('meter').replaceChildren();
  numbers.forEach((n, i) => {
    const el = add($('meter'), 'button', '');
    el.title = 'Region ' + (i + 1) + ' · ' + (n * 100).toFixed(1) + '% of document attention';
    el.setAttribute('aria-label', el.title);
    el.disabled = !values;
    el.onclick = () => inspect(focusPart, i);
    add(el, 'span', '').style.setProperty(
      '--height',
      (n ? Math.max(8, (n * 100) / largest) : 0) + '%',
    );
  });
}
function reset() {
  const old = state?.key;
  state = null;
  queued = null;
  questions = [];
  focusPart = 0;
  if (old)
    fetch('/forget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: old }),
    }).catch(() => {});
  $('question').value = '';
  $('question').style.height = '';
  $('transferTime').textContent = '—';
  $('packetSize').textContent = 'No state yet';
  $('packetLabel').textContent = 'Awaiting file';
  $('packetId').textContent = 'Inspect transfer';
  $('preview').hidden = true;
  $('empty').hidden = false;
  $('empty').querySelector('strong').textContent = 'Drop a file here or choose a document';
  for (const id of ['title', 'amount', 'excerpt']) $(id).textContent = '';
  $('scope').textContent = 'Each question uses the same saved state.';
  $('body').replaceChildren();
  showOutput('', 'Open a document or paste text to begin.');
  message();
  prompts([]);
  meter();
  status('reset', ready ? 'Ready for a document' : 'Loading models');
  controls();
}

async function stream(path, body, onEvent, signal) {
  const file = body instanceof Blob;
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
    body: file ? body : JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw Error('Document request failed (' + response.status + ').');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = '',
    complete = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += value;
    const lines = text.split('\n');
    text = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.event === 'error') throw Error(event.detail);
      if (['sealed', 'answered', 'reviewed'].includes(event.event)) complete = true;
      onEvent(event);
    }
  }
  if (!complete) throw Error('Connection interrupted. Check the local server.');
}
async function run(action) {
  if (busy) return;
  busy = true;
  message(state?.warning);
  controls();
  try {
    await action();
  } catch (e) {
    if (e.name === 'AbortError') {
      $('usage').textContent = 'Stopped · partial answer';
      if ($('answer').textContent === 'Reading the saved state…')
        $('answer').textContent = 'Generation stopped.';
      status('idle', 'Stopped');
    } else {
      if (!state?.key || e.message.includes('expired')) reset();
      else {
        $('usage').textContent = 'Interrupted';
        status('idle', 'Request failed');
      }
      message(e.message);
    }
  } finally {
    active = null;
    busy = false;
    controls();
  }
}
async function load(file, name, sample = false) {
  if (busy) return;
  const kind = name.split('.').pop().toLowerCase();
  if (!formats.includes(kind)) {
    message('Unsupported file type. Use a PDF, Office document, plain text or an image.');
    return;
  }
  if (!file.size || file.size > 16 * 1024 * 1024) {
    message('Select a nonempty file up to 16 MiB.');
    return;
  }
  if (!ready) {
    queued = { file, name, sample };
    $('empty').querySelector('strong').textContent = 'Queued · ' + name;
    controls();
    return;
  }
  reset();
  const doc = { fileName: name, parts: [], profiles: [], skipped: [], ocr: 0, sample };
  state = doc;
  $('empty').hidden = true;
  $('preview').hidden = false;
  $('title').textContent = name;
  $('amount').textContent = size(file.size);
  $('excerpt').textContent = 'Reading the file on this device…';
  $('packetLabel').textContent = 'Encoding';
  $('packetSize').textContent = '28 layers';
  $('packetId').textContent = 'Preparing state';
  showOutput('', 'Model A is reading. Your question will go only to B.');
  status('encode', 'Extracting document');
  await run(async () => {
    await stream('/transfer/' + kind, file, (e) => {
      switch (e.event) {
        case 'page':
          if (e.ocr) doc.ocr++;
          status('encode', (e.ocr ? 'OCR · ' : '') + 'Page ' + e.number + ' of ' + e.total);
          break;
        case 'skipped':
          doc.skipped.push(e.number);
          break;
        case 'extracted':
          doc.characters = e.characters;
          doc.extraction = e.elapsed;
          status('encode', 'Tokenizing document');
          break;
        case 'tokenized':
          doc.tokens = e.tokens;
          doc.sections = e.sections;
          $('amount').textContent = e.tokens.toLocaleString() + ' tokens';
          break;
        case 'section':
          doc.parts.push(e.regions);
          if (!e.part) $('excerpt').textContent = e.regions.join('').slice(0, 600);
          break;
        case 'encoded':
          status(
            'bridge',
            'Encoded ' + e.done.toLocaleString() + ' of ' + doc.tokens.toLocaleString(),
            e.profile,
          );
          $('packetSize').textContent = Math.round((100 * e.done) / doc.tokens) + '%';
          break;
        case 'sealed':
          Object.assign(doc, e);
          $('packetLabel').textContent = 'Saved state';
          $('packetSize').textContent = size(e.size);
          $('packetId').textContent = 'Inspect · ' + e.key.slice(0, 6);
          $('transferTime').textContent = displayTime(e.elapsed);
          $('scope').textContent =
            '1 document read · ' + e.key.slice(0, 6) + ' · Questions go only to B';
          status('idle', 'Ready for questions');
          if (doc.ocr) {
            doc.warning =
              'Used local OCR on ' +
              doc.ocr +
              ' page(s). Check the extracted text for errors.' +
              (doc.skipped.length ? ' No text found on pages ' + doc.skipped.join(', ') + '.' : '');
            message(doc.warning);
          }
          showOutput('', 'The state is saved. Ask a question below, or choose a prompt.');
          prompts(sample ? examples : defaults);
          break;
      }
    });
  });
  if (doc.key && sample) await ask(examples[0][1]);
  else if (doc.key) $('question').focus({ preventScroll: true });
}
function demo() {
  return load(new Blob([example]), 'Observatory bulletin.txt', true);
}
function resizeInput() {
  $('question').style.height = 'auto';
  $('question').style.height = Math.min(95, $('question').scrollHeight + 2) + 'px';
  controls();
}
async function ask(question) {
  if (!question || !state?.key || busy) return;
  active = new AbortController();
  const scroll = $('answer').parentElement;
  showOutput(question, 'Reading the saved state…');
  $('question').value = '';
  resizeInput();
  scroll.scrollTop = 0;
  state.profiles = [];
  meter();
  status('read', 'B is reading the state');
  const notes = [];
  await run(async () => {
    await stream(
      '/ask',
      { key: state.key, question },
      (e) => {
        switch (e.event) {
          case 'consulting':
            status('read', 'Reading section ' + (e.part + 1) + ' of ' + state.sections);
            break;
          case 'note':
            notes.push(e.text);
            $('answer').textContent = 'Section ' + (e.part + 1) + ' · ' + e.text;
            break;
          case 'synthesizing':
            status('read', 'Combining section notes');
            break;
          case 'attention':
            focusPart = e.part;
            state.profiles[e.part] = e.mass;
            meter(e.mass);
            status('read', 'B is reading the state', [e.mass]);
            break;
          case 'answer':
            if (e.first != null) $('firstTime').textContent = displayTime(e.first);
            status('read', 'Generating · ' + e.count + ' tokens');
            $('answer').textContent = e.text;
            if (scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 70)
              scroll.scrollTop = scroll.scrollHeight;
            break;
          case 'answered':
            $('answer').textContent = e.text || 'The model ended its reply without text.';
            $('answerTime').textContent = displayTime(e.elapsed);
            $('usage').textContent =
              e.count +
              ' tokens · ' +
              (e.limited ? 'Length limit reached' : 'Same state · ' + state.key.slice(0, 6));
            questions.unshift({
              question,
              answer: e.text,
              elapsed: e.elapsed,
              notes,
              limited: e.limited,
            });
            if (questions.length > 50) questions.pop();
            scroll.scrollTop = 0;
            status('idle', 'Ready for another question');
            break;
        }
      },
      active.signal,
    );
  });
}
function dialog(title) {
  $('dialogTitle').textContent = title;
  $('body').replaceChildren();
  if (!$('details').open) $('details').showModal();
  $('details').scrollTop = 0;
  return $('body');
}
function showMatches(body, review, item) {
  if (state.sections > 1) add(body, 'h3', 'Section ' + (review.part + 1));
  const regions = state.parts[review.part];
  const lines = matchLines(review.text, regions);
  if (!lines.length) add(body, 'p', 'The reader returned no text for this section.');
  for (const { line, start, end } of lines) {
    const row = add(body, 'div', '', 'comparison');
    add(row, 'p', line);
    if (start == null) {
      add(row, 'small', 'No exact match', 'unmatched');
      continue;
    }
    const button = add(row, 'button', 'Text match · View passage ↗', 'subtle matched');
    button.onclick = () => {
      const pane = dialog('Matching passage');
      const back = add(pane, 'button', '← Back to evidence', 'subtle');
      back.onclick = () => checkEvidence(item);
      const box = add(pane, 'div', '', 'reading');
      const original = regions.join('');
      add(box, 'span', original.slice(0, start));
      const mark = add(box, 'mark', original.slice(start, end), 'highlight');
      add(box, 'span', original.slice(end));
      mark.scrollIntoView({ block: 'center' });
    };
  }
  if (review.limited) add(body, 'code', 'Review length limit reached');
}
async function checkEvidence(item) {
  if (!item || busy) return;
  const body = dialog('Check evidence');
  add(body, 'p', item.question, 'question');
  add(body, 'p', item.answer, 'reply');
  add(body, 'h3', 'Independent reading by B');
  add(
    body,
    'p',
    'B reads the saved state again. A text match confirms the wording only. B can quote the right sentence and still draw the wrong conclusion. Open a passage to check the meaning. Paraphrases and errors can both appear without a match.',
  );
  if (item.reviews) {
    for (const review of item.reviews) showMatches(body, review, item);
    return;
  }
  const running = add(body, 'code', 'Looking for supporting sentences…');
  const live = add(body, 'p', '', 'reply');
  const stop = add(body, 'button', 'Stop review', 'subtle');
  const controller = new AbortController();
  stop.onclick = () => controller.abort();
  reviewController = controller;
  busy = true;
  controls();
  state.profiles = [];
  meter();
  const reviews = [];
  try {
    await stream(
      '/evidence',
      { key: state.key, question: item.question },
      (e) => {
        if (e.event === 'consulting') {
          running.textContent = 'Reviewing section ' + (e.part + 1) + ' of ' + state.sections;
          status('read', 'Checking evidence');
          live.textContent = '';
        } else if (e.event === 'attention') {
          focusPart = e.part;
          state.profiles[e.part] = e.mass;
          meter(e.mass);
          status('read', 'Checking evidence', [e.mass]);
        } else if (e.event === 'answer') {
          live.textContent = e.text;
        } else if (e.event === 'review') reviews.push(e);
      },
      controller.signal,
    );
    item.reviews = reviews;
    live.remove();
    running.remove();
    for (const review of reviews) showMatches(body, review, item);
  } catch (e) {
    running.textContent = e.name === 'AbortError' ? 'Review stopped' : e.message;
    if (e.message.includes('expired')) message(e.message);
  } finally {
    stop.remove();
    reviewController = null;
    busy = false;
    status('idle', 'Ready for another question');
    controls();
  }
}
$('evidence').onclick = () => checkEvidence(questions[0]);
function inspect(part = -1, selected = -1) {
  if (!state?.parts.length) return;
  const body = dialog('Extracted text');
  add(
    body,
    'p',
    state.profiles.length
      ? 'Green shows where the reader placed attention in its latest sample. Attention alone cannot establish which passage supports an answer.'
      : 'This is the extracted text used by Model A. Ask a question to see the reader’s attention.',
  );
  if (state.ocr)
    add(
      body,
      'p',
      'OCR was used on ' +
        state.ocr +
        ' page(s). Check names and numbers.' +
        (state.skipped.length ? ' Skipped pages ' + state.skipped.join(', ') + '.' : ''),
    );
  let target;
  state.parts.forEach((regions, j) => {
    if (state.sections > 1) add(body, 'h3', 'Section ' + (j + 1));
    const box = add(body, 'div', '', 'reading');
    const weights = state.profiles[j];
    regions.forEach((s, i) => {
      const el = add(box, 'span', s, 'passage');
      if (weights) {
        el.title = (weights[i] * 100).toFixed(1) + '% of section attention';
        el.style.setProperty('--level', (0.4 * weights[i]) / Math.max(...weights));
      }
      if (part === j && i === selected) {
        el.classList.add('highlight');
        target = el;
      }
    });
  });
  target?.scrollIntoView({ block: 'center' });
}
function showInfo() {
  const body = dialog('How the handoff works');
  if (state?.key) {
    const grid = add(body, 'div', '', 'trace');
    for (const [k, v] of [
      ['State', state.key.slice(0, 6)],
      ['K/V tensors', size(state.size)],
      ['Document tokens', state.tokens.toLocaleString()],
      ['Sections', state.sections],
      ['Text extraction', displayTime(state.extraction)],
      ['Model A and transfer', displayTime(state.elapsed)],
    ]) {
      const cell = add(grid, 'div', '');
      add(cell, 'small', k);
      cell.append(String(v));
    }
  }
  for (const [title, text] of [
    [
      '1. Read once',
      'Qwen2.5 Base reads the document with a fixed instruction. It receives no questions. Each amber row shows the strength of 64 groups of value channels over the last 256 positions, scaled within that layer. The two moving meshes are illustrative.',
    ],
    [
      '2. Transfer 28 layers',
      'Only attention keys and values plus position counts pass to the reader. This requires compatible models. The state can retain document details and should be treated as sensitive.',
    ],
    [
      '3. Ask in your own words',
      'Qwen2.5 Instruct gets a fresh copy of that state and your question. Each question is independent. For documents beyond 16,384 tokens it writes separate notes from each section, then combines them. History shows these notes.',
    ],
    [
      '4. Inspect the answer',
      'Reader attention is sampled across heads and layers at the first token and every 12 tokens thereafter. Click a bar to find the corresponding text. Check evidence asks B for supporting sentences on a fresh copy. Your browser compares them with the extracted text, ignoring bullet markers and whitespace. Check calculations and OCR against your original.',
    ],
    [
      'Local storage',
      'This tab holds the extracted text and history. The server keeps up to eight states in RAM until cleared, evicted or stopped. Clear releases the current state. Files are processed on this computer.',
    ],
  ]) {
    add(body, 'h3', title);
    add(body, 'p', text);
  }
}
async function results() {
  const body = add(dialog('Document benchmark'), 'div', '');
  try {
    const d = await (await fetch('/results.json')).json();
    add(
      body,
      'p',
      'Saved run · Eight short fictional documents and 40 questions. Each pair of documents changes key facts and keeps the questions identical.',
    );
    const table = add(body, 'table', '');
    const title = add(table, 'tr', '');
    for (const h of ['State', 'Facts', 'Links', 'Math', 'Missing']) add(title, 'th', h);
    for (const [key, label] of [
      ['transfer', 'A → B'],
      ['own', 'B reads text'],
      ['swapped', 'Swapped'],
      ['empty', 'No document'],
    ]) {
      const row = add(table, 'tr', '', key === 'transfer' ? 'cyan' : '');
      add(row, 'td', label);
      for (const name of ['fact', 'link', 'math', 'missing'])
        add(row, 'td', d.scores[key][name] + '/' + (name === 'fact' ? 16 : 8));
    }
    add(
      body,
      'p',
      'Links require combining facts. The reader chose the same answer for both versions of every link question, so it got only one of each pair right. Missing counts correct refusals to guess. Swapped scores the other version’s response against the original answer.',
    );
    add(body, 'p', 'Median first token ' + displayTime(d.median_first_ms) + ' · ' + d.device);
    const link = add(body, 'a', 'Download all questions and answers');
    link.href = '/results.json';
    link.download = 'mrx-documents.json';
  } catch {
    add(body, 'p', 'The benchmark has not finished yet.');
  }
}
$('history').onclick = () => {
  const body = dialog('Question history');
  add(
    body,
    'p',
    'Each question used a separate copy of the saved state. Earlier answers are never included in a new question.',
  );
  for (const item of questions) {
    add(body, 'code', displayTime(item.elapsed) + (item.limited ? ' · Length limit reached' : ''));
    add(body, 'p', item.question, 'question');
    add(body, 'p', item.answer, 'reply');
    const check = add(
      body,
      'button',
      item.reviews ? 'View evidence' : 'Check evidence',
      'subtle matched',
    );
    check.disabled = busy;
    check.onclick = () => checkEvidence(item);
    if (item.notes.length) {
      const notes = add(body, 'details', '');
      add(notes, 'summary', 'Section notes from B');
      item.notes.forEach((note, i) => add(notes, 'p', i + 1 + '. ' + note));
    }
  }
};
$('paste').onclick = () => {
  const body = dialog('Paste a document');
  add(body, 'p', 'Only the document goes to Model A. Ask your questions after the transfer.');
  const input = add(body, 'textarea', '');
  input.placeholder = 'Paste your notes, article or report here…';
  input.setAttribute('aria-label', 'Document text');
  const submit = add(body, 'button', 'Transfer document', 'button primary');
  submit.disabled = true;
  input.oninput = () => {
    submit.disabled = !input.value.trim();
  };
  submit.onclick = () => {
    const file = new Blob([input.value]);
    $('details').close();
    load(file, 'Pasted text.txt');
  };
  input.focus();
};
$('details').onclose = () => {
  reviewController?.abort();
  $('body').replaceChildren();
};
$('close').onclick = () => $('details').close();
$('packet').onclick = $('method').onclick = showInfo;
$('preview').onclick = $('inspect').onclick = () => inspect();
$('results').onclick = results;
$('open').onclick = $('empty').onclick = () => $('file').click();
$('file').onchange = () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (file) load(file, file.name);
};
$('sample').onclick = demo;
$('clear').onclick = reset;
$('question').oninput = resizeInput;
$('question').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('ask').requestSubmit();
  }
};
$('ask').onsubmit = (e) => {
  e.preventDefault();
  ask($('question').value.trim());
};
$('stop').onclick = () => active?.abort();
for (const name of ['dragover', 'drop', 'dragleave'])
  window.addEventListener(name, (e) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    $('drop').classList.toggle('drag', name === 'dragover' && !busy);
    if (name === 'drop' && !busy) {
      const files = e.dataTransfer.files;
      if (files.length !== 1) {
        message('Drop one document at a time.');
        return;
      }
      load(files[0], files[0].name);
    }
  });
function motion() {
  const paused = field.paused();
  $('pause').setAttribute('aria-label', paused ? 'Resume motion' : 'Pause motion');
  $('pause')
    .querySelector('use')
    .setAttribute('href', paused ? '#glyph-play' : '#glyph-pause');
}
$('pause').onclick = () => {
  field.toggle();
  motion();
};
async function connect() {
  let info;
  try {
    info = await (await fetch('/status')).json();
  } catch {
    info = { state: 'connecting' };
  }
  if (info.state === 'error') {
    $('device').textContent = 'Unavailable';
    status('idle', 'Model loading failed');
    message(info.detail);
    return;
  }
  if (info.state !== 'ready') {
    $('device').textContent = 'Loading models';
    setTimeout(connect, 1500);
    return;
  }
  ready = true;
  document.body.classList.add('online');
  $('device').textContent = 'Local · ' + info.device.replace(/NVIDIA (GeForce )?/, '');
  status('idle', 'Ready for a document');
  if (queued) await load(queued.file, queued.name, queued.sample);
  else if (!$('details').open) await demo();
}
reset();
motion();
connect();
