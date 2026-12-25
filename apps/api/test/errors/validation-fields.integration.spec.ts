import { randomBytes } from 'crypto';
import { Logger } from '@nestjs/common';
import request from 'supertest';
import { LoggerService } from '../../src/common/logger/logger.service';
import { buildOpenApiDocument } from '../../src/openapi/openapi-document';
import { setupBaseMocks } from '../fixtures/mock-setup.helper';
import { authHeader, createMockAdminUser } from '../helpers/auth-mock.helper';
import { ResponseSchemas } from '../helpers/response-schema.helper';
import { closeTestApp, createTestApp, type TestContext } from '../helpers/test-app.helper';
import { resetPrismaMock } from '../mocks/prisma.mock';

const ID = '123e4567-e89b-42d3-a456-426614174000';

/** #876: a request that does not validate says which field is wrong, to the caller and not to the log. */
describe('Requests that do not validate (Integration)', () => {
  let context: TestContext;
  let credential: Record<string, string>;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY = randomBytes(32).toString('base64');
    context = await createTestApp({ useMockDatabase: true });
  }, 60000);

  afterAll(() => closeTestApp(context));

  beforeEach(async () => {
    resetPrismaMock();
    setupBaseMocks();
    credential = authHeader((await createMockAdminUser(context)).accessToken);
  });

  const send = (method: 'get' | 'post' | 'patch', url: string, body?: object) =>
    request(context.app.getHttpServer())[method](url).set(credential).send(body);

  it('names the fields of a body', async () => {
    const { body } = await send('post', '/api/allowlist', { email: 'not-an-email', notes: 5 }).expect(400);

    expect(body).toEqual({
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'Validation failed: email: Invalid email format; notes: Expected string, received number',
      details: {
        fields: [
          { path: 'email', message: 'Invalid email format', code: 'invalid_string' },
          { path: 'notes', message: 'Expected string, received number', code: 'invalid_type' },
        ],
      },
      timestamp: expect.any(String),
      path: '/api/allowlist',
    });
  });

  it('names the parameters of a query, without the value received', async () => {
    const { body } = await send('get', '/api/users?page=-1&sortBy=SENTINEL').expect(400);

    expect(body.details.fields.map((f: { path: string }) => f.path)).toEqual(['page', 'sortBy']);
    expect(body.message).toMatch(/^Validation failed: page: .+; sortBy: .+/);
    expect(JSON.stringify({ message: body.message, details: body.details })).not.toContain('SENTINEL');
  });

  it('names a path parameter', async () => {
    const { body } = await send('get', '/api/benchmarks/suites/Not_A_Key').expect(400);

    expect(body.details.fields).toEqual([
      { path: 'key', message: 'key must use lowercase letters, digits and hyphens', code: 'invalid_string' },
    ]);
  });

  it.each([
    ['get', '/api/users/SENTINEL', 'id'],
    ['get', `/api/ontologies/${ID}/doctor/runs/SENTINEL`, 'runId'],
    ['post', '/api/semantic-models/SENTINEL/validate', 'id'],
  ] as const)('names a path id that is not a UUID: %s %s', async (method, url, name) => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const { body } = await send(method, url).expect(400);
    const lines = warn.mock.calls.flat();
    warn.mockRestore();

    expect(body).toEqual({
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: `Validation failed: ${name}: uuid is expected`,
      details: { fields: [{ path: name, message: 'uuid is expected', code: 'invalid_uuid' }] },
      timestamp: expect.any(String),
      path: url,
    });
    expect(lines).toContain(`${method.toUpperCase()} ${url} - 400: Validation failed`);
  });

  it('names the parameters of a route with a pipe of its own', async () => {
    const { body } = await send('get', '/api/storage/objects?page=0').expect(400);

    expect(body.details.fields[0].path).toBe('page');
  });

  it.each([
    ['a semantic model to validate', `/api/semantic-models/${ID}/validate`, 'format'],
    ['domains to suggest for a semantic model', `/api/semantic-models/${ID}/domains/suggest`, 'llmProvider'],
    ['domains to suggest for concepts', `/api/ontologies/${ID}/business/domains/suggest`, 'scope'],
    ['a verified query to validate', `/api/ontologies/${ID}/verified-queries/${ID}/validate`, 'sourceKey'],
  ])('names the field of an optional body, which the handler parses itself: %s', async (_, url, field) => {
    const { body } = await send('post', url, { [field]: ['SENTINEL'] }).expect(400);

    expect(body.code).toBe('BAD_REQUEST');
    expect(body.message).toMatch(new RegExp(`^Validation failed: ${field}: Expected .+, received array$`));
    expect(body.details.fields).toEqual([{ path: field, message: expect.any(String), code: 'invalid_type' }]);
  });

  it('names the fields of a provider config, which depend on its type', async () => {
    const provider = { type: 'azure_openai', name: 'Azure', config: { apiKey: 'SENTINEL', endpoint: 'SENTINEL' } };
    const { body } = await send('post', '/api/llm/providers', provider).expect(400);

    expect(body.details.fields).toEqual([
      { path: 'config.endpoint', message: 'Endpoint must be a valid URL', code: 'invalid_string' },
      { path: 'config.deployment', message: 'Required', code: 'invalid_type' },
    ]);
    expect(JSON.stringify(body)).not.toContain('SENTINEL');
  });

  it('keeps the form of the OAuth standards', async () => {
    const { body } = await send('post', '/api/oauth/token', {}).expect(400);

    expect(Object.keys(body).sort()).toEqual(['error', 'error_description']);
  });

  it('answers a poll for the tokens of a device in the usual form when its body does not validate', async () => {
    const { body } = await send('post', '/api/auth/device/token', {}).expect(400);

    expect(body.details).toEqual({ fields: [{ path: 'deviceCode', message: 'Required', code: 'invalid_type' }] });
  });

  it('writes no value, problem text or path of a body to a log', async () => {
    const lines: unknown[][] = [];
    const record = (...args: unknown[]) => void lines.push(args);
    const spies = [
      ...(['log', 'warn', 'error', 'debug', 'verbose'] as const).map((level) => jest.spyOn(Logger.prototype, level).mockImplementation(record)),
      ...(['info', 'warn', 'error', 'debug'] as const).map((level) => jest.spyOn(LoggerService.prototype, level).mockImplementation(record)),
    ];

    const { body } = await send('post', '/api/llm/providers', { type: 'SENTINEL', name: 1, SENTINELKEY: 'SENTINEL' });
    spies.forEach((spy) => spy.mockRestore());

    expect(body.details.fields.map((f: { path: string }) => f.path)).toEqual(['type', 'name', 'config']);
    expect(lines.flat()).toContain('POST /api/llm/providers - 400: Validation failed');
    const logged = JSON.stringify(lines, (_, v) => (v instanceof Error ? { ...v, message: v.message, stack: v.stack } : v));
    expect(logged).not.toMatch(/SENTINEL|Expected|Required|Invalid|"config"/);
  });

  it('answers as the API reference says', async () => {
    const document = buildOpenApiDocument(context.app);
    expect(document.components?.schemas).toHaveProperty('ValidationErrorDetails');
    // `details` of any error is open, so it is compared with the schema of this one alone.
    const details = { $ref: '#/components/schemas/ValidationErrorDetails' };
    const schemas = new ResponseSchemas({
      ...document,
      paths: { '/details': { post: { responses: { '400': { description: '', content: { 'application/json': { schema: details } } } } } } },
    });

    const several = await send('post', '/api/connections', {}).expect(400);
    const many = await send('post', '/api/benchmarks', { name: 'n', suite: 's', arms: Array(21).fill({}) }).expect(400);

    expect(schemas.problems('post', '/details', 400, several.body.details)).toEqual([]);
    expect(schemas.problems('post', '/details', 400, many.body.details)).toEqual([]);
    expect(many.body.details.truncated).toBe(true);
    expect(schemas.problems('post', '/details', 400, { fields: [{ path: 'a' }] })).not.toEqual([]);
  });
});
