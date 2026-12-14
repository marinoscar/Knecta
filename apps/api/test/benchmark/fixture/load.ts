/**
 * One-command fixture load: creates the benchmark database if missing and
 * (re)creates schema `knecta_bench` with the seed data.
 *
 *   npm run benchmark:fixture
 *
 * Uses POSTGRES_HOST/PORT/USER/PASSWORD/SSL and BENCHMARK_DB_NAME
 * (default knecta_benchmark).
 */
import 'dotenv/config';
import { loadFixture, warehouseConfigFromEnv } from '../lib/warehouse';

async function main(): Promise<void> {
  if (!process.env.POSTGRES_HOST) {
    console.error('POSTGRES_HOST is not set. The fixture needs a PostgreSQL server (see docs/TESTING.md, "Data Agent benchmark").');
    process.exit(2);
  }
  const cfg = warehouseConfigFromEnv();
  await loadFixture(cfg, (m) => console.log(m));
  console.log(`Fixture ready in database "${cfg.database}", schema "knecta_bench".`);
}

main().catch((err) => {
  console.error(`Fixture load failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
