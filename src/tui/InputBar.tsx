import React from 'react';
import { Box, Text } from 'ink';
import { Caret, cyan, gold, type Line } from './common.js';

export default function InputBar({
  value,
  width,
  rows,
  busy,
  activity,
}: {
  value: Line;
  width: number;
  rows: number;
  busy: boolean;
  activity: boolean;
}) {
  return (
    <Box flexDirection="column">
      <Box borderStyle="round" borderColor={busy ? gold : cyan} paddingX={1}>
        <Text bold color={busy ? gold : cyan}>
          {busy ? '· ' : '› '}
        </Text>
        <Caret
          value={value}
          rows={rows}
          width={width - 7}
          placeholder={busy ? 'Esc to stop generation' : 'Ask anything, or type / for commands'}
        />
      </Box>
      <Text wrap="truncate-end">
        {busy ? <Text color={gold}>Esc stop</Text> : <Text color={cyan}>Ctrl+K commands</Text>}
        <Text dimColor>
          {width >= 44 ? '   Ctrl+R ' + (activity ? 'collapse' : 'activity') : ''}
          {width >= 62 ? (busy ? '   PgUp scroll' : '   Ctrl+J newline') : ''}
          {width >= 80 ? '   Ctrl+C quit' : ''}
        </Text>
      </Text>
    </Box>
  );
}
