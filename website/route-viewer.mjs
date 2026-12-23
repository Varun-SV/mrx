import { plotMap } from './field.js';

// This page can run on GitHub Pages. Never contact a visitor's model server.
const viewer = document.getElementById('recorded-routes');
function mount({ graphs, records }) {
  viewer.innerHTML = `
    <div class="record-controls">
      <span>Recorded run</span>
      <label>Map <select id="record-map"></select></label>
      <label>Start <select id="record-start"></select></label>
      <label>Mode <select id="record-mode">
        <option value="neural">Steps</option><option value="generate">Generate</option>
      </select></label>
    </div>
    <div class="record-pair" aria-live="polite"></div>
    <p>Same question, two saved states. Green lines show predicted hops that exist on each map.
      <a href="./results.json" download="mrx-routes.json">Download all predictions</a>
    </p>`;
  const map = viewer.querySelector('#record-map');
  const start = viewer.querySelector('#record-start');
  const mode = viewer.querySelector('#record-mode');
  const pair = viewer.querySelector('.record-pair');
  graphs.forEach((_, i) => map.add(new Option(String(i + 1), String(i))));
  const redraw = [];
  function render() {
    const i = Number(map.value);
    const row = records.find((r) => r.map === i && r.start === start.value);
    const generated = mode.value === 'generate';
    // The experiment rotates the eight states in each batch by one position.
    const donor = i % 8 ? i - 1 : i + 7;
    pair.replaceChildren();
    redraw.length = 0;
    for (const [title, index, prediction, answer] of [
      ['Original', i, row[mode.value], row.target],
      ['Swapped', donor, generated ? row.generate_swapped : row.swapped, row.donor],
    ]) {
      const graph = graphs[index];
      const order = ['A'];
      while (order.length < 6) order.push(graph[order.at(-1)]);
      const path = [row.start, ...prediction];
      const panel = document.createElement('div');
      const label = document.createElement('span');
      label.textContent = title + ' · Map ' + (index + 1);
      const canvas = document.createElement('canvas');
      const output = document.createElement('strong');
      output.textContent = path.join(' → ');
      const grade = document.createElement('small');
      grade.textContent =
        answer === prediction ? 'Matches map' : 'Expected ' + [row.start, ...answer].join(' → ');
      panel.dataset.correct = String(answer === prediction);
      panel.append(label, canvas, output, grade);
      pair.append(panel);
      redraw.push(() => plotMap(canvas, order, path));
    }
    redraw.forEach((draw) => draw());
  }
  map.onchange = () => {
    start.replaceChildren();
    for (const row of records.filter((r) => r.map === Number(map.value))) {
      start.add(new Option(row.start, row.start));
    }
    render();
  };
  start.onchange = mode.onchange = render;
  map.onchange();
  new ResizeObserver(() => redraw.forEach((draw) => draw())).observe(pair);
  document.fonts.ready.then(() => redraw.forEach((draw) => draw()));
}

try {
  const response = await fetch('./results.json');
  if (!response.ok) throw new Error('Missing benchmark run');
  mount(await response.json());
} catch {
  viewer.textContent = 'The recorded run could not load. The benchmark table is available below.';
}
