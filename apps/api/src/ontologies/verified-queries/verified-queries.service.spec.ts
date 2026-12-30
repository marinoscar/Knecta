import { BadGatewayException, BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { VerifiedQueriesService } from './verified-queries.service';
import { OntologiesService } from '../ontologies.service';
import { TokenBudgetExceededException } from '../../ai-usage/token-budget.exception';
import { recordingEmbeddings } from '../../../test/helpers/recording-embeddings';
import { fakeGraphFence } from '../../../test/helpers/graph-fence';

const ONTOLOGY = '11111111-1111-4111-8111-111111111111';
const USER = 'user-1';

function makePrisma() {
  const rows = new Map<string, any>();
  let seq = 0;
  const prisma: any = {
    $transaction: jest.fn(async (work: any) =>
      // The row lock of a write reads the status of the ontology
      typeof work === 'function' ? work({ ...prisma, $queryRaw: jest.fn(async () => [{ status: 'ready' }]) }) : [],
    ),
    // The lock on the answer a verified query is saved from (#1062)
    $executeRaw: jest.fn().mockResolvedValue(1),
    _rows: rows,
    ontology: {
      findUnique: jest.fn().mockResolvedValue({
        id: ONTOLOGY,
        name: 'O',
        semanticModelId: 'sm-1',
        status: 'ready',
        semanticModel: {
          model: { semantic_model: [{ datasets: [{ name: 'sales', source: 'shop.public.sales', fields: [] }] }] },
          sources: [{ key: 'shop', connectionId: 'conn-1', databaseName: 'shop', connection: { name: 'Shop', dbType: 'postgresql' } }],
        },
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockImplementation(async ({ data }: any) => ({ id: ONTOLOGY, name: 'O', ...data })),
    },
    semanticModel: { findUnique: jest.fn().mockResolvedValue({ id: 'sm-1', status: 'ready', model: { semantic_model: [] } }) },
    dataChatMessage: { findFirst: jest.fn().mockResolvedValue({ id: 'msg-1' }) },
    auditEvent: { create: jest.fn().mockResolvedValue({}) },
    dataAgentVerifiedQuery: {
      create: jest.fn().mockImplementation(async ({ data }: any) => {
        const row = { id: `vq-${++seq}`, ...data };
        rows.set(row.id, row);
        return row;
      }),
      findFirst: jest.fn().mockImplementation(async ({ where }: any) => {
        // The active verified query saved from an answer, but for one id (#1062)
        if (where.sourceMessageId) {
          return (
            [...rows.values()].find(
              (r) => r.ontologyId === where.ontologyId && r.sourceMessageId === where.sourceMessageId && r.status === where.status && r.id !== where.id?.not,
            ) ?? null
          );
        }
        const row = rows.get(where.id);
        return row && row.ontologyId === where.ontologyId ? row : null;
      }),
      findMany: jest.fn().mockImplementation(async ({ where }: any) =>
        [...rows.values()].filter((r) => r.ontologyId === where.ontologyId && (!where.status || r.status === where.status)),
      ),
      update: jest.fn().mockImplementation(async ({ where, data }: any) => {
        const row = { ...rows.get(where.id), ...data };
        rows.set(where.id, row);
        return row;
      }),
      delete: jest.fn().mockImplementation(async ({ where }: any) => rows.delete(where.id)),
    },
  };
  return prisma;
}

describe('VerifiedQueriesService (DA2.15)', () => {
  let prisma: any;
  let embedding: any;
  let discovery: any;
  let service: VerifiedQueriesService;

  beforeEach(() => {
    prisma = makePrisma();
    embedding = { getProvider: jest.fn().mockReturnValue({ generateEmbedding: jest.fn().mockResolvedValue([0.1, 0.2, 0.3]) }) };
    discovery = { validateQuery: jest.fn().mockResolvedValue({ data: { ok: true }, timings: { elapsedMs: 1 } }) };
    service = new VerifiedQueriesService(prisma, embedding, discovery);
  });

  describe('SQL over a query dataset (#674)', () => {
    const QUERY = 'SELECT c.id, c.region FROM sales.customers_raw c WHERE c.active';
    const SQL = 'SELECT region, COUNT(*) FROM active_customers GROUP BY region';
    const withDataset = (source: string) => {
      const ontology = { id: ONTOLOGY, name: 'O', semanticModelId: 'sm-1', status: 'ready' };
      prisma.ontology.findUnique.mockResolvedValue({
        ...ontology,
        semanticModel: {
          model: { semantic_model: [{ datasets: [{ name: 'active_customers', source, primary_key: ['id'], fields: [] }] }] },
          sources: [{ key: 'shop', connectionId: 'conn-1', databaseName: 'shop', connection: { name: 'Shop', dbType: 'postgresql' } }],
        },
      });
    };

    it('is dry-run with the checked query of the dataset in front, and stored as written', async () => {
      withDataset(QUERY);
      const item = await service.create(ONTOLOGY, { question: 'Active customers by region', sql: SQL }, USER);
      expect(discovery.validateQuery).toHaveBeenCalledWith('conn-1', `WITH active_customers AS (\n${QUERY}\n)\n${SQL}`, 'shop');
      expect(prisma.dataAgentVerifiedQuery.create.mock.calls[0][0].data.sql).toBe(SQL);
      expect(item.status).toBe('active');
    });

    it('fails its validation, with nothing sent, when the stored query of the dataset writes', async () => {
      withDataset('SELECT id FROM sales.customers_raw; DELETE FROM sales.customers_raw');
      const error = await service.create(ONTOLOGY, { question: 'Active customers by region', sql: SQL }, USER).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(JSON.stringify((error as any).response ?? {})).not.toContain('DELETE');
      expect(discovery.validateQuery).not.toHaveBeenCalled();
      expect(prisma.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
    });
  });

  it('the embedding of a new or changed question is recorded for the caller (#990)', async () => {
    const { embeddings, rows } = recordingEmbeddings();
    service = new VerifiedQueriesService(prisma, embeddings, discovery);
    const sql = 'SELECT region, SUM(amount) FROM sales GROUP BY region';
    await service.create(ONTOLOGY, { question: 'Revenue by region', sql }, USER);
    prisma.dataAgentVerifiedQuery.findFirst.mockResolvedValue({ id: 'vq-1', ontologyId: ONTOLOGY, question: 'Revenue by region', sql, notes: null, status: 'active', sourceKey: null });
    await service.update(ONTOLOGY, 'vq-1', { question: 'Sales by region' }, 'user-2');
    await service.update(ONTOLOGY, 'vq-1', { notes: 'net' }, 'user-2');
    const theirs = { kind: 'embedding', feature: 'verified_queries', sourceType: 'ontology', sourceId: ONTOLOGY, countsTowardCap: true };
    expect(rows).toEqual([expect.objectContaining({ ...theirs, userId: USER }), expect.objectContaining({ ...theirs, userId: 'user-2' })]);
  });

  describe('create', () => {
    it('validates, embeds and stores an active query, and audits ids only', async () => {
      const item = await service.create(
        ONTOLOGY,
        { question: 'Revenue by region', sql: 'SELECT region, SUM(amount) FROM sales GROUP BY region', notes: 'net', sourceMessageId: 'msg-1' },
        USER,
      );

      expect(discovery.validateQuery).toHaveBeenCalledWith('conn-1', 'SELECT region, SUM(amount) FROM sales GROUP BY region', 'shop');
      expect(prisma.dataAgentVerifiedQuery.create.mock.calls[0][0].data).toMatchObject({
        ontologyId: ONTOLOGY,
        embedding: [0.1, 0.2, 0.3],
        createdByUserId: USER,
        status: 'active',
        lastValidationError: null,
        sourceMessageId: 'msg-1',
      });
      expect(item.id).toBe('vq-1');

      const audit = prisma.auditEvent.create.mock.calls[0][0].data;
      expect(audit).toMatchObject({ action: 'verified_query.created', targetType: 'verified_query', targetId: 'vq-1', actorUserId: USER });
      const meta = JSON.stringify(audit.meta);
      expect(meta).not.toContain('Revenue by region');
      expect(meta).not.toContain('SELECT');
    });

    it('reports a dry run the warehouse cannot do as skipped, and still saves', async () => {
      discovery.validateQuery.mockResolvedValue({ data: { ok: true, skipped: true }, timings: { elapsedMs: 0 } });
      const validation = await service.runValidation({ connectionId: 'conn-1', databaseName: 'shop', dbType: 'postgresql' }, 'SELECT 1');
      expect(validation).toEqual({ ok: true, stage: 'dry_run', method: 'explain', skipped: true });
      await service.create(ONTOLOGY, { question: 'Count orders', sql: 'SELECT COUNT(*) FROM sales' }, USER);
      expect(prisma.dataAgentVerifiedQuery.create).toHaveBeenCalled();
    });

    it('refuses an active query that fails the read-only validator, without touching the warehouse', async () => {
      await expect(
        service.create(ONTOLOGY, { question: 'Remove test rows', sql: 'DELETE FROM orders WHERE is_test' }, USER),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.create(ONTOLOGY, { question: 'Two statements', sql: 'SELECT 1; SELECT 2' }, USER),
      ).rejects.toMatchObject({ response: { details: { stage: 'read_only' } } });
      expect(discovery.validateQuery).not.toHaveBeenCalled();
      expect(prisma.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
    });

    it('refuses an active query that fails the dry run', async () => {
      discovery.validateQuery.mockResolvedValue({ data: { ok: false, error: 'column "regoin" does not exist' }, timings: {} });
      await expect(
        service.create(ONTOLOGY, { question: 'Revenue by region', sql: 'SELECT regoin FROM sales' }, USER),
      ).rejects.toMatchObject({ response: { details: { stage: 'dry_run', error: 'column "regoin" does not exist' } } });
      expect(prisma.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
    });

    it('a thrown warehouse error counts as a failed dry run', async () => {
      discovery.validateQuery.mockRejectedValue(new Error('relation "nope" does not exist'));
      await expect(service.create(ONTOLOGY, { question: 'Nope', sql: 'SELECT * FROM nope' }, USER)).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('says that the connection failed, without the text of the driver', async () => {
      discovery.validateQuery.mockRejectedValue(new Error('no route to secret_name'));
      const refused = await service.create(ONTOLOGY, { question: 'Q', sql: 'SELECT 1 FROM sales' }, USER).catch((e) => e);
      expect(refused.getResponse().details.error).toBe('The database did not judge the statement: the connection failed.');
      expect(JSON.stringify(refused.getResponse())).not.toContain('secret_name');
    });

    it('stores a failing query only as disabled, with its error', async () => {
      discovery.validateQuery.mockResolvedValue({ data: { ok: false, error: 'syntax error' }, timings: {} });
      await service.create(ONTOLOGY, { question: 'Draft', sql: 'SELECT regoin FROM sales', status: 'disabled' }, USER);
      expect(prisma.dataAgentVerifiedQuery.create.mock.calls[0][0].data).toMatchObject({
        status: 'disabled',
        lastValidationError: 'syntax error',
      });
    });

    it('refuses SQL that reads something else than the datasets, before anything is sent (#736)', async () => {
      for (const sql of ['SELECT * FROM hr.salaries', 'SELECT * FROM public.sales s JOIN hr.salaries h ON h.id = s.id', 'SELECT * FROM (public.sales s JOIN hr.salaries h ON h.id = s.id)', 'SELECT * FROM ONLY hr.salaries', 'SELECT * FROM pg_catalog.pg_class']) {
        await expect(service.create(ONTOLOGY, { question: 'Salaries', sql }, USER)).rejects.toMatchObject({
          response: { details: { stage: 'dry_run', error: expect.stringMatching(/hr\.salaries|pg_catalog\.pg_class/) } },
        });
      }
      expect(discovery.validateQuery).not.toHaveBeenCalled();
      expect(prisma.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
    });

    it('refuses a source message that is not an answer on this ontology', async () => {
      prisma.dataChatMessage.findFirst.mockResolvedValue(null);
      await expect(
        service.create(ONTOLOGY, { question: 'Q', sql: 'SELECT 1', sourceMessageId: 'msg-x' }, USER),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    describe('from an answer that already has one (ANS.16, #1062)', () => {
      const SQL = 'SELECT region, SUM(amount) FROM sales GROUP BY region';
      const save = (over: Record<string, unknown> = {}) =>
        service.create(ONTOLOGY, { question: 'Revenue by region', sql: SQL, sourceMessageId: 'msg-1', ...over }, USER);

      it('refuses a second save with 409 ANSWER_ALREADY_VERIFIED and the id of the first, and creates nothing', async () => {
        const first = await save();
        for (const mock of [discovery.validateQuery, embedding.getProvider, prisma.auditEvent.create]) mock.mockClear();

        for (const over of [{}, { status: 'disabled' as const }, { question: 'Another question', sql: 'SELECT 1 FROM sales' }]) {
          const error: any = await save(over).catch((e: unknown) => e);
          expect(error).toBeInstanceOf(ConflictException);
          expect(error.getResponse()).toEqual({ code: 'ANSWER_ALREADY_VERIFIED', message: expect.any(String), details: { verifiedQueryId: first.id } });
        }
        expect(prisma.dataAgentVerifiedQuery.create).toHaveBeenCalledTimes(1);
        expect(prisma._rows.size).toBe(1);
        // Refused before the dry run and the embedding, and not audited
        expect(discovery.validateQuery).not.toHaveBeenCalled();
        expect(embedding.getProvider).not.toHaveBeenCalled();
        expect(prisma.auditEvent.create).not.toHaveBeenCalled();
      });

      it('saves again once the first is disabled', async () => {
        const first = await save();
        await service.update(ONTOLOGY, first.id, { status: 'disabled' }, USER);
        const second = await save();
        expect(second).toMatchObject({ status: 'active', sourceMessageId: 'msg-1' });
        expect(second.id).not.toBe(first.id);
      });

      it('saves again once the first is deleted, from another answer, and without a source', async () => {
        const first = await save();
        await expect(save({ sourceMessageId: 'msg-2' })).resolves.toMatchObject({ status: 'active' });
        await expect(save({ sourceMessageId: undefined })).resolves.toMatchObject({ sourceMessageId: null });
        await expect(save({ sourceMessageId: undefined })).resolves.toMatchObject({ sourceMessageId: null });
        await service.delete(ONTOLOGY, first.id, USER);
        await expect(save()).resolves.toMatchObject({ status: 'active' });
      });

      it('a disabled one saved from the answer does not block', async () => {
        await save({ status: 'disabled' });
        await expect(save()).resolves.toMatchObject({ status: 'active' });
      });

      it('checks again inside the write, behind a lock on the answer: the second of two saves at once is refused', async () => {
        // Both pass the first check; the other save commits while this one embeds its question
        embedding.getProvider.mockReturnValue({
          generateEmbedding: jest.fn(async () => {
            prisma._rows.set('vq-other', { id: 'vq-other', ontologyId: ONTOLOGY, sourceMessageId: 'msg-1', status: 'active' });
            return [0.1, 0.2, 0.3];
          }),
        });
        const error: any = await save().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect(error.getResponse()).toMatchObject({ code: 'ANSWER_ALREADY_VERIFIED', details: { verifiedQueryId: 'vq-other' } });
        expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
        expect(prisma.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
      });

      it('takes no lock for a save without a source', async () => {
        await save({ sourceMessageId: undefined });
        expect(prisma.$executeRaw).not.toHaveBeenCalled();
      });

      it('refuses to enable a disabled one while another from the same answer is active', async () => {
        const first = await save();
        await service.update(ONTOLOGY, first.id, { status: 'disabled' }, USER);
        const second = await save();
        prisma.dataAgentVerifiedQuery.update.mockClear();
        discovery.validateQuery.mockClear();

        const error: any = await service.update(ONTOLOGY, first.id, { status: 'active' }, USER).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ConflictException);
        expect(error.getResponse()).toMatchObject({ code: 'ANSWER_ALREADY_VERIFIED', details: { verifiedQueryId: second.id } });
        expect(prisma.dataAgentVerifiedQuery.update).not.toHaveBeenCalled();
        expect(discovery.validateQuery).not.toHaveBeenCalled();

        // Any other edit of either stays open, and it is enabled once the other is disabled
        await expect(service.update(ONTOLOGY, first.id, { notes: 'old' }, USER)).resolves.toMatchObject({ notes: 'old' });
        await expect(service.update(ONTOLOGY, second.id, { notes: 'new' }, USER)).resolves.toMatchObject({ notes: 'new', status: 'active' });
        await service.update(ONTOLOGY, second.id, { status: 'disabled' }, USER);
        await expect(service.update(ONTOLOGY, first.id, { status: 'active' }, USER)).resolves.toMatchObject({ status: 'active' });
      });
    });

    it('fails clearly when the question cannot be embedded', async () => {
      embedding.getProvider.mockReturnValue({ generateEmbedding: jest.fn().mockRejectedValue(new Error('no key')) });
      await expect(service.create(ONTOLOGY, { question: 'Q', sql: 'SELECT 1' }, USER)).rejects.toBeInstanceOf(BadGatewayException);
    });

    it('lets a refusal at the daily token cap through (#1043)', async () => {
      const refusal = new TokenBudgetExceededException({ limit: 1000, used: 1000, resetsAt: '2026-12-27T00:00:00.000Z' });
      embedding.getProvider.mockReturnValue({ generateEmbedding: jest.fn().mockRejectedValue(refusal) });
      await expect(service.create(ONTOLOGY, { question: 'Q', sql: 'SELECT 1' }, USER)).rejects.toBe(refusal);
      expect(prisma.dataAgentVerifiedQuery.create).not.toHaveBeenCalled();
    });

    it('404s for an unknown ontology', async () => {
      prisma.ontology.findUnique.mockResolvedValue(null);
      await expect(service.create(ONTOLOGY, { question: 'Q', sql: 'SELECT 1' }, USER)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('update, delete and validate', () => {
    beforeEach(async () => {
      await service.create(ONTOLOGY, { question: 'Revenue by region', sql: 'SELECT 1' }, USER);
      prisma.auditEvent.create.mockClear();
      discovery.validateQuery.mockClear();
    });

    it('re-embeds a changed question and re-validates changed SQL', async () => {
      await service.update(ONTOLOGY, 'vq-1', { question: 'Revenue per region', sql: 'SELECT 2' }, USER);
      const data = prisma.dataAgentVerifiedQuery.update.mock.calls[0][0].data;
      expect(data).toMatchObject({ question: 'Revenue per region', sql: 'SELECT 2', embedding: [0.1, 0.2, 0.3] });
      expect(discovery.validateQuery).toHaveBeenCalledTimes(1);
      expect(prisma.auditEvent.create.mock.calls[0][0].data).toMatchObject({
        action: 'verified_query.updated',
        meta: expect.objectContaining({ fields: ['question', 'sql'] }),
      });
    });

    it('refuses to keep an active query whose new SQL fails', async () => {
      await expect(service.update(ONTOLOGY, 'vq-1', { sql: 'UPDATE t SET a = 1' }, USER)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.dataAgentVerifiedQuery.update).not.toHaveBeenCalled();
    });

    it('re-validates when a disabled query is enabled', async () => {
      await service.update(ONTOLOGY, 'vq-1', { status: 'disabled' }, USER);
      expect(discovery.validateQuery).not.toHaveBeenCalled();
      discovery.validateQuery.mockRejectedValue(new Error('broken'));
      await expect(service.update(ONTOLOGY, 'vq-1', { status: 'active' }, USER)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('deletes with an audit event', async () => {
      await service.delete(ONTOLOGY, 'vq-1', USER);
      expect(prisma._rows.size).toBe(0);
      expect(prisma.auditEvent.create.mock.calls[0][0].data).toMatchObject({ action: 'verified_query.deleted', targetId: 'vq-1' });
      await expect(service.delete(ONTOLOGY, 'vq-1', USER)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('validate stores the result and disables a failing active query', async () => {
      discovery.validateQuery.mockResolvedValue({ data: { ok: false, error: 'column gone' }, timings: {} });
      const { validation, item } = await service.validate(ONTOLOGY, 'vq-1', USER);
      expect(validation).toEqual({ ok: false, stage: 'dry_run', error: 'column gone' });
      expect(item).toMatchObject({ status: 'disabled', lastValidationError: 'column gone' });
    });
  });

  describe('rebuild re-validation', () => {
    it('ontology rebuild disables broken verified queries and lists them', async () => {
      await service.create(ONTOLOGY, { question: 'Works', sql: 'SELECT ok FROM sales' }, USER);
      await service.create(ONTOLOGY, { question: 'Breaks', sql: 'SELECT gone FROM sales' }, USER);
      await service.create(ONTOLOGY, { question: 'Already off', sql: 'SELECT x', status: 'disabled' }, USER);
      discovery.validateQuery.mockReset();
      discovery.validateQuery.mockImplementation(async (_c: string, sql: string) => {
        if (sql.includes('gone')) return { data: { ok: false, error: 'column "gone" does not exist' }, timings: {} };
        return { data: { ok: true }, timings: {} };
      });

      const neo: any = {
        fence: fakeGraphFence(),
        deleteGraph: jest.fn().mockResolvedValue(undefined),
        loadGraph: jest.fn().mockResolvedValue({ nodeCount: 3, relationshipCount: 2 }),
        embedGraph: jest.fn().mockResolvedValue({ total: 0, stored: 0, failed: 0, noProvider: false, errorCode: null }),
      };
      const ontologies = new OntologiesService(prisma, neo, { invalidate: jest.fn() } as any, undefined, undefined, service);
      const result: any = await ontologies.rebuild(ONTOLOGY, USER);

      expect(result.status).toBe('ready');
      // Ids only: the question, the SQL and the error stay with the verified query (#696)
      expect(result.build.report).toEqual({ verifiedQueries: { checked: 2, disabled: ['vq-2'] } });
      expect(result).not.toHaveProperty('verifiedQueries');
      expect(prisma._rows.get('vq-1').status).toBe('active');
      expect(prisma._rows.get('vq-2')).toMatchObject({ status: 'disabled', lastValidationError: 'column "gone" does not exist' });
      expect(discovery.validateQuery).toHaveBeenCalledTimes(2);
    });

    it('disables a stored query that reads a table which is no dataset, and says which (#736)', async () => {
      await service.create(ONTOLOGY, { question: 'Works', sql: 'SELECT ok FROM sales' }, USER);
      prisma._rows.get('vq-1').sql = 'SELECT amount FROM hr.salaries';
      discovery.validateQuery.mockClear();
      await expect(service.revalidateForOntology(ONTOLOGY, USER)).resolves.toMatchObject({ checked: 1, disabled: [{ id: 'vq-1' }] });
      expect(prisma._rows.get('vq-1')).toMatchObject({ status: 'disabled', lastValidationError: expect.stringContaining('hr.salaries') });
      expect(prisma._rows.get('vq-1').lastValidationError).not.toContain('SELECT amount');
      expect(discovery.validateQuery).not.toHaveBeenCalled();
    });

    it('writes nothing once the rebuild is no longer wanted (#772)', async () => {
      await service.create(ONTOLOGY, { question: 'Works', sql: 'SELECT ok FROM sales' }, USER);
      prisma._rows.get('vq-1').sql = 'SELECT amount FROM hr.salaries';
      await expect(service.revalidateForOntology(ONTOLOGY, USER, async () => false)).resolves.toEqual({ checked: 0, disabled: [] });
      expect(prisma._rows.get('vq-1').status).toBe('active');
    });

    it('a failing rebuild does not re-validate', async () => {
      const spy = jest.spyOn(service, 'revalidateForOntology');
      const neo: any = { fence: fakeGraphFence(), deleteGraph: jest.fn(), loadGraph: jest.fn().mockRejectedValue(new Error('down')) };
      const ontologies = new OntologiesService(prisma, neo, { invalidate: jest.fn() } as any, undefined, undefined, service);
      const result: any = await ontologies.rebuild(ONTOLOGY, USER);
      expect(result.status).toBe('failed');
      expect(spy).not.toHaveBeenCalled();
    });

    it('never throws', async () => {
      prisma.dataAgentVerifiedQuery.findMany.mockRejectedValue(new Error('db down'));
      await expect(service.revalidateForOntology(ONTOLOGY, USER)).resolves.toEqual({ checked: 0, disabled: [] });
    });
  });

  describe('findSimilar', () => {
    it('leaves out a stored query that reads a table which is no dataset, and fills its place (#736)', async () => {
      const row = (id: string, sql: string, cos: number) => ({ id, question: id, sql, notes: null, sourceKey: null, embedding: [cos, Math.sqrt(1 - cos * cos)] });
      prisma.dataAgentVerifiedQuery.findMany.mockResolvedValue([row('decoy', 'SELECT * FROM hr.salaries', 0.99), row('good', 'SELECT * FROM sales', 0.9), row('next', 'SELECT 1 FROM public.sales', 0.8)]);
      const onLeftOut = jest.fn();
      const out = await service.findSimilar(ONTOLOGY, [1, 0], { threshold: 0.75, limit: 2, onLeftOut });
      expect(out.map((r) => r.id)).toEqual(['good', 'next']);
      expect(onLeftOut).toHaveBeenCalledWith(1);
      expect(prisma.dataAgentVerifiedQuery.update).not.toHaveBeenCalled();
    });

    it('reads active rows of the ontology only and skips rows from another embedding model', async () => {
      prisma.dataAgentVerifiedQuery.findMany.mockResolvedValue([
        { id: 'a', question: 'A', sql: 'SELECT 1', notes: null, embedding: [1, 0] },
        { id: 'b', question: 'B', sql: 'SELECT 2', notes: null, embedding: [1, 0, 0] },
      ]);
      const out = await service.findSimilar(ONTOLOGY, [1, 0], { threshold: 0.75, limit: 3 });
      expect(prisma.dataAgentVerifiedQuery.findMany.mock.calls[0][0].where).toEqual({ ontologyId: ONTOLOGY, status: 'active' });
      expect(out.map((r) => r.id)).toEqual(['a']);
    });

    it('carries who saved the query and when, for the evidence receipt, never the email (DA4.4)', async () => {
      prisma.dataAgentVerifiedQuery.findMany.mockResolvedValue([
        { id: 'a', question: 'A', sql: 'SELECT 1', notes: null, embedding: [1, 0], createdAt: new Date('2026-11-02T08:00:00Z'), createdByUser: { displayName: null, providerDisplayName: 'Ana P' } },
        { id: 'c', question: 'C', sql: 'SELECT 3', notes: null, embedding: [1, 0], createdAt: new Date('2026-11-03T08:00:00Z'), createdByUser: null },
      ]);
      const out = await service.findSimilar(ONTOLOGY, [1, 0], { threshold: 0.75, limit: 3 });
      const select = prisma.dataAgentVerifiedQuery.findMany.mock.calls[0][0].select;
      expect(select.createdByUser).toEqual({ select: { displayName: true, providerDisplayName: true } });
      expect(out).toEqual([
        expect.objectContaining({ id: 'a', verifiedBy: 'Ana P', verifiedAt: '2026-11-02T08:00:00.000Z' }),
        expect.objectContaining({ id: 'c', verifiedBy: null, verifiedAt: '2026-11-03T08:00:00.000Z' }),
      ]);
    });
  });
});
