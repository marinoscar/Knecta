/** #1370: the error text of a provider is kept without anything that is or may be a credential. */
import { randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { credentialsOf, hideSecrets, rememberCredentials, traceErrorText } from './credential-redaction';
import { LlmService } from './llm.service';
import { LlmProviderService } from './llm-provider.service';
import { credentialRedactor } from './provider-test';

const hex = (bytes: number) => randomBytes(bytes).toString('hex');
/** Lower-case letters only: no shape tells it is a key. */
const wordLike = () => Array.from(randomBytes(20), (b) => String.fromCharCode(97 + (b % 26))).join('');

describe('hideSecrets', () => {
  it('hides a secret as stored, trimmed and URL-encoded', () => {
    const secret = ` ${hex(6)}+/= `;
    const text = `a[${secret}] b[${secret.trim()}] c[${encodeURIComponent(secret.trim())}]`;
    expect(hideSecrets(text, [secret])).toBe('a[[hidden]] b[[hidden]] c[[hidden]]');
  });

  it('hides the shortened key some providers quote back', () => {
    expect(hideSecrets('Incorrect key: sk-ab***wxyz.', [])).toBe('Incorrect key: [hidden].');
  });
});

describe('credentialsOf', () => {
  it('takes the secret fields of the provider only, and none of a missing config', () => {
    const apiKey = hex(16);
    expect(credentialsOf('openai', { apiKey, model: 'gpt-5.2' })).toEqual([apiKey]);
    expect(credentialsOf('openai', { apiKey: '  ' })).toEqual([]);
    expect(credentialsOf('openai', undefined as never)).toEqual([]);
  });

  it('takes the key and every header value of a model server of its own, and not its address', () => {
    const config = { baseUrl: 'https://llm.example.com', apiKey: 'own-key', headers: { 'X-Team': 'team-value', 'X-Zone': ' zone/value ', 'X-None': '' } };
    expect(credentialsOf('openai_compatible', config)).toEqual(['own-key', 'team-value', ' zone/value ']);
    expect(credentialRedactor('openai_compatible', config)('own-key team-value (zone/value) zone%2Fvalue sk-ab***wxyz at https://llm.example.com')).toBe(
      '[hidden] [hidden] ([hidden]) [hidden] [hidden] at https://llm.example.com',
    );
    expect(credentialsOf('openai_compatible', { baseUrl: 'https://llm.example.com' })).toEqual([]);
  });
});

describe('traceErrorText', () => {
  const key = hex(24);

  it.each([
    ['a named key', `401 Incorrect API key provided: ${key}. Try again.`],
    ['an authorization header', `request failed: Authorization: Bearer ${key}`],
    ['a header of a JSON body', `{"x-api-key":"${key}"}`],
    ['a query string', `GET https://llm.example.com/v1?key=${key}&x=1 failed`],
    ['a scheme without a name', `sent Bearer ${key} and got 403`],
    ['a password in an address', `connect to https://usuario:${key}@llm.example.com failed`],
    ['a key known by its start', `rejected sk-proj-${key}`],
    ['a long random token', `the value ${key} is unknown`],
  ])('hides %s', (_name, text) => {
    const hidden = traceErrorText(new Error(text));
    expect(hidden).not.toContain(key);
    expect(hidden).toContain('[hidden]');
  });

  it.each([
    '401 Unauthorized',
    'The model `claude-sonnet-4-5-20250929` does not exist or you do not have access to it.',
    '404 DeploymentNotFound: the API deployment gpt-4o-2024-08-06 was not found',
    "400 This model's maximum context length is 128000 tokens (context_length_exceeded)",
    'connect ECONNREFUSED 127.0.0.1:443',
  ])('keeps what people need: %s', (text) => {
    expect(traceErrorText(new Error(text))).toBe(text);
  });

  it('takes a thrown value that is no error', () => {
    expect(traceErrorText('plain text')).toBe('plain text');
  });

  it('hides a credential a model was built with, whatever it looks like', async () => {
    const secret = wordLike();
    const text = `The provider did not like ${secret} at all`;
    expect(traceErrorText(text)).toBe(text);

    const service = new LlmService(
      { get: () => undefined } as unknown as ConfigService,
      { getDecryptedConfig: async () => ({ apiKey: secret, model: 'gpt-5.2' }) } as unknown as LlmProviderService,
    );
    await service.getChatModel('openai');

    expect(traceErrorText(text)).toBe('The provider did not like [hidden] at all');
  });

  it('hides the key and the headers of a model server of its own, as stored, trimmed and URL-encoded', async () => {
    const [apiKey, team] = [wordLike(), wordLike()];
    const zone = ` ${wordLike()}/x `;
    const config = { baseUrl: 'https://llm.example.com/v1', model: 'local-model', apiKey, headers: { 'X-Team': team, 'X-Zone': zone } };
    const provider = { id: 'p1', type: 'openai_compatible', config };
    const service = new LlmService(
      { get: () => undefined } as unknown as ConfigService,
      { resolveProvider: async () => provider, getDecryptedConfig: async () => config } as unknown as LlmProviderService,
    );
    await service.getChatModel('openai_compatible');

    expect(traceErrorText(new Error(`refused ${apiKey}, ${team}, (${zone.trim()}) and ${encodeURIComponent(zone.trim())} by local-model`))).toBe(
      'refused [hidden], [hidden], ([hidden]) and [hidden] by local-model',
    );
  });

  it('ignores a value too short to be a credential', () => {
    rememberCredentials('the', '', undefined);
    expect(traceErrorText('the model')).toBe('the model');
  });
});
