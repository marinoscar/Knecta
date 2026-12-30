import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';
import { changeHistoryTables } from '../../../../test/helpers/change-history-tables';

/**
 * In-memory stand-in for the Prisma calls of the SMQ.5 element service:
 * semanticModel, semanticModelElement, semanticModelRun, auditEvent and an
 * interactive $transaction (rolled back on a throw). The context parts of a
 * model (SMC.7) with their sections (#1338) and its sources (#638) are tables too, joined by `select` or
 * `include`; a model created without sources gets one for its connection.
 * Supports the where
 * operators the service uses: equality, in, notIn, not, lt, gt, startsWith, contains
 * (insensitive), AND, OR and a JSON path equals.
 */
type Row = Record<string, any>;

function matchValue(value: any, cond: any): boolean {
  // A column a test row does not name is null, as in the database
  if (cond === null) return value === null || value === undefined;
  if (typeof cond !== 'object' || cond instanceof Date) return value === cond;
  if ('in' in cond) return cond.in.includes(value);
  if ('notIn' in cond) return !cond.notIn.includes(value);
  // A relation: the rows a test put in the column
  if ('some' in cond) return ((value ?? []) as Row[]).some((r) => matches(r, cond.some));
  if ('not' in cond) return value !== cond.not;
  if ('lt' in cond) return value !== null && value !== undefined && value < cond.lt;
  if ('gt' in cond) return value !== null && value !== undefined && value > cond.gt;
  if ('startsWith' in cond) return typeof value === 'string' && value.startsWith(cond.startsWith);
  if ('contains' in cond) {
    return typeof value === 'string' && (cond.mode === 'insensitive'
      ? value.toLowerCase().includes(String(cond.contains).toLowerCase())
      : value.includes(cond.contains));
  }
  if ('path' in cond) {
    let v = value;
    for (const p of cond.path) v = v?.[p];
    return v === cond.equals;
  }
  if ('equals' in cond) return value === cond.equals;
  throw new Error(`fake prisma: unsupported condition ${JSON.stringify(cond)}`);
}

export function matches(row: Row, where: any = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'AND') return (cond as any[]).every((w) => matches(row, w));
    if (k === 'OR') return (cond as any[]).some((w) => matches(row, w));
    return matchValue(row[k], cond);
  });
}

function applyData(row: Row, data: Row): Row {
  const out = { ...row };
  for (const [k, v] of Object.entries(data)) {
    if (v === Prisma.DbNull || v === Prisma.JsonNull) out[k] = null;
    else if (v && typeof v === 'object' && 'increment' in (v as any)) out[k] = (out[k] ?? 0) + (v as any).increment;
    else if (k === 'decidedByUser') out.decidedByUserId = (v as any)?.connect?.id ?? null;
    else if (v instanceof Date || v === null) out[k] = v;
    else if (v !== undefined) out[k] = typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
  }
  out.updatedAt = new Date();
  return out;
}

function pick(row: Row, select?: Row): Row {
  if (!select) return { ...row };
  return Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k]]));
}

function sorted(list: Row[], orderBy?: any): Row[] {
  if (!orderBy) return list;
  const order = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...list].sort((a, b) => {
    for (const o of order) {
      const [k, dir] = Object.entries(o)[0] as [string, string];
      if (a[k] < b[k]) return dir === 'asc' ? -1 : 1;
      if (a[k] > b[k]) return dir === 'asc' ? 1 : -1;
    }
    return 0;
  });
}

function table(rows: Row[], defaults: () => Row, unique?: (a: Row, b: Row) => boolean) {
  return {
    rows,
    findUnique: async ({ where, select }: any) => {
      const r = rows.find((x) => matches(x, where));
      return r ? pick(r, select) : null;
    },
    findFirst: async ({ where, select, orderBy }: any) => {
      const r = sorted(rows.filter((x) => matches(x, where)), orderBy)[0];
      return r ? pick(r, select) : null;
    },
    findMany: async ({ where, select, orderBy, skip = 0, take }: any = {}) => {
      const list = sorted(rows.filter((x) => matches(x, where)), orderBy);
      return list.slice(skip, take === undefined ? undefined : skip + take).map((r) => pick(r, select));
    },
    count: async ({ where }: any = {}) => rows.filter((x) => matches(x, where)).length,
    create: async ({ data }: any) => {
      const row = applyData({ id: randomUUID(), createdAt: new Date(), ...defaults() }, data);
      rows.push(row);
      return { ...row };
    },
    createMany: async ({ data, skipDuplicates }: any) => {
      let count = 0;
      for (const d of data) {
        const row = applyData({ id: randomUUID(), createdAt: new Date(), ...defaults() }, d);
        if (unique && rows.some((x) => unique(x, row))) {
          if (skipDuplicates) continue;
          throw new Error('unique violation');
        }
        rows.push(row);
        count += 1;
      }
      return { count };
    },
    update: async ({ where, data }: any) => {
      const i = rows.findIndex((x) => matches(x, where));
      if (i < 0) throw new Error('fake prisma: record to update not found');
      const next = applyData(rows[i], data);
      if (unique && rows.some((x, j) => j !== i && unique(x, next))) throw new Error('unique violation');
      rows[i] = next;
      return { ...next };
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      rows.forEach((x, i) => {
        if (matches(x, where)) {
          rows[i] = applyData(x, data);
          count += 1;
        }
      });
      return { count };
    },
    deleteMany: async ({ where }: any) => {
      const keep = rows.filter((x) => !matches(x, where));
      const count = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { count };
    },
    groupBy: async ({ by, where, _count }: any) => {
      const groups = new Map<string, Row>();
      for (const r of rows.filter((x) => matches(x, where))) {
        const k = by.map((b: string) => r[b]).join('|');
        const g = groups.get(k) ?? { ...Object.fromEntries(by.map((b: string) => [b, r[b]])), _count: { _all: 0 } };
        g._count._all += 1;
        groups.set(k, g);
      }
      void _count;
      return [...groups.values()];
    },
  };
}

/** The columns of a file (#1337) of a context part that is none. */
const NO_FILE = {
  fileName: null, mime: null, bytes: null, sha256: null, readStatus: null, readCode: null, pages: null, pagesWithoutText: null, chars: null, pageStarts: null, isSql: false, stagedModelId: null, stagedAt: null, sectionsSplitterVersion: null,
};

export function createFakePrisma() {
  const models: Row[] = [];
  const elements: Row[] = [];
  const runs: Row[] = [];
  const audits: Row[] = [];
  const sources: Row[] = [];
  const contextParts: Row[] = [];
  const contextSections: Row[] = [];
  const suggestionJobs: Row[] = [];
  const ontologies: Row[] = [];
  const modelTable = table(models, () => ({ modelVersion: 1 }));
  const sourceTable = table(sources, () => ({ databaseName: null, connection: { name: 'Shop', dbType: 'postgresql' } }));
  /** The `contextParts` and `sources` relations of a selected model, in position order. */
  const withParts =
    (find: (args: any) => Promise<Row | null>) =>
    async (args: any) => {
      const row = await find(args);
      if (!row) return row;
      const id = models.find((m) => matches(m, args.where))?.id;
      const out = { ...row };
      for (const [name, rows] of [['contextParts', contextParts], ['sources', sources]] as const) {
        const relation = args.select?.[name] ?? args.include?.[name];
        if (!relation) continue;
        out[name] = rows
          .filter((p) => p.semanticModelId === id && matches(p, relation.where))
          .sort((a, b) => a.position - b.position)
          .map((p) => pick(p, relation.select));
      }
      return out;
    };
  const createModel = async ({ data }: any) => {
    const { sources: own, ...columns } = data;
    const model = await modelTable.create({ data: columns });
    const given = own ?? (data.connectionId ? [{ key: 'shop', connectionId: data.connectionId, databaseName: data.databaseName ?? null }] : []);
    for (const [position, source] of given.entries()) await sourceTable.create({ data: { semanticModelId: model.id, position, ...source } });
    return model;
  };
  const history: any = changeHistoryTables();
  /** Besides that of the change history, the one raw write of these services: the matches of a batch of sections, unless a newer version has matched them. */
  history.$executeRaw.mockImplementation(async (sql: any, version: number, batch: string) => {
    if (!(Array.isArray(sql) && sql.join('').includes('UPDATE semantic_model_context_sections'))) return 0;
    for (const { id, scope, targets } of JSON.parse(batch)) {
      const row = contextSections.find((s) => s.id === id && (s.matchedAtModelVersion ?? 0) < version);
      if (row) Object.assign(row, { scope, targets, matchedAtModelVersion: version });
    }
    return 0;
  });
  const fake: any = {
    models,
    elements,
    runs,
    audits,
    sources,
    contextParts,
    contextSections,
    suggestionJobs,
    ontologies,
    ontology: table(ontologies, () => ({ sourceModelHash: null, sourceModelVersion: null })),
    semanticModel: { ...modelTable, create: createModel, findUnique: withParts(modelTable.findUnique), findFirst: withParts(modelTable.findFirst) },
    semanticModelContextPart: table(
      contextParts,
      () => ({ title: '', addedById: null, addedAt: new Date(), ...NO_FILE }),
      (a, b) => a.id === b.id || (!!a.semanticModelId && a.semanticModelId === b.semanticModelId && a.position === b.position),
    ),
    semanticModelContextSection: table(contextSections, () => ({ scope: 'general', targets: [], matchedAtModelVersion: null })),
    semanticModelElement: table(
      elements,
      () => ({
        origin: 'generated',
        reviewStatus: 'needs_review',
        checkStatus: 'not_checked',
        reasonCode: null,
        evidence: {},
        inModel: true,
        proposal: null,
        editedByUser: false,
        decidedByUserId: null,
        decidedAt: null,
        runId: null,
      }),
      (a, b) => a.semanticModelId === b.semanticModelId && a.kind === b.kind && a.key === b.key,
    ),
    semanticModelSource: sourceTable,
    semanticModelRun: table(runs, () => ({})),
    semanticModelSuggestionJob: table(suggestionJobs, () => ({ startedAt: new Date(), finishedAt: null, cancelRequestedAt: null })),
    auditEvent: table(audits, () => ({})),
    ...history,
    /** The raw queries of these services: the lock of a model, which reads its status (#826), and the lists of its document (#1350: here whole). */
    $queryRaw: async (sql: { values: unknown }, id?: string) =>
      Array.isArray(sql.values)
        ? models.filter((m) => (sql.values as unknown[]).includes(m.id)).map((m) => m.model?.semantic_model?.[0] ?? {})
        : models.filter((m) => m.id === id).map((m) => ({ status: m.status ?? 'ready' })),
    $transaction: async (fn: (tx: any) => Promise<unknown>) => {
      const snapshot = [models, elements, runs, audits, contextParts, contextSections, sources, suggestionJobs].map((t) => t.map((r) => ({ ...r })));
      try {
        return await fn(fake);
      } catch (e) {
        [models, elements, runs, audits, contextParts, contextSections, sources, suggestionJobs].forEach((t, i) => t.splice(0, t.length, ...snapshot[i]));
        throw e;
      }
    },
  };
  return fake;
}
