import assert from 'node:assert/strict';

// Fail the build if a stale recording could be paired with a different answer.
// Build the scores into the HTML so the results also work without JavaScript.
export function benchmarkTable(report, recording) {
  const { records, documents, scores } = report;
  const { captures, reads } = recording;
  assert.deepEqual(
    recording.revisions,
    report.models.map((model) => model.revision),
  );
  assert.equal(documents.length, 8);
  assert.equal(captures.length, documents.length);
  assert.equal(records.length, 40);
  assert.equal(reads.length, records.length);
  for (const [i, capture] of captures.entries()) {
    assert.equal(capture.regions.join(''), documents[i]);
    assert.equal(capture.profile.length, 28);
    assert.ok(capture.profile.every((row) => row.length === 64 && row.every(Number.isFinite)));
    assert.equal(records.filter((r) => r.doc === i).length, 5);
  }
  for (const [i, row] of records.entries()) {
    const read = reads[i],
      peer = records[i ^ 1];
    assert.equal(read.doc, row.doc);
    assert.equal(read.question, row.question);
    assert.equal(row.doc ^ 1, peer.doc);
    assert.equal(row.question, peer.question);
    assert.equal(row.swapped, peer.transfer);
    assert.equal(read.frames.at(-1)[1].trim(), row.transfer);
    assert.ok(
      read.frames.every(([time], j) => time <= read.ms && time >= (read.frames[j - 1]?.[0] ?? 0)),
    );
    assert.ok(read.attention.length && read.review.trim());
    for (const [step, mass] of read.attention) {
      // The final probe can occur at the end-of-sequence prediction.
      assert.ok(step >= 0 && step <= row.tokens && step % 12 === 0);
      assert.equal(mass.length, captures[row.doc].regions.length);
      assert.ok(Math.abs(mass.reduce((a, b) => a + b, 0) - 1) < 0.0001);
    }
  }
  const kinds = ['fact', 'link', 'math', 'missing'];
  for (const kind of kinds) {
    assert.equal(
      records.filter((r, i) => r.kind === kind && reads[i].correct).length,
      scores.transfer[kind],
    );
  }
  return Object.entries({
    transfer: 'A → B',
    own: 'B reads text',
    swapped: 'Swapped state',
    empty: 'No document',
  })
    .map(([method, label]) => {
      const cells = kinds.map((kind) => {
        const n = records.filter((r) => r.kind === kind).length;
        const count = scores[method][kind];
        assert.ok(Number.isInteger(count) && count >= 0 && count <= n);
        return '<td>' + count + '/' + n + '</td>';
      });
      const total = kinds.reduce((sum, kind) => sum + scores[method][kind], 0);
      return (
        '<tr><th scope="row">' +
        label +
        '</th>' +
        cells.join('') +
        '<td>' +
        total +
        '/' +
        records.length +
        '</td></tr>'
      );
    })
    .join('\n');
}
