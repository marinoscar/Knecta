/**
 * The built-in pack the command-line benchmark runs (BM.3, #240). The pack
 * lives in the product, `src/benchmarks/packs/knecta-fixture/`; this file only
 * names its files for the runner, the loaders and the offline specs.
 */
import { KNECTA_FIXTURE_PACK } from '../../../src/benchmarks/packs/knecta-fixture/pack';
import { packFilePath } from '../../../src/benchmarks/suites/suite-registry';

export const FIXTURE_PACK = KNECTA_FIXTURE_PACK;
export const QUESTIONS_PATH = packFilePath(FIXTURE_PACK, 'questions');
export const VERIFIED_QUERIES_PATH = packFilePath(FIXTURE_PACK, 'verifiedQueries');
export const VALUE_PHRASES_PATH = packFilePath(FIXTURE_PACK, 'valuePhrases');
export const SCHEMA_SQL_PATH = packFilePath(FIXTURE_PACK, 'schema');
