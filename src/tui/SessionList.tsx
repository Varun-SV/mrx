import React, { useState } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  Brand,
  Caret,
  Row,
  cyan,
  green,
  editLine,
  line,
  move,
  useSize,
  visibleStart,
} from './common.js';

export type Choice = { id: string; label: string; detail?: string };
export default function Picker({
  title,
  choices,
  onChoose,
  initial = '',
}: {
  title: string;
  choices: Choice[];
  onChoose: (id?: string) => void;
  initial?: string;
}) {
  const [query, setQuery] = useState(line(initial));
  const [index, setIndex] = useState(0);
  const { height, width } = useSize();
  const matching = choices.filter((c) =>
    (c.label + ' ' + (c.detail ?? '')).toLowerCase().includes(query.text.toLowerCase()),
  );
  const limit = Math.max(1, height - 8);
  const start = visibleStart(index, matching.length, limit);
  useInput((input, key) => {
    if (key.escape) {
      onChoose();
      return;
    }
    if (key.upArrow || key.downArrow || key.tab) {
      setIndex(move(index, key.upArrow || key.shift ? -1 : 1, matching.length));
      return;
    }
    if (key.return) {
      if (matching[index]) onChoose(matching[index].id);
      return;
    }
    const next = editLine(query, input, key);
    if (next !== query) {
      setQuery(next);
      setIndex(0);
    }
  });
  return (
    <Box width={width} flexDirection="column">
      <Brand
        section={title}
        detail={matching.length ? `${index + 1} / ${matching.length}` : undefined}
      />
      <Box flexDirection="column" borderStyle="round" borderColor={cyan} paddingX={1}>
        <Box>
          <Text color={cyan}>⌕ </Text>
          <Caret value={query} placeholder="Filter…" width={width - 7} />
        </Box>
        <Text> </Text>
        {matching.slice(start, start + limit).map((item, i) => (
          <Row key={item.id} active={index === start + i} label={item.label} value={item.detail} />
        ))}
        {!matching.length && (
          <Text color={green}>
            {choices.length ? 'No matches. Try a shorter search.' : 'No saved sessions yet.'}
          </Text>
        )}
      </Box>
      <Text dimColor>↑↓ select Enter open Esc back</Text>
    </Box>
  );
}
