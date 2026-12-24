import { parseArgs } from 'node:util';
import { run } from './handoff.mjs';
import { withFixture } from './provider.mjs';

const { values } = parseArgs({
  options: {
    ollama: { type: 'boolean' },
    withhold: { type: 'boolean' },
    'per-date': { type: 'boolean' },
    backdated: { type: 'boolean' },
  },
});
const experiment = (baseUrl) =>
  run(baseUrl, {
    withhold: values.withhold,
    perDate: values['per-date'],
    backdated: values.backdated,
  });
const result = values.ollama
  ? await experiment('http://127.0.0.1:11434/api')
  : await withFixture(experiment);
const report = { reader: values.ollama ? 'ollama' : 'scripted', ...result };
process.stdout.write(JSON.stringify(report, null, 2) + '\n');
