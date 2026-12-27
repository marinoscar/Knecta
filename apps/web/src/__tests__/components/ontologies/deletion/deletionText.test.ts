import { describe, expect, it } from 'vitest';
import {
  deletedText,
  deleteStartError,
  deletionErrorText,
  deletionIntro,
  deletionLines,
  deletionListLine,
  isDeletionRunning,
  startedText,
} from '../../../../components/ontologies/deletion/deletionText';
import { deletionPreview, ontologyDeletion, stoppedDeletion } from '../../../helpers/ontologyDeletion';

const lines = (over: Parameters<typeof deletionPreview>[0] = {}) =>
  deletionLines(deletionPreview(over)).map((l) => [l.count === null ? l.text : `${l.count.toLocaleString('en-US')} ${l.text}`.replace(' ,', ','), l.detail]);

describe('deletionLines', () => {
  it('names what goes, in order, with its numbers', () => {
    expect(lines().map(([text]) => text)).toEqual([
      '47 chats of 9 people',
      '386 business concepts',
      '23 verified queries',
      '412 tables, 13,640 fields and 10 metrics in the data graph',
      '58 check-ups',
    ]);
    expect(lines()[0][1]).toBe('With their answers and feedback. 6 shared links stop working.');
    expect(lines()[1][1]).toBe('124 added or reviewed by people');
  });

  it('uses the singular for 1', () => {
    const one = lines({
      chats: { count: 1, people: 1, yours: 0, activeShares: 1 },
      concepts: { count: 1, byPeople: 1 },
      verifiedQueries: 1,
      graph: { datasets: 1, fields: 1, metrics: 1, relationships: 0 },
      checkups: 1,
    });
    expect(one.map(([text]) => text)).toEqual(['1 chat of 1 person', '1 business concept', '1 verified query', '1 table, 1 field and 1 metric in the data graph', '1 check-up']);
    expect(one[0][1]).toBe('With its answers and feedback. 1 shared link stops working.');
  });

  it("says when every chat is the person's own", () => {
    expect(lines({ chats: { count: 12, people: 1, yours: 12, activeShares: 0 } })[0]).toEqual(['12 chats, all yours', 'With their answers and feedback.']);
  });

  it('leaves out what there is none of, and never shows an unknown graph as 0', () => {
    const none = { chats: { count: 0, people: 0, yours: 0, activeShares: 0 }, concepts: { count: 0, byPeople: 0 }, verifiedQueries: 0, checkups: 0 };
    expect(lines({ ...none, graph: { datasets: 0, fields: 0, metrics: 0, relationships: 0 } })).toEqual([]);
    expect(lines({ ...none, graph: { datasets: 3, fields: 20, metrics: 0, relationships: 2 } })).toEqual([['3 tables and 20 fields in the data graph', undefined]]);
    expect(lines({ ...none, graph: null })).toEqual([['The data graph', 'Its size could not be read']]);
  });
});

describe('deletionIntro', () => {
  it('says several minutes only for more than 500 tables or an unknown size', () => {
    const graph = { datasets: 500, fields: 1, metrics: 1, relationships: 1 };
    expect(deletionIntro(deletionPreview({ graph }))).toBe('This cannot be undone, and it affects other people. It runs in the background.');
    expect(deletionIntro(deletionPreview({ graph: { ...graph, datasets: 501 } }))).toMatch(/can take several minutes/);
    expect(deletionIntro(deletionPreview({ graph: null }))).toMatch(/can take several minutes/);
    expect(deletionIntro(null)).toMatch(/can take several minutes/);
    expect(deletionIntro(undefined)).toBe('This cannot be undone. It runs in the background.');
  });
});

describe('deletion state in words', () => {
  it('gives the line of the list', () => {
    expect(deletionListLine(ontologyDeletion({ stepIndex: 3 }))).toBe('Step 3 of 5 · Delete the business glossary');
    expect(deletionListLine(stoppedDeletion())).toBe('Stopped at step 2 of 5 · Delete the data graph');
  });

  it('says who started it and when, with the day only when it was another one', () => {
    const at = new Date(2026, 11, 24, 10, 42);
    const by = { id: 'u', displayName: 'María López' };
    expect(startedText({ startedAt: at.toISOString(), startedBy: by }, new Date(2026, 11, 24, 12))).toMatch(/^Started by María López at 10:42/);
    expect(startedText({ startedAt: at.toISOString(), startedBy: by }, new Date(2026, 11, 25, 12))).toMatch(/^Started by María López on .+ at 10:42/);
    expect(startedText({ startedAt: at.toISOString(), startedBy: null }, at)).toMatch(/^Started at 10:42/);
  });

  it('never shows an unknown code', () => {
    expect(deletionErrorText('graph_unavailable')).toMatch(/graph database did not answer/);
    expect(deletionErrorText('something_new')).toBe(deletionErrorText('internal'));
    expect(deletionErrorText(null)).not.toMatch(/_/);
  });

  it('polls a deletion that runs, or has no recorded progress, but not one that stopped', () => {
    expect(isDeletionRunning({ status: 'deleting', deletion: ontologyDeletion() })).toBe(true);
    expect(isDeletionRunning({ status: 'deleting', deletion: null })).toBe(true);
    expect(isDeletionRunning({ status: 'deleting', deletion: stoppedDeletion() })).toBe(false);
    expect(isDeletionRunning({ status: 'ready', deletion: null })).toBe(false);
  });

  it('says the end, for one or several', () => {
    expect(deletedText(['Ventas'])).toBe('“Ventas” was deleted. Its semantic model is still there.');
    expect(deletedText(['Ventas', 'Pozos'])).toBe('“Ventas”, “Pozos” were deleted. Their semantic models are still there.');
  });

  it('names no semantic model at the end when there was none (#1229)', () => {
    expect(deletedText(['Proveedores'], false)).toBe('“Proveedores” was deleted.');
    expect(deletedText(['Proveedores', 'Pozos'], false)).toBe('“Proveedores”, “Pozos” were deleted.');
  });

  it('says why a deletion did not start', () => {
    const refusal = (code: string | undefined, status: number) => Object.assign(new Error('Conflict'), { code, status });
    expect(deleteStartError(refusal('ONTOLOGY_BUILDING', 409))).toEqual({ message: 'A build of this ontology is running. You can delete it when the build ends.', outOfDate: true });
    expect(deleteStartError(refusal('ONTOLOGY_DELETING', 409))).toEqual({ message: 'This ontology is already being deleted.', outOfDate: true });
    expect(deleteStartError(new Error('Boom'))).toEqual({ message: 'Boom', outOfDate: false });
  });
});
