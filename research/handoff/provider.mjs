// A loopback Ollama fixture exercises MRX's real provider adapter without model weights.
import { once } from 'node:events';
import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { DEFAULT_CONFIG } from '../../src/config/defaults.ts';

function uniqueFact({ facts = [], conflicts = [] }) {
  const match = facts.filter(
    (fact) => fact.subject === 'Lumen' && fact.predicate === 'launch_city',
  );
  if (match.length !== 1 || conflicts.length) return null;
  return { city: match[0].value, evidence_id: match[0].evidence_ids[0] };
}

const independent = (snapshots) => snapshots.map(uniqueFact);

// A reader that lets the newest fact in its prompt answer every date that has one.
export const newestWins = (snapshots) => {
  const replies = independent(snapshots);
  const newest = replies.findLast((reply) => reply !== null) ?? null;
  return replies.map((reply) => reply && newest);
};

function scriptedReply({ model, messages }, reader) {
  const last = messages.at(-1);
  if (model === DEFAULT_CONFIG.models.reasoner.model && last.role === 'user') {
    const snapshots = JSON.parse(last.content.split('\n').at(-1));
    return JSON.stringify(reader(snapshots));
  }
  // The executor must actually receive MRX's handoff. Never look up the answers here.
  const prefix = '[Reasoning context: ';
  if (
    model === DEFAULT_CONFIG.models.executor.model &&
    last.role === 'assistant' &&
    last.content.startsWith(prefix) &&
    last.content.endsWith(']')
  ) {
    return last.content.slice(prefix.length, -1);
  }
  throw new Error('Unexpected MRX role or message');
}

export async function withFixture(action, onRequest = () => {}, reader = independent) {
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'POST' || request.url !== '/api/chat') throw new Error();
      const body = await json(request);
      onRequest(body);
      const content = scriptedReply(body, reader);
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          model: body.model,
          created_at: new Date().toISOString(),
          done: true,
          done_reason: 'stop',
          eval_count: 0,
          eval_duration: 0,
          total_duration: 0,
          message: { role: 'assistant', content },
        }),
      );
    } catch {
      response.writeHead(400).end('Unexpected fixture request');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    return await action('http://127.0.0.1:' + server.address().port + '/api');
  } finally {
    server.close();
  }
}
