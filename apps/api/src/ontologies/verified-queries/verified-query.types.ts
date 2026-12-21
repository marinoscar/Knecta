/**
 * Shapes shared by the verified query service, the grounding service and the
 * Data Agent (DA2.15).
 */

/** A verified query retrieved for a question: what the context pack carries. */
export interface VerifiedExample {
  id: string;
  question: string;
  sql: string;
  notes: string | null;
  /** Cosine similarity of the question embeddings (0..1). */
  score: number;
  /** Datasets of the ontology the SQL references (they join the candidate set). */
  datasets: string[];
  /**
   * Who saved the verified query (display name; never the email) and when
   * (ISO 8601), for the evidence receipt (DA4.4). Absent when unknown. Never
   * put in a prompt.
   */
  verifiedBy?: string | null;
  verifiedAt?: string | null;
}

/** Recorded in `metadata.verifiedQueryUsed` when the generated SQL matches an example. */
export interface VerifiedQueryUsed {
  id: string;
  question: string;
}

/** Outcome of the read-only validator and the warehouse dry run. */
export type VerifiedQueryValidation =
  | { ok: true; stage: 'dry_run'; skipped?: boolean; method: 'explain' }
  | { ok: false; stage: 'read_only' | 'dry_run' | 'connection'; error: string };

/** One verified query disabled because it no longer passes the dry run. */
export interface DisabledVerifiedQuery {
  id: string;
  question: string;
  error: string;
}

export interface VerifiedQueryRevalidation {
  checked: number;
  disabled: DisabledVerifiedQuery[];
}
