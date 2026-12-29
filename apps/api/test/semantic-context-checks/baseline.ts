/**
 * The pinned figures of the component checks over the hard schema: what
 * generation does today (SCE.2, #1336; measured at commit 2f1d773). An issue
 * that improves generation raises them here, and in the spec.
 */

/** Relationship candidates and proofs, against `gold.json` (14 relationships). */
export const RELATIONSHIP_BASELINE = {
  candidates: 6,
  goldAmongCandidates: 3,
  keptAfterProof: 4,
  goldKept: 3,
  passed: 4,
  goldPassed: 3,
  /** Candidates from or to an archive copy: in no gold relationship. */
  archiveCandidates: 2,
};

/** Which rows the profile of `shipments` (6,000 rows) read. */
export const PROFILE_SAMPLE_BASELINE = {
  sampledRows: 1000,
  lowestShipmentId: 1,
  highestShipmentId: 1000,
  channelsSeen: ['counter'],
  statusCodesSeen: 1,
};
