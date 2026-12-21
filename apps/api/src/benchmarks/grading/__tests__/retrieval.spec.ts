import { extractReferenceTables, retrievalRecall, retrievedTablesFromEvents, tableKey } from '../retrieval';
import { loadQuestions, referencedTables } from '../../suites/questions';
import { KNECTA_FIXTURE_PACK } from '../../packs/knecta-fixture/pack';
import { packFilePath } from '../../suites/suite-registry';
import { FIXTURE_SCHEMA } from '../../packs/knecta-fixture/data';
import { computeRunMetrics } from '../metrics';
import { TimedEvent } from '../types';

const QUESTIONS_PATH = packFilePath(KNECTA_FIXTURE_PACK, 'questions');

describe('extractReferenceTables', () => {
  it('reads FROM and JOIN targets, qualified or not, quoted or not', () => {
    const sql = `
      SELECT c.name, SUM(o.amount)
      FROM knecta_bench.orders o
      JOIN "knecta_bench"."Customers" c ON c.id = o.customer_id
      LEFT JOIN regions r ON r.id = c.region_id`;
    expect(extractReferenceTables(sql)).toEqual(['customers', 'orders', 'regions']);
  });

  it('ignores CTE names, subqueries and FROM inside EXTRACT / IS DISTINCT FROM', () => {
    const sql = `
      WITH monthly AS (
        SELECT EXTRACT(MONTH FROM order_date) AS m, SUM(amount) AS s FROM knecta_bench.orders GROUP BY 1
      ), ranked AS (SELECT * FROM monthly)
      SELECT * FROM ranked JOIN (SELECT 1 AS x) t ON TRUE
      WHERE m IS DISTINCT FROM 3`;
    expect(extractReferenceTables(sql)).toEqual(['orders']);
  });

  it('returns nothing for empty input', () => {
    expect(extractReferenceTables(undefined)).toEqual([]);
    expect(extractReferenceTables('')).toEqual([]);
  });

  it('agrees with the schema-qualified scan on every benchmark question', () => {
    for (const q of loadQuestions(QUESTIONS_PATH).filter((x) => x.referenceSql)) {
      expect({ id: q.id, tables: extractReferenceTables(q.referenceSql) }).toEqual({
        id: q.id,
        tables: referencedTables(q.referenceSql!, FIXTURE_SCHEMA),
      });
    }
  });
});

describe('retrievedTablesFromEvents', () => {
  const at = 0;

  it('reads the context pack datasets (source and name)', () => {
    const events: TimedEvent[] = [
      {
        at,
        event: {
          type: 'discovery_complete',
          matchedDatasets: [{ name: 'orders', score: 1 }],
          packDatasets: [
            { name: 'orders', source: 'knecta_bench.orders', role: 'candidate' },
            { name: 'order_lines', source: 'knecta_bench.order_items', role: 'bridge' },
          ],
        },
      },
    ];
    expect(retrievedTablesFromEvents(events)).toEqual(['order_items', 'order_lines', 'orders']);
  });

  it('falls back to matchedDatasets for older agents', () => {
    const events: TimedEvent[] = [
      { at, event: { type: 'discovery_complete', matchedDatasets: [{ name: 'Customers', score: 0.9 }] } },
    ];
    expect(retrievedTablesFromEvents(events)).toEqual(['customers']);
  });

  it('is filled in by computeRunMetrics', () => {
    const events: TimedEvent[] = [
      { at: 1, event: { type: 'discovery_start' } },
      { at: 2, event: { type: 'discovery_complete', packDatasets: [{ name: 'stores', source: 's.stores' }] } },
    ];
    const m = computeRunMetrics({ events, startedAt: 0, endedAt: 3 });
    expect(m.retrievedTables).toEqual(['stores']);
    expect(m.retrievalRecall).toBeNull();
  });
});

describe('retrievalRecall', () => {
  it('is the share of reference tables retrieved', () => {
    expect(retrievalRecall(['customers', 'orders'], ['orders', 'stores'])).toBe(0.5);
    expect(retrievalRecall(['orders'], ['knecta_bench.orders'])).toBe(1);
    expect(retrievalRecall(['orders'], [])).toBe(0);
  });

  it('is null without reference tables', () => {
    expect(retrievalRecall([], ['orders'])).toBeNull();
  });

  it('compares by the last name component, case-insensitively', () => {
    expect(tableKey('"Bench"."Orders"')).toBe('orders');
  });
});
