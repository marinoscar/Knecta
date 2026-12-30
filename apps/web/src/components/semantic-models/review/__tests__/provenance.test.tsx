/** #1348: where an element comes from: the words, "Where this comes from" and the passage of the context. */
import { describe, it, expect } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { server } from '../../../../__tests__/mocks/server';
import { render } from '../../../../__tests__/utils/test-utils';
import type { ProvenanceEntry } from '../../../../services/semanticModelElements';
import { formatDate } from '../../../../ui/time';
import { pagesText, partNames, provenanceInShort, provenanceLines } from '../provenanceText';
import { foundLabel, originLabel } from '../relationshipEvidence';
import { WhereFrom } from '../WhereFrom';

const NAMES = partNames([
  { id: 'note', fileName: null, title: 'Notes' },
  { id: 'dictionary', fileName: 'Diccionario.pdf', title: 'Diccionario' },
  { id: 'queries', fileName: 'consultas.sql', title: 'consultas' },
]);
const texts = (entries: ProvenanceEntry[], names = NAMES) => provenanceLines(entries, names).map((l) => l.text);

const ALL: ProvenanceEntry[] = [
  { kind: 'note', partId: 'note', sectionId: 's-note' },
  { kind: 'document', partId: 'dictionary', sectionId: 's-doc', pageFrom: 12, pageTo: 14 },
  { kind: 'view', viewName: 'sales.v_billing' },
  { kind: 'sql_file', partId: 'queries', statements: 9, fingerprints: 4 },
  { kind: 'query_history', statements: 1, fingerprints: 1, lastSeen: '2026-03-02T12:00:00.000Z' },
  { kind: 'catalog' },
  { kind: 'profile' },
];

describe('the lines of an element', () => {
  it('says each source in its own words', () => {
    expect(texts(ALL)).toEqual([
      'Your notes',
      'Diccionario.pdf, pages 12 to 14',
      'The view sales.v_billing',
      'consultas.sql, seen in 9 statements',
      `Past queries of the database, seen in 1 query, last on ${formatDate('2026-03-02T12:00:00.000Z')}`,
      'Declared in the database',
      'The data itself',
    ]);
  });

  it('counts in the singular and the plural, and leaves out what is not known', () => {
    expect(texts([{ kind: 'sql_file', partId: 'queries', statements: 1 }, { kind: 'query_history', statements: 1200 }])).toEqual([
      'consultas.sql, seen in 1 statement',
      'Past queries of the database, seen in 1,200 queries',
    ]);
    expect(texts([{ kind: 'sql_file', partId: 'queries' }, { kind: 'query_history' }, { kind: 'view' }])).toEqual(['consultas.sql', 'Past queries of the database', 'A view of the database']);
    expect([pagesText(), pagesText(3), pagesText(3, 3), pagesText(3, null), pagesText(1000, 1001)]).toEqual([null, 'page 3', 'page 3', 'page 3', 'pages 1,000 to 1,001']);
    expect(texts([{ kind: 'something_new' } as never])).toEqual([]);
  });

  it('says of a deleted part that it is gone, and offers nothing to open', () => {
    const gone: ProvenanceEntry[] = [
      { kind: 'note', partId: 'x', sectionId: 's1' },
      { kind: 'document', partId: 'x', sectionId: 's2', pageFrom: 1 },
      { kind: 'sql_file', partId: 'x', statements: 2 },
    ];
    const lines = provenanceLines(gone, NAMES);

    expect(lines.map((l) => l.text)).toEqual(['A note that is no longer in the context', 'A document that is no longer in the context', 'A SQL file that is no longer in the context, seen in 2 statements']);
    expect(lines.some((l) => l.sectionId)).toBe(false);
  });

  it('names no file, but offers the passage, while the names could not be read: nothing is called gone', () => {
    const lines = provenanceLines(ALL.slice(0, 4), null);

    expect(lines.map((l) => [l.text, l.sectionId])).toEqual([
      ['Your notes', 's-note'],
      ['A document of the context, pages 12 to 14', 's-doc'],
      ['The view sales.v_billing', undefined],
      ['A SQL file of the context, seen in 9 statements', undefined],
    ]);
  });

  it('numbers passages that read the same, and keeps one of the lines that open nothing', () => {
    const passage = (sectionId: string): ProvenanceEntry => ({ kind: 'note', partId: 'note', sectionId });

    expect(texts([passage('a'), passage('b'), { kind: 'catalog' }, { kind: 'catalog' }])).toEqual(['Your notes, passage 1 of 2', 'Your notes, passage 2 of 2', 'Declared in the database']);
    expect(texts([passage('a')])).toEqual(['Your notes']);
    expect(texts([{ kind: 'note', partId: 'gone', sectionId: 'a' }, { kind: 'note', partId: 'gone', sectionId: 'b' }])).toEqual(['A note that is no longer in the context']);
  });
});

describe('the short form of a list', () => {
  it('joins three phrases at most, the first with a capital, and leaves the profile out', () => {
    expect(provenanceInShort([ALL[6], ...ALL.slice(3, 4), ...ALL.slice(1, 3), ALL[0]], NAMES)).toBe(
      'Seen in 9 statements of consultas.sql · described on pages 12 to 14 of Diccionario.pdf · used in the view sales.v_billing',
    );
    expect(provenanceInShort([{ kind: 'query_history', statements: 1 }, { kind: 'catalog' }, { kind: 'note' }], NAMES)).toBe('Seen in 1 query · declared in the database · follows your notes');
  });

  it('says each phrase once, nothing of a deleted part, and names none that could not be read', () => {
    expect(provenanceInShort([{ kind: 'note' }, { kind: 'note' }], NAMES)).toBe('Follows your notes');
    expect(provenanceInShort([{ kind: 'document', partId: 'x' }, { kind: 'sql_file', partId: 'x', statements: 3 }], NAMES)).toBeNull();
    expect(provenanceInShort([{ kind: 'document', partId: 'x' }, { kind: 'sql_file', partId: 'y' }, { kind: 'view' }, { kind: 'query_history' }], null)).toBe(
      'Described in a document · seen in a SQL file · used in a view',
    );
    expect(provenanceInShort([{ kind: 'profile' }], NAMES)).toBeNull();
    expect([provenanceInShort(null, NAMES), provenanceInShort(undefined, NAMES), provenanceInShort([], NAMES)]).toEqual([null, null, null]);
  });
});

describe('how a relationship was found', () => {
  it('says that an inferred join was seen in SQL, and keeps the label of the others', () => {
    expect(foundLabel({ origin: 'inferred', evidence: { candidateSource: 'query_join' } })).toBe('Seen in existing SQL');
    expect(foundLabel({ origin: 'inferred', evidence: { candidateSource: 'naming_pattern' } })).toBe(originLabel('inferred'));
    expect(foundLabel({ origin: 'user', evidence: { candidateSource: 'query_join' } })).toBe(originLabel('user'));
    expect(foundLabel({ origin: 'declared', evidence: {} })).toBe(originLabel('declared'));
  });
});

const contextRead = { count: 0 };
const serveContext = (answer: () => Response = () => HttpResponse.json({ data: { parts: [{ id: 'dictionary', fileName: 'Diccionario.pdf', title: 'd' }, { id: 'note', fileName: null, title: 'Notes' }] } })) => {
  contextRead.count = 0;
  server.use(
    http.get('*/api/semantic-models/model-1/context', () => {
      contextRead.count++;
      return answer();
    }),
  );
};
const SECTION = { id: 's-doc', partId: 'dictionary', title: 'Diccionario', fileName: 'Diccionario.pdf', kind: 'file', heading: 'Ventas', pageFrom: 12, pageTo: 14, text: 'Line one\n<b>bold</b> **not bold** <img src=x onerror=alert(1)>' };
const where = (provenance: ProvenanceEntry[] | null) => render(<WhereFrom modelId="model-1" element={{ provenance }} />);
const list = () => screen.findByRole('list', { name: 'Where this comes from' });

describe('WhereFrom', () => {
  it('shows nothing when nothing is known, and reads nothing', () => {
    serveContext();
    for (const provenance of [null, [], [{ kind: 'something_new' } as never]]) {
      const { unmount } = where(provenance);
      expect(screen.queryByText('Where this comes from')).not.toBeInTheDocument();
      unmount();
    }
    expect(contextRead.count).toBe(0);
  });

  it('reads the context only when an entry names a part', async () => {
    serveContext();
    where([{ kind: 'view', viewName: 'sales.v' }, { kind: 'catalog' }]);

    expect(within(await list()).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['The view sales.v', 'Declared in the database']);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(contextRead.count).toBe(0);
  });

  it('waits for the names, then lists them, and offers the passages', async () => {
    serveContext();
    where([ALL[1], { kind: 'catalog' }]);
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();

    expect(await screen.findByRole('button', { name: 'Diccionario.pdf, pages 12 to 14' })).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(contextRead.count).toBe(1);
  });

  it('still lists the sources when the context cannot be read, without an alert', async () => {
    serveContext(() => HttpResponse.json({}, { status: 500 }));
    where([ALL[1]]);

    expect(await screen.findByRole('button', { name: 'A document of the context, pages 12 to 14' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  const open = async (answer: () => Response | Promise<Response>) => {
    serveContext();
    server.use(http.get('*/api/semantic-models/model-1/context/sections/s-doc', answer));
    const user = userEvent.setup();
    where([ALL[1]]);
    await user.click(await screen.findByRole('button', { name: 'Diccionario.pdf, pages 12 to 14' }));
    return { user, dialog: screen.getByRole('dialog', { name: 'Diccionario.pdf, pages 12 to 14' }) };
  };

  it('opens the passage, shows its markup as text, and closes', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { user, dialog } = await open(async () => {
      await held;
      return HttpResponse.json({ data: SECTION });
    });
    expect(within(dialog).queryByText(/Line one/)).not.toBeInTheDocument();
    release();

    expect(await within(dialog).findByRole('heading', { name: 'Ventas' })).toBeInTheDocument();
    const text = within(dialog).getByText(/Line one/);
    expect(text.textContent).toBe(SECTION.text);
    expect(dialog.querySelector('b, img, strong')).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('says of a 404 that the text is no longer there, whatever its body, with nothing to retry', async () => {
    const { dialog } = await open(() => HttpResponse.json({ code: 'SOMETHING_ELSE', message: 'no' }, { status: 404 }));

    expect(await within(dialog).findByText('This text is no longer in the context. It was changed or removed after the model was generated.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /try again|retry/i })).not.toBeInTheDocument();
  });

  it('shows an error and reads again on Retry', async () => {
    let calls = 0;
    const { user, dialog } = await open(() => (++calls === 1 ? HttpResponse.json({ message: 'The server is busy.' }, { status: 503 }) : HttpResponse.json({ data: { ...SECTION, heading: null } })));

    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /try again|retry/i }));

    expect(await within(dialog).findByText(/Line one/)).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(calls).toBe(2);
  });
});
