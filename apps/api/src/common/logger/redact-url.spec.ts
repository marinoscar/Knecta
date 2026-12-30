import { FASTIFY_LOGGER_OPTIONS, REDACTED, redactUrl } from './redact-url';

describe('redactUrl (BO.8)', () => {
  const base = '/api/ontologies/66666666-6666-4666-8666-666666666666/business/search';

  it('redacts q on the business search path and keeps the other parameters', () => {
    expect(redactUrl(`${base}?q=what%20do%20we%20produce&types=concept,kpi&limit=5`)).toBe(
      `${base}?q=${REDACTED}&types=concept,kpi&limit=5`,
    );
    expect(redactUrl(`${base}?limit=5&q=wells`)).toBe(`${base}?limit=5&q=${REDACTED}`);
    expect(redactUrl(`${base}/?q=wells`)).toBe(`${base}/?q=${REDACTED}`);
  });

  it('redacts every q, an encoded parameter name and a valueless q', () => {
    expect(redactUrl(`${base}?q=a&q=b`)).toBe(`${base}?q=${REDACTED}&q=${REDACTED}`);
    expect(redactUrl(`${base}?%71=secret`)).toBe(`${base}?%71=${REDACTED}`);
    expect(redactUrl(`${base}?q`)).toBe(`${base}?q=${REDACTED}`);
  });

  it('leaves other URLs unchanged', () => {
    expect(redactUrl('/api/ontologies?q=x')).toBe('/api/ontologies?q=x');
    expect(redactUrl('/api/ontologies/1/business/concepts/Well')).toBe('/api/ontologies/1/business/concepts/Well');
    expect(redactUrl(base)).toBe(base);
    expect(redactUrl(undefined)).toBe('');
  });

  it.each(['google', 'microsoft'])('redacts what %s sends back to the sign-in callback (#877)', (provider) => {
    const callback = `/api/auth/${provider}/callback`;
    expect(redactUrl(`${callback}?code=4%2F0Ab&state=s3cret&scope=email`)).toBe(
      `${callback}?code=${REDACTED}&state=${REDACTED}&scope=email`,
    );
    expect(redactUrl(`${callback}?error=access_denied&error_description=typed&state=s`)).toBe(
      `${callback}?error=${REDACTED}&error_description=${REDACTED}&state=${REDACTED}`,
    );
  });

  it('the Fastify request serializer redacts the URL', () => {
    const out = FASTIFY_LOGGER_OPTIONS.serializers.req({
      method: 'GET',
      url: `${base}?q=secret%20words`,
      host: 'localhost',
      socket: { remoteAddress: '127.0.0.1', remotePort: 5555 },
    });
    expect(out).toEqual({ method: 'GET', url: `${base}?q=${REDACTED}`, host: 'localhost', remoteAddress: '127.0.0.1', remotePort: 5555 });
    expect(JSON.stringify(out)).not.toContain('secret');
  });

  it('redacts the chat list search text (HOME.8, #405) and keeps the other parameters', () => {
    const chats = '/api/data-agent/chats';
    expect(redactUrl(`${chats}?page=1&search=quarterly%20revenue&ontologyId=abc`)).toBe(
      `${chats}?page=1&search=${REDACTED}&ontologyId=abc`,
    );
    expect(redactUrl(`${chats}/?search=x`)).toBe(`${chats}/?search=${REDACTED}`);
    expect(redactUrl(`${chats}?page=2`)).toBe(`${chats}?page=2`);
    // Other data-agent routes are not touched.
    expect(redactUrl('/api/data-agent/chats/1/messages?search=x')).toBe('/api/data-agent/chats/1/messages?search=x');
  });

  it('redacts the model filter of the answers and their export (#1393): a display name can be any text', () => {
    const answers = '/api/ontologies/66666666-6666-4666-8666-666666666666/answers';
    expect(redactUrl(`${answers}?model=Our%20own&page=2`)).toBe(`${answers}?model=${REDACTED}&page=2`);
    expect(redactUrl(`${answers}/export?format=csv&model=x`)).toBe(`${answers}/export?format=csv&model=${REDACTED}`);
    expect(redactUrl('/api/ai-usage/summary?model=x')).toBe('/api/ai-usage/summary?model=x');
  });

  it('redacts the filter text of the concept list (OB.13, #733), not the routes of one concept', () => {
    const concepts = '/api/ontologies/66666666-6666-4666-8666-666666666666/business/concepts';
    expect(redactUrl(`${concepts}?page=1&q=secret%20words&sort=degree`)).toBe(`${concepts}?page=1&q=${REDACTED}&sort=degree`);
    expect(redactUrl(`${concepts}/?q=x`)).toBe(`${concepts}/?q=${REDACTED}`);
    expect(redactUrl(`${concepts}/Well?q=x`)).toBe(`${concepts}/Well?q=x`);
    expect(redactUrl(`${concepts}/Well/neighbourhood?depth=1&limit=150`)).toBe(`${concepts}/Well/neighbourhood?depth=1&limit=150`);
  });

  it('redacts the search text of the ontology list (OB.13, #733)', () => {
    expect(redactUrl('/api/ontologies?page=1&search=secret%20words&status=ready')).toBe(
      `/api/ontologies?page=1&search=${REDACTED}&status=ready`,
    );
    expect(redactUrl('/api/ontologies/1?search=x')).toBe('/api/ontologies/1?search=x');
  });

  it('redacts the data graph search text (OB.8, #698) and only there', () => {
    const graph = '/api/ontologies/66666666-6666-4666-8666-666666666666/graph';
    expect(redactUrl(`${graph}/search?q=secret%20words&limit=5`)).toBe(`${graph}/search?q=${REDACTED}&limit=5`);
    expect(redactUrl(`${graph}/search/?q=x`)).toBe(`${graph}/search/?q=${REDACTED}`);
    expect(redactUrl(`${graph}/overview?q=x`)).toBe(`${graph}/overview?q=x`);
    expect(redactUrl(`${graph}/datasets/search?q=x`)).toBe(`${graph}/datasets/search?q=x`);
  });
});

describe('redactUrl (#1166)', () => {
  const id = '66666666-6666-4666-8666-666666666666';

  it.each([`/api/semantic-models/${id}/history`, `/api/ontologies/${id}/business/history`])('redacts the search text of %s only', (path) => {
    expect(redactUrl(`${path}?q=net%20revenue&page=2`)).toBe(`${path}?q=${REDACTED}&page=2`);
    expect(redactUrl(`${path}/?q=x`)).toBe(`${path}/?q=${REDACTED}`);
    expect(redactUrl(`${path}/compare?from=1&to=2`)).toBe(`${path}/compare?from=1&to=2`);
  });
});

describe('redactUrl (#640)', () => {
  it.each(['/api/catalog/connections', '/api/catalog/tables', '/api/catalog/tables/'])('redacts q of %s only', (path) => {
    expect(redactUrl(`${path}?connectionIds=abc&q=customer%20list&page=2`)).toBe(
      `${path}?connectionIds=abc&q=${REDACTED}&page=2`,
    );
  });

  it.each(['/api/catalog/connections/abc/tree', '/api/catalog/connections/abc/tree/'])('redacts q of the tree %s (#1342)', (path) => {
    expect(redactUrl(`${path}?database=ventas&q=nomina&page=2`)).toBe(`${path}?database=ventas&q=${REDACTED}&page=2`);
  });

  it('leaves the other catalog routes unchanged', () => {
    const url = '/api/catalog/tables/columns?connectionId=abc&database=db&schema=s&table=t';
    expect(redactUrl(url)).toBe(url);
  });
});

describe('redactUrl (#1376)', () => {
  it.each(['/api/groups', '/api/groups/', '/api/access/subjects', '/api/access/review', '/api/access/review/export'])('redacts q of %s', (path) => {
    expect(redactUrl(`${path}?q=luc%C3%ADa&limit=5`)).toBe(`${path}?q=${REDACTED}&limit=5`);
  });

  it('leaves the other group routes unchanged', () => {
    const url = '/api/groups/66666666-6666-4666-8666-666666666666?q=x';
    expect(redactUrl(url)).toBe(url);
  });
});
