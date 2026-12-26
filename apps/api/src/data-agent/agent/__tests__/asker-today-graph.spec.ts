/**
 * #1160: the asker's day through the real Standard graph: every prompt that
 * dates the question gets the line of its kind and never the zone's name, and
 * a stored range is read on the day of the same zone.
 */
import { dump } from 'js-yaml';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import { todayLine } from '../prompts/output-rules.prompt';
import { analytical, answer, buildPack, grounding, planOf, queriesOf, routerQuery, simple } from './shop-world.fixture';

const TODAY = '2026-10-08';
const ZONE = 'Asia/Tokyo';
const QUESTION = 'Total amount of the orders of each customer';
const SQL = `SELECT o.customer_id, SUM(o.amount) AS total FROM public.orders o WHERE o.order_date >= DATE '2026-10-07' GROUP BY o.customer_id`;

async function ask(state: Record<string, unknown>, over: { ranges?: ContextPack['timeRanges']; replies?: Parameters<typeof answer>[0]['replies'] } = {}) {
  const { service, resolver } = grounding();
  const pack = await buildPack(service, QUESTION);
  pack.datasets = pack.datasets.map((d) =>
    d.name === 'orders'
      ? {
          ...d,
          yaml: dump({
            name: 'orders',
            source: 'public.orders',
            fields: ['id', 'customer_id', 'amount', 'order_date'].map((name) => ({
              name,
              expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] },
              ...(name === 'order_date' ? { dimension: { is_time: true }, ai_context: { data_type: 'date' } } : {}),
            })),
          }),
        }
      : d,
  );
  return answer({
    question: QUESTION,
    pack: { ...pack, timeRanges: over.ranges ?? [] },
    resolver,
    replies: over.replies ?? { route: simple(routerQuery({ sql: SQL })), text: 'Nothing was sold.' },
    rows: [],
    state: { today: TODAY, ...state },
  });
}

it('puts the line of a day that differs from UTC in the router, planner and SQL builder prompts, without the zone', async () => {
  const run = await ask(
    { todayKind: 'local_differs', todayZone: ZONE },
    { replies: { route: analytical(), plan: planOf(['orders']), queries: queriesOf({ sql: SQL, datasets: ['orders'] }), text: 'Nothing was sold.' } },
  );
  const line = todayLine(TODAY, 'local_differs');
  for (const purpose of ['route', 'plan_generation', 'query_generation']) {
    const call = run.calls.find((c) => c.purpose === purpose);
    expect({ purpose, found: call?.messages.join('\n').split(line).length }).toEqual({ purpose, found: 2 });
  }
  const prompts = run.calls.flatMap((c) => c.messages).join('\n');
  expect(prompts).not.toContain('Tokyo');
  expect(prompts).not.toContain('(UTC)');
});

describe('a stored range read at 20:00 UTC of the day before', () => {
  // In Tokyo that read is of today, so nothing newer can have arrived; in UTC it is of yesterday
  const ranges = [{ dataset: 'orders', field: 'order_date', min: '2023-01-02', max: '2026-10-06', refreshedAt: '2026-10-07T20:00:00.000Z' }];

  it('counts as read today in the zone ahead', async () => {
    const run = await ask({ todayKind: 'local_differs', todayZone: ZONE }, { ranges });
    expect(run.state.stepResults[0].periodCoverage).toMatchObject({ overlap: 'none' });
  });

  it('counts as read yesterday in UTC', async () => {
    const run = await ask({}, { ranges });
    expect(run.state.stepResults[0].periodCoverage).toMatchObject({ overlap: 'inconclusive', filters: [{ reason: 'range_outdated', readOn: '2026-10-07' }] });
  });
});
