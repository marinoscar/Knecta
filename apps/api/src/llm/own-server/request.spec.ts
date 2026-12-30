import * as dns from 'node:dns';
import * as http from 'node:http';
import * as https from 'node:https';
import type { AddressInfo } from 'node:net';
import { recordConnections, startModelServer, type ModelServerStub, type StubReply } from '../../../test/helpers/model-server.stub';
import { listServerModels, modelServerFetch } from './request';

jest.mock('node:dns', () => ({ ...jest.requireActual('node:dns'), lookup: jest.fn() }));

/** What each lookup of a name answers, one list per lookup; the last one stays. */
function resolvesTo(...answers: string[][]): jest.Mock {
  const lookup = dns.lookup as unknown as jest.Mock;
  lookup.mockReset();
  let asked = 0;
  lookup.mockImplementation((_name: string, _options: unknown, callback: any) => {
    const addresses = answers[Math.min(asked++, answers.length - 1)];
    process.nextTick(() => callback(null, addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))));
  });
  return lookup;
}

describe('requests to a model server of one\'s own (#1389)', () => {
  let stub: ModelServerStub;
  let reply: StubReply = { text: 'hello' };
  let connections: ReturnType<typeof recordConnections>;

  beforeEach(async () => {
    reply = { text: 'hello' };
    stub = await startModelServer(() => reply, []);
    connections = recordConnections();
  });
  afterEach(async () => {
    connections.stop();
    await stub.close();
  });

  const named = () => `http://models.example.internal:${stub.port}/v1`;

  it('reaches a name that resolves to a private address, and looks it up itself', async () => {
    const lookup = resolvesTo(['127.0.0.1']);
    reply = { status: 200, body: { data: [{ id: 'a' }, { id: 'b' }, { id: 'a' }, {}, null] } };
    await expect(listServerModels({ baseUrl: named() })).resolves.toEqual(['a', 'b']);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(stub.requests).toHaveLength(1);
  });

  it.each([
    [['169.254.169.254']],
    [['fe80::1']],
    [['::ffff:169.254.169.254']],
    [['fd00:ec2::254']],
    [['127.0.0.1', '169.254.169.254']],
  ])('refuses a name that resolves to %j', async (addresses) => {
    resolvesTo(addresses);
    await expect(listServerModels({ baseUrl: named() })).rejects.toMatchObject({ kind: 'address_refused' });
    expect(stub.requests).toEqual([]);
  });

  it('refuses a name that resolves to another address the second time', async () => {
    const lookup = resolvesTo(['127.0.0.1'], ['169.254.169.254']);
    reply = { status: 200, body: { data: [] } };
    const server = { baseUrl: named() };
    await expect(listServerModels(server)).resolves.toEqual([]);
    await expect(listServerModels(server)).rejects.toMatchObject({ kind: 'address_refused' });
    // One lookup a request: there is no earlier one that the connection could differ from
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(stub.requests).toHaveLength(1);
  });

  it.each(['169.254.169.254', '2852039166', '0xa9fea9fe', '[fe80::1]', '[::ffff:a9fe:a9fe]'])(
    'refuses %s by number, whatever checked it before',
    async (host) => {
      await expect(listServerModels({ baseUrl: `http://${host}/v1` })).rejects.toMatchObject({ kind: 'address_refused' });
      expect([...connections.hosts]).toEqual([]);
    },
  );

  it.each([301, 302, 303, 307, 308])('does not follow a redirect (%d)', async (status) => {
    const other = await startModelServer(() => ({ text: 'reached' }));
    reply = { status, headers: { location: `${other.baseUrl}/models` } };
    await expect(listServerModels({ baseUrl: stub.baseUrl, apiKey: 'the-key' })).rejects.toMatchObject({ kind: 'redirect', status });
    expect(other.requests).toEqual([]);
    expect([...connections.hosts]).toEqual([`127.0.0.1:${stub.port}`]);
    await other.close();
  });

  it('asks no other server than the configured one', async () => {
    const send = modelServerFetch({ baseUrl: stub.baseUrl, apiKey: 'the-key' });
    await expect(send('https://public.example.com/v1/chat/completions')).rejects.toThrow('The request to the server failed.');
    await expect(send(`http://127.0.0.1:${stub.port + 1}/v1/models`)).rejects.toThrow();
    expect([...connections.hosts]).toEqual([]);
  });

  it('sends the key and the headers, and none that a client library adds', async () => {
    reply = { status: 200, body: {} };
    await modelServerFetch({ baseUrl: stub.baseUrl, apiKey: 'the-key', headers: { 'X-Team': 'data' } })(`${stub.baseUrl}/chat/completions`, {
      method: 'POST',
      body: '{"a":"é"}',
      headers: { authorization: 'Bearer from-a-library', 'openai-organization': 'org', 'x-stainless-os': 'Linux', 'content-type': 'application/json' },
    });
    const { headers, body } = stub.requests[0];
    expect(headers).toMatchObject({ authorization: 'Bearer the-key', 'x-team': 'data', 'content-type': 'application/json', 'user-agent': 'Knecta' });
    expect(Object.keys(headers).filter((name) => /openai|stainless/.test(name))).toEqual([]);
    expect(body).toEqual({ a: 'é' });
  });

  it('a header can take the place of the key', async () => {
    reply = { status: 200, body: { data: [] } };
    await listServerModels({ baseUrl: stub.baseUrl, headers: { Authorization: 'Basic abc' } });
    expect(stub.requests[0].headers.authorization).toBe('Basic abc');
  });

  it.each([
    [401, 'key_refused'],
    [403, 'key_refused'],
    [404, 'not_found'],
    [429, 'too_many_requests'],
    [400, 'request_refused'],
    [500, 'server_error'],
    [503, 'server_error'],
  ])('says what HTTP %d means, without the body', async (status, kind) => {
    reply = { status, body: { error: { message: 'Wrong key the-secret-key for prompt SECRET' } } };
    const error: any = await listServerModels({ baseUrl: stub.baseUrl, apiKey: 'the-secret-key' }).catch((e) => e);
    expect(error).toMatchObject({ kind, status });
    expect(error.message).toContain(`HTTP ${status}.`);
    expect(`${error.stack}${JSON.stringify(error)}`).not.toMatch(/SECRET|the-secret-key/);
  });

  it.each([
    ['a web page', { raw: '<html>Sign in</html>', contentType: 'text/html; charset=utf-8' }],
    ['text', { raw: 'Ollama is running', contentType: 'text/plain' }],
    ['another JSON', { raw: '{"models":[]}', contentType: 'application/json' }],
  ] as Array<[string, StubReply]>)('says that %s is not the API', async (_name, answer) => {
    reply = answer;
    await expect(listServerModels({ baseUrl: stub.baseUrl })).rejects.toMatchObject({ kind: 'not_openai' });
  });

  it('says that nothing answers at the port', async () => {
    const { baseUrl, close } = await startModelServer(() => reply);
    await close();
    await expect(listServerModels({ baseUrl })).rejects.toMatchObject({ kind: 'connection_refused' });
  });

  it('says that a name does not exist', async () => {
    (dns.lookup as unknown as jest.Mock).mockReset().mockImplementation((_n: string, _o: unknown, callback: any) => callback(Object.assign(new Error('x'), { code: 'ENOTFOUND' })));
    await expect(listServerModels({ baseUrl: named() })).rejects.toMatchObject({ kind: 'host_not_found' });
  });

  it('refuses a certificate that nobody vouches for, also with checks turned off by the environment', async () => {
    const before = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    const { cert, key } = selfSigned();
    const server = https.createServer({ cert, key }, (_req, res) => void res.end('{"data":[]}'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const baseUrl = `https://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
      await expect(listServerModels({ baseUrl })).rejects.toMatchObject({ kind: 'certificate' });
    } finally {
      server.close();
      if (before === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = before;
    }
  });

  it('says that http and https were mixed up', async () => {
    await expect(listServerModels({ baseUrl: `https://127.0.0.1:${stub.port}/v1` })).rejects.toMatchObject({ kind: 'protocol' });
  });

  it('ends with the signal', async () => {
    const silent = http.createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const controller = new AbortController();
    const listed = listServerModels({ baseUrl: `http://127.0.0.1:${(silent.address() as AddressInfo).port}/v1` }, controller.signal);
    setTimeout(() => controller.abort(), 20);
    await expect(listed).rejects.toMatchObject({ name: 'AbortError' });
    silent.closeAllConnections();
    silent.close();
  });
});

/** Made with openssl for each run: no key in the repository. */
function selfSigned(): { cert: string; key: string } {
  const { execFileSync } = jest.requireActual('node:child_process');
  const { mkdtempSync, readFileSync, rmSync } = jest.requireActual('node:fs');
  const dir = mkdtempSync(`${jest.requireActual('node:os').tmpdir()}/model-server-`);
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', `${dir}/k`, '-out', `${dir}/c`], { stdio: 'ignore' });
    return { cert: readFileSync(`${dir}/c`, 'utf8'), key: readFileSync(`${dir}/k`, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
