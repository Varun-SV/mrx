#!/usr/bin/env node
import { Command, Option } from 'commander';
import { stringify } from 'yaml';
import { readFileSync } from 'node:fs';
import { configPath, loadConfig, readConfig, type TargetOptions } from '../config/loader.js';
import {
  editKey,
  editSetting,
  fields,
  modes,
  readSetting,
  redactedConfig,
  roles,
  type Draft,
} from '../config/settings.js';
import { saveConfig } from '../config/save.js';
import type { InteractionMode, Role } from '../types/index.js';
import chalk from 'chalk';
import ora from 'ora';
import { VERSION } from '../version.js';

const program = new Command();
program
  .name('mrx')
  .description('A multi-model terminal assistant. Choose a model for each role.')
  .version(VERSION);

const print = (line: string) => process.stdout.write(line + '\n');
const modeFlag = () => new Option('-m, --mode <mode>', 'Override the saved mode').choices(modes);
const targetFlags = (command: Command) =>
  command
    .option('--project', 'Use ./mrx.config.yaml')
    .option('--global', 'Use ~/.mrx/mrx.config.yaml')
    .option('-c, --config <path>', 'Use this file instead of automatic discovery');

function requireTerminal() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error(
      'An interactive terminal is required. Use mrx config show, set or key --stdin for scripts.',
    );
}

function finishTerminal() {
  // On Windows an outstanding console read can keep Node alive until another Enter.
  if (process.platform === 'win32') setImmediate(() => process.exit(process.exitCode ?? 0));
}

async function setup(options: TargetOptions) {
  requireTerminal();
  const [{ render }, React, { default: Setup }] = await Promise.all([
    import('ink'),
    import('react'),
    import('../tui/Settings.js'),
  ]);
  const file =
    options.global || options.project || options.config !== undefined
      ? configPath(options)
      : undefined;
  await render(React.createElement(Setup, { file })).waitUntilExit();
  finishTerminal();
}

targetFlags(
  program.command('setup').description('Choose providers, models, API keys and preferences'),
).action(setup);
const config = targetFlags(
  program.command('config').description('Edit settings or inspect and update individual values'),
);
const target = () => configPath(config.opts());
const current = () => readConfig(target(), config.opts().config !== undefined);
config.action(setup);
config
  .command('path')
  .description('Print the selected configuration path')
  .action(() => {
    print(target());
  });
config
  .command('keys')
  .description('List editable fields and allowed values')
  .action(() => {
    for (const field of fields)
      print(
        `${field.path.padEnd(32)} ${field.options?.join(' | ') ?? (field.type === 'key' ? 'use config key or setup' : field.type)}`,
      );
  });
config
  .command('show')
  .description('Print settings with secrets masked')
  .option('--json', 'Print JSON')
  .action((opts) => {
    const data = redactedConfig(current().config);
    print(opts.json ? JSON.stringify(data, null, 2) : stringify(data).trimEnd());
  });
config
  .command('get <path>')
  .description('Read one setting or check its credential source')
  .action((path: string) => {
    const data = current().config;
    const value = readSetting(path.endsWith('.apiKey') ? data : redactedConfig(data), path);
    if (value === undefined) throw new Error('This optional field is not set.');
    print(String(value));
  });

function change(apply: (draft: Draft) => Draft) {
  const snapshot = readConfig(target());
  const draft = apply({ config: snapshot.config, pending: {} });
  const { warning } = saveConfig(snapshot, draft);
  print(`Saved ${snapshot.file}`);
  if (warning) console.warn(warning);
  if (config.opts().global && configPath() !== snapshot.file)
    console.warn('The project file takes precedence here.');
}
config
  .command('set <path> <value>')
  .description('Validate and save one setting')
  .action((path: string, value: string) => {
    change((draft) => editSetting(draft, path, value));
  });
config
  .command('unset <path>')
  .description('Remove an optional field, credential or models.tool_caller')
  .action((path: string) => {
    change((draft) => editSetting(draft, path));
  });
config
  .command('key <role>')
  .description('Read a key from a pipe and store it in the OS credential store')
  .requiredOption('--stdin', 'Read the secret from a non-interactive pipe')
  .action((role: Role) => {
    if (!roles.includes(role)) throw new Error('Choose reasoner, executor or tool_caller.');
    if (process.stdin.isTTY)
      throw new Error('Use mrx setup for masked key entry, or pipe a key from a secret manager.');
    change((draft) => editKey(draft, role, 'os', readFileSync(0, 'utf8')));
  });

program
  .command('chat')
  .description('Start interactive chat. Ctrl+K opens commands.')
  .addOption(modeFlag())
  .option('-c, --config <path>', 'Path to config file')
  .option('-s, --session <id>', 'Resume a session by ID or unique prefix')
  .action(async (opts) => {
    requireTerminal();
    const file = configPath({ config: opts.config });
    const snapshot = readConfig(file, opts.config !== undefined);
    const [{ render }, React, { default: App }] = await Promise.all([
      import('ink'),
      import('react'),
      import('../tui/App.js'),
    ]);
    await render(
      React.createElement(App, { snapshot, sessionId: opts.session, initialMode: opts.mode }),
    ).waitUntilExit();
    finishTerminal();
  });

program
  .command('ask <prompt>')
  .description('Send one prompt and print the answer')
  .addOption(modeFlag())
  .option('-c, --config <path>', 'Path to config file')
  .option('--show-reasoning', 'Include reasoner output or the plan')
  .action(async (prompt: string, opts) => {
    const settings = loadConfig(opts.config);
    const mode: InteractionMode = opts.mode ?? settings.default_mode;
    const { orchestrate } = await import('../engine/orchestrator.js');
    const spinner = ora({ text: 'Working…', color: 'cyan' }).start();
    try {
      const result = await orchestrate(prompt, [], settings, mode);
      spinner.stop();
      if (opts.showReasoning && result.reasoning)
        print(chalk.dim(`── Role activity ──\n${result.reasoning}\n───────────────────`));
      print(result.finalResponse);
    } finally {
      spinner.stop();
    }
  });

program
  .command('sessions')
  .description('List saved sessions')
  .option('-c, --config <path>', 'Path to config file')
  .action(async (opts) => {
    const settings = loadConfig(opts.config);
    if (!settings.session_memory) {
      print('Session memory is off. Enable it with mrx config set session_memory true.');
      return;
    }
    const { SessionStore } = await import('../session/store.js');
    const store = new SessionStore(settings.session_db_path);
    try {
      const sessions = store.listSessions();
      if (!sessions.length) print('No sessions yet.');
      for (const s of sessions)
        print(
          `${chalk.cyan(s.id.slice(0, 8))} ${chalk.bold(s.name)}  ${s.mode} · ${s.messageCount} messages`,
        );
    } finally {
      store.close();
    }
  });

program
  .command('check')
  .description('Validate settings and send a small test request per configured role')
  .option('-c, --config <path>', 'Path to config file')
  .option('--offline', 'Validate settings without contacting providers or retrieving keys')
  .action(async (opts) => {
    const snapshot = readConfig(configPath({ config: opts.config }), opts.config !== undefined);
    print(
      chalk.green('✓ Config valid') +
        ' · ' +
        (snapshot.source === undefined ? 'built-in defaults' : snapshot.file),
    );
    for (const role of roles) {
      const model = snapshot.config.models[role];
      if (!model) continue;
      const label = `${role} · ${model.provider}/${model.model}`;
      if (opts.offline) {
        print(label);
        continue;
      }
      const { generate } = await import('../providers/adapter.js');
      const spinner = ora({ text: label, color: 'cyan' }).start();
      const start = Date.now();
      try {
        await generate({
          modelConfig: { ...model, maxTokens: 5 },
          messages: [{ role: 'user', content: 'Reply with: ok' }],
          system: 'Reply with exactly: ok',
        });
        spinner.succeed(`${label} · ${Date.now() - start} ms`);
      } catch (error) {
        spinner.fail(`${label} · ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
      }
    }
  });

program.parseAsync().catch((error: unknown) => {
  console.error(chalk.red(`mrx · ${error instanceof Error ? error.message : String(error)}`));
  process.exitCode = 1;
});
