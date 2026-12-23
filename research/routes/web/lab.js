import { createField, plotMap } from './field.js';

const $ = (id) => document.getElementById(id);
const stations = [...'ABCDEF'];
const initial = [...'ADFBEC'];
let order = [...initial],
  route = [],
  key = null,
  ready = false,
  busy = false,
  mode = 'guided';
let alternate = null;
const hints = {
  guided: 'Steps uses one Llama prediction per hop.',
  generate: 'Llama writes the entire route after the first arrow. The app limits the length.',
  free: 'Experimental. Llama often misses even simple questions in free text.',
};
let transfers = 0,
  queries = 0,
  history = [],
  size = 0;
const field = createField($('field'));
const svg = (name) => '<svg aria-hidden="true"><use href="#glyph-' + name + '"/></svg>';
const add = (parent, tag, text) => {
  const el = document.createElement(tag);
  el.textContent = text;
  parent.append(el);
  return el;
};
const counts = (n, what) => n + ' ' + what + (n === 1 ? '' : 's');
const edges = (map = order) => stations.map((x) => [x, map[(map.indexOf(x) + 1) % 6]]);
const statements = (map = order) =>
  edges(map).map(
    ([x, y], i) =>
      [
        'Station ' + x + ' sends parcels to station ' + y + '.',
        'Station ' + y + ' receives parcels from station ' + x + '.',
        'Packages leave ' + x + ' and arrive at ' + y + '.',
        'From ' + x + ' the next stop is ' + y + '.',
        'The next station after ' + x + ' is ' + y + '.',
        'To reach ' + y + ' start at ' + x + '.',
      ][i],
  );

function drawMap() {
  plotMap($('graph'), order, route);
  $('facts').replaceChildren();
  for (const [x, y] of edges()) {
    const item = add($('facts'), 'li', '');
    item.innerHTML = x + svg('arrow-right') + y;
    item.classList.toggle(
      'lit',
      route.some((n, i) => n === y && route[i - 1] === x),
    );
  }
}
function status(mode, text, readings) {
  $('stage').dataset.mode = mode;
  $('statusText').textContent = text;
  field.update(mode, readings);
}
function controls() {
  for (const id of [
    'edit',
    'shuffle',
    'reset',
    'guided',
    'generate',
    'free',
    'start',
    'hops',
    'question',
  ])
    $(id).disabled = busy;
  $('run').disabled = $('transfer').disabled = busy || !ready;
  $('send').disabled = busy || !ready || !key || (mode === 'free' && !$('question').value.trim());
  $('compare').disabled = busy || !ready || !key;
  $('compare').hidden = mode === 'free';
  $('sourceCalls').textContent = counts(transfers, 'transfer');
  $('queryCount').textContent = counts(queries, 'question') + (key ? ' · ' + key.slice(0, 6) : '');
}
function record(text, id = key) {
  history.unshift({ text, time: new Date().toLocaleTimeString(), packet: id?.slice(0, 6) });
  if (history.length > 100) history.pop();
}
function clearOutput(hint) {
  route = [];
  $('trail').replaceChildren();
  $('answer').textContent = hint;
  $('check').replaceChildren();
  $('answerTitle').textContent = 'Reader output';
  $('tB').textContent = '—';
  drawMap();
}
function changeMap(next) {
  order = next;
  key = null;
  alternate = null;
  $('packetLabel').textContent = 'Map pending';
  $('packetSize').textContent = 'No state yet';
  $('packetId').textContent = 'Transfer a map';
  $('tA').textContent = $('tP').textContent = '—';
  $('notice').hidden = true;
  clearOutput('Transfer the new map to unlock questions.');
  status('reset', ready ? 'Map ready to transfer' : 'Loading local models');
  controls();
}
function setMode(value) {
  if (mode !== value && key) clearOutput(hints[value]);
  mode = value;
  const free = mode === 'free';
  for (const id of Object.keys(hints)) $(id).setAttribute('aria-pressed', String(id === mode));
  $('modeHint').textContent = hints[mode];
  $('routeForm').hidden = free;
  $('question').hidden = !free;
  if (free) $('question').focus();
  controls();
}
async function stream(url, data, onEvent) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw Error('Local server returned ' + response.status + '.');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '',
    complete = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.event === 'error') throw Error(event.detail);
      onEvent(event);
      if (['sealed', 'answered'].includes(event.event)) complete = true;
    }
  }
  if (!complete) throw Error('Stream interrupted. Check the local server and try again.');
}
async function job(fn) {
  if (busy || !ready) return;
  busy = true;
  $('notice').hidden = true;
  controls();
  try {
    await fn();
  } catch (error) {
    $('notice').textContent = error.message;
    $('notice').hidden = false;
    status('idle', 'Request interrupted');
    if (error.message.includes('expired')) key = null;
    record(error.message);
  } finally {
    busy = false;
    controls();
  }
}
async function transfer() {
  key = null;
  alternate = null;
  clearOutput('Waiting for the new state.');
  status('encode', 'GPT-2 is reading the map');
  $('packetLabel').textContent = 'Encoding';
  $('packetSize').textContent = '6 facts';
  $('packetId').textContent = 'Reading layer 9';
  $('tP').textContent = $('tA').textContent = '—';
  // No question fields travel with the transfer.
  await stream('/transfer', { facts: statements() }, (e) => {
    if (e.event === 'encoded') {
      $('tA').textContent = e.elapsed + ' ms';
      size = e.size;
      $('packetLabel').textContent = 'Projecting';
      $('packetSize').textContent = size / 1024 + ' KiB';
      status('bridge', 'Projecting hidden states', e.source);
    }
    if (e.event === 'sealed') {
      key = e.key;
      $('tP').textContent = e.elapsed + ' ms';
      $('packetLabel').textContent = 'Frozen state';
      $('packetId').textContent = 'Inspect · ' + key.slice(0, 6);
      status('seal', 'State saved. Ask model B.', e.projected);
      transfers++;
      $('answer').textContent =
        mode === 'guided' ? 'Ask a question. GPT-2 will stay idle.' : hints[mode];
      record('Map transferred · ' + order.join(' → ') + ' → ' + order[0] + ' · ' + size + ' bytes');
      controls();
    }
  });
  if (!key) throw Error('No saved state received.');
}
function step(letter) {
  if (route.length) $('trail').insertAdjacentHTML('beforeend', svg('arrow-right'));
  add($('trail'), 'b', letter || '?');
  route.push(letter);
  drawMap();
}
function questionFor(id) {
  if (mode === 'free') return { key: id, question: $('question').value.trim() };
  const request = { key: id, start: $('start').value, hops: Number($('hops').value) };
  if (mode === 'generate') request.mode = 'generate';
  return request;
}
// Display only. All generated text is returned by the model before any scoring.
function stops(text) {
  return text
    .trim()
    .split(' -> ')
    .map((s) => (stations.includes(s) ? s : ''));
}
function expected(map, { start, hops }) {
  return Array.from({ length: hops + 1 }, (_, i) => map[(map.indexOf(start) + i) % 6]);
}
async function ask() {
  if (!key) return;
  const free = mode === 'free';
  const payload = questionFor(key);
  const { start, hops, question } = payload;
  clearOutput('Reading the saved state…');
  $('answerTitle').textContent = free
    ? 'Free response'
    : mode === 'generate'
      ? 'Generated route'
      : 'Predicted route';
  if (!free) step(start);
  status('read', 'Llama is reading the state');
  let answer = '';
  await stream('/ask', payload, (e) => {
    if (e.event === 'hop') {
      step(e.station);
      status('read', 'Llama · hop ' + (route.length - 1) + ' of ' + hops, e.signal);
      $('answer').textContent = 'Predicting the next stop…';
      $('tB').textContent = Math.round(e.elapsed) + ' ms';
    }
    if (e.event === 'token') {
      answer += e.text;
      if (free) $('answer').textContent = answer;
      else {
        $('answer').textContent = 'Generating · ' + start + ' → ' + answer;
        const parts = stops(answer);
        if (parts.every(Boolean)) for (const s of parts.slice(route.length - 1)) step(s);
      }
    }
    if (e.event === 'answered') {
      queries++;
      $('tB').textContent = Math.round(e.elapsed) + ' ms';
      if (free) {
        $('answer').textContent = answer.trim() || 'The reader ended its reply without text.';
        $('check').textContent = 'Unverified';
        $('check').className = 'warn';
        record(question + ' · ' + $('answer').textContent);
      } else {
        // Compare only after B has finished. No map or reference answer goes to /ask.
        const target = expected(order, payload);
        if (mode === 'generate') {
          route = [];
          $('trail').replaceChildren();
          [start, ...stops(answer)].forEach(step);
        }
        const match = target.join(' ') === route.join(' ');
        $('check').innerHTML = match ? svg('check') + 'Matches map' : 'Mismatch';
        $('check').className = match ? '' : 'warn';
        $('answer').textContent = route.at(-1)
          ? 'Predicted destination · Station ' + route.at(-1)
          : 'No valid stop predicted.';
        if (!match) {
          if (mode === 'generate') $('answer').textContent = 'Model wrote “' + answer.trim() + '”.';
          $('answer').append(' Expected ' + target.join(' → ') + '.');
        }
        record(
          (mode === 'generate' ? 'Generate' : 'Steps') +
            ' · From ' +
            start +
            ' · ' +
            counts(hops, 'hop') +
            ' · ' +
            (mode === 'generate' ? start + ' ->' + answer : route.join(' → ')) +
            (match ? ' · matched' : ' · mismatch'),
        );
      }
      status('idle', 'Ready for another question');
    }
  });
}

async function compare() {
  const panel = add(dialog('Swap test'), 'div', '');
  const info = add(panel, 'p', '');
  const note = add(panel, 'p', '');
  try {
    if (!alternate) {
      info.textContent =
        'GPT-2 is reading a second map. Both maps will be frozen before the questions are sent.';
      const map = [0, 2, 1, 5, 4, 3].map((i) => order[i]);
      await stream('/transfer', { facts: statements(map) }, (e) => {
        if (e.event === 'sealed') {
          alternate = { key: e.key, map };
          transfers++;
          record('Second map · ' + map.join(' → ') + ' → ' + map[0], e.key);
          controls();
        }
      });
    }
    const { start, hops } = questionFor(key);
    info.textContent =
      'From ' +
      start +
      ', travel ' +
      counts(hops, 'hop') +
      '. Only the saved state changes between requests. GPT-2 stays idle for both answers.';
    const responses = [];
    for (const sample of [{ key, map: order }, alternate]) {
      const box = add(panel, 'section', '');
      box.className = 'comparison';
      add(
        box,
        'code',
        (sample === alternate ? 'Second map' : 'Current map') + ' · ' + sample.key.slice(0, 6),
      );
      add(box, 'p', sample.map.join(' → ') + ' → ' + sample.map[0]);
      const response = add(box, 'strong', start + ' → …');
      const request = questionFor(sample.key);
      let prediction = [start],
        raw = '';
      await stream('/ask', request, (e) => {
        if (e.event === 'hop') prediction.push(e.station || '?');
        if (e.event === 'token') raw += e.text;
        response.textContent = request.mode ? start + ' ->' + raw : prediction.join(' → ');
        if (e.event === 'answered') {
          const target = expected(sample.map, request);
          if (request.mode) prediction = [start, ...stops(raw)];
          const correct = prediction.join(' ') === target.join(' ');
          response.className = correct ? 'green' : 'amber';
          add(
            box,
            'p',
            (correct ? 'Matches map' : 'Expected ' + target.join(' → ')) +
              ' · ' +
              Math.round(e.elapsed) +
              ' ms',
          );
          record(
            'Swap test · ' + response.textContent + (correct ? ' · matched' : ' · mismatch'),
            sample.key,
          );
          queries++;
          responses.push(response.textContent);
          controls();
        }
      });
    }
    note.textContent =
      responses[0] === responses[1]
        ? 'Llama returned the same path for both maps.'
        : 'Llama changed its path when the saved state changed.';
    add(panel, 'p', 'The original map is still active. Try a new start to reuse both states.');
  } catch (error) {
    note.textContent = error.message;
    alternate = null;
    throw error;
  }
}
function dialog(title) {
  $('dialogTitle').textContent = title;
  $('body').replaceChildren();
  if (!$('details').open) $('details').showModal();
  return $('body');
}
function inspect() {
  const body = dialog('Transfer details');
  add(
    body,
    'p',
    key
      ? 'State ' +
          key.slice(0, 6) +
          ' contains six 768-dimensional vectors in bfloat16. ' +
          size.toLocaleString() +
          ' bytes crossed the model boundary.'
      : 'Transfer the current map to create a saved state.',
  );
  add(body, 'h3', 'What GPT-2 reads');
  const list = add(body, 'ol', '');
  statements().forEach((s) => add(list, 'li', s));
  add(
    body,
    'p',
    'Each heatmap row represents one sentence. The 64 cells show how much each group of 12 channels differs in RMS strength from the six-sentence mean at the final period. The moving meshes illustrate model activity.',
  );
  add(
    body,
    'p',
    'Llama receives a projected embedding for each end of every route. Only its input vectors are kept in memory. The session log stays in this tab.',
  );
}
function edit() {
  const body = dialog('Edit route order');
  add(
    body,
    'p',
    'Enter stations A through F once each. The last station connects back to the first.',
  );
  const input = add(body, 'input', '');
  input.value = order.join(' ');
  input.setAttribute('aria-label', 'Route order');
  const error = add(body, 'p', '');
  error.className = 'amber';
  const save = add(body, 'button', 'Apply map');
  save.className = 'button primary';
  save.onclick = () => {
    const next = [...input.value.toUpperCase().replace(/[\s,→>-]/g, '')];
    if ([...next].sort().join('') !== 'ABCDEF') {
      error.textContent = 'Use all six stations exactly once.';
      return;
    }
    changeMap(next);
    $('details').close();
  };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') save.click();
  };
  input.focus();
}
async function results() {
  const body = dialog('Benchmark results');
  add(body, 'p', 'Loading saved measurements…');
  try {
    const response = await fetch('/results.json');
    const data = await response.json();
    if ($('dialogTitle').textContent !== 'Benchmark results') return;
    body.replaceChildren();
    add(
      body,
      'p',
      'Saved run · ' +
        data.maps +
        ' maps, two starting points per map. Each column counts correct predictions out of ' +
        data.queries +
        '.',
    );
    const table = add(body, 'table', '');
    const head = add(table, 'tr', '');
    for (const h of ['Input', 'Hop 1', 'Hop 2', 'Hop 3', 'All 3']) add(head, 'th', h);
    const labels = {
      neural: 'Steps',
      text: 'Steps / text',
      swapped: 'Steps / swap',
      constant: 'Mean state',
      new_wording: 'New wording',
      generate: 'Generate',
      generate_text: 'Gen / text',
      generate_swapped: 'Gen / swap',
      direct: 'Free text',
    };
    for (const [name, title] of Object.entries(labels)) {
      const row = add(table, 'tr', ''),
        s = data.scores[name];
      if (!s) {
        row.remove();
        continue;
      }
      if (name === 'neural' || name === 'generate') row.className = 'cyan';
      add(row, 'td', title);
      for (const n of [...s.endpoints, s.full_paths]) add(row, 'td', n);
    }
    add(
      body,
      'p',
      'Steps asks for one station at a time. Generate supplies the start and first arrow, then scores one completion. Free text scores the first token of three separate written questions. New wording changes the sentences GPT-2 reads.',
    );
    add(
      body,
      'p',
      'With another map’s state, Steps followed the other route on ' +
        data.donor_matches +
        ' of ' +
        data.queries +
        ' questions.',
    );
    add(
      body,
      'p',
      'Median warm transfer ' +
        data.warm_20.transfer.median_ms +
        ' ms · Three hops ' +
        data.warm_20.three_hops.median_ms +
        ' ms.',
    );
    const link = add(body, 'a', 'Download the measured results');
    link.href = '/results.json';
    link.download = 'mrx-routes.json';
  } catch {
    body.textContent = 'No results file available. Run the route benchmark to create it.';
  }
}
function method() {
  const body = dialog('How the handoff works');
  for (const [heading, copy] of [
    [
      '1. Encode the map',
      'GPT-2 reads six route statements. It never receives the question. A hidden vector is taken at the period of each sentence.',
    ],
    [
      '2. Freeze the transfer',
      'A linear map converts each vector into two Llama input embeddings. The map was calibrated on individual example statements. Neither model is retrained.',
    ],
    [
      '3. Ask Llama',
      'Steps asks for the next station and feeds each prediction back as the new start. Generate asks for the whole route and supplies the first station and arrow. Free text sends your exact question to Llama. GPT-2 stays idle.',
    ],
    [
      '4. Check the answer',
      'The browser checks a predicted route against the original map only after generation. Free text is unverified. This research demo supports a small route vocabulary.',
    ],
    [
      '5. Swap the state',
      'Swap test transfers a second map, then asks Llama the same question on both saved states. Repeat it with a different starting point to see whether the answers continue to track each map.',
    ],
    [
      'Reading the visual',
      'Motion is illustrative. The center grid shows measured hidden-state strength. The timers come from the live model calls. Click the transfer size for details.',
    ],
  ]) {
    add(body, 'h3', heading);
    add(body, 'p', copy);
  }
}
function updateMotion() {
  const paused = field.paused();
  $('pauseBtn').innerHTML = svg(paused ? 'play' : 'pause');
  $('pauseBtn').title = paused ? 'Resume motion' : 'Pause motion';
  $('pauseBtn').setAttribute('aria-label', $('pauseBtn').title);
}
$('pauseBtn').onclick = () => {
  field.toggle();
  updateMotion();
};
$('history').onclick = () => {
  const body = dialog('Session log');
  if (!history.length) add(body, 'p', 'Transfer a map to begin.');
  for (const e of history) {
    add(body, 'code', e.time + ' · ' + (e.packet || 'local'));
    add(body, 'p', e.text);
  }
};
$('details').onclick = (e) => {
  if (e.target === $('details') && e.clientX < $('details').getBoundingClientRect().left)
    $('details').close();
};
$('close').onclick = () => $('details').close();
$('method').onclick = method;
$('packet').onclick = inspect;
$('results').onclick = results;
$('edit').onclick = edit;
for (const id of Object.keys(hints)) $(id).onclick = () => setMode(id);
$('compare').onclick = () => job(compare);
$('question').oninput = controls;
$('shuffle').onclick = () => {
  const next = [...order];
  do {
    for (let i = 5; i > 1; i--) {
      const j = 1 + Math.floor(Math.random() * i);
      [next[i], next[j]] = [next[j], next[i]];
    }
  } while (next.join('') === order.join(''));
  changeMap(next);
};
$('transfer').onclick = () => job(transfer);
$('ask').onsubmit = (e) => {
  e.preventDefault();
  job(ask);
};
function demo() {
  return job(async () => {
    setMode('guided');
    await transfer();
    await ask();
  });
}
$('run').onclick = demo;
$('reset').onclick = () => {
  transfers = queries = 0;
  history = [];
  $('start').value = 'A';
  $('hops').value = '3';
  $('question').value = '';
  changeMap([...initial]);
  setMode('guided');
};
stations.forEach((s) => $('start').add(new Option(s, s)));
for (let i = 1; i <= 5; i++) $('hops').add(new Option(counts(i, 'hop'), i));
$('hops').value = '3';
new ResizeObserver(drawMap).observe($('graph'));
document.fonts.ready.then(drawMap);
updateMotion();
drawMap();
controls();
async function connect() {
  try {
    const state = await (await fetch('/status')).json();
    if (state.state === 'error') {
      $('device').textContent = 'Unavailable';
      status('idle', 'Model loading failed');
      $('notice').textContent = state.detail;
      $('notice').hidden = false;
      return;
    }
    if (state.state === 'ready') {
      ready = true;
      $('device').textContent = 'Local · ' + state.device.replace('NVIDIA GeForce ', '');
      document.body.classList.add('online');
      controls();
      await demo();
      return;
    }
    $('device').textContent = 'Loading models';
    status('idle', 'Loading local models…');
  } catch {
    status('idle', 'Waiting for local server…');
  }
  setTimeout(connect, 1500);
}
connect();
