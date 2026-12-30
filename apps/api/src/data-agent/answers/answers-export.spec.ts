import * as XLSX from 'xlsx';
import { answersTable, writeAnswersFile, type AnswerExportRow } from './answers-export';
import { allAnswersExportQuerySchema, answersExportQuerySchema } from './dto/answers-query.dto';
import type { AnswerSummary } from './answers.types';

const COLUMNS = [
  'asked_at', 'asked_by', 'question', 'follow_up', 'mode', 'outcome', 'rating', 'reason', 'review_requested', 'verified',
  'provider', 'model_name', 'model', 'tokens_prompt', 'tokens_completion', 'tokens_total', 'duration_seconds', 'model_calls', 'signals',
  'chat_id', 'message_id',
];

const answer = (over: Partial<AnswerSummary> = {}): AnswerSummary => ({
  messageId: 'message-1',
  chatId: 'chat-1',
  userId: 'user-1',
  userName: 'Lucía Herrera',
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  question: '¿Cuánto vendimos en marzo?',
  followUp: true,
  mode: 'standard',
  outcome: 'answer',
  status: 'complete',
  tier: 'simple',
  durationMs: 12_340,
  llmCalls: 5,
  tokens: { prompt: 100, completion: 20, total: 120 },
  provider: 'openai',
  modelName: 'Fast model',
  model: 'gpt-5.5',
  models: ['gpt-5.5', 'gpt-5.5-mini'],
  rating: 'down',
  reason: 'wrong_number' as AnswerSummary['reason'],
  reviewRequested: true,
  reviewOpen: true,
  verified: 'saved',
  verifiedQueryId: 'query-1',
  signals: ['slow_call', 'llm_retry'],
  ...over,
});

/** An old answer: nothing was recorded about its run and nobody rated it. */
const bare = answer({
  userName: null, question: null, followUp: false, tier: null, durationMs: null, llmCalls: null, tokens: null, provider: null, modelName: null, model: null,
  models: [], rating: null, reason: null, reviewRequested: false, reviewOpen: false, verified: null, verifiedQueryId: null, signals: [],
});

const rows = (...answers: AnswerSummary[]): AnswerExportRow[] => answers.map((a) => ({ answer: a }));
const csv = (...answers: AnswerSummary[]) => writeAnswersFile('csv', answersTable(rows(...answers), false)).toString('utf8');
const sheet = (...answers: AnswerSummary[]) => {
  const book = XLSX.read(writeAnswersFile('xlsx', answersTable(rows(...answers), false)), { type: 'buffer', cellFormula: true });
  expect(book.SheetNames).toEqual(['Answers']);
  return book.Sheets.Answers;
};

describe('answersTable', () => {
  it('has the columns in order, and the two ontology columns only in the file of every ontology', () => {
    expect(answersTable([], false)).toEqual([COLUMNS]);
    expect(answersTable([], true)).toEqual([[...COLUMNS, 'ontology_id', 'ontology']]);
    const [, row] = answersTable([{ answer: answer(), ontology: { id: 'ontology-1', name: 'Ventas' } }], true);
    expect(row.slice(-2)).toEqual(['ontology-1', 'Ventas']);
  });

  it('has no column for cost, a comment, SQL, the answer or a review note', () => {
    const names = answersTable([], true)[0].join(' ');
    expect(names).not.toMatch(/cost|usd|price|comment|sql|note|content|answer/i);
  });

  it('fills one row', () => {
    expect(answersTable(rows(answer()), false)[1]).toEqual([
      '2026-12-01T10:00:00.000Z', 'Lucía Herrera', '¿Cuánto vendimos en marzo?', true, 'standard', 'answer', 'down', 'wrong_number', true, 'saved',
      'openai', 'Fast model', 'gpt-5.5', 100, 20, 120, 12.34, 5, 'slow_call; llm_retry', 'chat-1', 'message-1',
    ]);
  });
});

describe('CSV', () => {
  it('starts with a byte order mark, ends lines with CRLF and quotes', () => {
    const file = csv(answer({ question: 'two\nlines, "quoted"' }));
    expect(writeAnswersFile('csv', [['a']]).subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(file).toBe(
      `\uFEFF${COLUMNS.join(',')}\r\n` +
        '2026-12-01T10:00:00.000Z,Lucía Herrera,"two\nlines, ""quoted""",true,standard,answer,down,wrong_number,true,saved,' +
        'openai,Fast model,gpt-5.5,100,20,120,12.34,5,slow_call; llm_retry,chat-1,message-1\r\n',
    );
  });

  it('leaves a cell empty when the value was not recorded, and names the person by id', () => {
    expect(csv(bare).split('\r\n')[1]).toBe('2026-12-01T10:00:00.000Z,user-1,,false,standard,answer,,,false,,,,,,,,,,,chat-1,message-1');
  });

  it('keeps a spreadsheet from running a question or a name as a formula', () => {
    const file = csv(answer({ question: '=HYPERLINK("http://x")', userName: '@SUM(1)' }));
    expect(file).toContain(`,'@SUM(1),"'=HYPERLINK(""http://x"")",`);
  });

  it('keeps a long question whole', () => {
    expect(csv(answer({ question: 'x'.repeat(40_000) }))).toContain('x'.repeat(40_000));
  });
});

describe('Excel', () => {
  it('holds the header and typed cells', () => {
    const ws = sheet(answer());
    expect((XLSX.utils.sheet_to_json(ws, { header: 1 }) as unknown[][])[0]).toEqual(COLUMNS);
    expect(ws.A2).toMatchObject({ t: 's', v: '2026-12-01T10:00:00.000Z' });
    expect(ws.C2).toMatchObject({ t: 's', v: '¿Cuánto vendimos en marzo?' });
    expect(ws.D2).toMatchObject({ t: 'b', v: true });
    expect(ws.N2).toMatchObject({ t: 'n', v: 100 });
    expect(ws.Q2).toMatchObject({ t: 'n', v: 12.34 });
  });

  it('writes no cell for a value that was not recorded', () => {
    const ws = sheet(bare);
    const written = Object.keys(ws).filter((ref) => /^[A-Z]+2$/.test(ref)).sort();
    expect(written).toEqual(['A2', 'B2', 'D2', 'E2', 'F2', 'I2', 'T2', 'U2']);
    expect(ws.B2.v).toBe('user-1');
  });

  it.each(['=1+1', '+1', '-1+2', '@SUM(1)', '\t=1'])('a question %j is a string, not a formula', (question) => {
    const ws = sheet(answer({ question, userName: question }));
    for (const ref of ['B2', 'C2']) {
      expect(ws[ref]).toMatchObject({ t: 's', v: question });
      expect(ws[ref].f).toBeUndefined();
    }
  });

  it('cuts a question that no Excel cell can hold and says so', () => {
    const exact = 'x'.repeat(32_767);
    expect(sheet(answer({ question: exact })).C2.v).toBe(exact);

    // Emoji take two units each: at one of the two offsets the cut falls inside a pair
    for (const prefix of ['', 'x']) {
      const cut = sheet(answer({ question: prefix + '😀'.repeat(20_000) })).C2.v as string;
      expect(cut.length).toBeLessThanOrEqual(32_767);
      expect(cut.length).toBeGreaterThan(32_600);
      expect(cut).toMatch(/… \[cut: too long for an Excel cell, the CSV file has the whole text\]$/);
      expect(cut).not.toContain('\uFFFD');
    }
  });

  it('replaces the characters that would make Excel refuse the file', () => {
    expect(sheet(answer({ question: 'a\uFFFFb\uFFFEc\u0001d' })).C2.v).toBe('a\uFFFDb\uFFFDc\u0001d');
  });
});

describe('the query', () => {
  it('takes xlsx by default and the filters of the list, without a page', () => {
    expect(answersExportQuerySchema.parse({})).toEqual({ format: 'xlsx' });
    expect(answersExportQuerySchema.parse({ format: 'csv', verified: 'no', model: 'gpt-5.5', page: '2' })).toEqual({
      format: 'csv',
      verified: 'no',
      model: 'gpt-5.5',
    });
    expect(answersExportQuerySchema.safeParse({ format: 'xls' }).success).toBe(false);
  });

  it('takes a period only for every ontology', () => {
    expect(allAnswersExportQuerySchema.parse({ rating: 'up', from: '2026-01-01T00:00:00Z' })).toEqual({
      format: 'xlsx',
      from: new Date('2026-01-01T00:00:00Z'),
    });
    expect(allAnswersExportQuerySchema.safeParse({ from: '2026-02-01T00:00:00Z', to: '2026-01-01T00:00:00Z' }).success).toBe(false);
  });
});
