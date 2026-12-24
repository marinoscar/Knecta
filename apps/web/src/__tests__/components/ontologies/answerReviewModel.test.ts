import { describe, it, expect } from 'vitest';
import { ApiError } from '../../../services/api';
import { fieldErrorsOf } from '../../../components/ontologies/answerReviewModel';

describe('fieldErrorsOf', () => {
  it('says that corrected SQL reads several connections (#648)', () => {
    const problems = [{ field: 'correctedSql', code: 'SQL_CROSS_SOURCE', message: 'The SQL reads tables of more than one connection of the model (crm, lake)' }];
    const errors = fieldErrorsOf(new ApiError('The review is not valid', 422, 'REVIEW_INVALID', { problems }));
    expect(errors?.correctedSql?.text).toMatch(/^This SQL reads tables of several connections/);
  });
});
