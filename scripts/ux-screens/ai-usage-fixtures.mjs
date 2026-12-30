// AI usage (AIU.9, #996): `/ai-usage/*` in the shapes of apps/web/src/types/aiUsage.ts,
// with the figures of the mocks in docs/ux/mocks/ai-usage. Invented people.
const DAY = 86_400_000;
const TYPES = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningTokens', 'embeddingTokens'];
/** How busy each of the last 30 days was, oldest first. */
const SHAPE = [79, 100, 20, 14, 63, 67, 32, 41, 85, 24, 17, 74, 97, 61, 31, 58, 20, 14, 42, 88, 89, 57, 68, 26, 19, 28, 53, 73, 45, 46];

/** Tokens per type in millions, calls. */
const totals = (millions, calls) => {
  const row = Object.fromEntries(TYPES.map((type, i) => [type, Math.round(millions[i] * 1e6)]));
  return { ...row, totalTokens: TYPES.reduce((sum, type) => sum + row[type], 0), calls };
};

/** Models as registered (MDL.9, #1395; `adminLlmProviders` of web.mjs); the embedding model is not one. */
const REGISTERED = {
  'claude-sonnet': { displayName: 'Claude Sonnet', providerName: 'Anthropic' },
  'claude-haiku': { displayName: 'Claude Haiku', providerName: 'Anthropic' },
  'gpt-main': { displayName: 'GPT', providerName: 'Azure OpenAI, Europe' },
};

const PEOPLE = [
  ['u-3', 'ana.jimenez@example.com', 'Ana Jiménez', totals([5.21, 3.94, 1.52, 0.79, 0.36], 2140), 1_620_000, 2_000_000],
  ['u-2', 'daniel.rojas@example.com', 'Daniel Rojas', totals([4.12, 2.81, 1.18, 0.61, 0.47], 1655), 412_300, null],
  ['u-6', 'paola.vargas@example.com', 'Paola Vargas', totals([3.31, 2.38, 0.89, 0.52, 0.28], 1302), 2_004_100, 2_000_000],
  ['u-5', 'javier.castillo@example.com', 'Javier Castillo', totals([2.58, 1.72, 0.81, 0.39, 0.31], 988), 224_800, 5_000_000],
  ['u-1', 'maria.lopez@example.com', 'María López', totals([2.13, 1.29, 0.58, 0.31, 0.22], 760), 348_000, 1_000_000],
  ['u-7', 'tomas.guerrero@example.com', 'Tomás Guerrero', totals([1.51, 0.98, 0.42, 0.21, 0.17], 541), 0, null],
];
const ALL = totals([21.63, 14.88, 6.32, 3.08, 2.29], 8912);
const stateOf = (used, limit) => (limit === null ? 'none' : used >= limit ? 'reached' : used >= limit * 0.8 ? 'warning' : 'ok');

export function aiUsageFixtures(now) {
  const budgetOf = (used, limit) => ({
    limit, source: limit === null ? 'none' : 'user', used, remaining: limit === null ? null : Math.max(0, limit - used),
    resetsAt: new Date(new Date(now).setUTCHours(24, 0, 0, 0)).toISOString(), warnAtPercent: 80, state: stateOf(used, limit),
  });
  /** `today` and `capped` (a day at the cap) are shares of all tokens; the other days share the rest. */
  const byDay = (of, today, capped = null) => {
    const fixed = (i) => (today !== undefined && i === SHAPE.length - 1 ? today : capped !== null && i === 7 ? capped : null);
    const parts = SHAPE.reduce((a, b, i) => (fixed(i) === null ? a + b : a), 0);
    const left = 1 - SHAPE.reduce((a, _, i) => a + (fixed(i) ?? 0), 0);
    return SHAPE.map((part, i) => {
      const share = fixed(i) ?? (part / parts) * left;
      const day = totals(TYPES.map((type) => (of[type] * share) / 1e6), Math.round(of.calls * share));
      return { date: new Date(now - (SHAPE.length - 1 - i) * DAY).toISOString().slice(0, 10), ...day };
    });
  };
  const figures = (of, features, models, previousTotalTokens, days = byDay(of)) => {
    return {
      from: days[0].date, to: days.at(-1).date, historyStartsOn: null, totals: of, previousTotalTokens, byDay: days,
      byFeature: features.map(([feature, millions, calls]) => ({ feature, calls, totalTokens: Math.round(millions * 1e6), countsTowardCap: feature !== 'benchmarks' })),
      byModel: models.map(([provider, model, kind, millions, calls]) => ({ provider, model, ...(REGISTERED[model] ?? { displayName: null, providerName: null }), kind, calls, totalTokens: Math.round(millions * 1e6) })),
    };
  };

  const summary = (q) => {
    const found = PEOPLE.find(([id]) => id === q.get('userId'));
    const rest = { activeUsers: 6, totalUsers: 7, capsToday: { reached: 1, warning: 1 } };
    if (!found) {
      return {
        ...figures(ALL, [
          ['data_agent', 21.42, 4210], ['semantic_model_generation', 12.91, 1720], ['benchmarks', 4.83, 890], ['ontology_build', 3.62, 1204],
          ['deep_research', 2.94, 512], ['semantic_model_suggestions', 1.58, 268], ['business_search', 0.9, 108],
        ], [
          ['anthropic', 'claude-sonnet', 'chat', 27.31, 4830], ['azure_openai', 'gpt-main', 'chat', 11.68, 1916],
          ['anthropic', 'claude-haiku', 'chat', 6.92, 1302], ['openai', 'text-embedding-3-large', 'embedding', 2.29, 864],
        ], 43_100_000),
        ...rest, person: null,
      };
    }
    const [userId, email, displayName, of, used, limit] = found;
    const atCap = stateOf(used, limit) === 'reached';
    const part = of.totalTokens / 1e6;
    return {
      ...figures(of, [
        ['data_agent', part * 0.7, Math.round(of.calls * 0.7)], ['semantic_model_generation', part * 0.2, Math.round(of.calls * 0.2)],
        ['business_search', part * 0.06, Math.round(of.calls * 0.06)], ['semantic_model_suggestions', part * 0.04, Math.round(of.calls * 0.04)],
      ], [
        ['anthropic', 'claude-sonnet', 'chat', part * 0.72, Math.round(of.calls * 0.7)], ['azure_openai', 'gpt-main', 'chat', part * 0.24, Math.round(of.calls * 0.2)],
        ['openai', 'text-embedding-3-large', 'embedding', part * 0.04, Math.round(of.calls * 0.1)],
      ], Math.round(of.totalTokens * 1.08), byDay(of, used / of.totalTokens, atCap ? (limit * 1.003) / of.totalTokens : null)),
      ...rest, person: { userId, email, displayName, budget: budgetOf(used, limit), daysAtCap: atCap ? 2 : 0 },
    };
  };

  /** `GET /ai-usage/me`, in Ana's figures: the last `n` days, of 90 at most. */
  const mine = (n, used, limit) => {
    const of = PEOPLE[0][3];
    const back = (days, by) => days.map((day) => ({ ...day, date: new Date(Date.parse(day.date) - by * DAY).toISOString().slice(0, 10) }));
    const before = byDay(of);
    const days = [...back(before, 60), ...back(before, 30), ...byDay(of, used / of.totalTokens)].slice(-n);
    const sum = totals(TYPES.map((type) => days.reduce((all, day) => all + day[type], 0) / 1e6), days.reduce((all, day) => all + day.calls, 0));
    const share = (part) => [(sum.totalTokens / 1e6) * part, Math.round(sum.calls * part)];
    return {
      ...figures(sum, [['data_agent', ...share(0.66)], ['semantic_model_generation', ...share(0.24)], ['semantic_model_suggestions', ...share(0.1)]], [
        ['anthropic', 'claude-sonnet', 'chat', ...share(0.72)], ['azure_openai', 'gpt-main', 'chat', ...share(0.25)], ['openai', 'text-embedding-3-large', 'embedding', ...share(0.03)],
      ], Math.round(sum.totalTokens * 0.91), days),
      // 2 h 14 min left, whenever the shot is taken.
      budget: { ...budgetOf(used, limit), resetsAt: new Date(now + 134 * 60_000).toISOString() },
    };
  };
  const daysOf = (q) => Math.round((Date.parse(q.get('to')) - Date.parse(q.get('from'))) / DAY) + 1;

  return {
    /** The own page of a person with this budget: near the cap, at it, or with none. */
    respondMine: (used, limit) => (method, path) => {
      const [p, search = ''] = path.replace(/^\/api/, '').split('?');
      return method === 'GET' && p === '/ai-usage/me' ? mine(daysOf(new URLSearchParams(search)), used, limit) : undefined;
    },
    respond(path) {
      const [p, search = ''] = path.replace(/^\/api/, '').split('?');
      if (p === '/ai-usage/summary') return summary(new URLSearchParams(search));
      if (p === '/ai-usage/users') {
        const items = PEOPLE.map(([userId, email, displayName, of, used, limit]) => ({ ...of, userId, email, displayName, today: { used, limit, state: stateOf(used, limit) } }));
        // What nobody started, or a deleted account did.
        const known = totals(TYPES.map((type) => items.reduce((sum, row) => sum + row[type], 0) / 1e6), items.reduce((sum, row) => sum + row.calls, 0));
        const rest = Object.fromEntries(Object.keys(ALL).map((key) => [key, ALL[key] - known[key]]));
        items.push({ ...rest, userId: null, email: null, displayName: null, today: { used: 0, limit: null, state: 'none' } });
        return { items, total: items.length, page: 1, pageSize: 25, totalPages: 1 };
      }
      if (p === '/ai-usage/me/budget') return budgetOf(348_000, 1_000_000);
      const person = p.match(/^\/ai-usage\/users\/([^/]+)\/budget$/);
      if (person) {
        const found = PEOPLE.find(([id]) => id === person[1]);
        return budgetOf(found?.[4] ?? 0, found?.[5] ?? null);
      }
      return undefined;
    },
  };
}
