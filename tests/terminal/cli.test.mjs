import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CONFIG } from '../../dist/config/defaults.js';

const cli = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));
function sandbox(t) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'mrx-terminal-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, NO_COLOR: '1' };
  delete env.OPENAI_API_KEY;
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 15000,
    });
    if (result.error) throw result.error;
    return result;
  }
  return { run, cwd };
}

test('ask follows the saved mode unless explicitly overridden', (t) => {
  const { cwd, run } = sandbox(t);
  // An intentionally missing credential identifies the first role without sending a prompt.
  const model = { provider: 'openai', model: 'test' };
  writeFileSync(
    path.join(cwd, 'mrx.config.yaml'),
    JSON.stringify({
      ...DEFAULT_CONFIG,
      default_mode: 'manual',
      models: { reasoner: model, executor: model },
    }),
  );
  assert.match(run('ask', 'hello').stderr, /\[executor\]/);
  assert.match(run('ask', 'hello', '--mode', 'think_then_answer').stderr, /\[reasoner\]/);
});

test('CLI scripts can select scopes and recover from errors without overwriting YAML', (t) => {
  const { run, cwd } = sandbox(t);
  const pass = (...args) => {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const file = path.join(cwd, 'mrx.config.yaml');
  pass('config', 'set', 'default_mode', 'manual', '--global');
  pass('config', '--project', 'set', 'models.executor.model', 'demo:latest');
  assert.equal(pass('config', 'path'), file);
  assert.equal(pass('config', 'get', 'default_mode', '--global'), 'manual');
  assert.equal(pass('config', 'get', 'default_mode'), 'think_then_answer');
  assert.equal(JSON.parse(pass('config', 'show', '--json')).models.executor.model, 'demo:latest');
  pass('config', 'unset', 'models.executor.temperature');
  assert.match(pass('check', '--offline'), /demo:latest/);
  const data = readFileSync(file, 'utf8');
  assert.doesNotMatch(data, /temperature: 0.7/);
  assert.notEqual(run('config', 'set', 'tools.shell', 'perhaps').status, 0);
  assert.notEqual(run('config', 'set', 'tools.shell', 'true', '--global', '--project').status, 0);
  assert.notEqual(run('setup').status, 0);
  assert.equal(readFileSync(file, 'utf8'), data);
  writeFileSync(
    file,
    data.replace('model: demo:latest', 'model: demo:latest\n    apiKey: synthetic-key'),
  );
  assert.doesNotMatch(pass('config', 'show'), /synthetic-key/);
  assert.doesNotMatch(pass('config', 'get', 'models.executor.apiKey'), /synthetic-key/);
});
