import type { ManagedTransaction } from 'neo4j-driver';
import type { NeoGraphService } from '../../neo-graph/neo-graph.service';
import { BuildClaimLostError } from './ontology-build-recorder';

/** Longest wait for a write transaction that a build before left open. */
export const FENCE_WAIT_MS = 60_000;

/** One fence per ontology, also when several processes create it at once: MERGE locks the value of a unique property. */
const CONSTRAINT =
  'CREATE CONSTRAINT ontology_build_fence_ontology_id IF NOT EXISTS FOR (f:OntologyBuildFence) REQUIRE f.ontologyId IS UNIQUE';

/** The write takes the lock of the node, and holds it until the transaction ends. */
const LOCK = 'MERGE (f:OntologyBuildFence {ontologyId: $ontologyId}) SET f.lockedAt = timestamp()';
/** The same lock for a write of the business projection; keeps the newest layer version a projection was written from. */
const PROJECTION_LOCK = `
  MERGE (f:OntologyBuildFence {ontologyId: $ontologyId})
  SET f.lockedAt = timestamp()
  WITH f, coalesce(f.layerVersion, 0) AS written
  SET f.layerVersion = $layerVersion
  RETURN written`;
const TAKE = 'MATCH (f:OntologyBuildFence {ontologyId: $ontologyId}) SET f.token = $token';
/** The token is read after the write: before it, another transaction could still change it. */
const CHECK = `
  MATCH (f:OntologyBuildFence {ontologyId: $ontologyId})
  SET f.lockedAt = timestamp()
  WITH f WHERE f.token = $token
  RETURN f.token AS token`;
/** MERGE, not MATCH: it also waits for a transaction that is about to create the fence. */
const REMOVE = 'MERGE (f:OntologyBuildFence {ontologyId: $ontologyId}) DELETE f';

/** A projection of a newer layer version was written by another process: read the layer again (SRV.1). */
export class ProjectionSupersededError extends Error {
  constructor(readonly written: number) {
    super('A newer version of the business layer is in the graph already');
  }
}

/** What Neo4j answers when the time limit of a transaction ends, waiting for a lock or not. */
const TIME_LIMIT = /LockClientStopped|TimedOut|\.Terminated$/;

/** A write to the graph of the ontology stayed open for too long. Trying again later can work. */
export class GraphBusyTimeoutError extends Error {
  constructor(cause: unknown) {
    super('An earlier write to the graph of this ontology is still open. Try again in a few minutes.', { cause });
  }
}

/**
 * Lets one build at a time write the graph of an ontology (#772). The claim of
 * a build is in PostgreSQL and its graph in Neo4j, so a proof of the claim says
 * nothing about a transaction that is open already, or is sent a moment later.
 * One node per ontology, `OntologyBuildFence`, closes that gap:
 *
 * - A build puts its claim token there before it writes (`take`).
 * - Each of its write transactions locks the node first and finds its token
 *   (`check`), so it commits before the next build takes the fence, or not at all.
 * - A deletion removes the node first (`remove`): a late write finds none.
 *
 * The writes of the business projection lock the same node (`serialize`), so
 * that several API processes project one after the other (SRV.1).
 *
 * The node is not part of the graph and counts nowhere. An ontology without
 * one is normal: its last build ran before there were fences.
 */
export class GraphFence {
  /** Replaced in tests. */
  waitMs = FENCE_WAIT_MS;
  private constraintEnsured = false;

  constructor(private readonly neoGraph: Pick<NeoGraphService, 'writeTransaction'>) {}

  /**
   * Makes `token` the only writer. `prove` asks for the claim while the fence is
   * locked, so two builds take it in the order in which they claimed the
   * ontology, whatever their clocks say; what it throws leaves the fence as it
   * was. Taking it again is harmless. Rejects with `GraphBusyTimeoutError` when
   * an earlier write stays open.
   */
  async take(ontologyId: string, token: string, prove: () => Promise<void>): Promise<void> {
    // Without it two processes could each have a fence: a failure ends the build
    await this.ensureConstraint();
    await this.limited(async (tx) => {
      await tx.run(LOCK, { ontologyId });
      await prove();
      await tx.run(TAKE, { ontologyId, token });
    });
  }

  /** Before the first `take` or `serialize`: a schema change cannot share a transaction with a write. */
  async ensureConstraint(): Promise<void> {
    if (this.constraintEnsured) return;
    await this.neoGraph.writeTransaction((tx) => tx.run(CONSTRAINT));
    this.constraintEnsured = true;
  }

  /**
   * The first statement of every write transaction of the business projection
   * (SRV.1): refreshes of several processes then write one after the other, and
   * one that read an older layer does not write over a newer one
   * (`ProjectionSupersededError`). `force`: PostgreSQL is the truth also when it
   * holds an older version than the graph (a restored database).
   */
  async serialize(tx: Pick<ManagedTransaction, 'run'>, ontologyId: string, layerVersion: number, force = false): Promise<void> {
    const { records } = await tx.run(PROJECTION_LOCK, { ontologyId, layerVersion });
    const written = Number(records[0]?.get('written') ?? 0);
    // Thrown inside the transaction: it is rolled back, the version with it
    if (written > layerVersion && !force) throw new ProjectionSupersededError(written);
  }

  /** The first statement of every write transaction of a build. Rejects with `BuildClaimLostError` when the fence is another's or gone. */
  async check(tx: Pick<ManagedTransaction, 'run'>, ontologyId: string, token: string): Promise<void> {
    const { records } = await tx.run(CHECK, { ontologyId, token });
    if (records.length === 0) throw new BuildClaimLostError();
  }

  /** Waits for an open write of a build, then refuses every later one. Rejects with `GraphBusyTimeoutError` like `take`. */
  async remove(ontologyId: string): Promise<void> {
    await this.limited((tx) => tx.run(REMOVE, { ontologyId }));
  }

  private async limited(work: (tx: ManagedTransaction) => Promise<unknown>): Promise<void> {
    try {
      await this.neoGraph.writeTransaction(work, undefined, { timeout: this.waitMs });
    } catch (error) {
      throw TIME_LIMIT.test(String((error as { code?: unknown } | null)?.code ?? '')) ? new GraphBusyTimeoutError(error) : error;
    }
  }
}
