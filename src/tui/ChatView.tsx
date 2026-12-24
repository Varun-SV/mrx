import React, { useLayoutEffect, useMemo } from 'react';
import { Box, Text } from 'ink';
import type { Message, MrxConfig, StreamChunk } from '../types/index.js';
import { messageLines, type TranscriptLine } from './MessageBubble.js';
import { cyan, gold, green } from './common.js';
import { roleNames } from '../config/settings.js';

type Props = {
  messages: Message[];
  live?: StreamChunk;
  details: StreamChunk[];
  expanded: boolean;
  height: number;
  width: number;
  offset: number;
  scrollLimit: React.MutableRefObject<number>;
  config: MrxConfig;
  firstRun: boolean;
};
function toMessage(chunk: StreamChunk): Message {
  return {
    role: 'assistant',
    id: 'live',
    timestamp: 0,
    modelRole: chunk.role,
    model: chunk.model,
    content: chunk.content,
  };
}

export default function ChatView({
  messages,
  live,
  details,
  expanded,
  height,
  width,
  offset,
  scrollLimit,
  config,
  firstRun,
}: Props) {
  const history = useMemo(() => {
    const rows: TranscriptLine[] = [];
    messages.forEach((m, i) => {
      const detail =
        !!m.isReasoning || (m.role === 'assistant' && messages[i + 1]?.role === 'assistant');
      if (detail && !expanded) {
        if (m.isReasoning)
          rows.push({
            text: `  ▸ ${m.modelRole ? roleNames[m.modelRole] : 'Role'} · ${m.model ?? ''}  /  Ctrl+R to expand`,
            muted: true,
          });
        return;
      }
      rows.push(...messageLines(m, width, detail));
    });
    return rows;
  }, [messages, width, expanded]);
  const rows = [...history];
  if (expanded)
    for (const part of details) rows.push(...messageLines(toMessage(part), width, true));
  if (live?.content) rows.push(...messageLines(toMessage(live), width));
  const capacity = rows.length > height ? height - 1 : height;
  const limit = Math.max(0, rows.length - capacity);
  useLayoutEffect(() => {
    scrollLimit.current = limit;
  }, [limit, scrollLimit]);
  if (!messages.length)
    return (
      <Box
        flexDirection="column"
        height={height}
        justifyContent="center"
        paddingLeft={width > 50 ? 2 : 0}
        overflow="hidden"
      >
        <Text bold>What would you like to work on?</Text>
        {height >= 7 && <Text> </Text>}
        <Text wrap="truncate-end">
          <Text color={cyan}>/config </Text>
          {firstRun ? 'Set up models and keys' : 'Models, keys and settings'}
        </Text>
        <Text wrap="truncate-end">
          <Text color={green}>/mode </Text>Choose how to route this chat
        </Text>
        <Text wrap="truncate-end">
          <Text color={gold}>/help </Text>Commands and shortcuts
        </Text>
        {height >= 9 && (
          <>
            <Text> </Text>
            <Text dimColor wrap="truncate-end">
              {config.models.reasoner.provider} → {config.models.executor.provider} ·{' '}
              {config.display.stream ? 'Streaming on' : 'Full answers'}
            </Text>
          </>
        )}
      </Box>
    );
  const shift = Math.min(offset, limit);
  const end = rows.length - shift;
  const start = Math.max(0, end - capacity);
  return (
    <Box flexDirection="column" height={height} overflow="hidden">
      {rows.length > height && (
        <Text dimColor wrap="truncate-end">
          ↑ PgUp{' '}
          {shift
            ? `↓ PgDn   ·   ${shift} lines below   ·   Esc latest`
            : 'Scroll through the conversation'}
        </Text>
      )}
      {rows.slice(start, end).map((row, i) => (
        <Text
          key={start + i}
          wrap="truncate-end"
          color={row.color}
          dimColor={row.muted}
          bold={row.bold}
        >
          {row.text}
        </Text>
      ))}
    </Box>
  );
}
