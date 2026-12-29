import { AgentStateType } from '../state';
import { DiscoveryService } from '../../../discovery/discovery.service';
import { ForeignKeyInfo } from '../../../connections/drivers/driver.interface';
import { RelationshipCandidate, OverlapEvidence, candidateEnds } from '../types/relationship-candidate';
import { SourceScope, TableKeys } from '../../sources/dataset-source';
import { generateFKCandidates } from '../utils/naming-heuristics';
import { provenUniqueCandidates } from '../utils/proven-unique-candidates';
import { withQueryJoins } from '../utils/query-join-candidates';
import { DEFAULT_MIN_FINGERPRINTS } from '../../../common/schemas/settings.schema';
import { joinsToTry } from '../../evidence/observed-usage';
import { SourceReads } from '../utils/source-reads';
import { connectionOfDataset } from '../../sources/run-sources';
import { Logger } from '@nestjs/common';
import { knectaValue } from '../osi/knecta-extensions';

const logger = new Logger('DiscoverRelationships');

/**
 * Detect audit/system columns that shouldn't count as "own" columns
 */
const AUDIT_COLUMNS = new Set([
  'id',
  'created_at',
  'updated_at',
  'created_by',
  'updated_by',
  'deleted_at',
  'deleted_by',
  'createdat',
  'updatedat',
  'createdby',
  'updatedby',
]);

/**
 * Convert explicit FK to RelationshipCandidate
 */
function explicitFKToCandidate(fk: ForeignKeyInfo & SourceScope): RelationshipCandidate {
  // Both ends of a declared key are in the source it was read from
  const source = fk.sourceKey || fk.database ? { sourceKey: fk.sourceKey, database: fk.database } : undefined;
  return {
    ...(source ? { fromSource: source, toSource: source } : {}),
    fromSchema: fk.fromSchema,
    fromTable: fk.fromTable,
    fromColumns: fk.fromColumns,
    toSchema: fk.toSchema,
    toTable: fk.toTable,
    toColumns: fk.toColumns,
    source: 'database_constraint',
    confidence: 'medium', // Will be updated after validation
    constraintName: fk.constraintName,
  };
}

/** The candidate, on both ends, is between tables of the datasets. */
function isBetweenDatasets(candidate: RelationshipCandidate, keys: TableKeys, tables: ReadonlySet<string>): boolean {
  return candidateEnds(candidate).every((end) => tables.has(keys.of(end)));
}

/** The tables and first columns a candidate joins, whatever found it. */
function joinKey(c: RelationshipCandidate, keys: TableKeys): string {
  const [from, to] = candidateEnds(c);
  return `${keys.of(from)}.${c.fromColumns[0]}→${keys.of(to)}.${c.toColumns[0]}`.toLowerCase();
}

/**
 * Deduplicate candidates: skip naming candidates if an explicit FK exists for the same relationship
 */
function deduplicateCandidates(
  explicitCandidates: RelationshipCandidate[],
  namingCandidates: RelationshipCandidate[],
  keys: TableKeys,
): RelationshipCandidate[] {
  const explicitSet = new Set(explicitCandidates.map((c) => joinKey(c, keys)));
  const dedupedNaming = namingCandidates.filter((c) => !explicitSet.has(joinKey(c, keys)));

  return [...explicitCandidates, ...dedupedNaming];
}

/**
 * Update candidate confidence based on overlap ratio
 */
function assignConfidence(
  candidate: RelationshipCandidate,
  overlapRatio: number,
): RelationshipCandidate {
  if (candidate.source === 'database_constraint') {
    // Explicit FKs are always high confidence
    candidate.confidence = 'high';
  } else {
    // Inferred candidates based on overlap
    if (overlapRatio > 0.8) {
      candidate.confidence = 'high';
    } else if (overlapRatio >= 0.5) {
      candidate.confidence = 'medium';
    } else if (overlapRatio >= 0.2) {
      candidate.confidence = 'low';
    } else {
      candidate.confidence = 'rejected';
    }
  }

  return candidate;
}

/**
 * Determine cardinality from overlap evidence
 */
function determineCardinality(
  childDistinctCount: number,
  childSampleSize: number,
): 'one_to_one' | 'one_to_many' {
  if (childSampleSize === 0) {
    return 'one_to_many';
  }
  const ratio = childDistinctCount / childSampleSize;
  return ratio > 0.9 ? 'one_to_one' : 'one_to_many';
}

/**
 * Detect junction tables based on FK pattern
 * A junction table has:
 * - 2+ outgoing FK relationships
 * - Few "own" columns (non-FK, non-audit columns)
 *
 * SMQ.7: a junction is never written as a many-to-many relationship (Ossie
 * has none). Its outgoing candidates are marked `fromJunction` and stay
 * ordinary many-to-one candidates, each proven on its own; the junction
 * table names are returned so the dataset is flagged in its Knecta extension.
 */
export function detectJunctionTables(
  candidates: RelationshipCandidate[],
  state: Pick<AgentStateType, 'datasets'>,
): string[] {
  const junctions: string[] = [];

  const keys = new TableKeys(state.datasets);
  // Group candidates by fromTable
  const candidatesByTable = new Map<string, RelationshipCandidate[]>();
  for (const c of candidates) {
    const plain = `${c.fromSchema}.${c.fromTable}`;
    // With several sources, the key that also names the source
    const key = c.fromSource ? keys.of(candidateEnds(c)[0]) || plain : plain;
    if (!candidatesByTable.has(key)) {
      candidatesByTable.set(key, []);
    }
    candidatesByTable.get(key)!.push(c);
  }

  for (const [tableFQN, tableCandidates] of candidatesByTable.entries()) {
    // Two or more distinct target tables
    const targets = new Set(tableCandidates.map((c) => keys.of(candidateEnds(c)[1])));
    if (targets.size < 2) {
      continue;
    }

    const table = keys.of(candidateEnds(tableCandidates[0])[0]);
    const dataset = table ? state.datasets.find((ds) => keys.ofDataset(ds) === table) : undefined;

    if (!dataset || !dataset.fields) {
      continue;
    }

    const fkColumns = new Set<string>();
    for (const c of tableCandidates) {
      for (const col of c.fromColumns) {
        fkColumns.add(col.toLowerCase());
      }
    }

    const ownColumns = dataset.fields.filter((field) => {
      const name = field.name.toLowerCase();
      return !fkColumns.has(name) && !AUDIT_COLUMNS.has(name);
    });

    if (ownColumns.length <= 3) {
      logger.log(`Detected potential junction table: ${tableFQN} (${ownColumns.length} own columns, ${tableCandidates.length} FKs)`);
      junctions.push(tableFQN);
      for (const c of tableCandidates) c.fromJunction = true;
    }
  }

  return junctions;
}

/** SMQ.7: the target columns are a declared primary key or unique constraint (profile, else the dataset primary key). */
function targetDeclaredUnique(c: RelationshipCandidate, state: AgentStateType): boolean {
  const want = c.toColumns.map((x) => x.toLowerCase());
  const same = (list: string[]) => list.length === want.length && list.every((x) => want.includes(x.toLowerCase()));
  const keys = new TableKeys(state.datasets);
  const target = keys.of(candidateEnds(c)[1]);
  if (!target) return false;
  const profile = (state.tableProfiles ?? []).find((p) => keys.ofName(p.table, p) === target);
  if (profile) {
    const pk = profile.columns.filter((col) => col.isPrimaryKey).map((col) => col.name);
    return (pk.length > 0 && same(pk)) || profile.declaredUniqueKeys.some(same);
  }
  const ds = state.datasets.find((d) => keys.ofDataset(d) === target);
  const pk = Array.isArray(ds?.primary_key) && ds!.primary_key!.length > 0
    ? ds!.primary_key!
    : (ds?.fields ?? []).filter((f) => knectaValue(f, 'is_primary_key') === true).map((f) => f.name);
  return pk.length > 0 && same(pk);
}

/** SMQ.7: confidence from the source alone (the proof replaces the overlap sample). */
function confidenceFromSource(c: RelationshipCandidate): RelationshipCandidate {
  c.confidence = c.source === 'database_constraint' ? 'high' : c.source === 'query_join' || (c.namingScore ?? 0) >= 0.5 ? 'medium' : 'low';
  return c;
}

export function createDiscoverRelationshipsNode(
  discoveryService: DiscoveryService,
  emitProgress: (event: object) => void,
  /** SMQ.7: with the proof on, candidates are not filtered on a value-overlap sample (prove_relationships checks them) */
  options: { proveRelationships?: boolean; /** `semanticModel.evidence.minFingerprints` (#1348) */ minFingerprints?: number } = {},
) {
  const proveRelationships = options.proveRelationships ?? false;
  return async (state: AgentStateType) => {
    // Phase 1: Candidate Generation
    logger.log('Phase 1: Generating relationship candidates...');

    // 1a. Convert explicit FKs to candidates (filter to only selected tables)
    const keys = new TableKeys(state.datasets);
    const tables = new Set(state.datasets.map((d) => keys.ofDataset(d)).filter(Boolean));
    const explicitCandidates = state.foreignKeys
      .map((fk) => explicitFKToCandidate(fk))
      .filter((c) => isBetweenDatasets(c, keys, tables));

    logger.log(`Found ${explicitCandidates.length} explicit FK constraints in selected tables`);

    // 1b. Generate naming-based candidates
    const namingCandidates = generateFKCandidates(state.datasets, state.foreignKeys);
    logger.log(`Found ${namingCandidates.length} naming-based candidates`);

    // 1c. #1345: onto columns proven unique, for tables that declare no key
    const provenCandidates = provenUniqueCandidates(state.datasets, state.tableProfiles ?? []);
    logger.log(`Found ${provenCandidates.length} candidates onto proven unique columns`);

    // 1d. Deduplicate: what a constraint or the name rules found stays as it is
    const named = deduplicateCandidates(explicitCandidates, namingCandidates, keys);
    const byName = deduplicateCandidates(named, provenCandidates, keys);

    // #1348: joins in SQL that people wrote, which no name may tell
    const dedupedCandidates = withQueryJoins(byName, joinsToTry(state.usage ?? [], options.minFingerprints ?? DEFAULT_MIN_FINGERPRINTS), state);
    const queryJoins = dedupedCandidates.length - byName.length;
    if (queryJoins > 0) logger.log(`Found ${queryJoins} candidates in SQL that people wrote`);

    // 1e. SMQ.7: drop type-only fallback candidates unless the target is a declared unique key or SQL joins them
    const allCandidates = proveRelationships
      ? dedupedCandidates.filter((c) => !c.typeOnly || c.usage || targetDeclaredUnique(c, state))
      : dedupedCandidates;
    const typeOnlyDropped = dedupedCandidates.length - allCandidates.length;
    logger.log(`After deduplication: ${allCandidates.length} total candidates (${typeOnlyDropped} type-only dropped)`);

    emitProgress({
      type: 'text',
      content: `Found ${explicitCandidates.length} explicit FK constraints, ${namingCandidates.length} naming-based candidates and ${provenCandidates.length} onto proven unique columns${queryJoins > 0 ? `, and ${queryJoins} in SQL that people wrote` : ''}`,
    });

    if (proveRelationships) {
      // SMQ.7: every candidate goes on; the model picks among them and
      // prove_relationships checks what it keeps against the whole table.
      const candidates = allCandidates.map(confidenceFromSource);
      // #1345: a table that others refer to is no bridge because it also refers to two small lookups
      const referredTo = new Set(candidates.map((c) => keys.of(candidateEnds(c)[1])));
      const junctionTables = detectJunctionTables(
        candidates.filter((c) => (c.source !== 'proven_unique_column' && c.source !== 'query_join') || !referredTo.has(keys.of(candidateEnds(c)[0]))),
        state,
      );
      emitProgress({
        type: 'text',
        content: `Relationship candidates: ${candidates.length}${junctionTables.length > 0 ? ` (${junctionTables.length} junction tables)` : ''}`,
      });
        return {
        relationshipCandidates: candidates,
        rejectedRelationshipCandidates: 0,
        junctionTables,
        relationshipDetail: { proofEnabled: true, candidates: candidates.length, typeOnlyDropped, junctions: junctionTables.length },
      };
    }

    // Phase 2: Value Overlap Validation (parallel)
    logger.log('Phase 2: Validating candidates with value overlap...');

    const reads = new SourceReads();
    const connectionOf = (candidate: RelationshipCandidate) => {
      const table = keys.of(candidateEnds(candidate)[0]);
      return connectionOfDataset(state.datasets.find((d) => keys.ofDataset(d) === table), state.sources);
    };

    const validationResults = await Promise.allSettled(
      allCandidates.map(async (candidate) => {
        const at = connectionOf(candidate);
        if (!at) return { candidate, overlap: null };
        return reads.run({ key: at.sourceKey, connectionId: at.connectionId }, async () => {
          try {
            const overlapResult = await discoveryService.getColumnValueOverlap(
              at.connectionId,
              at.database,
              candidate.fromSchema,
              candidate.fromTable,
              candidate.fromColumns[0],
              candidate.toSchema,
              candidate.toTable,
              candidate.toColumns[0],
            );

            return { candidate, overlap: overlapResult.data };
          } catch (error: any) {
            logger.warn(
              `Overlap validation failed for ${candidate.fromTable}.${candidate.fromColumns[0]} → ${candidate.toTable}.${candidate.toColumns[0]} (${error?.name ?? "error"})`,
            );
            return { candidate, overlap: null };
          }
        });
      }),
    );

    // Update candidates with overlap evidence
    const validatedCandidates: RelationshipCandidate[] = [];

    for (const result of validationResults) {
      if (result.status === 'rejected') {
        logger.warn(`Unexpected rejection during validation: ${result.reason}`);
        continue;
      }

      const { candidate, overlap } = result.value;

      if (!overlap) {
        // Skip candidates with failed validation
        continue;
      }

      // Update confidence based on overlap
      assignConfidence(candidate, overlap.overlapRatio);

      // Filter out rejected candidates
      if (candidate.confidence === 'rejected') {
        continue;
      }

      // Set overlap evidence
      const cardinality = determineCardinality(overlap.childDistinctCount, overlap.childSampleSize);
      const overlapEvidence: OverlapEvidence = {
        overlapRatio: overlap.overlapRatio,
        childDistinctCount: overlap.childDistinctCount,
        parentDistinctCount: overlap.parentDistinctCount,
        nullRatio: overlap.nullRatio,
        childSampleSize: overlap.childSampleSize,
        cardinality,
      };
      candidate.overlap = overlapEvidence;

      validatedCandidates.push(candidate);

      // Emit progress for this candidate
      const overlapPercent = (overlap.overlapRatio * 100).toFixed(1);
      emitProgress({
        type: 'text',
        content: `Validated: ${candidate.fromTable}.${candidate.fromColumns[0]} → ${candidate.toTable}.${candidate.toColumns[0]} (overlap: ${overlapPercent}%, ${candidate.confidence} confidence)`,
      });
    }

    logger.log(`Validated ${validatedCandidates.length} candidates (${allCandidates.length - validatedCandidates.length} rejected)`);

    // Phase 3: Junction Table Detection (SMQ.7: flagged, never a many-to-many relationship)
    const junctionTables = detectJunctionTables(
      validatedCandidates.filter((c) => c.confidence === 'high' || c.confidence === 'medium'),
      state,
    );

    // Phase 4: Persist & Emit Summary
    const allRelationshipCandidates = [...validatedCandidates];

    const highCount = allRelationshipCandidates.filter((c) => c.confidence === 'high').length;
    const mediumCount = allRelationshipCandidates.filter((c) => c.confidence === 'medium').length;
    const lowCount = allRelationshipCandidates.filter((c) => c.confidence === 'low').length;
    const m2mCount = junctionTables.length;

    logger.log(
      `Relationship analysis complete: ${allRelationshipCandidates.length} candidates (${highCount} high, ${mediumCount} medium, ${lowCount} low${m2mCount > 0 ? `, ${m2mCount} junction tables` : ''})`,
    );

    emitProgress({
      type: 'text',
      content: `Relationship analysis complete: ${allRelationshipCandidates.length} candidates found (${highCount} high, ${mediumCount} medium, ${lowCount} low confidence${m2mCount > 0 ? `, ${m2mCount} junction tables` : ''})`,
    });

    return {
      relationshipCandidates: allRelationshipCandidates,
      rejectedRelationshipCandidates: allCandidates.length - validatedCandidates.length,
      junctionTables,
      sourceDurations: reads.durations(),
      relationshipDetail: { proofEnabled: false, candidates: validatedCandidates.length, junctions: junctionTables.length },
    };
  };
}
