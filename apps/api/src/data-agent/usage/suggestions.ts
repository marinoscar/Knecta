import type { GroupMember } from './usage-groups.reader';

/**
 * Which question groups are worth saving as a verified query, and in which
 * order (QU.6, #1057; docs/specs/QUESTION-USAGE.md, "Suggestions"). Pure: no
 * database, no model call.
 */

/** From this many answers a question is `asked_often`. */
export const ASKED_OFTEN_ANSWERS = 5;
/** From this many different people `several_people` asked it. */
export const SEVERAL_PEOPLE = 3;

export const SUGGESTION_REASONS = ['asked_often', 'rated_helpful', 'same_query_every_time', 'several_people'] as const;
export type SuggestionReason = (typeof SUGGESTION_REASONS)[number];

/** The active verified queries of the ontology. A disabled one covers nothing. */
export interface VerifiedCoverage {
  ids: ReadonlySet<string>;
  /** The answers they were saved from. */
  sourceMessageIds: ReadonlySet<string>;
  /** Their `sqlFingerprint`. */
  fingerprints: ReadonlySet<string>;
}

export interface SuggestionOptions {
  verified: VerifiedCoverage;
  /** Pattern keys. */
  dismissed: ReadonlySet<string>;
}

export interface RankedSuggestion {
  patternKey: string;
  answers: number;
  people: number;
  helpful: number;
  notRight: number;
  sqlAgreement: { dominant: number; total: number };
  lastAskedAt: Date;
  reasons: SuggestionReason[];
  /**
   * Its answers in the order in which one is chosen to be opened: those whose
   * question does not count its period from the newest data (`countsFromToday`)
   * before those that do (QU.13, #1095); in each part the helpful ones with the
   * dominant fingerprint, then the others, newest first. A group of which none
   * can be saved, or none found data, is no suggestion (rule 2): the caller
   * finds the first that does, because that needs the stored message.
   */
  openable: GroupMember[];
}

/**
 * The groups that pass every rule but the second, best first. `groups` holds
 * the answers of each pattern key, newest first (`UsageGroupsReader.members`):
 * a pattern key exists for a data answer only, `complete` or `partial`, which
 * is the first rule.
 */
export function rankSuggestions(groups: ReadonlyMap<string, readonly GroupMember[]>, { verified, dismissed }: SuggestionOptions): RankedSuggestion[] {
  const found: RankedSuggestion[] = [];
  for (const [patternKey, members] of groups) {
    if (members.length === 0 || dismissed.has(patternKey)) continue;
    const helpful = members.filter((m) => m.rating === 'up').length;
    const notRight = members.filter((m) => m.rating === 'down').length;
    if (members.length < 2 && helpful === 0) continue;
    if (notRight > 0 && notRight >= helpful) continue;
    const { fingerprint, dominant, total } = agreementOf(members);
    if (isCovered(members, fingerprint, verified)) continue;

    const people = new Set(members.flatMap((m) => m.userId ?? [])).size;
    const isPreferred = (m: GroupMember) => m.rating === 'up' && fingerprint !== null && m.sqlFingerprint === fingerprint;
    const applies: Record<SuggestionReason, boolean> = {
      asked_often: members.length >= ASKED_OFTEN_ANSWERS,
      rated_helpful: helpful >= 1,
      same_query_every_time: total >= 2 && dominant === total,
      several_people: people >= SEVERAL_PEOPLE,
    };
    found.push({
      patternKey,
      answers: members.length,
      people,
      helpful,
      notRight,
      sqlAgreement: { dominant, total },
      lastAskedAt: members[0].answeredAt,
      reasons: SUGGESTION_REASONS.filter((code) => applies[code]),
      openable: [true, false].flatMap((fixed) => {
        const part = members.filter((m) => countsFromToday(m) !== fixed);
        return [...part.filter(isPreferred), ...part.filter((m) => !isPreferred(m))];
      }),
    });
  }
  return found.sort(
    (a, b) =>
      // Asked more than once before a single answer (QU.13, #1095)
      Number(b.answers >= 2) - Number(a.answers >= 2) ||
      b.helpful - a.helpful ||
      b.people - a.people ||
      b.answers - a.answers ||
      b.lastAskedAt.getTime() - a.lastAskedAt.getTime() ||
      // Only so that pages do not overlap
      (a.patternKey < b.patternKey ? -1 : 1),
  );
}

/**
 * The only period kind that is relative to something that moves: "latest" and
 * "recent" are read from the newest data, so the dates in the SQL of such an
 * answer are those of the day it was given. `stated`, `none` and an unread
 * question (null) are not.
 */
function countsFromToday({ periodKind }: Pick<GroupMember, 'periodKind'>): boolean {
  return periodKind === 'recency';
}

/** The most common fingerprint; a tie goes to the one of the latest answer. */
function agreementOf(members: readonly GroupMember[]): { fingerprint: string | null; dominant: number; total: number } {
  const counts = new Map<string, number>();
  for (const { sqlFingerprint } of members) {
    if (sqlFingerprint !== null) counts.set(sqlFingerprint, (counts.get(sqlFingerprint) ?? 0) + 1);
  }
  let fingerprint: string | null = null;
  let dominant = 0;
  let total = 0;
  // In the order of the answers, newest first
  for (const [value, count] of counts) {
    total += count;
    if (count > dominant) [fingerprint, dominant] = [value, count];
  }
  return { fingerprint, dominant, total };
}

function isCovered(members: readonly GroupMember[], fingerprint: string | null, { ids, sourceMessageIds, fingerprints }: VerifiedCoverage): boolean {
  return (
    (fingerprint !== null && fingerprints.has(fingerprint)) ||
    members.some((m) => sourceMessageIds.has(m.messageId) || (m.verifiedQueryId !== null && ids.has(m.verifiedQueryId)))
  );
}
