import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicProvider } from '../../src/ai/anthropic-provider.js';
import { graphHash } from '../../src/ai/changeset.js';
import { AiGateway } from '../../src/ai/gateway.js';
import { AiUnavailableError, type AiProvider, type ProviderRequest, type ProviderResponse } from '../../src/ai/provider.js';
import { approveAndPublish } from '../../src/ai/review.js';
import { ConflictError, ValidationError } from '../../src/engine/errors.js';
import type { Db } from '../../src/db/pool.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { freshDb } from '../helpers.js';
import { addRejectLoop, baseGraph } from './fixtures.js';

class FakeProvider implements AiProvider {
  readonly name = 'fake';
  readonly requests: ProviderRequest[] = [];
  constructor(private readonly answer: () => unknown) {}
  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    this.requests.push(req);
    return { output: this.answer(), model: 'fake-1', usage: { inputTokens: 1000, outputTokens: 200 } };
  }
}

describe('POC-3 AI Gateway', () => {
  test('valid answer becomes a proposal for review; the request was redacted first', async () => {
    const provider = new FakeProvider(() => addRejectLoop);
    const gw = new AiGateway({ provider, tokenBudget: 10_000, now: () => new Date('2026-12-01T00:00:00Z') });
    const r = await gw.proposeChange('alice', 'ถ้าทีม C ไม่อนุมัติให้ตีกลับทีม B แจ้ง alice@example.com', baseGraph);
    assert.equal(r.status, 'proposed');
    if (r.status !== 'proposed') return;
    assert.equal(r.proposal.baseHash, graphHash(baseGraph));
    assert.ok(r.proposal.review.length > 0);
    const sent = provider.requests[0]!;
    assert.ok(!sent.prompt.includes('alice@example.com') && sent.prompt.includes('[EMAIL]'));
    assert.ok(sent.prompt.includes('<change_request>'));
    assert.deepEqual(gw.usage, [{ at: '2026-12-01T00:00:00.000Z', actor: 'alice', provider: 'fake', model: 'fake-1', inputTokens: 1000, outputTokens: 200, outcome: 'proposed', redactions: { email: 1 } }]);
  });

  test('malformed or unsafe answers are reported, never applied', async () => {
    const gw = new AiGateway({ provider: new FakeProvider(() => ({ ...addRejectLoop, ops: [{ op: 'remove_node', id: 'start' }] })), tokenBudget: 10_000 });
    const r = await gw.proposeChange('alice', 'remove start', baseGraph);
    assert.equal(r.status, 'invalid');
    const text = await new AiGateway({ provider: new FakeProvider(() => 'not json'), tokenBudget: 10_000 }).proposeChange('a', 'x', baseGraph);
    assert.equal(text.status, 'invalid');
  });

  test('questions without operations go back to the user', async () => {
    const gw = new AiGateway({ provider: new FakeProvider(() => ({ summary: '', ops: [], assumptions: [], questions: ['ตีกลับไปทีมไหน?'] })), tokenBudget: 10_000 });
    const r = await gw.proposeChange('alice', 'ตีกลับ', baseGraph);
    assert.deepEqual(r.status === 'needs_clarification' && r.questions, ['ตีกลับไปทีมไหน?']);
  });

  test('provider outage leaves the platform working: status unavailable, logged', async () => {
    const down: AiProvider = { name: 'down', complete: async () => { throw new AiUnavailableError('503 overloaded', 'error'); } };
    const gw = new AiGateway({ provider: down, tokenBudget: 10_000 });
    const r = await gw.proposeChange('alice', 'x', baseGraph);
    assert.deepEqual(r, { status: 'unavailable', reason: '503 overloaded' });
    assert.equal(gw.usage[0]!.outcome, 'unavailable');
  });

  test('token budget stops further calls', async () => {
    const provider = new FakeProvider(() => addRejectLoop);
    const gw = new AiGateway({ provider, tokenBudget: 2_000 });
    assert.equal((await gw.proposeChange('a', 'x', baseGraph)).status, 'proposed');
    assert.equal((await gw.proposeChange('a', 'x', baseGraph)).status, 'proposed'); // 2,400 used now
    assert.deepEqual(await gw.proposeChange('a', 'x', baseGraph), { status: 'budget_exceeded', used: 2_400, limit: 2_000 });
    assert.equal(provider.requests.length, 2);
  });
});

describe('POC-3 Anthropic provider (mocked HTTP, no network, no real key)', () => {
  const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'request-id': 'req_test' } });
  const message = (text: string, stop_reason = 'end_turn') => ({
    id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-opus-5-5',
    content: [{ type: 'text', text }], stop_reason, stop_sequence: null,
    usage: { input_tokens: 1200, output_tokens: 300 },
  });
  const provider = (fetchImpl: typeof fetch) => new AnthropicProvider({ client: new Anthropic({ apiKey: 'test-not-a-real-key', fetch: fetchImpl, maxRetries: 0 }) });
  const req: ProviderRequest = { system: 'sys', prompt: 'p', schema: { type: 'object' }, maxTokens: 16000 };

  test('request shape: model, structured output schema, fallback beta, adaptive thinking', async () => {
    let seen: { url: string; headers: Headers; body: Record<string, unknown> } | undefined;
    const p = provider(async (input, init) => {
      seen = { url: String(input), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) };
      return reply(message(JSON.stringify(addRejectLoop)));
    });
    const r = await p.complete(req);
    assert.deepEqual(r.output, addRejectLoop);
    assert.deepEqual(r.usage, { inputTokens: 1200, outputTokens: 300 });
    assert.match(seen!.url, /\/v1\/messages$/);
    assert.match(seen!.headers.get('anthropic-beta') ?? '', /server-side-fallback-2026-07-01/);
    assert.deepEqual(
      { ...seen!.body, messages: undefined },
      { model: 'claude-opus-5-5', max_tokens: 16000, fallbacks: 'default', thinking: { type: 'adaptive' }, system: 'sys', messages: undefined, output_config: { format: { type: 'json_schema', schema: { type: 'object' } } } },
    );
  });

  test('refusal, truncation and HTTP errors become AiUnavailableError', async () => {
    await assert.rejects(provider(async () => reply(message('', 'refusal'))).complete(req), (e: unknown) => e instanceof AiUnavailableError && e.reason === 'refusal');
    await assert.rejects(provider(async () => reply(message('{"summ', 'max_tokens'))).complete(req), (e: unknown) => e instanceof AiUnavailableError && e.reason === 'truncated');
    await assert.rejects(provider(async () => reply({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, 529)).complete(req), AiUnavailableError);
  });
});

describe('POC-3 human approval is the only way to publish', () => {
  let db: Db;
  before(async () => { db = await freshDb(); });
  after(async () => { await db.end(); });

  test('AI cannot approve, stale proposals are refused, a human approval publishes a new version', async () => {
    const backend = new PgExecutionBackend(db);
    const v1 = await backend.publish('engineering', baseGraph);
    const gw = new AiGateway({ provider: new FakeProvider(() => addRejectLoop), tokenBudget: 10_000 });
    const r = await gw.proposeChange('alice', 'ตีกลับเมื่อไม่อนุมัติ', baseGraph);
    assert.equal(r.status, 'proposed');
    if (r.status !== 'proposed') return;

    await assert.rejects(approveAndPublish(backend, 'engineering', baseGraph, r.proposal, { id: 'ai', isHuman: false }), ValidationError);
    const moved = { ...baseGraph, nodes: baseGraph.nodes.map((n) => (n.id === 'b_design' ? { ...n, label: 'changed by someone else' } : n)) };
    await assert.rejects(approveAndPublish(backend, 'engineering', moved, r.proposal, { id: 'reviewer', isHuman: true }), ConflictError);

    const { definitionId } = await approveAndPublish(backend, 'engineering', baseGraph, r.proposal, { id: 'reviewer', isHuman: true });
    assert.notEqual(definitionId, v1.definitionId);
    const inst = await backend.start(definitionId, {}, 'alice');
    assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['a_request']);
  });
});
