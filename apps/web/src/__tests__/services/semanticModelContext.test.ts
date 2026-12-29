/**
 * The generation context services (#642): parts, measure and the words for a
 * request refused for its size.
 */
import { describe, it, expect } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../mocks/server';
import { ApiError } from '../../services/api';
import {
  contextErrorMessage,
  contextSizeMessage,
  isPlainContext,
  measureContext,
  saveGenerationContext,
  suggestionErrorMessage,
  type ContextPart,
  type ContextPartInput,
} from '../../services/semanticModelSuggestions';
import { draftErrorMessage } from '../../services/semanticModelAuthoring';
import { suggestErrorMessage } from '../../services/semanticModelDomains';
import { regenerationErrorMessage } from '../../services/semanticModelRegeneration';

const TOO_LARGE =
  'The text is too large to send in one request (the limit is 20 MB), so nothing was saved or started. Shorten the context, then try again.';
const NO_FIT =
  'The context does not fit the AI model, so nothing was sent. Shorten the context, or ask an administrator for a model that reads more.';

function capturePut() {
  const puts: { body: unknown; ifMatch: string | null }[] = [];
  server.use(
    http.put('*/api/semantic-models/:id/context', async ({ request }) => {
      puts.push({ body: await request.json(), ifMatch: request.headers.get('if-match') });
      return HttpResponse.json({ data: { modelVersion: 5 } });
    }),
  );
  return puts;
}

describe('saveGenerationContext', () => {
  it('sends a string as { context }, "" included', async () => {
    const puts = capturePut();
    await saveGenerationContext('m-1', 'One text', 4);
    await saveGenerationContext('m-1', '', 4);
    expect(puts).toEqual([
      { body: { context: 'One text' }, ifMatch: '"4"' },
      { body: { context: '' }, ifMatch: '"4"' },
    ]);
  });

  it('sends parts as { parts }, in order, [] included', async () => {
    const puts = capturePut();
    const parts: ContextPartInput[] = [
      { id: 'p-2', kind: 'file', title: 'glossary.md', text: 'B' },
      { kind: 'text', title: '', text: 'A' },
    ];
    await saveGenerationContext('m-1', parts, 4);
    await saveGenerationContext('m-1', [], 4);
    expect(puts.map((p) => p.body)).toEqual([{ parts }, { parts: [] }]);
    expect(puts[0].ifMatch).toBe('"4"');
  });
});

describe('isPlainContext', () => {
  const part = (over: Partial<ContextPart> = {}): ContextPart => ({
    id: 'p',
    kind: 'text',
    title: '',
    text: 't',
    addedBy: null,
    addedAt: '2026-12-18T10:00:00.000Z',
    ...over,
  });

  it('is true for no part, one untitled text part and an answer without parts', () => {
    expect(isPlainContext({ parts: [] })).toBe(true);
    expect(isPlainContext({ parts: [part()] })).toBe(true);
    expect(isPlainContext({} as { parts: ContextPart[] })).toBe(true);
  });

  it('is false for several parts, a file part or a titled part', () => {
    expect(isPlainContext({ parts: [part(), part()] })).toBe(false);
    expect(isPlainContext({ parts: [part({ kind: 'file' })] })).toBe(false);
    expect(isPlainContext({ parts: [part({ title: 'Glossary' })] })).toBe(false);
  });
});

describe('measureContext', () => {
  const measure = {
    characters: 3,
    tokensEstimate: 1,
    estimateMethod: 'characters_per_4',
    modelWindowTokens: null,
    share: null,
    fitsOneCall: null,
    perRunCalls: null,
    perRunTokensEstimate: null,
  };

  it('posts a text or parts with the run figures and returns the measure', async () => {
    const posts: unknown[] = [];
    server.use(
      http.post('*/api/semantic-models/context/measure', async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ data: measure });
      }),
    );
    const parts: ContextPartInput[] = [{ kind: 'text', title: '', text: 'abc' }];
    await expect(measureContext({ text: 'abc' })).resolves.toEqual(measure);
    await measureContext({ parts, provider: 'openai', tables: 3, columns: 40 });
    expect(posts).toEqual([{ text: 'abc' }, { parts, provider: 'openai', tables: 3, columns: 40 }]);
  });

  it('a 413 whose body is HTML, with no code, is worded by contextSizeMessage', async () => {
    server.use(
      http.post('*/api/semantic-models/context/measure', () =>
        new HttpResponse('<html><body>413 Request Entity Too Large</body></html>', { status: 413, headers: { 'Content-Type': 'text/html' } }),
      ),
    );
    const error = await measureContext({ text: 'abc' }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(413);
    expect((error as ApiError).code).toBeUndefined();
    expect(contextSizeMessage(error)).toBe(TOO_LARGE);
  });
});

describe('words for a request refused for its size', () => {
  const tooLarge = new ApiError('Request failed', 413);
  const noFit = new ApiError('too big', 422, 'CONTEXT_EXCEEDS_MODEL_WINDOW');
  const noFitWithWindow = new ApiError('too big', 422, 'CONTEXT_EXCEEDS_MODEL_WINDOW', { modelWindowTokens: 1000000 });
  const withWindow =
    'The context does not fit the AI model, which reads at most 1,000,000 tokens in one call, so nothing was sent. Shorten the context, or ask an administrator for a model that reads more.';
  // #1339: what every call reads is over the part of the window a context may take
  const generalOver = new ApiError('too big', 422, 'CONTEXT_EXCEEDS_MODEL_WINDOW', { generalTokens: 60000, budgetTokens: 51200, window: 128000 });
  const generalOverNoWindow = new ApiError('too big', 422, 'CONTEXT_EXCEEDS_MODEL_WINDOW', { generalTokens: 60000, budgetTokens: 48000, window: null });
  const general = (tokens: string) =>
    `Your notes and the general parts of your files are too large: about 60,000 tokens, and they may take ${tokens}. Every step needs them, so nothing was sent. Shorten the notes or remove a file, or ask an administrator for a model that reads more.`;

  it.each([
    ['contextSizeMessage', contextSizeMessage],
    ['context save', contextErrorMessage],
    ['suggestions', suggestionErrorMessage],
    ['drafts', draftErrorMessage],
    ['domain suggestions', suggestErrorMessage],
    ['regeneration', regenerationErrorMessage],
  ])('%s: 413 and 422 with and without the window', (_name, message) => {
    expect(message(tooLarge)).toBe(TOO_LARGE);
    expect(message(noFit)).toBe(NO_FIT);
    expect(message(noFitWithWindow)).toBe(withWindow);
    expect(message(generalOver)).toBe(general('51,200 of the 128,000 the AI model reads in one call'));
    expect(message(generalOverNoWindow)).toBe(general('48,000 in one call to the AI model'));
  });

  it('leaves every other error alone', () => {
    expect(contextSizeMessage(new ApiError('no', 422, 'OTHER'))).toBeNull();
    expect(contextSizeMessage(new Error('offline'))).toBeNull();
  });
});
