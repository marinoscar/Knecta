/** The refusals about access (#1385), as every request of the CLI meets them. */

import { afterEach, describe, expect, it, jest } from '@jest/globals';

jest.unstable_mockModule('../../src/utils/config.js', () => ({ config: { apiUrl: 'http://api.test/api' } }));
jest.unstable_mockModule('../../src/lib/auth-store.js', () => ({
  loadTokens: () => ({ accessToken: 'access', refreshToken: 'refresh' }),
  saveTokens: () => undefined,
  isTokenExpired: () => false,
}));
jest.unstable_mockModule('../../src/lib/device-flow.js', () => ({ refreshAccessToken: () => undefined }));

const { apiRequest } = await import('../../src/lib/api-client.js');

const realFetch = globalThis.fetch;
const answer = (status: number, body: unknown): void => {
  globalThis.fetch = (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as typeof fetch;
};
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('no access', () => {
  it.each([
    ['ACCESS_LEVEL_REQUIRED', 'You can use this item, but not change it.'],
    ['ONTOLOGY_ACCESS_REMOVED', 'You no longer have access to the ontology of this chat.'],
    ['CONNECTION_ACCESS_REQUIRED', 'This needs access to a connection of the semantic model.'],
    ['CONNECTION_CREATION_RESTRICTED', 'Only administrators can create connections'],
  ])('403 %s is a sentence', async (code, text) => {
    answer(403, { code, message: 'raw' });
    await expect(apiRequest('/x')).rejects.toThrow(text);
  });

  it.each([
    ['Connection', 'connection'],
    ['Semantic model', 'semantic model'],
    ['Ontology', 'ontology'],
  ])('404 of a %s does not tell an unknown id from an item of others', async (label, item) => {
    answer(404, { code: 'NOT_FOUND', message: `${label} with ID 7 not found` });
    await expect(apiRequest('/x')).rejects.toThrow(`This ${item} doesn't exist, or you don't have access to it.`);
  });

  it.each([
    [403, { code: 'FORBIDDEN', message: 'Insufficient permissions' }],
    [403, { code: 'constructor', message: 'x' }],
    [404, { code: 'HISTORY_VERSION_NOT_FOUND', message: 'No such version' }],
    [404, 'not JSON'],
    [200, { data: 1 }],
  ])('any other answer (%i) is left to the command, unread', async (status, body) => {
    answer(status, body);
    const response = await apiRequest('/x');
    expect(response.status).toBe(status);
    expect(await response.text()).toBe(typeof body === 'string' ? body : JSON.stringify(body));
  });
});
