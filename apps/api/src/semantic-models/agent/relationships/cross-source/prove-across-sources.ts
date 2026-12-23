/**
 * The proof of a relationship between datasets of two sources (#645, design
 * record section 12). No warehouse sees both sides, so distinct key values are
 * read and compared in DuckDB:
 *
 *  1. A sample of the distinct keys of `from`, the same on each read.
 *  2. The keys of `to` that are in that sample, asked for by their MD5: two
 *     samples taken apart would barely overlap.
 *  3. Both lists in one in-memory DuckDB session, which counts the matches and
 *     is closed at once.
 *
 * The measures after that, and every threshold, are those of the proof inside
 * one source (`prove-relationship.ts`); the unit is the distinct sampled key,
 * not the row. A check that cannot run makes the outcome `inconclusive`, never
 * `passed`.
 *
 * Key values stay in this function: evidence holds counts, ratios and codes,
 * and an error is reduced to its reason code.
 */
import { createHash } from 'crypto';
import { TableSession, withLockedTables } from '../../../../connections/drivers/duckdb-tables';
import { KeyColumn, KeyReadRequest, KeyReadResult, KeyTable, MAX_HASHES_PER_READ } from '../../../../discovery/key-read-sql';
import type { IntegerRangeCounts, RelationshipProofRequest, UniquenessCounts } from '../../../../discovery/relationship-proof-sql';
import { withSourceColumns } from '../../../elements/source-columns';
import { byDataset } from '../../../sources/dataset-source';
import type { RunConnection } from '../../../sources/run-sources';
import type { OSIDataset } from '../../osi/types';
import type { TableProfile } from '../../profile/table-profile';
import {
  DECOY_MARGIN,
  DEFAULT_PROOF_TIMEOUT_MS,
  ProofCheckStatus,
  ProofReasonCode,
  ProofRunner,
  RelationshipProof,
  RelationshipProofEvidence,
  columnTypeOf,
  containmentFailure,
  declaredUnique,
  decoyResult,
  denseIntegerResult,
  pickDecoys,
  proofErrorReason,
  round4,
  typeFamily,
  unprovenReason,
  withProofTimeout,
} from '../prove-relationship';
import type { ProposedRelationship, RelationshipCardinality } from '../relationship-proposals';
import { KeyCoercion, isNumberKind, keyCoercions, keyColumnKind } from './key-columns';

/** Fewest distinct sampled keys that say anything. */
export const MIN_SAMPLED_KEYS = 20;

export type CrossSourceReasonCode = ProofReasonCode | 'sample_too_small' | 'unsupported_type' | 'duckdb_failed' | 'unknown_source';

type SharedEvidence = 'origin' | 'candidateSource' | 'nameEvidence' | 'columns' | 'uniqueness' | 'fromUnique' | 'decoys' | 'denseIntegers' | 'warehouseQueries' | 'ms';

/** Counts, ratios and codes: never a key value. */
export interface CrossSourceProofEvidence extends Pick<RelationshipProofEvidence, SharedEvidence> {
  kind: 'cross_source';
  engine: 'duckdb';
  /** `semanticModel.crossSource.sampleKeys` when the proof ran. */
  sampleLimit: number;
  /** Distinct `from` keys read; null when that read did not run. */
  sampledKeys: number | null;
  /** Those found in `to`. */
  matchedKeys: number | null;
  matchRate: number | null;
  coercions: KeyCoercion[];
  /** Match rate with leading zeros removed: a hint on a failed proof, never applied. */
  zeroPaddingMatchRate?: number;
}

export type CrossSourceProof = RelationshipProof<CrossSourceProofEvidence, CrossSourceReasonCode>;

/** The discovery calls of the proof (`DiscoveryService`). */
export interface CrossSourceProofRunner extends ProofRunner {
  readKeys(connectionId: string, database: string, request: KeyReadRequest): Promise<{ data: KeyReadResult }>;
  /** Types of columns whose document records none. */
  listColumns(connectionId: string, database: string, schema: string, table: string): Promise<{ data: { name: string; dataType: string }[] }>;
}

export interface CrossSourceProofOptions {
  datasets: OSIDataset[];
  profiles: TableProfile[];
  sampleKeys: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Runs one statement when its connection has a free place (generation). */
  schedule?: <T>(at: RunConnection, read: () => Promise<T>) => Promise<T>;
  /** Opens the DuckDB session; tests pass their own. */
  openSession?: () => Promise<TableSession>;
}

interface Side {
  at: RunConnection;
  dataset: OSIDataset;
  profile: TableProfile | undefined;
  schema: string;
  table: string;
  columns: string[];
}

class ProofStopped extends Error {
  constructor(readonly reason: CrossSourceReasonCode) {
    super(reason);
  }
}

const lc = (s: string) => s.trim().toLowerCase();
const md5 = (key: string) => createHash('md5').update(key, 'utf8').digest('hex');
const COLUMN_SEPARATOR = '\u001f';

function chunks<T>(list: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
}

/** Of the sampled keys, those that are among the found ones, counted in DuckDB. */
async function countMatches(sampled: string[], found: string[], openSession?: () => Promise<TableSession>): Promise<number> {
  const columns = [{ name: 'k', type: 'VARCHAR' }];
  try {
    return await withLockedTables(
      [
        { name: 'from_keys', columns, rows: sampled.map((k) => [k]) },
        { name: 'to_keys', columns, rows: found.map((k) => [k]) },
      ],
      async (session) => {
        const { rows } = await session.query('SELECT COUNT(*) FROM from_keys f WHERE EXISTS (SELECT 1 FROM to_keys t WHERE t.k = f.k)');
        return Number(rows[0][0]);
      },
      openSession,
    );
  } catch {
    // The text of a DuckDB error can quote a key
    throw new ProofStopped('duckdb_failed');
  }
}

function blankEvidence(r: ProposedRelationship, sampleKeys: number): CrossSourceProofEvidence {
  return {
    kind: 'cross_source',
    engine: 'duckdb',
    origin: r.origin,
    ...(r.candidateSource ? { candidateSource: r.candidateSource } : {}),
    nameEvidence: r.nameEvidence,
    columns: r.fromColumns.length,
    sampleLimit: sampleKeys,
    sampledKeys: null,
    matchedKeys: null,
    matchRate: null,
    coercions: [],
    uniqueness: { status: 'not_run' },
    fromUnique: null,
    decoys: { status: 'not_run', count: 0, requiredMargin: DECOY_MARGIN },
    denseIntegers: { status: 'not_run' },
    warehouseQueries: 0,
    ms: 0,
  };
}

/** The outcome of a relationship whose datasets do not tell which source they are in. */
export function unknownSourceProof(r: ProposedRelationship, sampleKeys: number): CrossSourceProof {
  return { checkStatus: 'inconclusive', reasonCode: 'unknown_source', fullyMatching: false, evidence: blankEvidence(r, sampleKeys) };
}

/**
 * Prove one relationship between two sources. The relationship names source
 * columns. Throws only when `signal` is aborted: a statement that cannot run
 * makes the outcome `inconclusive`.
 */
export async function proveAcrossSources(
  r: ProposedRelationship,
  at: { from: RunConnection; to: RunConnection },
  options: CrossSourceProofOptions,
  runner: CrossSourceProofRunner,
): Promise<CrossSourceProof> {
  const started = Date.now();
  const { signal, timeoutMs = DEFAULT_PROOF_TIMEOUT_MS, schedule = (_, read) => read() } = options;
  const evidence = blankEvidence(r, options.sampleKeys);

  const finish = (checkStatus: ProofCheckStatus, reasonCode?: CrossSourceReasonCode, cardinality?: RelationshipCardinality): CrossSourceProof => {
    evidence.ms = Date.now() - started;
    return {
      checkStatus,
      ...(reasonCode ? { reasonCode } : {}),
      ...(cardinality ? { cardinality } : {}),
      fullyMatching: checkStatus === 'passed' && evidence.matchedKeys === evidence.sampledKeys,
      evidence,
    };
  };

  const statement = async <T>(where: RunConnection, run: () => Promise<{ data: unknown }>): Promise<T> => {
    const out = await schedule(where, () => {
      signal?.throwIfAborted();
      evidence.warehouseQueries += 1;
      return withProofTimeout(timeoutMs, run);
    });
    return out.data as T;
  };
  const count = <T>({ at: where }: Side, request: RelationshipProofRequest) =>
    statement<T>(where, () => runner.runRelationshipProof(where.connectionId, where.database, request));
  const readKeys = <T extends KeyReadResult>({ at: where }: Side, request: KeyReadRequest) =>
    statement<T>(where, () => runner.readKeys(where.connectionId, where.database, request));

  /** How many of the keys with these hashes the columns of a table hold. */
  const countKeys = async (side: Side, table: KeyTable, hashes: string[], stripZeros = false): Promise<number> => {
    let total = 0;
    for (const part of chunks(hashes, MAX_HASHES_PER_READ)) {
      total += (await readKeys<{ count: number }>(side, { kind: 'lookup_count', table, hashes: part, ...(stripZeros ? { stripZeros } : {}) })).count;
    }
    return total;
  };

  const profileOf = byDataset(options.datasets, options.profiles);
  const sideOf = (name: string, where: RunConnection, table: Pick<Side, 'schema' | 'table' | 'columns'>): Side | null => {
    const stored = options.datasets.find((d) => d.name === name);
    if (!stored) return null;
    const dataset = withSourceColumns(stored);
    const known = new Set((dataset.fields ?? []).map((f) => lc(f.name)));
    if (!table.columns.every((c) => known.has(lc(c)))) return null;
    return { at: where, dataset, profile: profileOf(stored), ...table };
  };
  const from = sideOf(r.from, at.from, { schema: r.fromSchema, table: r.fromTable, columns: r.fromColumns });
  const to = sideOf(r.to, at.to, { schema: r.toSchema, table: r.toTable, columns: r.toColumns });
  if (!from || !to || r.fromColumns.length === 0 || r.fromColumns.length !== r.toColumns.length) return finish('failed', 'column_missing');

  /** The key columns of a side with their kinds; an unknown type is looked up in the catalog. */
  const keyTableOf = async (side: Side): Promise<KeyTable> => {
    const types = side.columns.map((c) => columnTypeOf(side.profile, side.dataset, c));
    if (types.includes(null)) {
      const live = await statement<{ name: string; dataType: string }[]>(side.at, () =>
        runner.listColumns(side.at.connectionId, side.at.database, side.schema, side.table),
      );
      side.columns.forEach((c, i) => (types[i] ??= live.find((l) => lc(l.name) === lc(c))?.dataType ?? null));
    }
    const columns = side.columns.map((name, i) => ({ name, kind: keyColumnKind(types[i]) }));
    if (columns.some((c) => c.kind === null)) throw new ProofStopped('unsupported_type');
    return { schema: side.schema, table: side.table, columns: columns as KeyColumn[] };
  };
  /** A float with a fraction is no key: its text differs between engines. */
  const refuseFractions = (table: KeyTable, keys: string[]) => {
    const floats = table.columns.flatMap((c, i) => (c.kind === 'float' ? [i] : []));
    if (floats.length > 0 && keys.some((k) => floats.some((i) => /[.e]/i.test(k.split(COLUMN_SEPARATOR)[i])))) {
      throw new ProofStopped('unsupported_type');
    }
  };
  const isUnique = async (side: Side): Promise<RelationshipProofEvidence['uniqueness']> => {
    if (declaredUnique(side.profile, side.columns, side.dataset)) return { status: 'declared' };
    const u = await count<UniquenessCounts>(side, { kind: 'uniqueness', schema: side.schema, table: side.table, columns: side.columns });
    return { status: u.rows > 0 && u.rows === u.distinct ? 'unique' : 'not_unique', keyRows: u.rows, keyDistinct: u.distinct };
  };

  try {
    const [fromKey, toKey] = [await keyTableOf(from), await keyTableOf(to)];
    const isComposite = r.fromColumns.length > 1;
    evidence.coercions = keyCoercions([...fromKey.columns, ...toKey.columns], isComposite);

    // 1. The sample, and which of its keys the other side holds
    const { keys: sampled } = await readKeys<{ keys: string[] }>(from, { kind: 'sample', table: fromKey, limit: options.sampleKeys });
    evidence.sampledKeys = sampled.length;
    if (sampled.length === 0) return finish('inconclusive', 'no_rows');
    refuseFractions(fromKey, sampled);
    if (sampled.length < MIN_SAMPLED_KEYS) return finish('inconclusive', 'sample_too_small');
    const hashes = sampled.map(md5);
    const found: string[] = [];
    for (const part of chunks(hashes, MAX_HASHES_PER_READ)) {
      found.push(...(await readKeys<{ keys: string[] }>(to, { kind: 'lookup', table: toKey, hashes: part })).keys);
    }
    refuseFractions(toKey, found);
    signal?.throwIfAborted();
    const matched = await countMatches(sampled, found, options.openSession);
    const rate = round4(matched / sampled.length);
    evidence.matchedKeys = matched;
    evidence.matchRate = rate;

    const failed = async (reason: CrossSourceReasonCode): Promise<CrossSourceProof> => {
      const hint = await zeroPaddingRate(sampled, fromKey, toKey, (keys) => countKeys(to, toKey, keys.map(md5), true));
      signal?.throwIfAborted();
      if (hint !== null) evidence.zeroPaddingMatchRate = hint;
      return finish('failed', reason);
    };
    const failure = containmentFailure(matched > 0, rate);
    if (failure) return await failed(failure);

    // 2. Better than chance: other columns of the target
    if (isComposite) {
      evidence.decoys = { ...evidence.decoys, status: 'skipped', reason: 'composite_key' };
    } else {
      const family = typeFamily(columnTypeOf(to.profile, to.dataset, to.columns[0]));
      const decoys = pickDecoys(to.dataset, to.profile, to.columns[0], family);
      if (decoys.length === 0) {
        evidence.decoys = { ...evidence.decoys, status: 'skipped', reason: 'no_decoy_columns' };
      } else {
        const shares: number[] = [];
        for (const name of decoys) {
          const kind = keyColumnKind(columnTypeOf(to.profile, to.dataset, name))!;
          shares.push((await countKeys(to, { ...toKey, columns: [{ name, kind }] }, hashes)) / sampled.length);
        }
        evidence.decoys = decoyResult(rate, shares);
        if (evidence.decoys.status === 'failed') return await failed('no_better_than_chance');
      }
    }

    // 3. The counts that each source gives for itself
    evidence.uniqueness = await isUnique(to);
    if (isComposite || [...fromKey.columns, ...toKey.columns].some((c) => c.kind !== 'integer')) {
      evidence.denseIntegers = { status: 'not_applicable' };
    } else {
      const range = (side: Side) =>
        count<IntegerRangeCounts>(side, { kind: 'integer_range', schema: side.schema, table: side.table, column: side.columns[0] });
      evidence.denseIntegers = denseIntegerResult(await range(from), await range(to));
    }
    evidence.fromUnique = (await isUnique(from)).status !== 'not_unique';

    const cardinality: RelationshipCardinality = evidence.fromUnique ? 'one_to_one' : 'many_to_one';
    const isSupported = r.origin === 'declared' || r.nameEvidence || r.candidateSource === 'context_link';
    const unproven = unprovenReason(evidence, evidence.uniqueness.status !== 'not_unique', isSupported);
    return unproven ? finish('inconclusive', unproven, cardinality) : finish('passed', undefined, cardinality);
  } catch (error) {
    signal?.throwIfAborted();
    return finish('inconclusive', error instanceof ProofStopped ? error.reason : proofErrorReason(error));
  }
}

/**
 * The match rate when leading zeros are left out, for a key that is a number
 * on one side and digits in text on the other; null when that does not apply
 * or cannot be read. It says why a proof failed and changes nothing.
 */
async function zeroPaddingRate(
  sampled: string[],
  from: KeyTable,
  to: KeyTable,
  countStripped: (keys: string[]) => Promise<number>,
): Promise<number | null> {
  if (from.columns.length !== 1 || isNumberKind(from.columns[0].kind) === isNumberKind(to.columns[0].kind)) return null;
  if (!sampled.every((k) => /^\d+$/.test(k))) return null;
  const stripped = [...new Set(sampled.map((k) => k.replace(/^0+/, '')))].filter((k) => k !== '');
  if (stripped.length === 0) return null;
  try {
    return round4((await countStripped(stripped)) / stripped.length);
  } catch {
    return null;
  }
}
