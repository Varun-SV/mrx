import wrapAnsi from 'wrap-ansi';
import { clean, cyan, gold, green } from './common.js';
import { roleNames } from '../config/settings.js';
import type { Message } from '../types/index.js';

export type TranscriptLine = { text: string; color?: string; muted?: boolean; bold?: boolean };
export function messageLines(message: Message, width: number, detail = false): TranscriptLine[] {
  const user = message.role === 'user';
  const name = user ? 'You' : message.modelRole ? roleNames[message.modelRole] : 'Assistant';
  const label = message.model ? name + '  ·  ' + clean(message.model) : name;
  const prefix = detail ? '  │ ' : '  ';
  const parts = wrapAnsi(clean(message.content), Math.max(4, width - prefix.length), {
    hard: true,
    trim: false,
  }).split('\n');
  return [
    {
      text: (detail ? '  ├ ' : '') + label,
      color: user ? cyan : detail ? gold : green,
      bold: true,
    },
    ...parts.map((text) => ({ text: prefix + text, muted: detail })),
    { text: ' ' },
  ];
}
