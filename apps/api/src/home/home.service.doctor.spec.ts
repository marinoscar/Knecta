/**
 * OD.14 (#582): ontologies that need treatment on home. The real HomeService,
 * DoctorReadService and DoctorAcknowledgementService over an in-memory Prisma;
 * the SQL that picks the latest completed run runs against PostgreSQL in
 * `test/ontology-doctor-alerts.pg.integration.spec.ts`.
 */
import { openAccess } from '../../test/helpers/open-access';
import { DoctorAcknowledgementService } from '../ontologies/doctor/doctor-acknowledgement.service';
import { DoctorReadService } from '../ontologies/doctor/doctor-read.service';
import { hashSemanticModel } from '../semantic-models/utils/semantic-model-hash';
import { HomeService, HOME_MAX_ATTENTION } from './home.service';

const MODEL = { semantic_model: [{ name: 'm', datasets: [{ name: 'a' }] }] };
const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-23T12:00:00.000Z');

interface Ontology {
  id: string;
  name: string;
  status: string;
  stale?: boolean;
}
interface Run {
  ontologyId: string;
  verdict: string;
  breaking: number;
  finishedAt: Date;
  /** Fingerprints of the breaking findings; `folded` ones are explained by another. */
  findings?: string[];
  folded?: string[];
}

function build() {
  const world = {
    ontologies: [] as Ontology[],
    /** The latest completed run of each ontology. */
    runs: [] as Run[],
    acknowledgements: [] as { ontologyId: string; fingerprint: string; snoozedUntil: Date }[],
    enabled: true,
    clock: NOW,
    failRead: false,
    providers: [{ name: 'openai' }] as unknown[],
    failedModelRuns: [] as Date[],
  };
  const queries: string[] = [];
  const q = <T>(name: string, answer: (args: any) => T) =>
    jest.fn(async (args?: any) => {
      queries.push(name);
      return answer(args);
    });

  const prisma: any = {
    dataConnection: { count: q('connection.count', () => 1), findFirst: q('connection.findFirst', () => null) },
    dataChat: { findMany: q('chat.findMany', () => []), groupBy: q('chat.groupBy', () => []) },
    ontology: {
      count: q('ontology.count', () => 1),
      findMany: q('ontology.findMany', (args) =>
        // The ontologies section asks for ready ones only; keep it empty here
        args?.where?.status === 'ready'
          ? []
          : world.ontologies.map((o) => ({
              id: o.id,
              name: o.name,
              status: o.status,
              semanticModelId: `model-${o.id}`,
              sourceModelHash: o.stale ? 'stale' : hashSemanticModel(MODEL),
              updatedAt: new Date('2026-01-01T00:00:00Z'),
            })),
      ),
    },
    semanticModel: {
      count: q('semanticModel.count', () => 1),
      findMany: q('semanticModel.findMany', (args) =>
        args.where.id.in.map((id: string) => ({ id, model: MODEL, updatedAt: new Date('2026-12-22T00:00:00Z') })),
      ),
    },
    semanticModelRun: {
      findMany: q('semanticModelRun.findMany', () =>
        world.failedModelRuns.map((at, i) => ({
          id: `run-${i}`,
          status: 'failed',
          semanticModelId: `sm-${i}`,
          completedAt: at,
          updatedAt: at,
          semanticModel: { name: `Model ${i}` },
        })),
      ),
      findFirst: q('semanticModelRun.findFirst', () => null),
    },
    ontologyConcept: { groupBy: q('concept.groupBy', () => []) },
    $queryRaw: q('doctor.latestRuns', () => {
      if (world.failRead) throw new Error('SENTINEL-db-failure');
      const ready = new Set(world.ontologies.filter((o) => o.status === 'ready').map((o) => o.id));
      return world.runs
        .filter((r) => ready.has(r.ontologyId))
        .map((r) => ({
          id: `doctor-${r.ontologyId}`,
          ontologyId: r.ontologyId,
          finishedAt: r.finishedAt,
          verdict: r.verdict,
          counts: { breaking: r.breaking, degraded: 0, inconclusive: 0, info: 0 },
        }));
    }),
    ontologyDoctorAcknowledgement: {
      findMany: q('doctor.acknowledgements', (args) =>
        world.acknowledgements
          .filter((a) => args.where.ontologyId.in.includes(a.ontologyId) && a.snoozedUntil > args.where.snoozedUntil.gt)
          .map((a) => ({ ...a, acknowledgedByUserId: 'user-1' })),
      ),
    },
    ontologyDoctorFinding: {
      findMany: q('doctor.findings', (args) =>
        world.runs
          .filter((r) => args.where.runId.in.includes(`doctor-${r.ontologyId}`))
          .flatMap((r) =>
            [...(r.findings ?? []).map((f) => [f, null]), ...(r.folded ?? []).map((f) => [f, 'root'])].map(([fingerprint, causedBy]) => ({
              runId: `doctor-${r.ontologyId}`,
              fingerprint,
              severity: 'breaking',
              layer: 'warehouse',
              concepts: [],
              causedBy,
            })),
          ),
      ),
    },
  };
  const llm: any = { getEnabledProviders: jest.fn(async () => world.providers) };
  const settings: any = {
    getSettings: jest.fn(async () => ({ ontologyDoctor: { enabled: world.enabled } })),
  };
  const acknowledgements = new DoctorAcknowledgementService(prisma, () => world.clock);
  const doctor = new DoctorReadService(prisma, settings, acknowledgements);
  const service = new HomeService(prisma, llm, settings, doctor, openAccess(prisma));

  const addOntology = (id: string, over: Partial<Ontology> = {}) => {
    world.ontologies.push({ id, name: `Ontology ${id}`, status: 'ready', ...over });
    return id;
  };
  const addRun = (ontologyId: string, over: Partial<Run> = {}) => {
    world.runs.push({ ontologyId, verdict: 'needs_treatment', breaking: 2, finishedAt: NOW, findings: ['f1', 'f2'], ...over });
  };
  return { world, queries, service, addOntology, addRun };
}

const user = (permissions: string[]): any => ({ id: 'user-1', email: 'ana@example.com', permissions, roles: [] });
const reader = user(['ontologies:read']);
const writer = user(['ontologies:read', 'ontologies:write']);
const attentionOf = async (ctx: ReturnType<typeof build>, who = writer) => (await ctx.service.getSummary(who)).attention!;
const kindsOf = async (ctx: ReturnType<typeof build>, who = writer) =>
  (await attentionOf(ctx, who)).map((a) => `${a.kind}:${a.entityId}`);

describe('Home: ontologies that need treatment (OD.14, #582)', () => {
  it('shows the item with the ontology, the breaking count and the time of the check-up', async () => {
    const ctx = build();
    ctx.addOntology('o1', { name: 'Commercial operations' });
    ctx.addRun('o1');
    expect(await attentionOf(ctx, reader)).toEqual([
      {
        kind: 'ontology_needs_treatment',
        severity: 'error',
        entityId: 'o1',
        entityName: 'Commercial operations',
        at: NOW.toISOString(),
        count: 2,
      },
    ]);
  });

  it.each(['healthy', 'needs_attention'])('shows none for the verdict %s', async (verdict) => {
    const ctx = build();
    ctx.addOntology('o1');
    ctx.addRun('o1', { verdict, breaking: 0, findings: [] });
    expect(await attentionOf(ctx)).toEqual([]);
  });

  it('shows none for an ontology that is not ready', async () => {
    const ctx = build();
    ctx.addOntology('o1', { status: 'creating' });
    ctx.addRun('o1');
    expect(await kindsOf(ctx, reader)).toEqual([]);
  });

  it('is not shown without ontologies:read, and nothing of the Doctor is read', async () => {
    const ctx = build();
    ctx.addOntology('o1');
    ctx.addRun('o1');
    expect(await attentionOf(ctx, user(['data_agent:read', 'semantic_models:generate']))).toEqual([]);
    expect(ctx.queries.filter((name) => name.startsWith('doctor.'))).toEqual([]);
  });

  it('counts only what is not acknowledged and not folded', async () => {
    const ctx = build();
    ctx.addOntology('o1');
    ctx.addRun('o1', { findings: ['f1', 'f2'], folded: ['f3'] });
    ctx.world.acknowledgements.push({ ontologyId: 'o1', fingerprint: 'f1', snoozedUntil: new Date(NOW.getTime() + DAY) });
    expect((await attentionOf(ctx))[0]).toMatchObject({ kind: 'ontology_needs_treatment', count: 1 });
  });

  it('is gone while every breaking finding is acknowledged and back when that ends', async () => {
    const ctx = build();
    ctx.addOntology('o1');
    ctx.addRun('o1', { folded: ['f3'] });
    for (const fingerprint of ['f1', 'f2']) {
      ctx.world.acknowledgements.push({ ontologyId: 'o1', fingerprint, snoozedUntil: new Date(NOW.getTime() + 7 * DAY) });
    }
    expect(await attentionOf(ctx)).toEqual([]);

    ctx.world.clock = new Date(NOW.getTime() + 7 * DAY);
    expect((await attentionOf(ctx))[0]).toMatchObject({ kind: 'ontology_needs_treatment', count: 2 });
  });

  it('replaces "out of date" for the same ontology only', async () => {
    const ctx = build();
    ctx.addOntology('o1', { stale: true });
    ctx.addOntology('o2', { stale: true });
    ctx.addRun('o1');
    expect(await kindsOf(ctx)).toEqual(['ontology_needs_treatment:o1', 'ontology_out_of_date:o2']);
  });

  it('keeps "out of date" when the finding is acknowledged', async () => {
    const ctx = build();
    ctx.addOntology('o1', { stale: true });
    ctx.addRun('o1', { findings: ['f1'], breaking: 1 });
    ctx.world.acknowledgements.push({ ontologyId: 'o1', fingerprint: 'f1', snoozedUntil: new Date(NOW.getTime() + DAY) });
    expect(await kindsOf(ctx)).toEqual(['ontology_out_of_date:o1']);
  });

  it('is above "out of date" even when the model changed after the check-up', async () => {
    const ctx = build();
    ctx.addOntology('old');
    ctx.addOntology('stale', { stale: true });
    ctx.addRun('old', { finishedAt: new Date('2026-01-01T00:00:00Z') });
    expect(await kindsOf(ctx)).toEqual(['ontology_needs_treatment:old', 'ontology_out_of_date:stale']);
  });

  it('orders errors newest first and keeps at most 5 items', async () => {
    const ctx = build();
    for (let i = 1; i <= 6; i++) {
      ctx.addOntology(`o${i}`);
      ctx.addRun(`o${i}`, { finishedAt: new Date(NOW.getTime() - i * DAY) });
    }
    ctx.addOntology('stale', { stale: true });
    ctx.world.failedModelRuns = [new Date(NOW.getTime() - 2.5 * DAY)];
    const items = await attentionOf(ctx, user(['ontologies:read', 'ontologies:write', 'semantic_models:generate']));
    expect(items).toHaveLength(HOME_MAX_ATTENTION);
    expect(items.map((a) => a.entityId)).toEqual(['o1', 'o2', 'sm-0', 'o3', 'o4']);
  });

  it('is hidden while the Doctor is switched off, and "out of date" shows again', async () => {
    const ctx = build();
    ctx.addOntology('o1', { stale: true });
    ctx.addRun('o1');
    ctx.world.enabled = false;
    expect(await kindsOf(ctx)).toEqual(['ontology_out_of_date:o1']);
  });

  it('answers a null attention section, named in sectionErrors, when the read fails', async () => {
    const ctx = build();
    ctx.addOntology('o1');
    ctx.world.failRead = true;
    const summary = await ctx.service.getSummary(writer);
    expect(summary.attention).toBeNull();
    expect(summary.sectionErrors).toEqual(['attention']);
    expect(summary.counts).toEqual({ connections: null, semanticModels: null, ontologies: 1, dataImports: null });
    expect(JSON.stringify(summary)).not.toContain('SENTINEL');
  });

  it('asks the same number of queries for 1 ontology and for 50', async () => {
    const queriesFor = async (n: number) => {
      const ctx = build();
      for (let i = 0; i < n; i++) {
        ctx.addOntology(`o${i}`, { stale: i % 2 === 1 });
        ctx.addRun(`o${i}`);
        // Every other ontology has an acknowledgement, so the findings are read too
        ctx.world.acknowledgements.push({ ontologyId: `o${i}`, fingerprint: 'f1', snoozedUntil: new Date(NOW.getTime() + DAY) });
      }
      await ctx.service.getSummary(writer);
      return [...ctx.queries].sort();
    };
    const few = await queriesFor(2);
    expect(few.filter((name) => name.startsWith('doctor.'))).toEqual(['doctor.acknowledgements', 'doctor.findings', 'doctor.latestRuns']);
    expect(await queriesFor(50)).toEqual(few);
  });
});
