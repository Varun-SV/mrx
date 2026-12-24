import React, { useEffect, useState } from 'react';
import { Box, Text, useStdout, type Key } from 'ink';
import { stripVTControlCharacters } from 'node:util';
import wrapAnsi from 'wrap-ansi';
import stringWidth from 'string-width';
import { VERSION } from '../version.js';

export const cyan = '#49DCE9',
  gold = '#F5C875',
  green = '#8DDFAD',
  rose = '#FF8D95';
export function useSize() {
  const { stdout } = useStdout();
  const size = () => ({
    width: Math.max(18, (stdout.columns || 80) - 1),
    height: Math.max(8, (stdout.rows || 24) - 2),
  });
  const [s, set] = useState(size);
  useEffect(() => {
    const resize = () => set(size());
    stdout.on('resize', resize);
    return () => {
      stdout.off('resize', resize);
    };
  }, [stdout]);
  return s;
}

export const clean = (s: string) =>
  stripVTControlCharacters(s)
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replaceAll('\t', '  ')
    .replace(/[^\P{Cc}\n]/gu, '');
export function visibleStart(selected: number, count: number, limit: number) {
  return Math.max(0, Math.min(selected - Math.floor((limit - 1) / 2), count - limit));
}
export const move = (pos: number, by: number, count: number) =>
  count ? (pos + by + count) % count : 0;
export const errorText = (err: unknown) =>
  clean(err instanceof Error ? err.message : 'An unexpected error occurred.').replaceAll('\n', ' ');

export function Brand({ section, detail }: { section: string; detail?: string }) {
  return (
    <Box justifyContent="space-between">
      <Text wrap="truncate-end">
        <Text color={cyan} bold>
          ◈ mrx
        </Text>{' '}
        <Text dimColor>{VERSION} / </Text>
        <Text bold>{section}</Text>
      </Text>
      {detail && (
        <Text color={green} wrap="truncate-start">
          {' '}
          {detail}
        </Text>
      )}
    </Box>
  );
}

export function Row({ active, label, value }: { active: boolean; label: string; value?: string }) {
  return (
    <Box>
      <Text color={active ? cyan : undefined} bold={active} wrap="truncate-end">
        {active ? '› ' : '  '}
        {label}
      </Text>
      {value !== undefined && (
        <Box marginLeft={1} flexGrow={1} justifyContent="flex-end">
          <Text wrap="truncate-middle" color={active ? cyan : undefined} dimColor={!active}>
            {clean(value)}
          </Text>
        </Box>
      )}
    </Box>
  );
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export type Line = { text: string; cursor: number };
export const line = (text = ''): Line => ({ text, cursor: text.length });
function boundary(text: string, index: number, forward: boolean) {
  const parts = segmenter.segment(text);
  return forward
    ? index + (parts.containing(index)?.segment.length ?? 0)
    : (parts.containing(index - 1)?.index ?? 0);
}
export function editLine(current: Line, input: string, key: Key, multiline = false): Line {
  const { text, cursor } = current;
  const left = text.slice(0, cursor);
  const right = text.slice(cursor);
  if (key.leftArrow) return { text, cursor: boundary(text, cursor, false) };
  if (key.rightArrow) return { text, cursor: boundary(text, cursor, true) };
  if (key.backspace || key.delete) {
    const index = boundary(text, cursor, false);
    return { text: text.slice(0, index) + right, cursor: index };
  }
  if (key.ctrl) {
    switch (input) {
      case 'a':
        return { text, cursor: 0 };
      case 'e':
        return line(text);
      case 'u':
        return { text: right, cursor: 0 };
      case 'w': {
        const before = left.replace(/\S+\s*$/, '');
        return { text: before + right, cursor: before.length };
      }
      case 'd':
        return { text: left + text.slice(boundary(text, cursor, true)), cursor };
    }
  }
  if (key.ctrl || key.meta || key.tab || key.return || !input) return current;
  const insert = multiline ? clean(input) : clean(input).replaceAll('\n', '');
  return { text: left + insert + right, cursor: cursor + insert.length };
}

// Draw the caret after wrapping, so long prompts scroll with the insertion point.
export function Caret({
  value,
  width,
  mask = false,
  placeholder = '',
  rows = 1,
}: {
  value: Line;
  width: number;
  mask?: boolean;
  placeholder?: string;
  rows?: number;
}) {
  const { text, cursor } = value;
  if (!text)
    return (
      <Text wrap="truncate-end">
        <Text color={cyan} inverse>
          {' '}
        </Text>
        <Text dimColor>{placeholder}</Text>
      </Text>
    );
  const before = mask ? '•'.repeat(Math.min(12, cursor)) : text.slice(0, cursor);
  const after = mask ? '' : text.slice(cursor);
  const focus = segmenter.segment(after).containing(0)?.segment;
  const highlight = focus && focus !== '\n' ? focus : ' ';
  const tail = highlight === focus ? after.slice(highlight.length) : after;
  // Wrap a literal block marker. It occupies one terminal cell even after emoji or CJK input.
  const marker = '\uE000';
  const buffer = before.replaceAll(marker, ' ') + marker + tail.replaceAll(marker, ' ');
  const lines = wrapAnsi(buffer, Math.max(3, width), {
    hard: true,
    trim: false,
    wordWrap: false,
  }).split('\n');
  const at = lines.findIndex((s) => s.includes(marker));
  const first = visibleStart(at, lines.length, rows);
  return (
    <Box flexDirection="column">
      {lines.slice(first, first + rows).map((s, i) => {
        const [a, b] = s.split(marker);
        return (
          <Text key={i} wrap="truncate-end">
            {a}
            {b !== undefined && (
              <Text color={cyan} inverse>
                {highlight}
              </Text>
            )}
            {b}
            {!s && ' '}
          </Text>
        );
      })}
    </Box>
  );
}

export function shorten(text: string, limit: number) {
  if (stringWidth(text) <= limit) return text;
  let out = '';
  for (const { segment } of segmenter.segment(text)) {
    if (stringWidth(out) + stringWidth(segment) >= limit) break;
    out += segment;
  }
  return out + '…';
}
