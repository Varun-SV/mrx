import assert from 'node:assert/strict';
import test from 'node:test';

import { decodePacket, run, verify } from './handoff.mjs';
import { withFixture } from './provider.mjs';

test('a read-only Cascade run hands dated, scoped evidence to both MRX roles', async () => {
  const requests = [];
  const { waves, timeline } = await withFixture(run, (body) => requests.push(body));
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests), /Tokyo|other\/brief/);
  assert.deepEqual(waves, [['before', 'original', 'revised'], ['timeline']]);
  assert.deepEqual(
    timeline.map(({ date, city, source }) => [date, city, source]),
    [
      ['2024-12-01', null, null],
      ['2025-02-01', 'Dublin', 'brief/v1'],
      ['2025-04-01', 'Oslo', 'brief/v2'],
    ],
  );
  assert.ok(timeline.every((entry) => entry.tokens <= 128));
  assert.equal(timeline[0].evidence_id, null);
  assert.notEqual(timeline[1].evidence_id, timeline[2].evidence_id);
  assert.equal(timeline[1].quote, 'The Lumen launch city is Dublin.');
  assert.equal(timeline[2].quote, 'The Lumen launch city is Oslo.');
});

test('withholding the same three packets yields three abstentions', async () => {
  const requests = [];
  const { timeline } = await withFixture(
    (baseUrl) => run(baseUrl, { withhold: true }),
    (body) => requests.push(body),
  );
  assert.doesNotMatch(JSON.stringify(requests), /Dublin|Oslo|Tokyo|mem_/);
  assert.deepEqual(
    timeline.map((entry) => entry.city),
    [null, null, null],
  );
});

test('rejects wrong dates, misreported sizes and over-budget capsules', () => {
  const as_of = '2025-04-01T00:00:00Z';
  const packet = (text) => {
    const capsule = JSON.stringify({ as_of, v: 'ec1', text });
    return { capsule, estimated_tokens: Math.ceil(Buffer.byteLength(capsule) / 3) };
  };
  assert.throws(() => decodePacket(packet(''), '2025-02-01T00:00:00Z'), /Unexpected/);
  assert.throws(() => decodePacket({ ...packet(''), estimated_tokens: 1 }, as_of), /Unexpected/);
  assert.throws(() => decodePacket(packet('🌏'.repeat(100)), as_of), /Unexpected/);
});

const claim = {
  subject: 'Lumen',
  predicate: 'launch_city',
  value: 'Dublin',
  valid_from: '2025-01-01T00:00:00Z',
  valid_to: '2025-04-01T00:00:00Z',
};
const snapshot = {
  as_of: '2025-02-01T00:00:00Z',
  facts: [{ ...claim, evidence_ids: ['first'] }],
};
const answer = { city: 'Dublin', evidence_id: 'first' };
const expand = async () => ({ id: 'first', claims: [claim] });

test('rejects swapped or fabricated IDs and unsupported values before expansion', async () => {
  for (const wrong of [
    { ...answer, evidence_id: 'second' },
    { ...answer, evidence_id: 'invented' },
    { ...answer, city: 'Oslo' },
  ]) {
    await assert.rejects(verify(snapshot, wrong, assert.fail), /not supported/);
  }
});

test('an expanded record must match the ID, claim and exclusive validity window', async () => {
  await assert.rejects(
    verify(snapshot, answer, async () => ({ id: 'other', claims: [claim] })),
    /mismatch/,
  );
  await assert.rejects(
    verify(snapshot, answer, async () => ({ id: 'first', claims: [] })),
    /mismatch/,
  );
  for (const as_of of ['2024-12-31T23:59:59Z', claim.valid_to]) {
    await assert.rejects(verify({ ...snapshot, as_of }, answer, expand), /mismatch/);
  }
});

test('a missing or ambiguous claim can only produce an abstention', async () => {
  await assert.rejects(verify({ facts: [] }, answer, assert.fail), /not supported/);
  const conflicting = { ...snapshot, facts: [...snapshot.facts, { ...claim, value: 'Oslo' }] };
  await assert.rejects(verify(conflicting, answer, assert.fail), /not supported/);
  assert.equal((await verify(conflicting, null, assert.fail)).city, null);
  await assert.rejects(verify(snapshot, null, assert.fail), /abstained/);
});
