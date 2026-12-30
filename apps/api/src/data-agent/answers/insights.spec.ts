import {
  buildInsights,
  countVerifiedQueriesByDataset,
  isoWeekStart,
  median,
  refusalTopics,
  type InsightsAnswerRow,
  type InsightsOptions,
  type InsightsRating,
} from './insights';

const at = (iso: string) => new Date(iso);
const day = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Monday 2026-11-30 to the end of Sunday 2026-12-20: three ISO weeks. */
const PERIOD = { from: at('2026-11-30T00:00:00Z'), to: at('2026-12-21T00:00:00Z') };

function options(over: Partial<InsightsOptions> = {}): InsightsOptions {
  return { period: PERIOD, truncated: false, verifiedQueries: 0, verifiedQueriesByDataset: null, ...over };
}

function row(over: Partial<InsightsAnswerRow> = {}): InsightsAnswerRow {
  return {
    userId: 'user-1',
    createdAt: at('2026-12-09T12:00:00Z'),
    status: 'complete',
    hasError: false,
    cannotAnswer: null,
    evidenceDatasets: ['orders'],
    provider: 'openai',
    model: 'model-a',
    modelName: null,
    durationMs: 1000,
    tokensTotal: 100,
    verified: false,
    savable: true,
    ratings: [],
    ...over,
  };
}

function up(over: Partial<InsightsRating> = {}): InsightsRating {
  return { rating: 'up', reason: null, reviewStatus: 'none', updatedAt: at('2026-12-09T13:00:00Z'), ...over };
}
const down = (over: Partial<InsightsRating> = {}): InsightsRating => up({ rating: 'down', reason: 'wrong_number', ...over });

const refused = (cannotAnswer: unknown, over: Partial<InsightsAnswerRow> = {}) =>
  row({ cannotAnswer, evidenceDatasets: null, ...over });

describe('buildInsights', () => {
  it('returns zeros, nulls and every week for an empty period', () => {
    expect(buildInsights([], options({ verifiedQueries: 4 }))).toEqual({
      period: { from: '2026-11-30T00:00:00.000Z', to: '2026-12-21T00:00:00.000Z' },
      timeZone: 'UTC',
      truncated: false,
      totals: {
        answers: 0,
        rated: 0,
        helpful: 0,
        notRight: 0,
        openReviews: 0,
        toVerify: 0,
        verifiedQueries: 4,
        medianDurationMs: null,
        tokensPerAnswer: null,
        tokensTotal: 0,
      },
      outcomes: { answer: 0, clarification: 0, cannot_answer: 0, error: 0, stopped: 0 },
      weekly: [
        { weekStart: '2026-11-30', helpful: 0, notRight: 0 },
        { weekStart: '2026-12-07', helpful: 0, notRight: 0 },
        { weekStart: '2026-12-14', helpful: 0, notRight: 0 },
      ],
      reasons: [
        { reason: 'wrong_number', count: 0 },
        { reason: 'wrong_data', count: 0 },
        { reason: 'misunderstood', count: 0 },
        { reason: 'incomplete', count: 0 },
        { reason: 'other', count: 0 },
      ],
      datasets: [],
      models: [],
      cannotAnswer: [],
    });
  });

  it('passes truncated and the verified query count on', () => {
    const out = buildInsights([row()], options({ truncated: true, verifiedQueries: 7 }));
    expect(out.truncated).toBe(true);
    expect(out.totals.verifiedQueries).toBe(7);
  });

  describe('totals', () => {
    it('counts answers, not ratings, and any down wins', () => {
      const { totals } = buildInsights([row({ ratings: [up(), down(), up()] }), row({ ratings: [up(), up()] }), row()], options());
      expect(totals).toMatchObject({ answers: 3, rated: 2, helpful: 1, notRight: 1 });
    });

    it('counts an answer with an open review once', () => {
      const { totals } = buildInsights(
        [
          row({ ratings: [down({ reviewStatus: 'open' }), down({ reviewStatus: 'open' })] }),
          row({ ratings: [down({ reviewStatus: 'resolved' })] }),
        ],
        options(),
      );
      expect(totals.openReviews).toBe(1);
    });

    it('counts to verify: helpful answers with outcome answer that are not verified', () => {
      const { totals } = buildInsights(
        [
          row({ ratings: [up()] }),
          row({ ratings: [up()], verified: true }),
          row({ ratings: [up(), down()] }),
          row(),
          refused({ reason: 'no_matching_data' }, { ratings: [up()] }),
        ],
        options(),
      );
      expect(totals.toVerify).toBe(1);
    });

    it('leaves out of to verify a helpful answer that cannot be saved, such as a Deep research report (#1061)', () => {
      const helpful = { ratings: [up()] };
      // A standard answer that ran SQL: `savable` is true
      const standard = row(helpful);
      // A Deep research report, an answer whose verification failed or that read several connections: `savable` is false
      const report = row({ ...helpful, savable: false });
      expect(buildInsights([standard, report], options()).totals).toMatchObject({ answers: 2, helpful: 2, toVerify: 1 });
      expect(buildInsights([report], options()).totals).toMatchObject({ helpful: 1, toVerify: 0 });
      // Verified already: not to verify, savable or not
      expect(buildInsights([row({ ...helpful, verified: true }), row({ ...helpful, verified: true, savable: false })], options()).totals.toVerify).toBe(0);
    });

    it('takes medians and averages over recorded values only', () => {
      const { totals } = buildInsights(
        [
          row({ durationMs: 1000, tokensTotal: 100 }),
          row({ durationMs: 9000, tokensTotal: 301 }),
          row({ durationMs: null, tokensTotal: null }),
          row({ durationMs: 'soon', tokensTotal: { total: 5 } }),
          row({ durationMs: Number.NaN, tokensTotal: -1 }),
          // The agent writes 0 when the provider reported no usage
          row({ durationMs: undefined, tokensTotal: 0 }),
        ],
        options(),
      );
      expect(totals).toMatchObject({ answers: 6, medianDurationMs: 5000, tokensPerAnswer: 201, tokensTotal: 401 });
    });
  });

  it('derives the outcomes as diagnostics does', () => {
    const { outcomes } = buildInsights(
      [
        row(),
        row({ status: 'clarification_needed' }),
        row({ status: 'failed', cannotAnswer: { reason: 'read_only' } }),
        row({ status: 'cancelled' }),
        row({ hasError: true }),
        refused({ reason: 'read_only' }, { hasError: true }),
      ],
      options(),
    );
    expect(outcomes).toEqual({ answer: 1, clarification: 1, cannot_answer: 1, error: 2, stopped: 1 });
  });

  describe('weekly', () => {
    it('cuts weeks at Monday 00:00 UTC', () => {
      const { weekly } = buildInsights(
        [
          row({ createdAt: at('2026-12-06T23:59:59.999Z'), ratings: [up()] }),
          row({ createdAt: at('2026-12-07T00:00:00.000Z'), ratings: [down()] }),
          // Already Monday in UTC, still Sunday in Costa Rica
          row({ createdAt: at('2026-12-13T20:00:00-06:00'), ratings: [up(), up()] }),
        ],
        options(),
      );
      expect(weekly).toEqual([
        { weekStart: '2026-11-30', helpful: 1, notRight: 0 },
        { weekStart: '2026-12-07', helpful: 0, notRight: 1 },
        { weekStart: '2026-12-14', helpful: 1, notRight: 0 },
      ]);
    });

    it('cuts weeks on the Monday of the zone: late on a Sunday local time counts in that week', () => {
      // Sunday 2026-12-13 20:00 in Mexico City, Monday 02:00 in UTC
      const rows = [row({ createdAt: at('2026-12-14T02:00:00Z'), ratings: [up()] })];
      const period = { from: at('2026-11-30T06:00:00Z'), to: at('2026-12-21T06:00:00Z') };
      const local = buildInsights(rows, options({ period, timeZone: 'America/Mexico_City' }));
      expect(local.timeZone).toBe('America/Mexico_City');
      expect(local.weekly.map((w) => [w.weekStart, w.helpful])).toEqual([['2026-11-30', 0], ['2026-12-07', 1], ['2026-12-14', 0]]);
      expect(buildInsights(rows, options({ period })).weekly.map((w) => [w.weekStart, w.helpful])).toEqual([
        ['2026-11-30', 0],
        ['2026-12-07', 0],
        ['2026-12-14', 1],
        ['2026-12-21', 0],
      ]);
    });

    it('lists each week once across a clock change, east of UTC', () => {
      // Europe/Madrid goes forward on 2027-03-28; the period is its Monday 03-22 to Monday 04-05
      const period = { from: at('2027-03-21T23:00:00Z'), to: at('2027-04-04T22:00:00Z') };
      const rows = [row({ createdAt: at('2027-03-28T22:00:00Z'), ratings: [down()] })];
      const { weekly } = buildInsights(rows, options({ period, timeZone: 'Europe/Madrid' }));
      expect(weekly.map((w) => [w.weekStart, w.notRight])).toEqual([['2027-03-22', 0], ['2027-03-29', 1]]);
    });

    it('is unchanged without a time zone', () => {
      const rows = [row({ createdAt: at('2026-12-14T02:00:00Z'), ratings: [up()] })];
      expect(buildInsights(rows, options())).toEqual(buildInsights(rows, options({ timeZone: 'UTC' })));
      expect(buildInsights(rows, options()).timeZone).toBe('UTC');
    });

    it('uses the week of the answer, not of the rating', () => {
      const { weekly } = buildInsights(
        [row({ createdAt: at('2026-12-01T10:00:00Z'), ratings: [up({ updatedAt: at('2026-12-18T10:00:00Z') })] })],
        options(),
      );
      expect(weekly.map((w) => w.helpful)).toEqual([1, 0, 0]);
    });

    it('starts at the Monday of a period that begins mid-week and leaves out a week that begins at its end', () => {
      const period = { from: at('2026-12-03T15:00:00Z'), to: at('2026-12-14T00:00:00Z') };
      expect(buildInsights([], options({ period })).weekly.map((w) => w.weekStart)).toEqual(['2026-11-30', '2026-12-07']);
    });

    it('lists the week of a kept answer older than the period, without the empty weeks between', () => {
      const { weekly, totals } = buildInsights([row({ createdAt: at('2026-11-10T10:00:00Z'), ratings: [down()] })], options());
      expect(weekly.map((w) => [w.weekStart, w.notRight])).toEqual([
        ['2026-11-09', 1],
        ['2026-11-30', 0],
        ['2026-12-07', 0],
        ['2026-12-14', 0],
      ]);
      expect(weekly.reduce((n, w) => n + w.notRight, 0)).toBe(totals.notRight);
    });

    it('counts a kept answer of the week the period starts in once, in that week', () => {
      const period = { from: at('2026-12-03T15:00:00Z'), to: at('2026-12-14T00:00:00Z') };
      const { weekly } = buildInsights([row({ createdAt: at('2026-12-01T10:00:00Z'), ratings: [up()] })], options({ period }));
      expect(weekly.map((w) => [w.weekStart, w.helpful])).toEqual([['2026-11-30', 1], ['2026-12-07', 0]]);
    });

    it('lists no empty week for an empty period, only those of kept answers', () => {
      const end = at('2026-12-03T00:00:00Z');
      const period = { from: end, to: end };
      expect(buildInsights([], options({ period })).weekly).toEqual([]);
      const rows = ['2026-11-10T10:00:00Z', '2026-12-01T10:00:00Z'].map((t) => row({ createdAt: at(t), ratings: [up()] }));
      expect(buildInsights(rows, options({ period })).weekly.map((w) => [w.weekStart, w.helpful])).toEqual([['2026-11-09', 1], ['2026-11-30', 1]]);
    });

    it('lists a kept answer apart from a period too long to list every week', () => {
      const period = { from: at('2026-11-30T00:00:00Z'), to: at('9999-01-01T00:00:00Z') };
      const kept = row({ createdAt: at('2026-11-10T10:00:00Z'), ratings: [up()] });
      expect(buildInsights([kept], options({ period })).weekly.map((w) => w.weekStart)).toEqual(['2026-11-09']);
      expect(buildInsights([kept, row({ ratings: [up()] })], options({ period })).weekly.map((w) => w.weekStart)).toEqual(['2026-11-09', '2026-12-07']);
    });

    it('does not show weeks it has not read as zero when the answers were cut', () => {
      const rows = [row({ createdAt: at('2026-12-15T10:00:00Z') }), row({ createdAt: at('2026-12-08T10:00:00Z') })];
      expect(buildInsights(rows, options({ truncated: true })).weekly.map((w) => w.weekStart)).toEqual(['2026-12-07', '2026-12-14']);
    });

    it('stays small for an absurd period', () => {
      const period = { from: at('0001-01-01T00:00:00Z'), to: at('9999-01-01T00:00:00Z') };
      expect(buildInsights([], options({ period })).weekly).toEqual([]);
      const { weekly } = buildInsights([row({ ratings: [up()] })], options({ period }));
      expect(weekly).toEqual([{ weekStart: '2026-12-07', helpful: 1, notRight: 0 }]);
    });
  });

  it('lists the five reasons, most first, by the newest down of each answer', () => {
    const { reasons } = buildInsights(
      [
        row({ ratings: [down({ reason: 'incomplete' })] }),
        row({
          ratings: [
            down({ reason: 'other', updatedAt: at('2026-12-10T00:00:00Z') }),
            down({ reason: 'incomplete', updatedAt: at('2026-12-11T00:00:00Z') }),
            up({ updatedAt: at('2026-12-12T00:00:00Z') }),
          ],
        }),
        row({ ratings: [down({ reason: 'misunderstood' })] }),
        row({ ratings: [down({ reason: null })] }),
      ],
      options(),
    );
    expect(reasons).toEqual([
      { reason: 'incomplete', count: 2 },
      { reason: 'misunderstood', count: 1 },
      { reason: 'wrong_number', count: 0 },
      { reason: 'wrong_data', count: 0 },
      { reason: 'other', count: 0 },
    ]);
  });

  describe('datasets', () => {
    it('counts an answer with two datasets once under each', () => {
      const { datasets, totals } = buildInsights(
        [row({ evidenceDatasets: ['orders', 'customers', 'orders'], ratings: [up()] }), row({ ratings: [down()] }), row()],
        options({ verifiedQueriesByDataset: new Map([['orders', 2], ['customers', 0]]) }),
      );
      expect(datasets).toEqual([
        { dataset: 'orders', answers: 3, rated: 2, helpful: 1, verifiedQueries: 2 },
        { dataset: 'customers', answers: 1, rated: 1, helpful: 1, verifiedQueries: 0 },
      ]);
      expect(totals.answers).toBe(3);
    });

    it('has null verified queries for a dataset the model no longer has, or without the model', () => {
      expect(buildInsights([row()], options({ verifiedQueriesByDataset: new Map([['customers', 1]]) })).datasets[0].verifiedQueries).toBeNull();
      expect(buildInsights([row()], options()).datasets[0].verifiedQueries).toBeNull();
    });

    it('skips an answer with no evidence, or unreadable evidence', () => {
      const rows = [null, undefined, 'orders', {}, [1, null, '  ']].map((evidenceDatasets) => row({ evidenceDatasets }));
      expect(buildInsights(rows, options()).datasets).toEqual([]);
    });
  });

  describe('models', () => {
    it('groups by provider and default model, with their own figures', () => {
      const { models } = buildInsights(
        [
          row({ durationMs: 1000, tokensTotal: 100, ratings: [up()] }),
          row({ durationMs: 3000, tokensTotal: 200, ratings: [down()] }),
          row({ durationMs: 2000, tokensTotal: null }),
          row({ provider: 'azure', durationMs: null, tokensTotal: null }),
          row({ provider: 'azure', model: 'model-b' }),
        ],
        options(),
      );
      expect(models).toEqual([
        { provider: 'openai', model: 'model-a', modelName: null, answers: 3, rated: 2, helpful: 1, medianDurationMs: 2000, tokensPerAnswer: 150 },
        { provider: 'azure', model: 'model-a', modelName: null, answers: 1, rated: 0, helpful: 0, medianDurationMs: null, tokensPerAnswer: null },
        { provider: 'azure', model: 'model-b', modelName: null, answers: 1, rated: 0, helpful: 0, medianDurationMs: 1000, tokensPerAnswer: 100 },
      ]);
    });

    it('names the registered model when the answers of the row recorded one name', () => {
      const nameOf = (...names: unknown[]) => buildInsights(names.map((modelName) => row({ modelName })), options()).models.map((m) => m.modelName);
      expect(nameOf('Fast', null, 'Fast')).toEqual(['Fast']);
      expect(nameOf('Fast', 'Careful')).toEqual([null]);
      expect(nameOf(undefined, { name: 'Fast' })).toEqual([null]);
      expect(buildInsights([row({ model: null, modelName: 'Fast' })], options()).models[0].modelName).toBeNull();
    });

    it('puts the answers without a recorded model in one row with nulls', () => {
      const { models } = buildInsights(
        [row({ provider: null, model: null }), row({ provider: 'openai', model: undefined }), row({ provider: 3, model: { model: 'x' } })],
        options(),
      );
      expect(models).toHaveLength(1);
      expect(models[0]).toMatchObject({ provider: null, model: null, answers: 3 });
    });
  });

  describe('cannotAnswer', () => {
    it('has one row per missing concept, whatever its case and spaces, and counts people once', () => {
      const { cannotAnswer } = buildInsights(
        [
          refused({ reason: 'no_matching_data', missingConcepts: ['Shipping cost', 'shipping  cost', 'Returns'] }),
          refused({ reason: 'no_matching_data', missingConcepts: ['shipping cost'] }),
          refused({ reason: 'no_data_yet', missingConcepts: ['shipping cost'] }, { userId: 'user-2' }),
          refused({ reason: 'read_only' }),
        ],
        options(),
      );
      expect(cannotAnswer).toEqual([
        { topic: 'Shipping cost', kind: 'concept', questions: 3, people: 2 },
        { topic: 'Returns', kind: 'concept', questions: 1, people: 1 },
        { topic: 'read_only', kind: 'reason', questions: 1, people: 1 },
      ]);
    });

    it('keeps a concept apart from a reason of the same text', () => {
      const { cannotAnswer } = buildInsights([refused({ reason: 'x', missingConcepts: ['other'] }), refused({ reason: 'x' })], options());
      expect(cannotAnswer.map((c) => c.kind).sort()).toEqual(['concept', 'reason']);
    });

    it('counts only answers whose outcome is cannot_answer', () => {
      const cannotAnswer = { reason: 'no_matching_data', missingConcepts: ['Returns'] };
      expect(buildInsights([row({ status: 'failed', cannotAnswer }), row()], options()).cannotAnswer).toEqual([]);
    });
  });

  it('returns no refusal sentence, SQL, database error or piece of the question', () => {
    const MARK = 'MARKER_7f3';
    const out = buildInsights(
      [
        refused({ reason: `The generated query joined tables (${MARK}). No data was queried.`, detail: `join_check_failed: ${MARK}` }),
        refused({ reason: `The ontology does not contain ${MARK}`, missingDatasets: [MARK], availableDatasets: [MARK] }),
        refused({ reason: `The ontology declares no path ${MARK}`, missingJoins: [MARK] }),
        refused({ reason: `could not be resolved (${MARK})`, detail: MARK }),
        refused({ reason: MARK }),
        refused({ reason: 'no_matching_data', missingConcepts: [`${MARK} ${'and a long part of the question '.repeat(4)}`] }),
        refused(MARK),
      ],
      options(),
    );
    expect(JSON.stringify(out)).not.toContain(MARK);
    expect(out.cannotAnswer.map((c) => [c.topic, c.questions])).toEqual([
      ['other', 3],
      ['join_check_failed', 1],
      ['no_datasets', 1],
      ['no_join_path', 1],
      ['no_matching_data', 1],
    ]);
  });
});

describe('refusalTopics', () => {
  it('falls back to the business concepts that have no data yet', () => {
    expect(
      refusalTopics({ reason: 'no_data_yet', missingConcepts: [], concepts: [{ name: 'Refund', displayName: 'Refunds' }, { name: 'Visit' }, null] }),
    ).toEqual([
      { topic: 'Refunds', kind: 'concept' },
      { topic: 'Visit', kind: 'concept' },
    ]);
  });
});

describe('countVerifiedQueriesByDataset', () => {
  const datasets = [
    { name: 'orders', source: 'shop.sales.orders' },
    { name: 'customers', source: 'shop.sales.customers' },
    // A dataset from a query is named by its own name
    { name: 'best_customers', source: 'SELECT id FROM sales.customers' },
  ];

  it('counts a query once under each dataset it reads, with zeros for the others', () => {
    const counts = countVerifiedQueriesByDataset(
      [
        { sql: 'SELECT * FROM sales.orders o JOIN "sales"."customers" c ON c.id = o.customer_id' },
        { sql: 'SELECT count(*) FROM sales.orders UNION ALL SELECT count(*) FROM sales.orders' },
        { sql: 'SELECT 1' },
        { sql: "SELECT 'not closed" },
      ],
      datasets,
    );
    expect([...counts]).toEqual([['orders', 2], ['customers', 1], ['best_customers', 0]]);
  });

  it('counts a query dataset by its name', () => {
    expect(countVerifiedQueriesByDataset([{ sql: 'SELECT id FROM best_customers' }], datasets).get('best_customers')).toBe(1);
  });
});

describe('isoWeekStart', () => {
  it.each([
    ['2026-12-07T00:00:00Z', '2026-12-07'],
    ['2026-12-13T23:59:59.999Z', '2026-12-07'],
    ['2027-01-01T00:00:00Z', '2026-12-28'],
    ['2028-03-01T12:00:00Z', '2028-02-28'],
  ])('%s is in the week of %s', (time, monday) => {
    expect(day(isoWeekStart(at(time)))).toBe(monday);
  });

  it.each([
    ['2026-12-14T05:59:59Z', 'America/Mexico_City', '2026-12-07'],
    ['2026-12-14T06:00:00Z', 'America/Mexico_City', '2026-12-14'],
    ['2026-12-13T18:29:59Z', 'Asia/Kolkata', '2026-12-07'],
    ['2026-12-13T18:30:00Z', 'Asia/Kolkata', '2026-12-14'],
  ])('%s in %s is in the week of %s', (time, zone, monday) => {
    expect(day(isoWeekStart(at(time), zone))).toBe(monday);
  });
});

describe('median', () => {
  it('handles none, odd and even counts, and does not reorder its input', () => {
    const values = [9, 1, 5];
    expect(median([])).toBeNull();
    expect(median(values)).toBe(5);
    expect(median([1, 4])).toBe(3);
    expect(values).toEqual([9, 1, 5]);
  });
});
