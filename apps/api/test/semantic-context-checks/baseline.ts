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

/**
 * The same with a SQL file in the context that joins `shipments.bill_to` and
 * `shipments.booked_by` to their keys, which no name tells (#1348).
 */
export const RELATIONSHIP_WITH_SQL_BASELINE = {
  candidates: 17,
  goldAmongCandidates: 14,
  keptAfterProof: 15,
  goldKept: 14,
  passed: 15,
  goldPassed: 14,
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

/** Sections of the fixed documents of `section-matching/` and the tables they are about (SCE.4, #1338). Pairs of a section and a table. */
export const SECTION_MATCHING_BASELINE = { sections: 24, rightSections: 20, expected: 21, found: 23, right: 20 };
