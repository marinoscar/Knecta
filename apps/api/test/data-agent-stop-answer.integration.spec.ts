import request from 'supertest';
import { TestContext, createTestApp, closeTestApp } from './helpers/test-app.helper';
import { resetPrismaMock } from './mocks/prisma.mock';
import { setupBaseMocks } from './fixtures/mock-setup.helper';
import { createMockContributorUser, authHeader } from './helpers/auth-mock.helper';

/**
 * #817 over HTTP: POST .../messages/:messageId/stop, and the refusal of a
 * second stream, which is a JSON answer and not a stream.
 */
describe('Stop an answer (Integration)', () => {
  let context: TestContext;
  const chatId = '55555555-5555-4555-8555-555555555555';
  const messageId = '66666666-6666-4666-8666-666666666666';
  const base = `/api/data-agent/chats/${chatId}/messages/${messageId}`;
  let chat: { ownerId: string };
  let message: { status: string; benchmarkId: string | null };

  beforeAll(async () => {
    context = await createTestApp({ useMockDatabase: true });
  });

  afterAll(async () => {
    await closeTestApp(context);
  });

  beforeEach(() => {
    resetPrismaMock();
    setupBaseMocks();
    message = { status: 'generating', benchmarkId: null };
    context.prismaMock.auditEvent.create.mockResolvedValue({});
    context.prismaMock.dataChat.findFirst.mockImplementation(async ({ where }: any) =>
      where.id === chatId && where.ownerId === chat.ownerId ? { id: chatId, ontologyId: 'ont-1', ...chat, messages: [] } : null,
    );
    // The stop request is stored only on a live answer of the chat, never on a benchmark trial
    context.prismaMock.dataChatMessage.updateMany.mockImplementation(async ({ where }: any) => ({
      count:
        where.id === messageId && where.chatId === chatId && message.status === 'generating' &&
        (where.chat === undefined || where.chat.benchmarkId === message.benchmarkId) && !where.OR && !where.metadata
          ? 1
          : 0,
    }));
  });

  const server = () => context.app.getHttpServer();
  const stoppedAudits = () =>
    context.prismaMock.auditEvent.create.mock.calls.map((c: any) => c[0].data).filter((d: any) => d.action === 'data_agent.answer_stopped');
  async function signedInOwner() {
    const user = await createMockContributorUser(context);
    chat = { ownerId: user.id };
    return user;
  }

  it('answers 202 for a running answer and audits ids only', async () => {
    const user = await signedInOwner();

    const res = await request(server()).post(`${base}/stop`).set(authHeader(user.accessToken)).expect(202);

    expect(res.body.data).toEqual({ status: 'stopping' });
    expect(stoppedAudits()).toEqual([
      { actorUserId: user.id, action: 'data_agent.answer_stopped', targetType: 'data_chat_message', targetId: messageId, meta: { chatId, messageId } },
    ]);
  });

  it.each([
    ['an answer that has ended', { status: 'complete', benchmarkId: null }],
    ['a benchmark trial', { status: 'generating', benchmarkId: 'b1' }],
  ])('answers 409 ANSWER_NOT_RUNNING for %s', async (_what, row) => {
    const user = await signedInOwner();
    message = row;

    const res = await request(server()).post(`${base}/stop`).set(authHeader(user.accessToken)).expect(409);

    expect(res.body.code).toBe('ANSWER_NOT_RUNNING');
    expect(stoppedAudits()).toEqual([]);
  });

  it('answers 404 for a chat of another user and writes nothing', async () => {
    await signedInOwner();
    const other = await createMockContributorUser(context, 'other@example.com');

    await request(server()).post(`${base}/stop`).set(authHeader(other.accessToken)).expect(404);

    expect(context.prismaMock.dataChatMessage.updateMany).not.toHaveBeenCalled();
  });

  it('requires authentication', async () => {
    await request(server()).post(`${base}/stop`).expect(401);
  });

  it('refuses a second stream with 409 ANSWER_IN_PROGRESS as JSON', async () => {
    const user = await signedInOwner();
    context.prismaMock.ontology.findUnique.mockResolvedValue({ id: 'ont-1', status: 'ready', dataAgentEnabled: true });

    const res = await request(server()).post(`${base}/stream`).set(authHeader(user.accessToken)).expect(409);

    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body.code).toBe('ANSWER_IN_PROGRESS');
  });
});
