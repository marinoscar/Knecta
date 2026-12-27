import { ConflictException } from '@nestjs/common';
import { assertHasSemanticModel, noSemanticModel, ONTOLOGY_NO_SEMANTIC_MODEL } from './no-semantic-model';

describe('assertHasSemanticModel (BF.1)', () => {
  it('refuses an ontology without a semantic model with 409 and the code', () => {
    let error: unknown;
    try {
      assertHasSemanticModel({ semanticModelId: null });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toEqual(noSemanticModel().getResponse());
    expect((error as ConflictException).getResponse()).toMatchObject({ code: ONTOLOGY_NO_SEMANTIC_MODEL });
  });

  it('lets one with a semantic model through, and a row read without the column', () => {
    expect(() => assertHasSemanticModel({ semanticModelId: 'model-1' })).not.toThrow();
    expect(() => assertHasSemanticModel({})).not.toThrow();
  });
});
