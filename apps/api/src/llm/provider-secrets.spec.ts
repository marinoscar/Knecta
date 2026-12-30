import { credentialsOf } from './credential-redaction';
import { maskSecrets, SECRET_MASK, withStoredSecrets } from './provider-secrets';
import type { ProviderType } from './types/provider-config.types';

const own = { baseUrl: 'https://models.example.internal/v1', apiKey: 'stored-key', headers: { 'X-Team': 'stored-team', 'X-Zone': 'stored-zone' } };

describe('secrets of a provider in a request (#1389)', () => {
  it('masks the key and each header value, and keeps the names', () => {
    expect(maskSecrets('openai_compatible', own)).toEqual({ baseUrl: own.baseUrl, apiKey: SECRET_MASK, headers: { 'X-Team': SECRET_MASK, 'X-Zone': SECRET_MASK } });
    expect(credentialsOf('openai_compatible', own)).toEqual(['stored-key', 'stored-team', 'stored-zone']);
  });

  it.each([
    ['openai', { apiKey: 'stored', model: 'm' }, 'apiKey', null],
    ['anthropic', { apiKey: 'stored', model: 'm' }, 'apiKey', null],
    ['azure_openai', { apiKey: 'stored', endpoint: 'https://a.example.com', deployment: 'd' }, 'apiKey', { endpoint: 'https://b.example.com' }],
    ['snowflake_cortex', { pat: 'stored', account: 'acme' }, 'pat', { account: 'other' }],
    ['databricks', { token: 'stored', host: 'https://a.example.com', endpoint: 'e' }, 'token', { host: 'https://b.example.com' }],
    ['openai_compatible', { apiKey: 'stored', baseUrl: 'https://a.example.com/v1' }, 'apiKey', { baseUrl: 'https://b.example.com/v1' }],
  ] as Array<[ProviderType, Record<string, unknown>, string, Record<string, unknown> | null]>)(
    '%s: a masked or absent secret keeps the stored one, at its address only',
    (type, stored, field, moved) => {
      const { [field]: _secret, ...absent } = stored;
      const masked = { ...stored, [field]: SECRET_MASK };
      expect(withStoredSecrets(type, masked, stored)).toEqual(stored);
      expect(withStoredSecrets(type, absent, stored)).toEqual(stored);
      expect(withStoredSecrets(type, { ...stored, [field]: 'new' }, stored)).toEqual({ ...stored, [field]: 'new' });
      expect(() => withStoredSecrets(type, masked, null)).toThrow(`config.${field}: enter the value. No value is stored`);
      if (!moved) return;
      expect(() => withStoredSecrets(type, { ...masked, ...moved }, stored)).toThrow('The address changed');
      expect(() => withStoredSecrets(type, { ...absent, ...moved }, stored)).toThrow('The address changed');
      expect(withStoredSecrets(type, { ...stored, ...moved, [field]: 'new' }, stored)).toEqual({ ...stored, ...moved, [field]: 'new' });
    },
  );

  it('a slash at the end is the same address, another path is not', () => {
    expect(withStoredSecrets('openai_compatible', { baseUrl: `${own.baseUrl}/` }, own)).toMatchObject({ apiKey: 'stored-key' });
    expect(() => withStoredSecrets('openai_compatible', { baseUrl: 'https://models.example.internal/other' }, own)).toThrow('config.apiKey: enter the value again');
  });

  it('headers: masked ones are stored ones by name without case, missing ones are gone', () => {
    const sent = { ...own, headers: { 'x-team': SECRET_MASK, 'X-New': 'new' } };
    expect(withStoredSecrets('openai_compatible', sent, own).headers).toEqual({ 'x-team': 'stored-team', 'X-New': 'new' });
    expect(() => withStoredSecrets('openai_compatible', { ...own, headers: { 'X-Other': SECRET_MASK } }, own)).toThrow('config.headers.X-Other: enter the value. No value is stored');
    const moved = { baseUrl: 'https://b.example.com', apiKey: 'new', headers: { 'X-Team': SECRET_MASK } };
    expect(() => withStoredSecrets('openai_compatible', moved, own)).toThrow('config.headers.X-Team: enter the value again');
  });

  it.each([null, ''])('an optional secret is removed with %j', (nothing) => {
    const sent = { baseUrl: 'https://b.example.com/v1', apiKey: nothing, headers: nothing };
    expect(withStoredSecrets('openai_compatible', sent, own)).toEqual({ baseUrl: 'https://b.example.com/v1' });
  });

  it('no message holds a value', () => {
    const calls = [
      () => withStoredSecrets('openai_compatible', { ...own, baseUrl: 'https://b.example.com', apiKey: SECRET_MASK }, own),
      () => withStoredSecrets('openai_compatible', { baseUrl: 'https://b.example.com', apiKey: 'typed-key', headers: { 'X-Team': SECRET_MASK } }, own),
    ];
    for (const call of calls) {
      let message = '';
      try {
        call();
      } catch (error) {
        message = JSON.stringify((error as any).getResponse());
      }
      expect(message).toContain('enter the value again');
      expect(message).not.toMatch(/stored-|typed-key/);
    }
  });
});
