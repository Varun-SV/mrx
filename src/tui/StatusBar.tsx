import React, { useEffect, useState } from 'react';
import { Box, Text } from 'ink';
import { Brand, cyan, gold, green, clean } from './common.js';
import { modeNames, roleNames } from '../config/settings.js';
import type { InteractionMode, MrxConfig, StreamChunk } from '../types/index.js';

type Props = {
  config: MrxConfig;
  mode: InteractionMode;
  width: number;
  busy?: StreamChunk;
  started: number;
  scope: string;
};
export default function StatusBar({ config, mode, width, busy, started, scope }: Props) {
  const [tick, set] = useState(0);
  useEffect(() => {
    if (!started) return;
    const timer = setInterval(() => set((t) => t + 1), 130);
    return () => clearInterval(timer);
  }, [started]);
  const line = mode === 'manual' ? '@reasoner  /  @executor  /  @tool_caller' : null;
  const { reasoner, executor } = config.models;
  return (
    <Box flexDirection="column">
      <Brand
        section={modeNames[mode]}
        detail={
          width > 51
            ? scope + ' · ' + (config.session_memory ? 'History on' : 'History off')
            : undefined
        }
      />
      <Text wrap="truncate-middle">
        {busy ? (
          <>
            <Text color={cyan}>
              {'⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'[tick % 10]} {busy.role && roleNames[busy.role]}
            </Text>
            <Text> {busy.content}</Text>
            <Text dimColor> {((Date.now() - started) / 1000).toFixed(1)}s</Text>
          </>
        ) : line ? (
          <Text color={gold}>{line}</Text>
        ) : (
          <>
            <Text color={cyan}>
              {width > 58 ? 'Reasoner  ' : ''}
              {clean(reasoner.model)}
            </Text>
            <Text dimColor> → </Text>
            <Text color={green}>
              {width > 58 ? 'Executor  ' : ''}
              {clean(executor.model)}
            </Text>
          </>
        )}
      </Text>
      <Text dimColor>{'─'.repeat(width)}</Text>
    </Box>
  );
}
