import { createField } from '../guide/field.js';
import { matchLines } from './evidence.js';

const $ = (id) => document.getElementById(id);
const topics = [
  ['Host town', 'Child pass', 'Workshop supervisor', 'Available workbenches', 'Admission fee'],
  ['Radio channel', 'Departure day', 'Storm shelter', 'Water supply', 'Captain’s surname'],
  ['Shipping origin', 'Closing time', 'Overnight courier', 'Lenses per carton', 'Lens price'],
  ['Trip month', 'Schedule change', 'Coach stop', 'Group size', 'Overnight stays'],
];
const kinds = { fact: 'Fact', link: 'Link facts', math: 'Math', missing: 'Missing' };
const inputs = [
  ['transfer', 'A → B'],
  ['own', 'B reads text'],
  ['swapped', 'Swapped state'],
  ['empty', 'No document'],
];
const ms = (n) => (n >= 1000 ? (n / 1000).toFixed(2) + ' s' : Math.round(n) + ' ms');
const reference = (row) => row.expected ?? 'Not stated in the document.';
function add(parent, tag, value, cls) {
  const el = document.createElement(tag);
  el.textContent = value;
  if (cls) el.className = cls;
  parent.append(el);
  return el;
}

function mount(report, recording) {
  const rows = report.records;
  const { captures, reads } = recording;
  // The query string identifies a public case only. No uploaded document, cache
  // key or model endpoint is used anywhere on the static site.
  const selected = Number(new URL(location.href).searchParams.get('case')) - 1;
  let index = Number.isInteger(selected) && rows[selected] ? selected : 32;
  let timer,
    playing = false;
  $('viewer').hidden = false;
  const field = createField($('field'), 28);
  const current = () => captures[rows[index].doc];
  const other = () => rows[index ^ 1];
  const urlFor = (i) => {
    const url = new URL(location.href);
    url.hash = '';
    url.search = '?case=' + (i + 1);
    return url;
  };

  function dialog(title) {
    $('heading').textContent = title;
    $('body').replaceChildren();
    if (!$('detail').open) $('detail').showModal();
    $('detail').scrollTop = 0;
    return $('body');
  }
  $('close').onclick = () => $('detail').close();
  $('packet').onclick = () => {
    const pane = dialog('Recorded transfer');
    add(
      pane,
      'p',
      recording.device + ' · ' + current().tokens + ' document tokens · ' + $('size').textContent,
    );
    add(pane, 'h3', 'What crossed between the models?');
    add(
      pane,
      'p',
      'Qwen2.5 Base read the document before any questions arrived. We copied its attention keys and values from all 28 layers. Qwen2.5 Instruct read a fresh copy for each question.',
    );
    add(pane, 'h3', 'What do the lights mean?');
    add(
      pane,
      'p',
      'The meshes illustrate the two models. Each amber row shows the recorded strength of 64 groups of value channels, scaled within that layer. Green bars below the source show where B placed attention.',
    );
    add(
      pane,
      'p',
      'The playback uses measured timings from a separate recording of the benchmark. The website stores only measurements and examples. Run the local lab for new documents or questions.',
    );
    add(pane, 'a', 'Read the method →').href = '../guide/documents.html';
  };
  $('compare').onclick = () => {
    const pane = dialog('Same question, two versions');
    add(pane, 'p', rows[index].question, 'prompt');
    for (const row of [rows[index], other()].sort((a, b) => a.doc - b.doc)) {
      const box = add(pane, 'div', '', 'comparison');
      add(
        box,
        'small',
        'Version ' + ((row.doc % 2) + 1) + (row === rows[index] ? ' · Selected' : ''),
      );
      add(box, 'p', report.documents[row.doc]);
      add(box, 'strong', row.transfer, reads[rows.indexOf(row)].correct ? 'green' : 'amber');
      add(box, 'small', 'Reference · ' + reference(row));
    }
    add(pane, 'h3', 'Controls for the selected version');
    for (const [key, label] of inputs.slice(1)) {
      add(pane, 'small', label);
      add(pane, 'p', rows[index][key]);
    }
  };
  $('evidence').onclick = () => {
    const pane = dialog('Check evidence');
    const read = reads[index];
    add(pane, 'p', rows[index].question, 'prompt');
    add(
      pane,
      'p',
      'B read the same state again and proposed supporting lines. A text match checks the wording only. Even an accurate quote can lead to a wrong conclusion.',
    );
    for (const { line, start, end } of matchLines(read.review, current().regions)) {
      const box = add(pane, 'div', '', 'comparison');
      add(box, 'p', line);
      if (start == null) {
        add(box, 'small', 'No exact match');
      } else {
        const details = add(box, 'details', '');
        add(details, 'summary', 'Text match · View passage');
        const full = report.documents[read.doc];
        const source = add(details, 'p', full.slice(0, start));
        add(source, 'mark', full.slice(start, end));
        source.append(full.slice(end));
      }
    }
    if (read.limited) add(pane, 'small', 'The second reading reached its token limit.');
  };
  $('share').onclick = async () => {
    const url = urlFor(index).href;
    try {
      await navigator.clipboard.writeText(url);
      $('share').textContent = 'Link copied ✓';
      setTimeout(() => {
        $('share').textContent = 'Copy example link';
      }, 2200);
    } catch {
      const pane = dialog('Copy example link');
      add(pane, 'a', url).href = url;
    }
  };

  function highlight(i) {
    Array.from($('source').children).forEach((el, j) => el.classList.toggle('lit', i === j));
  }
  function attention(mass) {
    const peak = Math.max(...mass);
    $('meter').replaceChildren();
    mass.forEach((n, i) => {
      const el = add($('meter'), 'button', '');
      const label = 'Region ' + (i + 1) + ' · ' + (100 * n).toFixed(1) + '% of document attention';
      el.title = label;
      el.setAttribute('aria-label', label);
      add(el, 'span', '').style.height = Math.max(5, (100 * n) / peak) + '%';
      el.onfocus = el.onmouseenter = () => highlight(i);
      el.onblur = el.onmouseleave = () => highlight(-1);
      el.onclick = () => inspect(i);
    });
    field.update('read', [mass]);
  }
  function inspect(focus) {
    const pane = dialog('Reader attention');
    const [step, mass] = reads[index].attention.at(-1);
    add(
      pane,
      'p',
      (step
        ? 'Sampled after ' + step + ' output tokens'
        : 'Sampled before the first output token') +
        '. Each region’s share is averaged over attention heads and layers, then normalized across the document. Strong attention alone cannot establish which facts support the answer.',
    );
    const text = add(pane, 'p', '', 'passage');
    current().regions.forEach((s, i) => {
      const span = add(text, 'span', s, i === focus ? 'lit' : '');
      span.style.backgroundColor = 'rgba(102,228,154,' + (0.43 * mass[i]) / Math.max(...mass) + ')';
      span.title = (100 * mass[i]).toFixed(1) + '%';
    });
    add(
      pane,
      'small',
      focus == null
        ? 'Hover over a region for its share.'
        : 'Region ' +
            (focus + 1) +
            ' · ' +
            (100 * mass[focus]).toFixed(1) +
            '% of document attention',
    );
  }
  $('inspect').onclick = () => inspect();
  function stage(mode, label, data) {
    $('stage').dataset.mode = mode;
    $('statusText').textContent = label;
    field.update(mode, data);
  }
  function playback(active) {
    playing = active;
    $('playLabel').textContent = active ? 'Skip replay' : 'Replay transfer';
    $('play').disabled = false;
    $('play').setAttribute('aria-pressed', String(active));
    $('evidence').disabled = $('compare').disabled = $('inspect').disabled = active;
    $('meter').inert = active;
    $('answer').parentElement.setAttribute('aria-busy', String(active));
  }
  function finish() {
    clearTimeout(timer);
    const row = rows[index],
      read = reads[index];
    field.update('bridge', current().profile);
    attention(read.attention.at(-1)[1]);
    $('answer').textContent = row.transfer;
    $('grade').textContent = read.correct ? '✓ Matches reference' : 'Expected · ' + reference(row);
    $('grade').className = read.correct ? 'green' : 'amber';
    stage('idle', 'Recorded answer ' + (index + 1) + ' of ' + rows.length);
    playback(false);
  }
  function play(transfer) {
    clearTimeout(timer);
    if (field.paused()) return finish();
    const read = reads[index];
    const offset = transfer ? current().ms : 0;
    playback(true);
    $('grade').textContent = '';
    $('answer').textContent = '…';
    $('meter').replaceChildren();
    if (transfer) stage('encode', 'A reads the document');
    else stage('read', 'B reuses the saved state');
    const start = performance.now();
    function after(at, callback) {
      timer = setTimeout(callback, Math.max(0, start + at - performance.now()));
    }
    function frame(i) {
      const probe = read.attention.find(([step]) => step === i);
      if (probe) attention(probe[1]);
      $('answer').textContent = read.frames[i][1];
      stage('read', 'B generates the answer');
      if (i + 1 < read.frames.length) after(offset + read.frames[i + 1][0], () => frame(i + 1));
      else after(offset + read.ms, finish);
    }
    after(offset, () => {
      if (transfer) stage('bridge', 'A transfers 28 layers', current().profile);
      after(offset + read.frames[0][0], () => frame(0));
    });
  }
  function show(next, initial = false) {
    const row = rows[next];
    const transfer = initial || rows[index].doc !== row.doc;
    index = next;
    const version = row.doc % 2;
    const topic = Math.floor(row.doc / 2);
    const choices = rows.filter((r) => r.doc === row.doc);
    $('doc').selectedIndex = topic;
    $('v1').setAttribute('aria-pressed', String(!version));
    $('v2').setAttribute('aria-pressed', String(!!version));
    if (transfer) {
      $('question').replaceChildren();
      choices.forEach((r, i) =>
        $('question').add(
          new Option(i + 1 + '. ' + topics[topic][i] + ' · ' + kinds[r.kind], String(i)),
        ),
      );
      $('source').replaceChildren();
      for (const s of current().regions) add($('source'), 'span', s);
    }
    $('question').selectedIndex = choices.indexOf(row);
    $('tokens').textContent = current().tokens + ' tokens';
    $('size').textContent = (report.packet_bytes[row.doc] / 1048576).toFixed(2) + ' MiB';
    $('capture').textContent = ms(current().ms);
    $('first').textContent = ms(reads[index].frames[0][0]);
    $('duration').textContent = ms(reads[index].ms);
    $('asked').textContent = row.question;
    if (!initial) history.replaceState(null, '', urlFor(index));
    play(transfer);
  }
  function choose(variant = rows[index].doc % 2, question = $('question').selectedIndex) {
    const doc = $('doc').selectedIndex * 2 + variant;
    const row = rows.filter((r) => r.doc === doc)[question];
    show(rows.indexOf(row));
  }
  $('doc').onchange = () => choose(0, 0);
  $('v1').onclick = () => choose(0);
  $('v2').onclick = () => choose(1);
  $('question').onchange = () => choose();
  $('prev').onclick = () => choose(undefined, ($('question').selectedIndex + 4) % 5);
  $('next').onclick = () => choose(undefined, ($('question').selectedIndex + 1) % 5);
  $('play').onclick = () => {
    if (field.paused()) toggle();
    if (playing) finish();
    else play(true);
  };
  function motionLabel() {
    const label = field.paused() ? 'Resume motion' : 'Pause motion';
    $('pause').title = label;
    $('pause').setAttribute('aria-label', label);
    $('pause')
      .querySelector('path')
      .setAttribute('d', field.paused() ? 'M6 4L15 10L6 16Z' : 'M6 4v12M14 4v12');
  }
  function toggle() {
    if (field.toggle() && playing) finish();
    motionLabel();
  }
  $('pause').onclick = toggle;
  motionLabel();
  show(index, true);
}

async function data(file) {
  const response = await fetch(file);
  if (!response.ok) throw Error('Recording unavailable');
  return response.json();
}
try {
  const [report, recording] = await Promise.all([data('./results.json'), data('./replay.json')]);
  mount(report, recording);
} catch (err) {
  $('viewer').hidden = true;
  $('error').hidden = false;
  console.error(err);
}
