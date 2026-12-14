import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftFromOpenApi, snake } from '../../src/integration/openapi.js';
import { connectorProblems } from '../../src/integration/config.js';

const spec = {
  openapi: '3.0.3',
  info: { title: 'Permit API' },
  servers: [{ url: 'https://permits.example.org/v1/' }],
  components: {
    securitySchemes: { key: { type: 'apiKey', in: 'header', name: 'X-Key' } },
    schemas: { Permit: { type: 'object', properties: { id: { type: 'string' }, fee: { type: 'number' }, officer: { type: 'string', example: 'ติดต่อ somchai@example.com' } } } },
  },
  paths: {
    '/permits/{permitId}': {
      get: {
        operationId: 'getPermitById',
        parameters: [{ name: 'permitId', in: 'path', required: true }, { name: 'detail', in: 'query' }, { name: 'sortBy', in: 'query' }],
        responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Permit' } } } } },
      },
    },
    '/permits': {
      post: { operationId: 'getPermitById', responses: { 201: { content: { 'application/json': { example: { id: 'P-1' } } } } } },
    },
  },
};

test('an OpenAPI document becomes a valid draft connector in mock mode', () => {
  const d = draftFromOpenApi(spec);
  assert.equal(d.title, 'Permit API');
  assert.equal(d.config.mode, 'mock');
  assert.equal(d.config.baseUrl, 'https://permits.example.org/v1');
  assert.deepEqual(d.config.auth, { type: 'none' });
  assert.deepEqual(Object.keys(d.config.operations), ['get_permit_by_id', 'get_permit_by_id_2']);
  assert.equal(d.config.operations.get_permit_by_id!.path, '/permits/{permit_id}');
  assert.deepEqual(d.config.operations.get_permit_by_id!.query, [{ target: 'detail', expr: { var: 'detail' } }]);
  assert.deepEqual(d.problems, [], 'the draft passes the normal connector validation');
  assert.deepEqual(connectorProblems(d.config), []);
  assert.ok(d.warnings.some((w) => w.includes('sortBy')), 'an unsupported query name is reported');
  assert.ok(d.warnings.some((w) => w.startsWith('security')), 'the missing auth is reported');
  const fx = d.config.fixtures!.find((f) => f.operation === 'get_permit_by_id')!;
  assert.equal(fx.status, 200);
  assert.ok(!JSON.stringify(fx.body).includes('somchai@example.com'), 'personal data in examples is masked');
  assert.deepEqual(d.config.fixtures!.find((f) => f.operation === 'get_permit_by_id_2')!.body, { id: 'P-1' });
});

test('unusable documents are refused with a reason; names are made safe', () => {
  assert.throws(() => draftFromOpenApi({ swagger: '2.0' }), /OpenAPI 3/);
  assert.throws(() => draftFromOpenApi('not json'), /JSON/);
  assert.throws(() => draftFromOpenApi({ openapi: '3.0.0', paths: {} }), /no paths/);
  const noServer = draftFromOpenApi({ openapi: '3.1.0', paths: { '/a': { get: {} } } });
  assert.equal(noServer.config.baseUrl, 'https://example.invalid');
  assert.ok(noServer.warnings.some((w) => w.startsWith('servers')));
  assert.equal(snake('List Items'), 'list_items');
  assert.equal(snake('42x'), 'op_42x');
});
