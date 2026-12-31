/**
 * #1456: a few CI runs read the data gaps about ten times slower than usual,
 * cause unknown. This times the two statements of the list as they run and,
 * for a slow run only, prints what is needed to explain it.
 */
import type { Prisma } from '@prisma/client';
import { Client } from 'pg';
import { askedItemsSql, gapTotalsSql } from '../../src/data-agent/usage/data-gaps.sql';

const TABLES = ['data_agent_answer_usage', 'data_agent_answer_usage_elements'];
const PLAN_MODES = ['force_custom_plan', 'force_generic_plan'];
const LINE_MAX = 300;

type Statement = 'askedItems' | 'gapTotals';

export interface DataGapsRead {
  ms: number;
  /** Absent: the statement did not run in this read. */
  askedItems?: number;
  gapTotals?: number;
}

/** `prisma` is the client of the service that runs the statements. */
export function watchDataGaps(prisma: { $queryRaw: (...args: any[]) => any }) {
  // The text of each statement, from its own builder: the values do not change it
  const scope = { ontologyId: '', from: new Date(0), to: new Date(0) };
  const texts: Record<Statement, string> = { askedItems: askedItemsSql(scope).sql, gapTotals: gapTotalsSql(scope, []).sql };
  const last: Partial<Record<Statement, Prisma.Sql>> = {};
  let times: Omit<DataGapsRead, 'ms'> = {};

  const original = prisma.$queryRaw;
  const spy = jest.spyOn(prisma, '$queryRaw').mockImplementation(function (this: unknown, ...args: any[]) {
    const result = original.apply(this, args);
    const statement = (Object.keys(texts) as Statement[]).find((name) => texts[name] === args[0]?.sql);
    // Any other query is handed back untouched
    if (!statement) return result;
    last[statement] = args[0];
    const started = performance.now();
    return result.then((rows: unknown) => {
      times[statement] = performance.now() - started;
      return rows;
    });
  });

  return {
    /** The statement times since the last call. */
    take(): Omit<DataGapsRead, 'ms'> {
      const taken = times;
      times = {};
      return taken;
    },
    restore: (): void => void spy.mockRestore(),
    /** Prints one report. Never throws: the assertion of the test must be what fails. */
    async report(reads: readonly DataGapsRead[]): Promise<void> {
      const lines = ['data gaps were slow (#1456)', 'reads in the order they ran, in ms (read: askedItems, gapTotals):'];
      const ms = (value?: number) => value?.toFixed(0) ?? '-';
      reads.forEach((r, i) => lines.push(`  ${i + 1}. ${ms(r.ms)}: ${ms(r.askedItems)}, ${ms(r.gapTotals)}`));
      // Time limits: a report that hangs would end the test before its assertion
      const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5_000, statement_timeout: 10_000 });
      client.on('error', () => undefined);
      try {
        await client.connect();
        // Before EXPLAIN: the statistics as the slow reads left them
        const stats = await client.query(
          `SELECT now(), s.relname, c.reltuples, c.relpages, s.n_live_tup, s.n_dead_tup, s.n_mod_since_analyze,
             s.last_vacuum, s.last_autovacuum, s.last_analyze, s.last_autoanalyze, s.analyze_count, s.autoanalyze_count
           FROM pg_stat_user_tables s JOIN pg_class c ON c.oid = s.relid WHERE s.relname = ANY($1) ORDER BY s.relname`,
          [TABLES],
        );
        lines.push('table statistics:', ...stats.rows.map((row) => `  ${JSON.stringify(row)}`));
        const literal = (value: unknown): string =>
          Array.isArray(value) ? `ARRAY[${value.map(literal).join(',')}]` : client.escapeLiteral(value instanceof Date ? value.toISOString() : String(value));
        for (const statement of Object.keys(texts) as Statement[]) {
          const sql = last[statement];
          if (!sql) continue;
          // Prepared, so that a generic plan is a real one, with $n in it
          await client.query(`PREPARE ${statement} AS ${sql.text}`);
          for (const mode of PLAN_MODES) {
            await client.query(`SET plan_cache_mode = ${mode}`);
            const plan = await client.query(`EXPLAIN (ANALYZE, BUFFERS) EXECUTE ${statement}(${sql.values.map(literal).join(',')})`);
            lines.push(`${statement}, ${mode}:`);
            for (const row of plan.rows) {
              const line: string = row['QUERY PLAN'];
              lines.push(`  ${line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}... (${line.length} characters)` : line}`);
            }
          }
        }
      } catch (error) {
        lines.push(`the report is not complete: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        await client.end().catch(() => undefined);
        console.info(lines.join('\n'));
      }
    },
  };
}
