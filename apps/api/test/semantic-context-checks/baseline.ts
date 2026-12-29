/**
 * The pinned figures of the component checks over the hard schema: what
 * generation does today. An issue that improves generation raises them here,
 * and in the spec. SCE.2 (#1336) measured them first, at commit 2f1d773:
 * 6 candidates (3 in gold), 4 kept and passed (3 in gold), and a profile of
 * the first 1,000 rows of `shipments`. #1345 raised them: joins to columns
 * proven unique, and a random sample.
 */

/** Relationship candidates and proofs, against `gold.json` (14 relationships). */
export const RELATIONSHIP_BASELINE = {
  candidates: 15,
  goldAmongCandidates: 12,
  keptAfterProof: 13,
  goldKept: 12,
  passed: 13,
  goldPassed: 12,
  /** Candidates from or to an archive copy: in no gold relationship. */
  archiveCandidates: 2,
};

/** Which rows the profile of `shipments` (6,000 rows) read. */
export const PROFILE_SAMPLE_BASELINE = {
  sampledRows: 1049,
  lowestShipmentId: 4,
  highestShipmentId: 5993,
  channelsSeen: ['counter', 'phone', 'web'],
  statusCodesSeen: 5,
};
