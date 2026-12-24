import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import test from 'node:test';
import React from 'react';
import { render } from 'ink';
import App from '../../dist/tui/App.js';
import Setup from '../../dist/tui/Settings.js';
import { readConfig } from '../../dist/config/loader.js';
import { saveConfig } from '../../dist/config/save.js';
import { SessionStore } from '../../dist/session/store.js';

const esc = '\x1b',
  up = esc + '[A',
  down = esc + '[B',
  enter = '\r',
  tab = '\t',
  review = '\x13';
function fileFor(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mrx-chat-'));
  t.after(async () => {
    t.ink?.unmount();
    t.server?.closeAllConnections();
    t.server?.close();
    await delay(40);
    rmSync(dir, { recursive: true, force: true });
  });
  return join(dir, 'mrx.config.yaml');
}

async function terminal(t, component, props) {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode() {},
    ref() {},
    unref() {},
  });
  const stdout = Object.assign(new PassThrough(), { isTTY: true, columns: 82, rows: 26 });
  const frames = [];
  stdout.on('data', (chunk) => frames.push(stripVTControlCharacters(String(chunk))));
  const instance = render(React.createElement(component, props), {
    stdin,
    stdout,
    debug: true,
    patchConsole: false,
  });
  t.ink = instance;
  await delay(35);
  const last = () => frames.findLast((f) => f.trim());
  const keys = async (...values) => {
    for (const k of values) {
      stdin.write(k);
      await delay(20);
    }
    return last();
  };
  async function until(pattern) {
    for (let i = 0; i < 180 && !pattern.test(last()); i++) await delay(20);
    assert.match(last(), pattern);
  }
  return {
    frames,
    last,
    keys,
    until,
    resize: async (columns, rows) => {
      Object.assign(stdout, { columns, rows });
      stdout.emit('resize');
      await delay(30);
    },
  };
}

test('setup supports keyboard edits, masked input, a plain-text warning and review', async (t) => {
  const file = fileFor(t);
  const ui = await terminal(t, Setup, { file });
  assert.match(ui.last(), /Default mode/);
  await ui.keys(enter, down, enter, tab, enter);
  assert.match(ui.last(), /openai/);
  await ui.keys(up, up, up, enter, down, enter, '\x15', 'model-a', enter, down, enter);
  assert.match(ui.last(), /Recommended/);
  await ui.keys(down, down, enter);
  assert.match(ui.last(), /readable in this YAML/);
  await ui.keys('y', 'synthetic-plain', enter, review);
  assert.match(ui.last(), /Plain text \(masked\)/);
  await ui.keys(enter);
  assert.match(ui.last(), /Saved/);
  assert.ok(ui.frames.every((f) => !f.includes('synthetic-plain')));
  const saved = readConfig(file).config;
  assert.equal(saved.models.reasoner.model, 'model-a');
  assert.equal(saved.models.reasoner.provider, 'openai');
  assert.equal(saved.models.reasoner.apiKey, 'synthetic-plain');
  assert.equal(saved.default_mode, 'manual');
});

test('chat keeps drafts and applies settings in place with compact layouts', async (t) => {
  const file = fileFor(t);
  const ui = await terminal(t, App, { snapshot: readConfig(file) });
  await ui.keys('first 🪴', '\x7f', 'draft', esc + '[D', '!', '\x0b', 'conf', enter);
  assert.match(ui.last(), /Settings/);
  await ui.keys(enter, down, enter, review, enter);
  assert.match(ui.last(), /Manual/);
  assert.match(ui.last(), /first draf!t/);
  assert.match(readFileSync(file, 'utf8'), /default_mode: manual/);
  await ui.keys('\x10', tab, down, enter, '\x15', 'discard', enter, esc);
  assert.match(ui.last(), /Discard unsaved/);
  await ui.keys('y');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /discard/);
  await ui.resize(46, 18);
  assert.ok(ui.last().split('\n').length < 18, ui.last());
  await ui.keys('\x15', '\x05', '\x15', '/mode', enter);
  assert.match(ui.last(), /Routing/);
  await ui.keys(esc);
  assert.match(ui.last(), /Ask anything/);
});

test('live roles, history and stop work through the real SDK with a local provider fixture', async (t) => {
  const file = fileFor(t);
  const requests = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const part of req) data += part;
    const { model, messages } = JSON.parse(data);
    requests.push(model);
    if (messages.some((m) => m.content === 'wait for cancellation')) return;
    const content =
      model === 'reader'
        ? '<thinking>Fixture activity</thinking>Fixture conclusion'
        : 'Fixture final';
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        id: 'fixture',
        model,
        created: 1,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 },
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.server = server;
  const original = readConfig(file);
  const config = structuredClone(original.config);
  config.session_memory = true;
  config.session_db_path = file + '.db';
  config.display.stream = false;
  for (const [role, model] of [
    ['reasoner', 'reader'],
    ['executor', 'writer'],
  ])
    config.models[role] = {
      provider: 'lmstudio',
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
      model,
    };
  const { snapshot } = saveConfig(original, { config, pending: {} });
  const ui = await terminal(t, App, { snapshot });
  await ui.keys('go', enter);
  await ui.until(/Fixture final/);
  assert.deepEqual(requests, ['reader', 'writer']);
  assert.ok(ui.frames.some((f) => f.includes('Writing the answer')));
  assert.doesNotMatch(ui.last(), /Fixture activity/);
  await ui.keys('\x12');
  assert.match(ui.last(), /Fixture activity/);
  await ui.keys('\x0e', '\x0c', enter);
  assert.match(ui.last(), /Fixture final/);
  await ui.keys('wait for cancellation', enter, esc);
  await ui.until(/Stopped/);
  assert.match(ui.last(), /wait for cancellation/);
  const db = new SessionStore(config.session_db_path);
  try {
    const [only] = db.listSessions();
    assert.equal(db.getSession(only.id.slice(0, 8)).messages.length, 3);
  } finally {
    db.close();
  }
});

test('scrollback can reach the very first line and return to the latest message', async (t) => {
  const file = fileFor(t);
  const snapshot = readConfig(file);
  snapshot.config.session_memory = true;
  snapshot.config.session_db_path = file + '.db';
  const store = new SessionStore(snapshot.config.session_db_path);
  const id = store.createSession('Scroll', 'manual');
  store.appendTurn(id, 'manual', [
    { id: crypto.randomUUID(), role: 'user', content: 'Start of conversation', timestamp: 1 },
    {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: 'Long output\n'.repeat(55) + 'End of conversation',
      timestamp: 2,
    },
  ]);
  store.close();
  const ui = await terminal(t, App, { snapshot, sessionId: id });
  await ui.until(/End of conversation/);
  await ui.keys(...Array(8).fill(esc + '[5~'));
  assert.match(ui.last(), /You\n {2}Start of conversation/);
  await ui.keys(esc);
  assert.match(ui.last(), /End of conversation/);
});
