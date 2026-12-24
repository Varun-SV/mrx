import React, { useEffect, useRef, useState } from 'react';
import { Box, Text, useApp, useInput } from 'ink';
import { configPath, readConfig, runtimeConfig, type Snapshot } from '../config/loader.js';
import { modes, modeNames } from '../config/settings.js';
import { orchestrate } from '../engine/orchestrator.js';
import { SessionStore } from '../session/store.js';
import type { InteractionMode, Message, StreamChunk } from '../types/index.js';
import { editLine, errorText, gold, line, rose, shorten, useSize, type Line } from './common.js';
import InputBar from './InputBar.js';
import StatusBar from './StatusBar.js';
import Picker, { type Choice } from './SessionList.js';
import ChatView from './ChatView.js';
import { Settings } from './Settings.js';

type Props = { snapshot: Snapshot; sessionId?: string; initialMode?: InteractionMode };
type Menu = { title: string; choices: Choice[]; choose: (id: string) => void };
const commands: Choice[] = [
  { id: 'config', label: '/config', detail: 'Models, keys and settings   Ctrl+P' },
  { id: 'mode', label: '/mode', detail: 'Choose routing mode   Ctrl+O' },
  { id: 'activity', label: '/activity', detail: 'Expand or collapse role activity   Ctrl+R' },
  { id: 'new', label: '/new', detail: 'Start a new conversation   Ctrl+N' },
  { id: 'sessions', label: '/sessions', detail: 'Search saved sessions   Ctrl+L' },
  { id: 'help', label: '/help', detail: 'Keyboard reference' },
  { id: 'quit', label: '/quit', detail: 'Leave chat   Ctrl+C' },
];

export default function App({ snapshot, sessionId, initialMode }: Props) {
  const { exit } = useApp();
  const { width, height } = useSize();
  const [active, setActive] = useState(snapshot);
  const config = runtimeConfig(active.config);
  const [mode, setMode] = useState(initialMode ?? config.default_mode);
  const [expanded, setExpanded] = useState(config.display.show_reasoning);
  const [messages, setMessages] = useState<Message[]>([]);
  const [offset, setOffset] = useState(0);
  const scrollLimit = useRef(0);
  const [input, setInput] = useState(line());
  const [history, setHistory] = useState<string[]>([]);
  const [position, setPosition] = useState(-1);
  const draft = useRef<Line>(line());
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [menu, setMenu] = useState<Menu>();
  const [settings, setSettings] = useState<Snapshot>();
  const [started, setStarted] = useState(0);
  const [busy, setBusy] = useState<StreamChunk>();
  const [live, setLive] = useState<StreamChunk>();
  const [details, setDetails] = useState<StreamChunk[]>([]);
  const controller = useRef<AbortController>();
  const db = useRef<SessionStore>();
  const session = useRef<string>();
  const resume = useRef(sessionId);
  const inputRows = height >= 20 ? 3 : 1;
  const available = Math.max(2, height - 8 - inputRows);
  const scope =
    active.source === undefined
      ? 'Defaults'
      : active.file === configPath({ global: true })
        ? 'User'
        : active.file === configPath({ project: true })
          ? 'Project'
          : 'Custom';
  const matches = input.text.startsWith('/')
    ? commands.filter((c) => c.label.startsWith(input.text.toLowerCase()))
    : [];
  const suggestions = matches.length > 1 && available >= 4 && !busy;

  function load(id: string) {
    const saved = db.current?.getSession(id);
    if (!saved) throw new Error('No matching session. Use /sessions to choose one.');
    session.current = saved.id;
    setMessages(saved.messages);
    setOffset(0);
    setMode(saved.mode);
    setNotice('Resumed ' + saved.name);
  }
  useEffect(() => {
    const id = resume.current;
    resume.current = undefined;
    session.current = undefined;
    if (!config.session_memory) {
      if (id) setError('Enable session memory in /config to resume a session.');
      return;
    }
    try {
      db.current = new SessionStore(config.session_db_path);
      if (id) {
        load(id);
        if (initialMode) setMode(initialMode);
      }
    } catch (err) {
      setError(errorText(err));
    }
    return () => {
      db.current?.close();
      db.current = undefined;
    };
  }, [config.session_memory, config.session_db_path]);
  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );

  async function send(text: string) {
    if (controller.current) return;
    const turn = new AbortController();
    controller.current = turn;
    const user: Message = {
      role: 'user',
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      content: text,
    };
    setMessages([...messages, user]);
    setStarted(Date.now());
    setOffset(0);
    setBusy({ type: 'activity', content: 'Starting' });
    setHistory((h) => [text, ...h.filter((s) => s !== text)].slice(0, 50));
    try {
      const result = await orchestrate(
        text,
        messages.filter((message) => !message.isReasoning),
        config,
        mode,
        (chunk) => {
          if (turn.signal.aborted) return;
          if (chunk.type === 'activity') setBusy(chunk);
          if (
            chunk.type === 'reasoning' ||
            (mode === 'planner_executor' && chunk.type === 'response')
          )
            setDetails((prev) => [...prev, chunk]);
          else if (chunk.type === 'response')
            setLive((prev) => ({ ...chunk, content: (prev?.content ?? '') + chunk.content }));
        },
        turn.signal,
      );
      turn.signal.throwIfAborted();
      const newMessages = [user, ...result.messagesProduced];
      setMessages([...messages, ...newMessages]);
      if (db.current) {
        try {
          session.current ??= db.current.createSession(
            shorten(text.replace(/\s+/g, ' '), 55),
            mode,
          );
          db.current.appendTurn(session.current, mode, newMessages);
        } catch (err) {
          setError('Could not save this turn. ' + errorText(err));
        }
      }
    } catch (err) {
      setMessages(messages);
      setInput(line(text));
      if (turn.signal.aborted) setNotice('Stopped. Edit the prompt or press Enter to retry.');
      else setError(errorText(err));
    } finally {
      controller.current = undefined;
      setStarted(0);
      setBusy(undefined);
      setLive(undefined);
      setDetails([]);
    }
  }
  function command(name: string) {
    setNotice('');
    setError('');
    switch (name) {
      case 'quit':
      case 'exit':
        exit();
        return;
      case 'new':
        session.current = undefined;
        setMessages([]);
        setOffset(0);
        setInput(line());
        setPosition(-1);
        setHistory([]);
        setNotice('New conversation');
        return;
      case 'config':
      case 'config global':
      case 'config project': {
        const file =
          name === 'config'
            ? active.file
            : configPath({ global: name === 'config global', project: name === 'config project' });
        setSettings(readConfig(file));
        return;
      }
      case 'mode':
        setMenu({
          title: 'Routing for this chat',
          choices: modes.map((m) => ({
            id: m,
            label: modeNames[m],
            detail: m === mode ? 'Current' : m,
          })),
          choose: (id) => setMode(id as InteractionMode),
        });
        return;
      case 'activity':
        setExpanded((s) => !s);
        setOffset(0);
        return;
      case 'sessions':
        if (!db.current) {
          setNotice('Enable Save sessions in /config → Chat to keep history.');
          return;
        }
        setMenu({
          title: 'Saved sessions',
          choices: db.current.listSessions().map((s) => ({
            id: s.id,
            label: s.name,
            detail: `${s.messageCount} msgs · ${s.id.slice(0, 8)}`,
          })),
          choose: load,
        });
        return;
      case 'help':
        setMenu({
          title: 'Shortcuts',
          choices: [
            ...commands.filter((c) => c.id !== 'help'),
            { id: 'keys', label: 'Ctrl+K', detail: 'Search commands' },
            { id: 'input', label: 'Ctrl+A / E', detail: 'Start / end of prompt' },
            { id: 'words', label: 'Ctrl+U / W', detail: 'Clear left / delete a word' },
            { id: 'newline', label: 'Ctrl+J', detail: 'Insert a new line' },
            { id: 'history', label: '↑ / ↓', detail: 'Prompt history' },
            { id: 'scroll', label: 'PgUp / PgDn', detail: 'Scroll messages' },
            { id: 'cancel', label: 'Esc', detail: 'Stop generation or go back' },
            { id: 'config project', label: '/config project', detail: 'Project settings' },
            { id: 'config global', label: '/config global', detail: 'User settings' },
          ],
          choose: (id) => {
            if (commands.some((c) => c.id === id) || id.startsWith('config ')) command(id);
          },
        });
        return;
      case '':
        setMenu({ title: 'Commands', choices: commands, choose: command });
        return;
      default:
        setError('Unknown command. Try Ctrl+K, or use // to send a literal slash.');
    }
  }
  useInput(
    (ch, key) => {
      try {
        if (key.ctrl && ch === 'r') {
          command('activity');
          return;
        }
        if (key.pageUp || key.pageDown) {
          const step = Math.max(1, available - 2);
          setOffset((o) =>
            Math.max(
              0,
              Math.min(
                scrollLimit.current,
                Math.min(o, scrollLimit.current) + (key.pageUp ? step : -step),
              ),
            ),
          );
          return;
        }
        if (controller.current) {
          if (key.escape) controller.current.abort();
          return;
        }
        if (key.escape) {
          setOffset(0);
          setNotice('');
          setError('');
          if (input.text.startsWith('/')) setInput(line());
          return;
        }
        if (key.ctrl) {
          const shortcut: Record<string, string> = {
            k: '',
            p: 'config',
            o: 'mode',
            n: 'new',
            l: 'sessions',
          };
          if (ch in shortcut) {
            command(shortcut[ch]);
            return;
          }
        }
        if (key.tab && matches.length) {
          setInput(line(matches[0].label));
          return;
        }
        if (key.upArrow || key.downArrow) {
          const index = Math.max(
            -1,
            Math.min(history.length - 1, position + (key.upArrow ? 1 : -1)),
          );
          if (index === position) return;
          if (position === -1) draft.current = input;
          setPosition(index);
          setInput(index === -1 ? draft.current : line(history[index]));
          return;
        }
        if (key.return) {
          const text = input.text.trim();
          if (!text) return;
          setPosition(-1);
          setInput(line());
          setNotice('');
          setError('');
          if (text.startsWith('/') && !text.startsWith('//'))
            command(text.slice(1).trim().toLowerCase());
          else void send(text.startsWith('//') ? text.slice(1) : text);
          return;
        }
        setInput(editLine(input, ch, key, true));
      } catch (err) {
        setError(errorText(err));
      }
    },
    { isActive: !menu && !settings },
  );

  if (settings)
    return (
      <Settings
        snapshot={settings}
        onDone={(saved, warning) => {
          setSettings(undefined);
          if (!saved) return;
          if (
            saved.file !== active.file ||
            saved.config.default_mode !== active.config.default_mode
          )
            setMode(saved.config.default_mode);
          if (
            saved.file !== active.file ||
            saved.config.display.show_reasoning !== active.config.display.show_reasoning
          )
            setExpanded(saved.config.display.show_reasoning);
          setActive(saved);
          setNotice(
            warning ||
              (saved.file === configPath({ global: true }) && configPath() !== saved.file
                ? 'User settings applied here. New chats will use this project’s file.'
                : 'Applied settings · ' + saved.file),
          );
        }}
      />
    );
  if (menu)
    return (
      <Picker
        title={menu.title}
        choices={menu.choices}
        onChoose={(id) => {
          setMenu(undefined);
          try {
            if (id) menu.choose(id);
          } catch (err) {
            setError(errorText(err));
          }
        }}
      />
    );
  const info =
    error ||
    notice ||
    (mode === 'planner_executor' && config.tools.shell
      ? 'Shell enabled · commands run without confirmation'
      : '');
  return (
    <Box flexDirection="column" width={width}>
      <StatusBar
        config={config}
        mode={mode}
        scope={scope}
        busy={busy}
        width={width}
        started={started}
      />
      <ChatView
        messages={messages}
        live={live}
        details={details}
        expanded={expanded}
        width={width}
        height={available}
        offset={offset}
        scrollLimit={scrollLimit}
        config={config}
        firstRun={active.source === undefined}
      />
      <Text wrap="truncate-end" color={error ? rose : gold}>
        {suggestions ? matches.map((c) => c.label).join('  ') : info || ' '}
      </Text>
      <InputBar value={input} width={width} rows={inputRows} busy={!!started} activity={expanded} />
    </Box>
  );
}
