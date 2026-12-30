/**
 * In-memory stand-in for the Prisma calls of the benchmark runner: enough of
 * `where` (equality, `in`, `not`, `equals`), `orderBy`, `take`, `updateMany`
 * and `$transaction` to run the runner's conditional writes for real.
 */
import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';

type Row = Record<string, any>;

function matchValue(value: unknown, cond: unknown): boolean {
  if (cond === Prisma.AnyNull || cond === Prisma.DbNull || cond === Prisma.JsonNull) return value == null;
  if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
    const c = cond as Record<string, unknown>;
    if ('in' in c) return (c.in as unknown[]).includes(value);
    if ('not' in c) return c.not === null ? value != null : value !== c.not;
    if ('equals' in c) return matchValue(value, c.equals);
  }
  return value === cond;
}

const matches = (row: Row, where: Row = {}) => Object.entries(where).every(([k, cond]) => matchValue(row[k], cond));

function sortRows(rows: Row[], orderBy?: Row): Row[] {
  if (!orderBy) return rows;
  const [[key, dir]] = Object.entries(orderBy);
  return [...rows].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
}

class Table {
  rows: Row[] = [];
  constructor(private readonly defaults: () => Row) {}

  async create({ data }: { data: Row }) {
    const row = { id: randomUUID(), ...this.defaults(), ...data };
    this.rows.push(row);
    return { ...row };
  }
  async createMany({ data }: { data: Row[] }) {
    for (const d of data) await this.create({ data: d });
    return { count: data.length };
  }
  async findUnique({ where }: { where: Row }) {
    const row = this.rows.find((r) => matches(r, where));
    return row ? { ...row } : null;
  }
  async findFirst({ where, orderBy }: { where?: Row; orderBy?: Row }) {
    const row = sortRows(this.rows.filter((r) => matches(r, where)), orderBy)[0];
    return row ? { ...row } : null;
  }
  async findMany({ where, orderBy, take }: { where?: Row; orderBy?: Row; take?: number } = {}) {
    const rows = sortRows(this.rows.filter((r) => matches(r, where)), orderBy);
    return (take ? rows.slice(0, take) : rows).map((r) => ({ ...r }));
  }
  async count({ where }: { where?: Row } = {}) {
    return this.rows.filter((r) => matches(r, where)).length;
  }
  async updateMany({ where, data }: { where: Row; data: Row }) {
    const hit = this.rows.filter((r) => matches(r, where));
    for (const r of hit) Object.assign(r, data);
    return { count: hit.length };
  }
}

export class FakePrisma {
  benchmark = new Table(() => ({
    status: 'queued',
    spentUsd: 0,
    summary: null,
    errorMessage: null,
    startedAt: null,
    completedAt: null,
    createdAt: new Date(),
  }));
  benchmarkTrial = new Table(() => ({
    status: 'pending',
    verdict: null,
    failureReason: null,
    outcome: null,
    costUsd: null,
    costKnown: true,
    durationMs: null,
    timeToFirstTextMs: null,
    llmCalls: null,
    promptTokens: null,
    completionTokens: null,
    retrievalRecall: null,
    guards: null,
    startedAt: null,
    completedAt: null,
  }));
  auditEvent = new Table(() => ({}));
  /** The person who started a benchmark: an active administrator, unless a test replaces it. */
  user = { findUnique: async ({ where }: { where: { id: string } }): Promise<unknown> => ({ id: where.id, isActive: true, userRoles: [{ role: { name: 'admin' } }] }) };
  /** Serialises `$transaction` callbacks like the advisory lock does. */
  private chain: Promise<unknown> = Promise.resolve();

  async $executeRaw() {
    return 0;
  }
  $transaction<T>(fn: (tx: this) => Promise<T>): Promise<T> {
    const run = this.chain.then(() => fn(this));
    this.chain = run.catch(() => undefined);
    return run;
  }
}
