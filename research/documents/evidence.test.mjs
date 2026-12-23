import assert from 'node:assert/strict';
import test from 'node:test';
import { matchLines } from './web/evidence.js';

test('finds a quoted sentence across regions, preserving the original offsets', () => {
  const parts = ['A note 📄\nThe green', ' team leads\n  the tour. Another fact.'];
  const [hit] = matchLines('- 1. “The green team leads the tour.”', parts);
  assert.equal(parts.join('').slice(hit.start, hit.end), 'The green team leads\n  the tour.');
});

test('a changed name or a truncated number is not a text match', () => {
  const parts = ['The silver desk uses courier Brio. Total cost 108.'];
  for (const line of ['The silver desk uses courier Solvia.', 'Total cost 10']) {
    assert.equal(matchLines(line, parts)[0].start, undefined);
  }
});

test('treats punctuation in model output literally', () => {
  const [yes, no] = matchLines('Cost (net) $22.50\nCost (net) $22.51', ['Cost (net) $22.50']);
  assert.equal(yes.start, 0);
  assert.equal(no.start, undefined);
});
