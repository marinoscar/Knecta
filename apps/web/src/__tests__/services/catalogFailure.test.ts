import { describe, expect, it } from 'vitest';
import { ApiError } from '../../services/api';
import { NO_WAREHOUSE_SENTENCE, UNITY_CATALOG_SENTENCE, catalogFailureMessage } from '../../services/catalogFailure';
import { regenerationErrorMessage } from '../../services/semanticModelRegeneration';
import { crossSourceReason } from '../../components/semantic-models/review/crossSourceProof';
import { proofSentence } from '../../components/semantic-models/review/relationshipEvidence';

const err = (status: number, code: string, reason?: string) => new ApiError('raw', status, code, reason && { reason });

describe('catalog failures with a remedy of their own', () => {
  it('has words for the two reasons, and leaves every other error to its screen', () => {
    expect(catalogFailureMessage(err(503, 'CATALOG_UNAVAILABLE', 'no_warehouse'))).toBe(NO_WAREHOUSE_SENTENCE);
    expect(catalogFailureMessage(err(422, 'SOURCE_NOT_DISCOVERABLE', 'unity_catalog_required'))).toBe(UNITY_CATALOG_SENTENCE);
    expect(catalogFailureMessage(err(503, 'CATALOG_UNAVAILABLE', 'timeout'))).toBeNull();
    expect(catalogFailureMessage(err(503, 'CATALOG_UNAVAILABLE'))).toBeNull();
    expect(catalogFailureMessage(err(409, 'OTHER', 'no_warehouse'))).toBeNull();
    expect(catalogFailureMessage(new Error('x'))).toBeNull();
  });

  it('does not ask for a connection test when regeneration needs Unity Catalog', () => {
    expect(regenerationErrorMessage(err(422, 'SOURCE_NOT_DISCOVERABLE', 'unity_catalog_required'))).toBe(UNITY_CATALOG_SENTENCE);
    expect(regenerationErrorMessage(err(422, 'SOURCE_NOT_DISCOVERABLE', 'not_tested'))).toMatch(/Test the connection first/);
  });

  it.each([
    ['no_warehouse', /SQL warehouse/],
    ['unity_catalog_required', /Unity Catalog/],
  ])('words a relationship that was not proven: %s', (reasonCode, words) => {
    expect(proofSentence({ checkStatus: 'inconclusive', reasonCode, evidence: {} })).toMatch(words);
    expect(crossSourceReason(reasonCode, 'short')).toMatch(words);
    expect(crossSourceReason(reasonCode, 'sentence')).toMatch(words);
  });
});
