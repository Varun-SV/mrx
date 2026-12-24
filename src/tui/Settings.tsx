import { isDeepStrictEqual } from 'node:util';
import React, { useEffect, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { configPath, readConfig, type Snapshot } from '../config/loader.js';
import {
  editSetting,
  editKey,
  fields,
  modeNames,
  readSetting,
  redactedConfig,
  roleNames,
  roles,
  withToolCaller,
  type Draft,
  type Field,
} from '../config/settings.js';
import { keySource, keyVariables, storeName } from '../config/credentials.js';
import { saveConfig } from '../config/save.js';
import type { InteractionMode } from '../types/index.js';
import {
  Brand,
  Caret,
  Row,
  cyan,
  gold,
  green,
  rose,
  editLine,
  errorText,
  line,
  move,
  useSize,
  visibleStart,
} from './common.js';

const pages = ['Mode', 'Reasoner', 'Executor', 'Tool caller', 'Tools', 'Chat', 'Review'];
const notes = [
  'Pick how the assistant handles new prompts.',
  'Plans tasks or prepares a conclusion for the executor.',
  'Writes the final response and runs enabled tools in Plan → Execute.',
  'Manual mode routes @tool_caller here. Otherwise it uses the executor.',
  'Plan → Execute can use enabled tools without asking first.',
  'Choose how to display responses and where to keep history.',
  'Review the configuration before writing to disk.',
];
const separate: Field = {
  path: 'models.tool_caller',
  label: 'Separate model',
  type: 'boolean',
  hint: 'Turn off to use the executor for @tool_caller.',
};

function fieldsFor(page: number, draft: Draft): Field[] {
  if (page === 0) return [fields[0]];
  if (page === 4) return fields.filter((f) => f.path.startsWith('tools.'));
  if (page === 5) return fields.filter((f) => /^(display\.|session_)/.test(f.path));
  const role = roles[page - 1];
  const model = draft.config.models[role];
  const out = page === 3 ? [separate] : [];
  if (!model) return out;
  return out.concat(
    fields.filter((f) => {
      if (!f.path.startsWith('models.' + role + '.')) return false;
      if (f.type === 'key')
        return Boolean(
          keyVariables[model.provider] || model.apiKey !== undefined || model.keychainId,
        );
      return !f.path.endsWith('baseUrl') || !keyVariables[model.provider];
    }),
  );
}

function display(draft: Draft, field: Field) {
  if (field === separate) return draft.config.models.tool_caller ? 'On' : 'Off';
  const value = readSetting(
    field.type === 'key' ? draft.config : redactedConfig(draft.config),
    field.path,
  );
  if (value === undefined) return 'Default';
  if (field.path === 'default_mode') return modeNames[value as InteractionMode];
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  return String(value);
}

type Finish = (saved?: Snapshot, warning?: string) => void;
type Panel = 'list' | 'choices' | 'text' | 'source' | 'os' | 'plain' | 'warning' | 'discard';

export function Settings({ snapshot, onDone }: { snapshot: Snapshot; onDone: Finish }) {
  const { width, height } = useSize();
  const [draft, setDraft] = useState<Draft>({ config: snapshot.config, pending: {} });
  const [page, setPage] = useState(0);
  const [index, setIndex] = useState(0);
  const [panel, setPanel] = useState<Panel>('list');
  const [choice, setChoice] = useState(0);
  const [input, setInput] = useState(line());
  const [error, setError] = useState('');
  const [previous, setPrevious] = useState(0);
  const items = fieldsFor(page, draft);
  const field = items[index];
  const role = roles[page - 1];
  const config = draft.config;
  const model = config.models[role];
  const review = page === pages.length - 1;
  const dirty = !isDeepStrictEqual(snapshot.config, config);
  const secret = panel === 'os' || panel === 'plain';
  const choices =
    panel === 'source'
      ? [storeName, (model && keyVariables[model.provider]) || 'Remove key', 'Plain text in YAML']
      : (field?.options ?? []);
  const rows = Math.max(2, height - (width < 65 ? 11 : 12));
  const start = visibleStart(index, items.length + 1, rows);
  const summary = [
    ['Default mode', modeNames[config.default_mode]],
    ...roles.map((r) => {
      const m = config.models[r];
      return [roleNames[r], m ? `${m.provider} / ${m.model}` : 'Use executor'];
    }),
    ...roles.flatMap((r) => {
      const m = config.models[r];
      return m && keyVariables[m.provider] ? [[roleNames[r] + ' key', keySource(m)]] : [];
    }),
    [
      'Tools',
      Object.entries(config.tools)
        .filter(([, v]) => v)
        .map(([k]) => k)
        .join(', ') || 'Off',
    ],
    ['History', config.session_memory ? config.session_db_path : 'Off'],
    ...roles.flatMap((r) =>
      fields
        .filter(
          (f) =>
            f.path.startsWith('models.' + r + '.') &&
            /(baseUrl|maxTokens|temperature)$/.test(f.path) &&
            config.models[r] &&
            readSetting(config, f.path) !== readSetting(snapshot.config, f.path),
        )
        .map((f) => [roleNames[r] + ' ' + f.label, display(draft, f)]),
    ),
    [
      'Display',
      [
        config.display.stream ? 'Streaming' : 'Full text',
        config.display.show_reasoning ? 'expanded' : 'collapsed',
      ].join(' · '),
    ],
  ];
  function openPage(p: number) {
    if (p === 6) setPrevious(page);
    setPage(p);
    setIndex(0);
    setPanel('list');
    setInput(line());
  }
  function apply(next: Draft) {
    setDraft(next);
    setPanel('list');
    setInput(line());
  }
  function select(field: Field) {
    if (field === separate) return apply(withToolCaller(draft, !config.models.tool_caller));
    const value = readSetting(config, field.path);
    if (field.type === 'boolean') return apply(editSetting(draft, field.path, String(!value)));
    if (field.type === 'key') {
      setPanel('source');
      setChoice(0);
      return;
    }
    if (field.options) {
      setChoice(Math.max(0, field.options.indexOf(String(value))));
      setPanel('choices');
      return;
    }
    const safe = readSetting(redactedConfig(config), field.path);
    setInput(line(safe === undefined || safe !== value ? '' : String(safe)));
    setPanel('text');
  }
  useInput((ch, key) => {
    setError('');
    try {
      if (key.escape) {
        setInput(line());
        if (panel !== 'list') {
          setPanel('list');
          return;
        }
        if (review) {
          openPage(previous);
          return;
        }
        if (dirty) setPanel('discard');
        else onDone();
        return;
      }
      if (panel === 'discard') {
        if (ch.toLowerCase() === 'y') onDone();
        else if (ch.toLowerCase() === 'n' || key.return) setPanel('list');
        return;
      }
      if (panel === 'warning') {
        if (ch.toLowerCase() === 'y') {
          setInput(line());
          setPanel('plain');
        } else if (ch.toLowerCase() === 'n' || key.return) setPanel('list');
        return;
      }
      if (secret || panel === 'text') {
        if (key.return) {
          if (secret) apply(editKey(draft, role, panel, input.text));
          else
            apply(
              editSetting(
                draft,
                field.path,
                field.optional && !input.text.trim() ? undefined : input.text,
              ),
            );
        } else setInput(editLine(input, ch, key));
        return;
      }
      if (panel === 'choices' || panel === 'source') {
        if (key.upArrow || key.downArrow)
          setChoice(move(choice, key.downArrow ? 1 : -1, choices.length));
        if (key.return) {
          if (panel === 'choices') apply(editSetting(draft, field.path, choices[choice]));
          else if (choice === 0) {
            setInput(line());
            setPanel('os');
          } else if (choice === 1) apply(editKey(draft, role, 'env'));
          else setPanel('warning');
        }
        return;
      }
      if (review) {
        if (key.return) {
          const result = saveConfig(snapshot, draft);
          onDone(result.snapshot, result.warning);
        } else if (key.leftArrow || key.tab) openPage(previous);
        else if (key.upArrow || key.downArrow)
          setIndex(move(index, key.downArrow ? 1 : -1, summary.length));
        return;
      }
      if (key.ctrl && ch === 's') {
        openPage(6);
        return;
      }
      if (key.tab || key.leftArrow || key.rightArrow) {
        openPage(move(page, key.leftArrow || key.shift ? -1 : 1, pages.length));
        return;
      }
      if (key.downArrow || key.upArrow)
        setIndex(move(index, key.downArrow ? 1 : -1, items.length + 1));
      if (key.return || ch === ' ') {
        if (!field) openPage(page + 1);
        else select(field);
      }
    } catch (err) {
      setError(errorText(err));
    }
  });

  const focus = panel === 'source' || panel === 'choices';
  const list = focus
    ? choices.map((s, i) => (
        <Row
          key={i}
          active={i === choice}
          label={modeNames[s as InteractionMode] ?? s}
          value={panel === 'source' && i === 0 ? 'Recommended' : undefined}
        />
      ))
    : review
      ? summary.map(([label, value], i) => (
          <Row
            key={label}
            active={index === i && summary.length > rows}
            label={label}
            value={value}
          />
        ))
      : [
          ...items.map((item, i) => (
            <Row
              key={item.path}
              active={i === index}
              label={item.label}
              value={display(draft, item)}
            />
          )),
          <Row key="next" active={!field} label={`Next · ${pages[page + 1]} →`} />,
        ];
  const offset = focus || review ? visibleStart(focus ? choice : index, list.length, rows) : start;
  const footer = review
    ? 'Enter save   Esc edit' +
      (summary.length > rows ? '   ↑↓ scroll ' + (index + 1) + '/' + summary.length : '')
    : focus
      ? '↑↓ choose   Enter select   Esc back'
      : panel === 'text' || secret
        ? 'Enter apply   Ctrl+U clear   Esc cancel'
        : '↑↓ move   Enter edit   Tab next   Ctrl+S review   Esc close';
  const hint = review
    ? config.tools.shell
      ? 'Shell is ON. Commands run without confirmation.'
      : 'Enter saves this file and applies the settings.'
    : panel === 'source'
      ? 'A new source replaces the current credential on save.'
      : secret
        ? 'Input is hidden. Your key stays unsaved until review.'
        : (field?.hint ?? 'Press Enter to continue.');
  const scope =
    snapshot.file === configPath({ global: true })
      ? 'User'
      : snapshot.file === configPath({ project: true })
        ? 'Project'
        : 'Custom';
  return (
    <Box width={width} flexDirection="column">
      <Brand
        section="Settings"
        detail={`${scope} · ${dirty ? 'Edited' : snapshot.source === undefined ? 'New' : 'Saved'}`}
      />
      <Text dimColor wrap="truncate-middle">
        {snapshot.file}
      </Text>
      <Box flexDirection="column" borderStyle="round" borderColor={cyan} paddingX={1}>
        <Text bold color={cyan} wrap="truncate-end">
          {page + 1}/7 {pages[page]}
          {panel !== 'list' && field ? '  /  ' + field.label : ''}
        </Text>
        {height > 15 && (
          <Text dimColor wrap="truncate-end">
            {notes[page]}
          </Text>
        )}
        {height > 17 && <Text> </Text>}
        {panel === 'warning' ? (
          <Text color={gold}>
            The key will be readable in this YAML file. Anyone with access to the file or a
            committed copy can use it. Continue? [y/N]
          </Text>
        ) : panel === 'discard' ? (
          <Text color={gold}>Discard unsaved changes? [y/N]</Text>
        ) : secret || panel === 'text' ? (
          <Box flexDirection="column">
            <Text wrap="truncate-end" color={gold}>
              {secret ? (panel === 'os' ? storeName : 'Plain text in YAML') : field.path}
            </Text>
            <Box>
              <Text color={cyan}>› </Text>
              <Caret
                value={input}
                mask={secret}
                width={width - 7}
                placeholder={
                  secret ? 'Enter or paste API key' : field.optional ? 'Default' : 'Enter value'
                }
              />
            </Box>
          </Box>
        ) : (
          list.slice(offset, offset + rows)
        )}
        {height > 17 && <Text> </Text>}
        {panel !== 'discard' && panel !== 'warning' && (
          <Text
            color={
              error || field?.path === 'tools.shell' || (review && config.tools.shell)
                ? gold
                : green
            }
          >
            {error || hint}
          </Text>
        )}
      </Box>
      <Text dimColor>
        {['discard', 'warning'].includes(panel) ? 'Y confirm   Esc back' : footer}
      </Text>
    </Box>
  );
}

export default function Setup({ file }: { file?: string }) {
  const { exit } = useApp();
  const { width } = useSize();
  const [selection, setSelection] = useState(
    configPath() === configPath({ project: true }) ? 1 : 0,
  );
  const [active, setActive] = useState<Snapshot | undefined>(() =>
    file ? readConfig(file) : undefined,
  );
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  useEffect(() => {
    if (done) exit();
  }, [done, exit]);
  const paths = [configPath({ global: true }), configPath({ project: true })];
  useInput(
    (_, key) => {
      if (key.escape) setDone('Setup closed. No changes written.');
      if (key.upArrow || key.downArrow) {
        setError('');
        setSelection(1 - selection);
      }
      if (key.return) {
        try {
          setActive(readConfig(paths[selection]));
        } catch (err) {
          setError(errorText(err));
        }
      }
    },
    { isActive: !active && !done },
  );
  if (done) return <Text color={green}>{done}</Text>;
  if (active)
    return (
      <Settings
        snapshot={active}
        onDone={(saved, warning) => {
          if (!saved) {
            setDone('Setup closed. No changes written.');
            return;
          }
          const shadowed = configPath() === paths[1] && saved.file === paths[0];
          setDone(
            [
              `✓ Saved ${saved.file}`,
              warning,
              shadowed ? 'The project file takes precedence here.' : '',
              file && !paths.includes(file)
                ? `Run mrx chat --config "${file}"`
                : 'Run mrx chat to start.',
            ]
              .filter(Boolean)
              .join('\n'),
          );
        }}
      />
    );
  return (
    <Box width={width} flexDirection="column">
      <Brand section="Set up your assistant" />
      <Box flexDirection="column" borderStyle="round" borderColor={cyan} paddingX={1}>
        <Text bold>Where should these settings apply?</Text>
        <Text dimColor>Each file is independent. Project settings take precedence.</Text>
        <Text> </Text>
        <Row active={selection === 0} label="User-wide" value="All projects" />
        <Row active={selection === 1} label="This project" value="Current folder" />
        <Text> </Text>
        <Text color={error ? rose : green} wrap="truncate-middle">
          {error || paths[selection]}
        </Text>
      </Box>
      <Text dimColor>↑↓ choose Enter continue Esc close</Text>
    </Box>
  );
}
