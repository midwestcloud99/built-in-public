// The contract comparison. The expected answers are written by hand, and the last test checks them against real validation.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareContracts, type Level } from './compare.ts';

type Any = any; // Contracts are edited freely here, as someone would edit the file.
const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const OURS = read('../../packages/contracts/openapi.json'), PINNED = read('./pinned/contract-1.6.0.json');
const copy = <T>(v: T): T => structuredClone(v);
const verdict = (c: ReturnType<typeof compareContracts>): Level | 'same' => c.breaking ? 'breaking' : c.notChecked ? 'not_checked' : c.compatible ? 'compatible' : 'same';
const json = (schema: unknown) => ({ 'application/json': { schema } });
/** A contract with one route, so a test shows only what it is about. */
const one = (op: object = {}, rest: object = {}) => ({ openapi: '3.1.0', info: { title: 't', version: '1' }, paths: { '/a': { post: { parameters: [], responses: { 200: { description: 'ok', content: json({}) } }, ...op } } }, ...rest });
const request = (schema: unknown) => one({ requestBody: { required: true, content: json(schema) } }), response = (schema: unknown) => one({ responses: { 200: { description: 'ok', content: json(schema) } } });
const obj = (properties: object, required: string[] = [], more: object = { additionalProperties: false }) => ({ type: 'object', properties, required, ...more });
const both = (a: unknown, b: unknown) => [verdict(compareContracts(request(a), request(b))), verdict(compareContracts(response(a), response(b)))];

// Every assert.ok here has a message. Without one, Node looks for the source text to explain a failure, and with tsx that search may never end.
test('our own contract: every kind of change gets the right answer', () => {
  assert.deepEqual(compareContracts(OURS, copy(OURS)).findings, []);
  const change = (edit: (d: Any) => void) => { const d = copy(OURS); edit(d); return compareContracts(OURS, d); };
  const run = (d: Any) => d.paths['/api/v1/runs/{id}'].get.responses[200].content['application/json'].schema, start = (d: Any) => d.paths['/api/v1/runs'].post.requestBody.content['application/json'].schema;
  const propose = (d: Any) => d.paths['/api/v1/initiatives'].post.requestBody.content['application/json'].schema, list = (d: Any) => d.paths['/api/v1/runs'].get;
  const cases: [string, Level | 'same', (d: Any) => void][] = [
    ['route removed', 'breaking', d => { delete d.paths['/api/v1/runs/{id}/events']; }],
    ['method removed', 'breaking', d => { delete d.paths['/api/v1/runs'].post; }],
    ['response field removed', 'breaking', d => { delete run(d).properties.traceId; run(d).required = run(d).required.filter((x: string) => x !== 'traceId'); }],
    ['response field not always sent', 'breaking', d => { run(d).required = run(d).required.filter((x: string) => x !== 'task'); }],
    ['response field in a list inside a list', 'breaking', d => { delete list(d).responses[200].content['application/json'].schema.properties.items.items.properties.receipts.items.properties.kind; }],
    ['response may be null', 'breaking', d => { run(d).properties.task = { anyOf: [{ type: 'string' }, { type: 'null' }] }; }],
    ['response may be null, written as a list of types', 'breaking', d => { run(d).properties.task.type = ['string', 'null']; }],
    ['response list of values gains one', 'breaking', d => { run(d).properties.status.enum.push('paused'); }],
    ['response type changed', 'breaking', d => { run(d).properties.version = { type: 'string' }; }],
    ['new required request field', 'breaking', d => { propose(d).properties.owner = { type: 'string' }; propose(d).required.push('owner'); }],
    ['request field now required', 'breaking', d => { start(d).required.push('task'); }],
    ['request field removed', 'breaking', d => { delete start(d).properties.input; }],
    ['request limit tightened', 'breaking', d => { propose(d).properties.title.maxLength = 80; }],
    ['optional parameter becomes required', 'breaking', d => { list(d).parameters.find((p: Any) => p.name === 'before').required = true; }],
    ['parameter removed', 'breaking', d => { list(d).parameters = []; }],
    ['new required header', 'breaking', d => { list(d).parameters.push({ name: 'X-Reason', in: 'header', required: true, schema: { type: 'string' } }); }],
    ['sign-in rule changed', 'breaking', d => { list(d).security = []; }],
    ['status code changed', 'breaking', d => { const r = d.paths['/api/v1/runs'].post.responses; r[201] = r[202]; delete r[202]; }],
    ['another successful status', 'breaking', d => { const r = d.paths['/api/v1/runs'].post.responses; r[200] = r[202]; }],
    ['request pattern changed', 'not_checked', d => { propose(d).properties.title.pattern = '^x'; }],
    ['response format changed', 'not_checked', d => { run(d).properties.createdAt.format = 'date'; delete run(d).properties.createdAt.pattern; }],
    ['request default changed', 'not_checked', d => { start(d).properties.task.default = 'other'; }],
    ['route added', 'compatible', d => { d.paths['/api/v1/new'] = copy(d.paths['/api/v1/runs']); }],
    ['response field added', 'compatible', d => { run(d).properties.note = { type: 'string' }; run(d).required.push('note'); }],
    ['response list of values loses one', 'compatible', d => { run(d).properties.status.enum.pop(); }],
    ['new optional request field', 'compatible', d => { propose(d).properties.owner = { type: 'string' }; }],
    ['request limit loosened', 'compatible', d => { propose(d).properties.title.maxLength = 500; }],
    ['summary changed', 'same', d => { list(d).summary = 'Other words'; }],
    ['required list reordered', 'compatible', d => { run(d).required.reverse(); }],
    ['path parameter renamed', 'compatible', d => { const p = d.paths['/api/v1/runs/{id}']; delete d.paths['/api/v1/runs/{id}']; p.get.parameters[0].name = 'run'; d.paths['/api/v1/runs/{run}'] = p; }],
  ];
  for (const [name, expected, edit] of cases) { const got = change(edit); assert.equal(verdict(got) === 'same' && expected === 'compatible' ? 'compatible' : verdict(got), expected, `${name}: ${JSON.stringify(got.findings)}`); }
});

test('the same change to a schema is judged by its direction', () => {
  const S = { type: 'string' }, N = { type: 'null' }, table: [string, unknown, unknown, string, string][] = [
    ['a value added', { enum: ['a'] }, { enum: ['a', 'b'] }, 'compatible', 'breaking'],
    ['a value removed', { enum: ['a', 'b'] }, { enum: ['a'] }, 'breaking', 'compatible'],
    ['a list of values opened', { type: 'string', enum: ['a'] }, S, 'compatible', 'breaking'],
    ['a fixed value changed', { const: 1 }, { const: 2 }, 'breaking', 'breaking'],
    ['whole number to number', { type: 'integer' }, { type: 'number' }, 'compatible', 'breaking'],
    ['number to text', { type: 'number' }, S, 'breaking', 'breaking'],
    ['anything to text', {}, S, 'breaking', 'compatible'],
    ['null added', S, { anyOf: [S, N] }, 'compatible', 'breaking'],
    ['null removed', { type: ['string', 'null'] }, S, 'breaking', 'compatible'],
    ['a type added', S, { anyOf: [S, { type: 'integer' }] }, 'compatible', 'breaking'],
    ['a lower limit written another way', { type: 'integer', minimum: 1 }, { type: 'integer', exclusiveMinimum: 0 }, 'compatible', 'compatible'],
    ['a lower limit excluded', { type: 'number', minimum: 0 }, { type: 'number', exclusiveMinimum: 0 }, 'breaking', 'compatible'],
    ['a limit removed', { type: 'integer', maximum: 5 }, { type: 'integer' }, 'compatible', 'breaking'],
    ['fewer items allowed', { type: 'array', items: S }, { type: 'array', items: S, maxItems: 3 }, 'breaking', 'compatible'],
    ['items changed', { type: 'array', items: { enum: ['a'] } }, { type: 'array', items: { enum: ['a', 'b'] } }, 'compatible', 'breaking'],
    ['unknown fields refused', obj({}, [], {}), obj({}), 'breaking', 'compatible'],
    ['the values of a record changed', obj({}, [], { additionalProperties: { type: 'integer' } }), obj({}, [], { additionalProperties: S }), 'breaking', 'breaking'],
    ['the names of a record widened', { type: 'object', propertyNames: { enum: ['a'] } }, { type: 'object', propertyNames: { enum: ['a', 'b'] } }, 'compatible', 'breaking'],
    ['a field deep inside', obj({ a: obj({ b: { type: 'array', items: obj({ c: S }, ['c']) } }) }), obj({ a: obj({ b: { type: 'array', items: obj({ c: S }) } }) }), 'compatible', 'breaking'],
    ['a field called constructor', obj({}), obj({ constructor: S }, ['constructor']), 'breaking', 'compatible'],
    ['a smaller number', { type: 'integer', format: 'int64' }, { type: 'integer', format: 'int32' }, 'not_checked', 'not_checked'],
    ['a larger number', { type: 'integer', format: 'int32' }, { type: 'integer', format: 'int64' }, 'not_checked', 'not_checked'],
    ['a number format added', { type: 'integer' }, { type: 'integer', format: 'int32' }, 'not_checked', 'compatible'],
    ['a less exact number', { type: 'number', format: 'double' }, { type: 'number', format: 'float' }, 'not_checked', 'not_checked'],
    ['a format on fixed numbers', { enum: [1, 5] }, { enum: [1, 5], type: 'integer', format: 'int32' }, 'not_checked', 'compatible'],
    ['a shorter list among fixed values', { enum: [[1, 2]] }, { enum: [[1, 2]], maxItems: 1 }, 'not_checked', 'compatible'],
    ['a required field in a fixed object', { const: { a: 1 } }, { const: { a: 1 }, required: ['b'] }, 'not_checked', 'compatible'],
    ['a fixed value outside its own list', { const: 1 }, { const: 1, enum: [2] }, 'breaking', 'compatible'],
    ['fewer fields allowed', { type: 'object' }, { type: 'object', maxProperties: 2 }, 'breaking', 'compatible'],
    ['more fields needed', { type: 'object', minProperties: 1 }, { type: 'object', minProperties: 2 }, 'breaking', 'compatible'],
    ['repeated items refused', { type: 'array', items: S }, { type: 'array', items: S, uniqueItems: true }, 'breaking', 'compatible'],
    ['a step between values', { type: 'integer' }, { type: 'integer', multipleOf: 2 }, 'not_checked', 'compatible'],
    ['a pattern dropped', { type: 'string', pattern: '^a' }, S, 'compatible', 'not_checked'],
    ['two objects as alternatives', { anyOf: [obj({ a: S }), obj({ b: S })] }, { anyOf: [obj({ a: S }), obj({ c: S })] }, 'not_checked', 'not_checked'],
    ['an optional field where any was accepted', obj({}, [], {}), obj({ a: S }, [], {}), 'not_checked', 'compatible'],
  ];
  for (const [name, a, b, req, res] of table) assert.deepEqual(both(a, b), [req, res], name);
});

test('what it does not understand is reported as not checked, never as compatible', () => {
  const S = { type: 'string' }, deep = (part: object) => obj({ a: { type: 'array', items: { ...part } } });
  for (const [k, from, to] of [['oneOf', [S], [S, { type: 'null' }]], ['allOf', [S], [{ minLength: 1 }]], ['not', { const: 1 }, { const: 2 }], ['if', S, {}], ['patternProperties', {}, { '^a': S }], ['prefixItems', [S], [S, S]], ['contains', S, {}], ['dependentRequired', {}, { a: ['b'] }],
    ['contentEncoding', 'base64', 'base32'], ['nullable', false, true], ['readOnly', false, true], ['x-anything', 1, 2]] as const) {
    assert.deepEqual(both(deep({ [k]: from }), deep({ [k]: to })), ['not_checked', 'not_checked'], `${k} changed`);
    assert.deepEqual(both(deep({}), deep({ [k]: to })), ['not_checked', 'not_checked'], `${k} added`);
    assert.notEqual(both(deep({ [k]: from, type: 'string' }), deep({ [k]: from, type: 'string', maxLength: 5 }))[1], 'compatible', `${k} next to a change`);
    assert.deepEqual(both(deep({ [k]: from }), deep({ [k]: from })), ['same', 'same'], `${k} unchanged`);
  }
  for (const [name, a, b] of [
    ['a broken schema', request(S), request({ type: 'text' })], ['a limit that is not a number', request(S), request({ type: 'string', maxLength: '5' })],
    ['a reference outside the file', request(S), request({ $ref: 'other.json#/A' })], ['a reference to nothing', request(S), request({ $ref: '#/components/schemas/Gone' })],
    ['OpenAPI 3.0', one(), { ...one(), openapi: '3.0.3' }], ['no paths', one(), { openapi: '3.1.0' }], ['not a contract', one(), 'text'],
    ['a new error answer', one(), one({ responses: { 200: { content: json({}) }, 409: { content: json({}) } } })], ['callbacks', one(), one({ callbacks: {} })], ['servers', one(), one({}, { servers: [{ url: '/v2' }] })], ['webhooks', one(), one({}, { webhooks: {} })],
    ['response headers', one(), one({ responses: { 200: { content: json({}), headers: { 'X-A': { schema: S } } } } })], ['content that is not JSON', one({ requestBody: { content: { 'text/csv': { schema: S } } } }), one({ requestBody: { content: { 'text/csv': { schema: { type: 'string', maxLength: 9 } } } } })],
    ['the operation ID', one({ operationId: 'a' }), one({ operationId: 'b' })],
    ['how a parameter is written', one({ parameters: [{ name: 'a', in: 'query', schema: S }] }), one({ parameters: [{ name: 'a', in: 'query', schema: S, style: 'spaceDelimited' }] })],
  ] as const) assert.equal(verdict(compareContracts(a, b)), 'not_checked', name);
});

test('references are followed, also when the reference itself did not change and when a schema contains itself', () => {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` }), with_ = (kind: string) => ({ ...response(ref('Node')), components: { schemas: { Node: obj({ kind: { enum: kind.split('') }, next: ref('Node'), others: { type: 'array', items: ref('Node') } }) } } });
  assert.equal(verdict(compareContracts(with_('ab'), with_('ab'))), 'same');
  const c = compareContracts(with_('ab'), with_('abc')); assert.deepEqual([verdict(c), c.findings[0]!.at, c.findings[0]!.message], ['breaking', 'Response 200: kind', 'Possible new values: c.']);
  assert.equal(verdict(compareContracts(with_('ab'), with_('a'))), 'compatible');
  // The names of a record, by a reference that did not change itself.
  for (const [from, to, req, res] of [['ab', 'a', 'breaking', 'compatible'], ['a', 'ab', 'compatible', 'breaking']] as const) {
    const names = (body: (s: unknown) => object, values: string) => ({ ...body({ type: 'object', propertyNames: ref('Name') }), components: { schemas: { Name: { enum: values.split('') } } } });
    assert.deepEqual([verdict(compareContracts(names(request, from), names(request, to))), verdict(compareContracts(names(response, from), names(response, to)))], [req, res], `names ${from} to ${to}`);
  }
  // An unknown rule that did not change can still mean something else when a schema beside it changed behind its reference.
  const beside = (values: string[]) => ({ ...request({ type: 'array', items: ref('V'), contains: { const: 'a' } }), components: { schemas: { V: { enum: values } } } });
  assert.equal(verdict(compareContracts(beside(['a']), beside(['a', 'b']))), 'not_checked', 'beside an unknown rule');
  // X was first found to fit while A, which it contains, was still being compared. That answer must not be used again.
  const maybe = (name: string) => ({ anyOf: [obj({ in: ref(name) }), { type: 'null' }] }), circle = (values: string[]) => ({ ...response(obj({ first: maybe('A'), second: maybe('X') })), components: { schemas: { A: obj({ x: ref('X'), z: { enum: values } }), X: obj({ y: obj({ a: ref('A') }) }) } } });
  assert.ok(compareContracts(circle(['a']), circle(['a', 'b'])).findings.some(f => f.at.includes('second')), 'a schema that contains itself, seen twice');
  const number = (format: string) => one({ parameters: [{ name: 'n', in: 'query', schema: { type: 'integer', format } }] }); assert.equal(verdict(compareContracts(number('int64'), number('int32'))), 'not_checked', 'a query parameter');
  const scheme = (name: string) => one({ security: [{ s: [] }] }, { components: { securitySchemes: { s: { type: 'apiKey', in: 'cookie', name } } } }); assert.equal(verdict(compareContracts(scheme('a'), scheme('b'))), 'breaking', 'the same rule by name, with another cookie');
  assert.equal(verdict(compareContracts(one({}, { security: [] }), one({}, { security: [{ s: [] }], components: { securitySchemes: { s: { type: 'http', scheme: 'basic' } } } }))), 'breaking', 'a rule for the whole file');
});

test('a finding says where it is and what changed, in words', () => {
  const S = { type: 'string' }, item = (kinds: string[]) => obj({ items: { type: 'array', items: obj({ kind: { type: 'string', enum: kinds } }, ['kind']) } }, ['items']);
  assert.deepEqual(compareContracts(response(item(['a'])), response(item(['a', 'b']))).findings, [{ level: 'breaking', where: 'POST /a', at: 'Response 200: items[].kind', message: 'Possible new values: b.', values: { kept: ['a'], changed: ['b'] } }]);
  assert.deepEqual(compareContracts(request(obj({ a: S })), request(obj({ a: S }, ['a']))).findings, [{ level: 'breaking', where: 'POST /a', at: 'Request: a', message: 'This field is now required.' }]);
});

test('since the pinned contract, only changes someone has judged are in the way of callers', () => {
  // Every module that adds an action adds a possible value to this list. Anything else that breaks callers fails here:
  // fix it, or add it here with the reason it does no harm.
  const judged = [
    // 1.7.0 refuses NUL and half a surrogate pair. The database could never store them, so no such request ever worked.
    ['POST /api/v1/modules/knowledge/documents', 'Request: documents[].organization'],
  ];
  const { findings } = compareContracts(PINNED, OURS), breaking = findings.filter(f => f.level === 'breaking');
  assert.deepEqual(breaking.map(f => [f.where, f.at]), [
    ...['GET', 'POST'].map(m => [`${m} /api/v1/session`, 'Response 200: allowedActions[]']),
    // 1.9.0: a run can wait for a person. It would surprise an older caller, but the only one is this repository's page, which is released together with the API.
    ['GET /api/v1/runs', 'Response 200: items[].status'], ['POST /api/v1/runs', 'Response 202: status'], ['GET /api/v1/runs/{id}', 'Response 200: status'],
  ]);
  assert.deepEqual(findings.filter(f => f.level === 'not_checked').map(f => [f.where, f.at]), judged);
});

test('two files can be compared from the command line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'contract-')), file = (name: string, doc: unknown) => { writeFileSync(join(dir, name), JSON.stringify(doc)); return join(dir, name); };
  const run = (...files: string[]) => spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./compare-files.ts', import.meta.url)), ...files], { encoding: 'utf8' });
  try {
    const a = file('a.json', response({ enum: ['x'] })), b = file('b.json', response({ enum: ['x', 'y'] })), c = file('c.json', response({ enum: ['x'], not: {} }));
    const [same, bad, unsure] = [run(a, a), run(a, b), run(a, c)]; assert.deepEqual([same.status, bad.status, unsure.status, run(a).status, run(a, 'missing.json').status], [0, 1, 2, 3, 3]);
    assert.match(bad.stdout, /BREAKS CALLERS {2}POST \/a, Response 200: Possible new values: y\./);
  } finally { rmSync(dir, { recursive: true }); }
});

test('whatever a contract refers to counts, wherever it is, and what cannot be followed is never the same', () => {
  const S = { type: 'string' }, N = { type: 'number' }, pointer = '#/paths/~1x~1%7Bid%7D/get/responses/200/content/application~1json/schema', at = (c: ReturnType<typeof compareContracts>, where: string) => c.routes.find(r => r.where === where)!.result;
  const json = (schema: unknown) => ({ content: { 'application/json': { schema } } }), post = (schema: unknown) => ({ post: { requestBody: { required: true, ...json(schema) }, responses: { 200: json(S) } } });
  // A reference into another route is followed, also through a second one, and also when the content is the only difference.
  const elsewhere = (s: unknown, ref = pointer) => ({ openapi: '3.1.0', info: {}, paths: { '/x/{id}': { get: { responses: { 200: json(s) } } }, '/y': post({ $ref: ref }), '/z': post({ type: 'array', items: { $ref: '#/components/schemas/Far' } }) }, components: { schemas: { Far: { $ref: ref } } } });
  const short = compareContracts(elsewhere(S), elsewhere({ ...S, maxLength: 3 })); assert.deepEqual([at(short, 'POST /y'), at(short, 'POST /z')], ['breaking', 'breaking']);
  const same = compareContracts(elsewhere(S), elsewhere(S)); assert.deepEqual([verdict(same), at(same, 'POST /z')], ['same', 'same']);
  // Another file, an anchor and a missing part can change without this file showing it.
  for (const ref of ['./other.json#/A', 'https://example.test/a.json', '#anchor', '#/components/schemas/Missing', '#/%']) assert.equal(at(compareContracts(elsewhere(S, ref), elsewhere(S, ref)), 'POST /z'), 'not_checked', ref);
  const plain = (s: object) => compareContracts(request(s), request(s)); assert.equal(verdict(plain({ $dynamicRef: '#a' })), 'not_checked');
  const own = { ...request({ $id: 'https://example.test/a', type: 'array', items: { $ref: '#/components/schemas/A' } }), components: { schemas: { A: S } } }; assert.equal(verdict(compareContracts(own, own)), 'not_checked', 'an ID of its own');
  // A discriminator names schemas by text, or by nothing more than the values it may have.
  const pet = (bark: unknown, discriminator: object) => ({ ...response({ $ref: '#/components/schemas/Pet' }), components: { schemas: { Pet: { ...obj({ kind: S }), discriminator }, Dog: { allOf: [{ $ref: '#/components/schemas/Pet' }, obj({ bark })] } } } });
  for (const mapping of [{ mapping: { dog: '#/components/schemas/Dog' } }, { mapping: { dog: 'Dog' } }, {}]) { const d = { propertyName: 'kind', ...mapping }; assert.equal(verdict(compareContracts(pet(S, d), pet(N, d))), 'not_checked', JSON.stringify(d)); assert.equal(verdict(compareContracts(pet(S, d), pet(S, d))), 'same'); }
  // The mapping is the only way to what changed.
  const away = (s: unknown) => { const c = elsewhere(s) as Any; c.components.schemas.Far = S; c.paths['/y'] = post({ ...obj({ kind: S }), discriminator: { propertyName: 'kind', mapping: { dog: pointer } } }); return c; }; assert.equal(at(compareContracts(away(S), away(N)), 'POST /y'), 'not_checked');
  const named = (name: string) => { const c = away(S); c.paths['/y'].post.requestBody.content['application/json'].schema.discriminator.mapping.dog = name; return c; };
  // A name in a mapping has to be a schema of this file. Anything else may be another file.
  for (const [name, expected] of [['Far', 'same'], ['dog.json', 'not_checked'], ['./dog.json', 'not_checked'], ['urn:dog', 'not_checked'], ['#Far', 'not_checked'], ['', 'not_checked']] as const) assert.equal(verdict(compareContracts(named(name), named(name))), expected, `mapping to "${name}"`);
  // A part of a schema with its own ID. "Inner" means the one in there, and not the one of the file, which did not change.
  const inside = (s: unknown, own: object) => ({ ...response({ $ref: '#/components/schemas/A/properties/p' }), components: { schemas: { A: { ...own, components: { schemas: { Inner: s } }, properties: { p: { $ref: '#/components/schemas/Inner' } } }, Inner: S } } });
  assert.equal(verdict(compareContracts(inside(S, { $id: 'https://example.test/a' }), inside(N, { $id: 'https://example.test/a' }))), 'not_checked', 'a part of a schema with its own ID'); assert.equal(verdict(compareContracts(inside(S, {}), inside(S, {}))), 'same');
  // Other ways to refer to something outside the file.
  for (const s of [{ $schema: 'https://example.test/rules' }, { $recursiveRef: '#' }]) assert.equal(verdict(plain({ ...S, ...s })), 'not_checked', JSON.stringify(s)); assert.equal(verdict(plain({ ...S, $schema: 'https://json-schema.org/draft/2020-12/schema' })), 'same');
  const linked = (operationRef: string) => { const c = elsewhere(S) as Any; c.paths['/y'].post.responses[200].links = { next: { operationRef } }; return c; }; assert.equal(at(compareContracts(linked('other.json#/x'), linked('other.json#/x')), 'POST /y'), 'not_checked'); assert.equal(at(compareContracts(linked('#/paths/~1x~1%7Bid%7D/get'), linked('#/paths/~1x~1%7Bid%7D/get')), 'POST /y'), 'same');
  const dialect = { ...elsewhere(S), jsonSchemaDialect: 'https://example.test/rules' }; assert.equal(verdict(compareContracts(dialect, dialect)), 'not_checked');
  // The same outside schemas.
  const hook = (s: unknown) => ({ ...elsewhere(S), webhooks: { h: post({ $ref: '#/components/schemas/Hook' }) }, components: { schemas: { Far: S, Hook: s } } }); assert.equal(verdict(compareContracts(hook(S), hook(N))), 'not_checked');
  const servers = (url: string) => { const c = elsewhere(S) as Any; c.paths['/y'].servers = [{ url }]; return c; }; assert.equal(at(compareContracts(servers('/a'), servers('/b')), 'POST /y'), 'not_checked', 'what concerns a path concerns its routes');
});

test('a comparison stops by its steps and by its time, and says so', () => {
  const S = { type: 'string' }, alternatives = (n: number, v: string) => request({ anyOf: Array.from({ length: n }, (_, i) => obj(Object.fromEntries(Array.from({ length: 6 }, (_, j) => [`p${j}`, { enum: [`v${i}${v}`] }])))) });
  const large = (c: ReturnType<typeof compareContracts>) => c.findings.some(f => f.message === 'This is too large to compare.'), from = alternatives(300, 'a'), to = alternatives(300, 'b');
  assert.ok(large(compareContracts(alternatives(5, 'a'), alternatives(5, 'b'), { steps: 50, ms: Infinity })), 'steps'); assert.ok(!large(compareContracts(alternatives(5, 'a'), alternatives(5, 'b'), { steps: 5000, ms: Infinity })), 'enough steps');
  // The computer's clock stands still here, as it may when it is set back.
  const { now } = Date, start = performance.now(); Date.now = () => 0;
  try { assert.equal(compareContracts(from, to, { steps: Infinity, ms: 100 }).stopped, 'ms'); } finally { Date.now = now; }
  assert.ok(performance.now() - start < 1500, `${performance.now() - start} ms`);
  // Made by hand to cost much for each step, about 120 KB each. The limits are 2 seconds, and the rest is room for a busy computer.
  const list = (n: number, make: (i: number) => Any): Any[] => Array.from({ length: n }, (_, i) => make(i)), big = (v: string) => obj(Object.fromEntries(list(1500, i => [`field${i}`, { type: 'string', title: `${v}${i}` }])));
  const costly: [string, (v: string) => Any][] = [['alternatives', v => alternatives(700, v)], ['fixed objects', v => request({ enum: list(6000, i => ({ [v]: i })) })], ['fixed values with a rule', v => request({ enum: list(6000, i => [i]), items: big(v) })],
    ['many answers', v => { const c = request(S) as Any; c.paths = { '/a': { get: { responses: Object.fromEntries(list(400, i => [`${200 + i}`, { $ref: '#/components/responses/R' }])) } } }; c.components = { responses: { R: { headers: big(v), content: { 'application/json': { schema: big(v) } } } } }; return c; }],
    ['many routes', v => ({ openapi: '3.1.0', info: {}, security: list(3000, i => ({ [`s${i % 3}`]: [`${i}`] })), paths: Object.fromEntries(list(2000, i => [`/${i}`, { get: { responses: { 200: { description: v } } } }])), components: { securitySchemes: { s0: {}, s1: {}, s2: {} } } })],
    ['many spellings', v => { const c = request({ anyOf: list(1000, i => ({ $ref: `#/components/schemas/Big${'~1'.repeat(i % 3)}${i}` })) }) as Any; c.components = { schemas: Object.fromEntries(list(1000, i => [`Big${'/'.repeat(i % 3)}${i}`, { $ref: '#/components/schemas/All' }])) }; c.components.schemas.All = big(v); return c; }]];
  for (const [what, make] of costly) { const a = make('a'), b = make('b'), began = performance.now(); compareContracts(a, b); const took = performance.now() - began; assert.ok(took < 5000, `${what}: ${Math.round(took)} ms`); }
});

test('reaching a limit never becomes a change that was not made, and the reason is the right one', () => {
  const S = { type: 'string' }, json = (schema: unknown) => ({ content: { 'application/json': { schema } } }), odd = { 'text/csv': { schema: S } };
  // One parameter costs all there is. Everything after it is the same in both, except the last answer.
  const parts = (v: string, body: object) => ({ openapi: '3.1.0', info: {}, paths: { '/a': { get: { parameters: [{ name: 'q', in: 'query', schema: { anyOf: Array.from({ length: 60 }, (_, i) => obj({ p: { enum: [`${v}${i}`] } })) } }], ...body, responses: { 200: { ...json(S), headers: { X: { schema: S } } }, 201: { content: odd }, odd: { description: 'x' } } } } } });
  const limits = [['steps', 'This is too large to compare.', { steps: 300, ms: Infinity }], ['ms', 'There was not enough time to compare this.', { steps: Infinity, ms: 0 }]] as const;
  for (const [stopped, message, limit] of limits) for (const body of [{}, { requestBody: { required: true, ...json(obj({ a: S })) } }]) {
    const c = compareContracts(parts('a', body), parts('b', body), limit); assert.equal(c.stopped, stopped); assert.deepEqual([...new Set(c.findings.map(f => `${f.level}: ${f.message}`))], [`not_checked: ${message}`]);
  }
  assert.equal(compareContracts(parts('a', {}), parts('a', {})).stopped, null);
  // Wherever it stops, nothing is said that a full comparison does not say.
  const text = (f: { where: string; at: string; message: string }) => [f.where, f.at, f.message].join('|'), reason = limits[0][1];
  const honest = (from: unknown, to: unknown, steps: number[]) => { const all = new Set(compareContracts(from, to).findings.map(text)); for (const n of steps) assert.deepEqual(compareContracts(from, to, { steps: n, ms: Infinity }).findings.filter(f => f.message !== reason && !all.has(text(f))), [], `${n} steps`); };
  honest(read('./pinned/contract-1.6.0.json'), read('../../packages/contracts/openapi.json'), [1, 10, 50, 100, 200, 400, 800, 1600, 3200]);
  const record = (v: string) => request({ ...obj({ a: { anyOf: [obj({ p: { enum: [v] } }), obj({ p: { enum: [`${v}${v}`] } })] } }), propertyNames: { pattern: '^a' } }); honest(record('x'), record('y'), Array.from({ length: 60 }, (_, i) => i));
});

test('deep nesting and shared parts take little time, and what is too large is not checked', () => {
  const nest = (depth: number, values: string[]): Any => depth ? { anyOf: [obj({ a: nest(depth - 1, values) }), { type: 'null' }] } : { enum: values };
  // Only the steps count here, so that a busy computer gives the same answer.
  const steps = { steps: 200_000, ms: Infinity }; let start = Date.now(); assert.equal(verdict(compareContracts(response(nest(25, ['a'])), response(nest(25, ['a', 'b'])), steps)), 'breaking'); assert.ok(Date.now() - start < 10_000, `${Date.now() - start} ms`);
  // Each part uses the one before it twice, so 25 parts describe 16 million places.
  const parts = (values: string[]) => Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`P${i}`, i ? obj({ l: { $ref: `#/components/schemas/P${i - 1}` }, r: { $ref: `#/components/schemas/P${i - 1}` } }) : { enum: values }]));
  const shared = (values: string[]) => ({ ...response({ $ref: '#/components/schemas/P24' }), components: { schemas: parts(values) } }); start = Date.now(); const c = compareContracts(shared(['a']), shared(['a', 'b']), steps);
  assert.ok(c.findings.some(f => f.message === 'This is too large to compare.') && Date.now() - start < 15_000, `shared parts: ${Date.now() - start} ms`);
  const own = (more: object[]) => ({ ...response({ $ref: '#/components/schemas/A' }), components: { schemas: { A: { anyOf: [{ $ref: '#/components/schemas/A' }, { $ref: '#/components/schemas/A' }, ...more] } } } }); assert.equal(verdict(compareContracts(own([]), own([{ type: 'null' }]))), 'not_checked', 'alternatives that contain themselves');
});

test('random schemas: whatever Ajv says stopped fitting is never called compatible, in either direction', () => {
  // Ajv judges the values, so the judge is not the code under test. Fastify brings it along; it is found through Fastify, and is not a dependency of ours.
  const through = (name: string, from: string | URL = import.meta.url) => createRequire(from).resolve(name), compiler = through('@fastify/ajv-compiler', through('fastify')), load = createRequire(compiler);
  const { Ajv2020 } = load('ajv/dist/2020') as Any, formats = load('ajv-formats') as Any;
  let seed = 20261225; const next = (n: number) => { seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0; return (seed >>> 8) % n; }, pick = <T>(list: readonly T[]) => list[next(list.length)]!, maybe = (o: object) => next(3) ? {} : o;
  const NAMES = ['a', 'b', 'c'], PARTS = ['P', 'Q', 'R'], ref = (k: string) => ({ $ref: `#/components/schemas/${k}` });
  const names = (): Any => pick([ref('N'), { enum: ['a', 'b'] }, { enum: ['a'] }, { pattern: '^[ab]' }, { maxLength: 1 }]);
  const schema = (depth: number): Any => {
    switch (next(depth ? 14 : 8)) {
      case 0: return { type: 'string', ...maybe({ minLength: next(3) }), ...maybe({ maxLength: next(5) }), ...maybe({ pattern: pick(['^a', 'b$']) }), ...maybe({ format: pick(['date', 'uuid']) }) };
      case 1: case 2: return { type: pick(['integer', 'number', ['integer', 'null']]), ...maybe({ [pick(['minimum', 'exclusiveMinimum'])]: next(3) }), ...maybe({ [pick(['maximum', 'exclusiveMaximum'])]: 1 + next(4) }), ...maybe({ multipleOf: 1 + next(3) }), ...maybe({ format: pick(['int32', 'int64', 'float', 'double']) }) };
      case 3: return { enum: [pick(['a', 'b']), pick(['a', 1, null]), pick([[1, 2], { a: 1 }, 'abcd', 2 ** 40, true])], ...maybe(pick([{ maxItems: 1 }, { required: ['b'] }, { format: 'int32' }, { maxLength: 2 }, { type: ['string', 'array', 'integer'] }])) };
      case 4: return pick([{ type: 'boolean' }, { const: pick(['a', 1, true, [1, 2]]) }, { type: 'null' }]);
      case 5: return pick([{}, { minLength: 2 }, { maximum: 2 }, { required: ['a'] }, true]);
      case 6: case 7: return ref(pick(PARTS));
      case 8: case 9: return { type: 'array', ...maybe({ items: schema(depth - 1) }), ...maybe({ minItems: next(3) }), ...maybe({ maxItems: next(4) }), ...maybe({ uniqueItems: !!next(2) }) };
      case 10: case 11: case 12: { const own = NAMES.filter(() => next(2)); return { type: 'object', properties: Object.fromEntries(own.map(n => [n, schema(depth - 1)])), required: NAMES.filter(n => own.includes(n) ? next(2) : !next(8)), ...maybe({ additionalProperties: pick([false, true, schema(0)]) }), ...maybe({ propertyNames: names() }), ...maybe({ minProperties: next(3) }), ...maybe({ maxProperties: next(4) }) }; }
      default: return { anyOf: [schema(depth - 1), schema(depth - 1)] };
    }
  };
  /** One small edit somewhere inside, because most mistakes show only when everything else is the same. */
  const edited = (s: Any, depth = 2): Any => {
    if (typeof s !== 'object' || !next(3)) return schema(depth);
    const c = copy(s), keys = Object.keys(c); if (!keys.length) return schema(depth);
    const k = pick(keys);
    if (k === 'properties' && Object.keys(c[k]).length) { const n = pick(Object.keys(c[k])); c[k][n] = edited(c[k][n], 0); }
    else if (k === 'items' || k === 'additionalProperties') c[k] = edited(c[k], 0);
    else if (k === 'propertyNames') c[k] = names();
    else if (k === 'anyOf') c[k][next(2)] = edited(c[k][0], 0);
    else if (k === 'required') c[k] = NAMES.filter(() => next(2));
    else if (k === 'enum') c[k] = next(2) ? c[k].slice(1) : [...c[k], 'c'];
    else if (k === 'format') c[k] = pick(['int32', 'int64', 'date', 'uuid']);
    else if (typeof c[k] === 'number' && k !== 'const') c[k] = 1 + next(4);
    else if (k !== 'type' && k !== '$ref' && next(2)) delete c[k];
    else if (c.type === 'array') Object.assign(c, pick([{ maxItems: 1 }, { uniqueItems: true }]));
    else if (c.type === 'object') Object.assign(c, pick([{ maxProperties: 1 }, { minProperties: 2 }, { propertyNames: names() }]));
    else Object.assign(c, pick([{ format: 'int32' }, { maxLength: 1 }, { maxItems: 1 }, { multipleOf: 2 }]));
    return c;
  };
  const parts = () => ({ P: schema(1), Q: schema(0), R: { type: 'object', properties: { a: ref('R'), b: schema(0) } }, N: { enum: pick([['a', 'b'], ['a'], ['a', 'b', 'c']]) } });
  // P and Q must not lead back to themselves without a value in between, which Ajv cannot follow.
  const tame = (p: Any) => { const text = JSON.stringify([p.P, p.Q, p.R.properties.b]); return !/schemas\/[PQ]"/.test(text); };
  /** What a caller sees who ignores fields that were never described. */
  const tolerant = (s: Any): Any => typeof s !== 'object' || s === null ? s : Object.fromEntries(Object.entries(s).flatMap(([k, v]: [string, Any]) => k === 'additionalProperties' && v === false ? [] : [[k, k === 'properties' ? Object.fromEntries(Object.entries(v).map(([n, x]) => [n, tolerant(x)])) : k === 'items' || k === 'additionalProperties' ? tolerant(v) : k === 'anyOf' ? v.map(tolerant) : v]]));
  const valid = (s: Any, p: Any) => { const ajv = new Ajv2020({ strict: false, logger: false, validateSchema: false }); formats.default(ajv); return ajv.compile({ allOf: [s], components: { schemas: p } }) as (v: unknown) => boolean; };
  /** A value made to fit a schema, or nearly. */
  const value = (s: Any, p: Any, depth = 4): unknown => {
    if (typeof s !== 'object' || !depth) return pick(['a', 1, null, {}]);
    if (s.$ref) return value(p[s.$ref.split('/').at(-1)], p, depth - 1);
    if (s.anyOf) return value(pick(s.anyOf), p, depth); if (s.enum) return pick(s.enum); if ('const' in s) return s.const;
    const type = pick([s.type ?? pick(['string', 'integer', 'array', 'object'])].flat());
    if (type === 'string') return s.format === 'date' ? '2026-12-25' : s.format === 'uuid' ? '00000000-0000-4000-8000-000000000001' : pick(['', 'a', 'ab', 'aab', 'abcd', 'c', 'cccccccc']);
    if (type === 'integer' || type === 'number') return pick([0, 1, 2, 3, 4, 5, 6, -1, 2 ** 31, 2 ** 40, type === 'number' ? 1.5 : 12]);
    if (type === 'array') { const n = next(4), first = value(s.items ?? {}, p, depth - 1); return Array.from({ length: n }, () => next(3) ? value(s.items ?? {}, p, depth - 1) : first); }
    if (type === 'object') return Object.fromEntries(NAMES.filter(n => s.required?.includes(n) || next(2)).map(n => [n, value(s.properties?.[n] ?? (typeof s.additionalProperties === 'object' ? s.additionalProperties : {}), p, depth - 1)]));
    return type === 'boolean' ? !next(2) : null;
  };
  const count = { request: { lost: 0, clean: 0 }, response: { lost: 0, clean: 0 } }, wrong: string[] = [];
  for (let i = 0; i < 4000; i++) {
    let p = parts(); while (!tame(p)) p = parts();
    let q: Any = p; if (!next(3)) { q = { ...p, [pick(['P', 'Q', 'N'])]: undefined }; for (const k of ['P', 'Q', 'N'] as const) q[k] ??= k === 'N' ? { enum: pick([['a'], ['a', 'b', 'c']]) } : edited(p[k], 0); if (!tame(q)) q = p; }
    const a = schema(2), b = q === p || !next(4) ? edited(a) : a, values = Array.from({ length: 30 }, (_, n) => value(n % 2 ? a : b, n % 2 ? p : q));
    const from = valid(a, p), to = valid(b, q), easy = valid(tolerant(a), Object.fromEntries(Object.entries(p).map(([k, v]) => [k, tolerant(v)])));
    for (const [dir, lost] of [['request', values.find(v => from(v) && !to(v))], ['response', values.find(v => to(v) && !easy(v))]] as const) {
      const body = dir === 'request' ? request : response, c = compareContracts({ ...body(a), components: { schemas: p } }, { ...body(b), components: { schemas: q } }), clean = !c.breaking && !c.notChecked;
      if (lost !== undefined) count[dir].lost++; if (clean) count[dir].clean++;
      if (lost !== undefined && clean) wrong.push(`${dir}: ${JSON.stringify(lost)} with ${JSON.stringify([a, p])} then ${JSON.stringify([b, q])}`);
    }
  }
  assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} wrong`);
  assert.ok(Object.values(count).every(x => x.lost > 800 && x.clean > 300), `${JSON.stringify(count)}: too few to mean anything`);
});
