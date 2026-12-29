import type { Prisma } from '@prisma/client';

/** What decides whether an unproven relationship may join an answer. */
export interface RelationshipReview {
  key: string;
  checkStatus: string;
  reviewStatus: string;
  /** Null unless a person decided: a check can accept an element by itself. */
  decidedAt: Date | null;
}

/** A person looked at the relationship and accepted it: that is enough without a proof. */
export const acceptedByPerson = (e: Pick<RelationshipReview, 'reviewStatus' | 'decidedAt'>): boolean =>
  e.reviewStatus === 'accepted' && e.decidedAt !== null;

/** The relationships of a model whose check ended without an answer, read with the document a build uses. */
export const UNPROVEN_RELATIONSHIPS_INCLUDE = {
  where: { kind: 'relationship', checkStatus: 'inconclusive', inModel: true },
  select: { key: true, checkStatus: true, reviewStatus: true, decidedAt: true },
} satisfies Prisma.SemanticModel$elementsArgs;

/**
 * The names of the relationships that no answer joins on until a person
 * accepts them (#1345): the check ran and could not tell whether the join is
 * right. One that was never checked (an older model, a file, one written by
 * hand) joins as before; only a check that was not conclusive holds back.
 */
export function heldBackRelationships(elements: readonly RelationshipReview[] | null | undefined): Set<string> {
  return new Set((elements ?? []).filter((e) => e.checkStatus === 'inconclusive' && !acceptedByPerson(e)).map((e) => e.key));
}
