import { rankSuggestions, type SuggestionOptions, type VerifiedCoverage } from '../suggestions';
import type { GroupMember } from '../usage-groups.reader';

const at = (day: number) => new Date(Date.UTC(2026, 11, day));
let ids = 0;
/** An answer; by default nobody rated it and its query is `f`. */
const answer = (over: Partial<GroupMember> = {}): GroupMember => ({
  messageId: `m${ids++}`, userId: 'ana', answeredAt: at(20), sqlFingerprint: 'f', verifiedQueryId: null, periodKind: null, rating: null, ...over,
});
const times = (n: number, over: Partial<GroupMember> = {}) => Array.from({ length: n }, () => answer(over));
const up = (over: Partial<GroupMember> = {}) => answer({ rating: 'up', ...over });
const down = () => answer({ rating: 'down' });

type Options = { verified?: Partial<VerifiedCoverage>; dismissed?: SuggestionOptions['dismissed'] };
const rank = (groups: Record<string, GroupMember[]>, { verified, dismissed = new Set() }: Options = {}) =>
  rankSuggestions(new Map(Object.entries(groups)), {
    verified: { ids: new Set(), sourceMessageIds: new Set(), fingerprints: new Set(), ...verified },
    dismissed,
  });
const keys = (groups: Record<string, GroupMember[]>, options?: Options) => rank(groups, options).map((s) => s.patternKey);

describe('rankSuggestions', () => {
  it.each([
    ['one answer nobody rated', times(1), false],
    ['one answer rated not right', [down()], false],
    ['one helpful answer', [up()], true],
    ['two answers nobody rated', times(2), true],
    ['no answer', [], false],
  ])('asked again or helpful: %s', (_, members, isSuggested) => {
    expect(keys({ k: members })).toEqual(isSuggested ? ['k'] : []);
  });

  it.each([
    ['as many not right as helpful', [up(), down()], false],
    ['more not right', [up(), down(), down()], false],
    ['fewer not right', [up(), up(), down()], true],
    ['not right and none helpful', [down(), ...times(5)], false],
  ])('ratings: %s', (_, members, isSuggested) => {
    expect(keys({ k: members })).toEqual(isSuggested ? ['k'] : []);
  });

  describe('covered by an active verified query', () => {
    it('that was saved from one of its answers', () => {
      const members = [...times(2), answer({ messageId: 'saved' })];
      expect(keys({ k: members }, { verified: { sourceMessageIds: new Set(['saved']) } })).toEqual([]);
      // A disabled one is not in the coverage
      expect(keys({ k: members })).toEqual(['k']);
    });

    it('that one of its answers used', () => {
      const members = [...times(2), answer({ verifiedQueryId: 'vq' })];
      expect(keys({ k: members }, { verified: { ids: new Set(['vq']) } })).toEqual([]);
      expect(keys({ k: members }, { verified: { ids: new Set(['another']) } })).toEqual(['k']);
    });

    it('with its dominant query, not with another of its queries', () => {
      const members = [answer({ sqlFingerprint: 'rare' }), ...times(2, { sqlFingerprint: 'common' })];
      expect(keys({ k: members }, { verified: { fingerprints: new Set(['common']) } })).toEqual([]);
      expect(keys({ k: members }, { verified: { fingerprints: new Set(['rare']) } })).toEqual(['k']);
    });
  });

  it('leaves out a dismissed group, and has it again once restored', () => {
    const groups = { a: times(2), b: times(2) };
    expect(keys(groups, { dismissed: new Set(['a']) })).toEqual(['b']);
    expect(keys(groups).sort()).toEqual(['a', 'b']);
  });

  it('orders by helpful, then people, then answers, then the latest, then the key', () => {
    const groups = {
      z_tie: times(2, { answeredAt: at(5) }),
      a_tie: times(2, { answeredAt: at(5) }),
      latest: times(2, { answeredAt: at(6) }),
      answers: times(3, { answeredAt: at(1) }),
      people: [answer({ userId: 'ana', answeredAt: at(1) }), answer({ userId: 'luis', answeredAt: at(1) })],
      helpful: [up({ answeredAt: at(1) }), answer({ answeredAt: at(1) })],
    };
    expect(keys(groups)).toEqual(['helpful', 'people', 'answers', 'latest', 'a_tie', 'z_tie']);
  });

  describe('a question asked more than once before a single answer (#1095)', () => {
    it('lists two answers nobody rated before one helpful answer', () => {
      const groups = { single: [up({ answeredAt: at(9) })], repeated: times(2, { answeredAt: at(1) }) };
      expect(keys(groups)).toEqual(['repeated', 'single']);
    });

    it('does not order the repeated ones by how often: helpful still comes first', () => {
      const groups = { often: times(6), rated: [up(), answer()], single: [up()] };
      expect(keys(groups)).toEqual(['rated', 'often', 'single']);
    });

    it('keeps the order among single answers: people, latest, key', () => {
      const groups = {
        z_tie: [up({ answeredAt: at(5) })],
        a_tie: [up({ answeredAt: at(5) })],
        latest: [up({ answeredAt: at(6) })],
        nobody: [up({ userId: null, answeredAt: at(9) })],
      };
      expect(keys(groups)).toEqual(['latest', 'a_tie', 'z_tie', 'nobody']);
    });
  });

  describe('the answer to open (#1095)', () => {
    const opened = (members: GroupMember[]) => rank({ k: members })[0].openable.map((m) => m.messageId);

    it('takes one whose question does not count from the newest data before a helpful one that does', () => {
      const members = [
        up({ messageId: 'recency-helpful', periodKind: 'recency' }),
        answer({ messageId: 'recency', periodKind: 'recency' }),
        answer({ messageId: 'unread', periodKind: null }),
        answer({ messageId: 'none', periodKind: 'none' }),
        answer({ messageId: 'stated', periodKind: 'stated' }),
      ];
      expect(opened(members)).toEqual(['unread', 'none', 'stated', 'recency-helpful', 'recency']);
    });

    it('puts the helpful one with the dominant query first inside each part', () => {
      const members = [
        answer({ messageId: 'recency-new', periodKind: 'recency' }),
        answer({ messageId: 'stated-new', periodKind: 'stated' }),
        up({ messageId: 'recency-helpful', periodKind: 'recency' }),
        up({ messageId: 'stated-helpful', periodKind: 'stated' }),
        up({ messageId: 'stated-other-query', periodKind: 'stated', sqlFingerprint: 'x' }),
      ];
      expect(opened(members)).toEqual(['stated-helpful', 'stated-new', 'stated-other-query', 'recency-helpful', 'recency-new']);
    });

    it('keeps every answer when all count from the newest data', () => {
      const members = [answer({ messageId: 'a', periodKind: 'recency' }), up({ messageId: 'b', periodKind: 'recency' })];
      expect(opened(members)).toEqual(['b', 'a']);
    });
  });

  it('counts answers, people (a deleted user is none), ratings and the latest answer', () => {
    const [s] = rank({ k: [up({ userId: null, answeredAt: at(9) }), up({ userId: 'luis' }), up({ userId: 'luis' }), down()] });
    expect(s).toMatchObject({ answers: 4, people: 2, helpful: 3, notRight: 1, lastAskedAt: at(9) });
  });

  it('sqlAgreement: the most common query; a tie goes to the latest answer', () => {
    const tie = [
      up({ messageId: 'none', sqlFingerprint: null }),
      up({ messageId: 'new', sqlFingerprint: 'x' }),
      up({ messageId: 'old', sqlFingerprint: 'y' }),
    ];
    const [s] = rank({ k: tie });
    expect(s.sqlAgreement).toEqual({ dominant: 1, total: 2 });
    expect(s.openable.map((m) => m.messageId)).toEqual(['new', 'none', 'old']);
    expect(rank({ k: times(2, { sqlFingerprint: null }) })[0].sqlAgreement).toEqual({ dominant: 0, total: 0 });
  });

  it('opens the latest helpful answer with the dominant query, else the latest', () => {
    const members = [
      answer({ messageId: 'latest' }),
      up({ messageId: 'other-query', sqlFingerprint: 'x' }),
      up({ messageId: 'helpful' }),
      up({ messageId: 'helpful-older' }),
    ];
    expect(rank({ k: members })[0].openable.map((m) => m.messageId)).toEqual(['helpful', 'helpful-older', 'latest', 'other-query']);
  });

  it.each([
    ['asked_often', times(5), times(4)],
    ['rated_helpful', [up(), answer()], times(2)],
    ['several_people', ['ana', 'luis', 'eva'].map((userId) => answer({ userId })), [answer(), answer({ userId: 'luis' }), answer({ userId: null })]],
    ['same_query_every_time', times(2), [answer(), answer({ sqlFingerprint: null })]],
    ['same_query_every_time', times(3), [...times(2), answer({ sqlFingerprint: 'g' })]],
  ])('reason %s', (code, having, lacking) => {
    expect(rank({ k: having })[0].reasons).toContain(code);
    expect(rank({ k: lacking })[0].reasons).not.toContain(code);
  });

  it('gives the reasons in a fixed order, possibly none', () => {
    const all = ['ana', 'luis', 'eva', 'ana', 'ana'].map((userId) => up({ userId }));
    expect(rank({ k: all })[0].reasons).toEqual(['asked_often', 'rated_helpful', 'same_query_every_time', 'several_people']);
    expect(rank({ k: [answer(), answer({ sqlFingerprint: 'g' })] })[0].reasons).toEqual([]);
  });
});
