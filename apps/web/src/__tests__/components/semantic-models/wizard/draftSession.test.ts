/** A draft while it is open in the browser (#1340): what is saved, in which order, and what is forgotten. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { delay, http } from 'msw';
import { forgetDrafts, openDraft, openedDraft, startDraft, type DraftFields } from '../../../../components/semantic-models/wizard/draftSession';
import { server } from '../../../mocks/server';
import { DRAFT_ID, draftStub, fail, ok, ref, serveCatalog, type SeededDraft } from './fixtures';

afterEach(() => forgetDrafts());

/** A draft on the fake server, open in this tab and shown by a screen. */
async function open(seeded: SeededDraft = {}) {
  const log = serveCatalog();
  const { parts = [], ...draft } = seeded;
  log.drafts.set(DRAFT_ID, { draft: draftStub(draft), parts });
  const session = await openDraft(DRAFT_ID);
  const release = session.hold();
  return { log, session, release };
}
const change = (session: Awaited<ReturnType<typeof open>>['session'], fields: Partial<DraftFields>) => session.update({ ...session.fields(), ...fields });
const patch = (handler: Parameters<typeof http.patch>[1]) => server.use(http.patch('*/api/semantic-models/drafts/:id', handler));
const idle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('draftSession', () => {
  it('saves only what changed, once, after typing rests', async () => {
    const { log, session } = await open({ name: 'Ventas' });
    change(session, { name: 'Ventas 2' });
    change(session, { name: 'Ventas 26' });
    change(session, { description: ' Pedidos ' });
    expect(session.saveState().status).toBe('saving');
    expect(log.saved).toEqual([]);
    await vi.waitFor(() => expect(session.saveState().status).toBe('saved'), { timeout: 4000 });
    expect(log.saved).toStrictEqual([{ name: 'Ventas 26', description: 'Pedidos' }]);
  });

  it('keeps an emptied name out, and sends connections with their tables', async () => {
    const { log, session } = await open({ name: 'Ventas' });
    change(session, { name: '   ' });
    expect(await session.flush()).toBe(true);
    expect(log.saved).toEqual([]);
    change(session, { selection: [{ ...ref('orders'), columnCount: 60 }], connectionIds: ['wh'] });
    await session.flush();
    expect(log.saved).toStrictEqual([{ connectionIds: ['wh'], selection: [ref('orders')] }]);
    // A column count learned since is no change
    change(session, { selection: [{ ...ref('orders'), columnCount: 61 }] });
    expect(session.saveState().status).toBe('saved');
  });

  it('keeps the last edit when saves overlap, and never sends an older one after a newer one', async () => {
    const { session } = await open();
    const sent: string[] = [];
    patch(async ({ request }) => {
      const body = (await request.json()) as { name: string };
      // The first one is slow: a second request beside it would overtake it
      await delay(sent.length === 0 ? 150 : 0);
      sent.push(body.name);
      return ok(draftStub(body));
    });
    change(session, { name: 'first' });
    const first = session.flush();
    change(session, { name: 'second' });
    const second = session.flush();
    change(session, { name: 'third' });
    expect(await session.flush()).toBe(true);
    await Promise.all([first, second]);
    expect(sent.at(-1)).toBe('third');
    expect(sent.indexOf('first')).toBe(0);
    expect(session.saveState().status).toBe('saved');
  });

  it('keeps what a failed save did not send, and sends it with the next', async () => {
    const { log, session } = await open();
    patch(() => fail(500, undefined, undefined, 'The server is busy'));
    change(session, { name: 'Kept' });
    expect(await session.flush()).toBe(false);
    expect(session.saveState()).toEqual({ status: 'failed', message: 'The server is busy' });
    server.resetHandlers();
    const after = serveCatalog();
    after.drafts.set(DRAFT_ID, log.drafts.get(DRAFT_ID)!);
    expect(await session.flush()).toBe(true);
    expect(after.saved).toEqual([{ name: 'Kept' }]);
  });

  it('knows a draft that is gone, and saves no more', async () => {
    const { log, session } = await open();
    log.drafts.clear();
    change(session, { name: 'Late' });
    expect(await session.flush()).toBe(false);
    expect(session.saveState().status).toBe('gone');
    expect(openedDraft(DRAFT_ID)).toBeUndefined();
    change(session, { name: 'Later' });
    await idle();
    expect(log.saved).toEqual([{ name: 'Late' }]);
  });

  it('sends the typed context, leaves a stored file by its id, and saves a change the last one missed', async () => {
    const { log, session } = await open({ parts: [{ id: 'f-1', kind: 'file', title: 'a.md', text: '', fileName: 'a.md', readStatus: 'read' }] });
    session.context.setText('One.');
    session.context.setText('Two.');
    expect(await session.flush()).toBe(true);
    expect(log.contexts.at(-1)).toStrictEqual([{ kind: 'text', title: '', text: 'Two.' }, { id: 'f-1' }]);
  });

  it('waits while a file is read elsewhere, then saves', async () => {
    const { log, session } = await open();
    server.use(http.put('*/api/semantic-models/drafts/:id/context', () => fail(409, 'CONTEXT_FILE_READING'), { once: true }));
    session.context.setText('Notes.');
    expect(await session.flush()).toBe(false);
    expect(session.saveState().status).toBe('saving');
    await vi.waitFor(() => expect(log.contexts).toHaveLength(1), { timeout: 6000 });
    await vi.waitFor(() => expect(session.saveState().status).toBe('saved'));
  }, 10_000);

  it('marks a file another tab removed, and saves the rest', async () => {
    const { log, session } = await open({ parts: [{ id: 'f-1', kind: 'file', title: 'a.md', text: '', fileName: 'a.md', readStatus: 'read' }] });
    log.drafts.get(DRAFT_ID)!.parts = [];
    server.use(http.put('*/api/semantic-models/drafts/:id/context', () => fail(404, 'CONTEXT_FILE_NOT_FOUND'), { once: true }));
    session.context.setText('Notes.');
    expect(await session.flush()).toBe(true);
    expect(session.context.added()[0].upload).toMatchObject({ phase: 'failed', error: 'Knecta no longer has the file.' });
    expect(log.contexts.at(-1)).toStrictEqual([{ kind: 'text', title: '', text: 'Notes.' }]);
  });

  it('removes a file at once, and leaves it out of the next save when that failed', async () => {
    const { log, session } = await open({ parts: [{ id: 'f-1', kind: 'file', title: 'a.md', text: '', fileName: 'a.md', readStatus: 'read' }] });
    server.use(http.delete('*/api/semantic-models/drafts/:id/context/files/:fileId', () => fail(500), { once: true }));
    session.context.remove(session.context.added()[0].key);
    await session.files.remove('f-1');
    expect(await session.flush()).toBe(true);
    expect(log.contexts.at(-1)).toStrictEqual([]);
  });

  it('is kept while a file was not uploaded, and forgotten once nothing is left to send', async () => {
    const { session, release } = await open();
    const key = session.context.addUpload(new File(['x'], 'a.md'));
    session.context.updateUpload(key, { upload: { phase: 'failed', source: null, error: 'no', canRetry: false } });
    await session.flush();
    release();
    await idle();
    expect(openedDraft(DRAFT_ID)).toBe(session);
    session.context.remove(key);
    await idle();
    expect(openedDraft(DRAFT_ID)).toBeUndefined();
  });

  it('saves what is unsaved when the screen goes, then forgets the draft', async () => {
    const { log, session, release } = await open();
    change(session, { name: 'Unsaved' });
    release();
    await vi.waitFor(() => expect(openedDraft(DRAFT_ID)).toBeUndefined());
    expect(log.saved).toEqual([{ name: 'Unsaved' }]);
  });

  it('gives the same session to a second screen', async () => {
    const { session } = await open();
    expect(await openDraft(DRAFT_ID)).toBe(session);
  });

  it('is forgotten at sign-out, with nothing sent, also one still on its way', async () => {
    const { log, session } = await open();
    change(session, { name: 'Unsaved' });
    server.use(http.get('*/api/semantic-models/drafts/:id', async () => (await delay(50), ok(draftStub({ id: 'd-2' })))), http.get('*/api/semantic-models/drafts/:id/context', () => ok({ parts: [] })));
    const late = openDraft('d-2');
    forgetDrafts();
    await late;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(openedDraft(DRAFT_ID)).toBeUndefined();
    expect(openedDraft('d-2')).toBeUndefined();
    expect(log.saved).toEqual([]);
  });

  it('writes nothing to the storage of the browser', async () => {
    const writes = [localStorage, sessionStorage].map((storage) => vi.spyOn(storage, 'setItem').mockClear());
    serveCatalog();
    const session = await startDraft({ name: 'Ventas', step: 'context' });
    session.context.setText('Notes.');
    change(session, { name: 'Ventas 2' });
    await session.flush();
    forgetDrafts();
    writes.forEach((write) => expect(write).not.toHaveBeenCalled());
  });
});

describe('draftSession: connections that are not available (#1383)', () => {
  it('keeps them and their tables on the server until the person goes on without them', async () => {
    const { log, session } = await open({ name: 'Ventas', connectionIds: ['wh'], selection: [ref('orders')], queryHistory: { wh: true }, unavailableConnections: 1 });
    expect(session.unavailable()).toBe(1);
    change(session, { name: 'Ventas 2', connectionIds: ['wh', 'lake'], selection: [], queryHistory: { wh: false } });
    expect(await session.flush()).toBe(true);
    expect(log.saved).toStrictEqual([{ name: 'Ventas 2' }]);

    change(session, { connectionIds: ['wh'], selection: [ref('orders')] });
    session.leaveOutUnavailable();
    expect(session.unavailable()).toBe(0);
    expect(await session.flush()).toBe(true);
    expect(log.saved[1]).toStrictEqual({ connectionIds: ['wh'], selection: [ref('orders')], queryHistory: { wh: false } });
  });
});
