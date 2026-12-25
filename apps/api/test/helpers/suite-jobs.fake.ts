/** `benchmark_suite_jobs` in memory for unit specs: one row per install and slot, with what the job recorder reads and writes. */
export function fakeSuiteJobs() {
  const rows: any[] = [];
  let ids = 0;
  const table = {
    deleteMany: jest.fn(async ({ where }: any) => {
      const before = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i].installId === where.installId && rows[i].slot === where.slot) rows.splice(i, 1);
      return { count: before - rows.length };
    }),
    create: jest.fn(async ({ data }: any) => {
      const row = { id: `job-${++ids}`, updatedAt: new Date(), startedByUser: null, ...data };
      rows.push(row);
      return { ...row };
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const row = rows.find((r) => r.id === where.id);
      if (!row) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    }),
    findMany: jest.fn(async () => []),
  };
  /** The states of the steps of a job, by key. */
  const states = (slot = 'suite') => Object.fromEntries((rows.find((r) => r.slot === slot)?.steps ?? []).map((s: any) => [s.key, s.state]));
  return { rows, table, states };
}
