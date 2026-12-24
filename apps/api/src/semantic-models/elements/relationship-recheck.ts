/**
 * SMQ.13 (#321): what "Run the proof again" needs from a stored relationship.
 * Pure: no database, no logging.
 *
 * A stored relationship (in the document, or a rejected proposal's fragment)
 * becomes a `ProposedRelationship` again, so the SMQ.7 proof
 * (`prove-relationship.ts`) runs on it exactly as it does during generation:
 * the same steps, the same reason codes, the same read-only SQL builders.
 */
import type { OSIDataset } from '../agent/osi/types';
import { knectaValue, setKnectaValues } from '../agent/osi/knecta-extensions';
import { AnyRelationshipProof, isCrossSourceProof } from '../agent/relationships/cross-source/prove-between';
import { hasNameEvidence, ProposedRelationship, RelationshipOrigin, tableOfDataset } from '../agent/relationships/relationship-proposals';
import type { CandidateSource } from '../agent/types/relationship-candidate';
import { sourceColumnsOf } from './source-columns';

type Obj = Record<string, any>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

const PROOF_ORIGINS: readonly RelationshipOrigin[] = ['declared', 'inferred', 'model_suggested'];

/**
 * The origin the proof uses. A row from generation keeps its own
 * (`declared`, `inferred`, `model_suggested`); any other row (`generated`
 * before SMQ.7, `imported`, `user`) reads the Knecta `source` of the
 * fragment: a database constraint is `declared`, a model proposal
 * `model_suggested`, anything else `inferred`. The origin only decides
 * whether a declared key or the names support the join (the dense-integer
 * and decoy guards); it never changes the row's own origin.
 */
export function proofOrigin(rowOrigin: string, fragment: Obj): { origin: RelationshipOrigin; candidateSource?: CandidateSource } {
  const source = knectaValue(fragment, 'source');
  const candidateSource = typeof source === 'string' && source !== 'model_suggested' ? (source as CandidateSource) : undefined;
  if ((PROOF_ORIGINS as readonly string[]).includes(rowOrigin)) {
    return { origin: rowOrigin as RelationshipOrigin, ...(candidateSource ? { candidateSource } : {}) };
  }
  if (source === 'database_constraint' || source === 'declared') return { origin: 'declared', candidateSource: 'database_constraint' as CandidateSource };
  if (source === 'model_suggested') return { origin: 'model_suggested' };
  return { origin: 'inferred', ...(candidateSource ? { candidateSource } : {}) };
}

/** A stored relationship fragment as a relationship to prove, on the source columns of the fields it names. */
export function proposalFromFragment(key: string, rowOrigin: string, fragment: Obj, datasets: OSIDataset[]): ProposedRelationship {
  const from = typeof fragment.from === 'string' ? fragment.from : '';
  const to = typeof fragment.to === 'string' ? fragment.to : '';
  const fromDataset = datasets.find((d) => d.name === from);
  const toDataset = datasets.find((d) => d.name === to);
  const fromColumns = sourceColumnsOf(fromDataset, strings(fragment.from_columns));
  const toColumns = sourceColumnsOf(toDataset, strings(fragment.to_columns));
  const fromSource = tableOfDataset(fromDataset, from);
  const toSource = tableOfDataset(toDataset, to);
  const { origin, candidateSource } = proofOrigin(rowOrigin, fragment);
  return {
    id: 'recheck',
    name: key,
    from,
    to,
    fromColumns,
    toColumns,
    fromSchema: fromSource.schema,
    fromTable: fromSource.table,
    toSchema: toSource.schema,
    toTable: toSource.table,
    origin,
    ...(candidateSource ? { candidateSource } : {}),
    nameEvidence: hasNameEvidence({ origin, candidateSource, fromColumns, toColumns, toTable: toSource.table }),
  };
}

/** The datasets of a document (`semantic_model[0].datasets`). */
export function documentDatasets(doc: unknown): OSIDataset[] {
  if (!isObj(doc) || !Array.isArray(doc.semantic_model) || !isObj(doc.semantic_model[0])) return [];
  const list = doc.semantic_model[0].datasets;
  return Array.isArray(list) ? (list.filter(isObj) as OSIDataset[]) : [];
}

/** The element row after a proof: check status, reason and evidence (numbers and outcomes only). */
export function rowAfterProof(proof: AnyRelationshipProof, checkedAt: Date): { checkStatus: AnyRelationshipProof['checkStatus']; reasonCode: string | null; evidence: Obj } {
  return {
    checkStatus: proof.checkStatus,
    reasonCode: proof.reasonCode ?? null,
    evidence: {
      ...proof.evidence,
      ...(proof.cardinality ? { cardinality: proof.cardinality } : {}),
      fullyMatching: proof.fullyMatching,
      recheckedAt: checkedAt.toISOString(),
    },
  };
}

/**
 * Write the proof's cardinality and check status, and whether it ran between
 * two connections, into the Knecta extension
 * of a relationship fragment (a copy). Returns null when nothing changes.
 */
export function fragmentAfterProof(fragment: Obj, proof: AnyRelationshipProof): Obj | null {
  const values: Obj = { check_status: proof.checkStatus };
  if (proof.cardinality) values.cardinality = proof.cardinality;
  if (isCrossSourceProof(proof)) values.cross_source = true;
  else if (knectaValue(fragment, 'cross_source') !== undefined) values.cross_source = undefined;
  const same = Object.entries(values).every(([k, v]) => knectaValue(fragment, k) === v);
  if (same) return null;
  const copy = JSON.parse(JSON.stringify(fragment)) as Obj;
  setKnectaValues(copy, values);
  return copy;
}
