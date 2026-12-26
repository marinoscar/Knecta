import { describe, expect, it, jest, beforeAll, beforeEach, afterEach } from '@jest/globals';
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { Command } from 'commander';

/**
 * `app data-agent diagnostics …` against a fake API (DIAG.7, #521):
 * `apiRequest` is replaced, so every test sees the exact path and query the
 * command asks for and answers like the diagnostics routes (a file with
 * headers, a `{ data }` envelope for the list, `{ code, message }` errors).
 */

const mockApiRequest = jest.fn<any>();

jest.unstable_mockModule('../../src/lib/api-client.js', () => ({
  apiRequest: mockApiRequest,
}));

const ONT = '11111111-1111-1111-1111-111111111111';
const CHAT = '22222222-2222-2222-2222-222222222222';
const MSG = '33333333-3333-3333-3333-333333333333';
const USER = 'abcdefgh-4444-4444-4444-444444444444';
const TOKEN = 'pat_PLANTED_SECRET_TOKEN_123';
const WARNING = 'A full bundle can hold data values. Keep it inside your deployment.';

type Reply = { status?: number; text?: string; body?: unknown; headers?: Record<string, string> };

/** Answers every request with `reply`; the request holds a token, as the real client's would. */
function respond(reply: Reply = {}): void {
  mockApiRequest.mockImplementation(async () => {
    const text = reply.text ?? (reply.body === undefined ? '{"doc":1}' : JSON.stringify(reply.body));
    return new Response(text, {
      status: reply.status ?? 200,
      headers: { authorization: `Bearer ${TOKEN}`, 'set-cookie': `refresh_token=${TOKEN}`, ...reply.headers },
    });
  });
}

const paths = (): string[] => mockApiRequest.mock.calls.map((call) => call[0] as string);

function item(over: Record<string, unknown> = {}) {
  return {
    messageId: MSG,
    chatId: CHAT,
    userId: USER,
    createdAt: '2026-12-20T10:11:12.000Z',
    mode: 'standard',
    outcome: 'answer',
    status: 'complete',
    tier: 'simple',
    durationMs: 12340,
    llmCalls: 3,
    costUsd: 0.0123,
    rating: 'down',
    reviewRequested: true,
    signals: ['repair_used', 'slow_call'],
    ...over,
  };
}

const page = (items: unknown[]) => ({ items, total: 41, page: 2, pageSize: 20, totalPages: 3 });

describe('data-agent diagnostics commands', () => {
  let cmd: typeof import('../../src/commands/data-agent.js');
  let logs: string[];
  let errs: string[];
  let writes: string[];
  let dir: string;
  let cwd: string;

  /** Everything that went to stdout, `console.log` and `process.stdout.write` alike. */
  const stdout = () => [...logs, ...writes].join('\n');
  const stderr = () => errs.join('\n');

  beforeAll(async () => {
    const brand = await import('../../src/utils/brand.js');
    brand.setColorEnabled(false);
    cmd = await import('../../src/commands/data-agent.js');
    // As with --utc: the times do not depend on the machine, and no call reads the profile.
    (await import('../../src/utils/time.js')).setUtc(true);
  });

  beforeEach(() => {
    logs = [];
    errs = [];
    writes = [];
    jest.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args.join(' '));
    });
    jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errs.push(args.join(' '));
    });
    jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as typeof process.exit);
    cwd = process.cwd();
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'da-diag-')));
    process.chdir(dir);
    respond();
  });

  afterEach(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  /** Run `app data-agent diagnostics …` through Commander. */
  async function run(...args: string[]): Promise<void> {
    const program = new Command();
    program.exitOverride();
    cmd.registerDataAgentCommands(program);
    await program.parseAsync(['data-agent', 'diagnostics', ...args], { from: 'user' });
  }

  describe('argument parsing', () => {
    it.each([
      ['--outcome', { outcome: 'nope' }, 'answer, clarification, cannot_answer, error, stopped'],
      ['--mode', { mode: 'nope' }, 'standard, deep_research'],
      ['--rating', { rating: 'nope' }, 'up, down, none'],
      [
        '--signal',
        { signal: 'nope' },
        'repair_used, fallback_taken, stream_fallback, llm_retry, llm_timeout, degenerate_output, slow_call, result_truncated, ' +
          'guard_fired, check_inconclusive, clarification_asked, cannot_answer, budget_exhausted, submit_rejected',
      ],
    ])('lists the allowed values of %s', (name, filters, allowed) => {
      expect(() => cmd.buildFilterParams(filters)).toThrow(`${name} must be one of: ${allowed} (got "nope")`);
    });

    it('lists the allowed formats and levels', () => {
      expect(() => cmd.resolveFormat('yaml', undefined, cmd.MESSAGE_FORMATS, 'md')).toThrow('--format must be one of: json, md');
      expect(() => cmd.resolveFormat('yaml', undefined, cmd.CHAT_FORMATS, 'md')).toThrow('--format must be one of: json, jsonl, md');
      expect(() => cmd.resolveFormat('json', undefined, cmd.EXPORT_FORMATS, 'jsonl')).toThrow('--format must be one of: jsonl, md');
      expect(() => cmd.resolveLevel('secret')).toThrow('--level must be one of: shareable, full');
      expect(cmd.resolveLevel(undefined)).toBe('shareable');
      expect(cmd.resolveLevel('full')).toBe('full');
      expect(cmd.parseEnum('--x', 'b', ['a', 'b'] as const)).toBe('b');
    });

    it.each(['0', '-1', '1.5', 'abc', ''])('refuses page "%s" and page size before any request', async (value) => {
      await expect(cmd.listDiagnostics({ ontology: ONT, page: value })).rejects.toThrow('--page must be a whole number of 1 or more');
      await expect(cmd.listDiagnostics({ ontology: ONT, pageSize: value })).rejects.toThrow('--page-size must be a whole number of 1 or more');
      expect(mockApiRequest).not.toHaveBeenCalled();
    });

    it('accepts 1 as the lowest page number and leaves the upper bound to the API', () => {
      expect(cmd.parsePositiveInt('--page', '1')).toBe(1);
      expect(cmd.parsePositiveInt('--page-size', 100)).toBe(100);
      expect(cmd.parsePositiveInt('--page-size', '101')).toBe(101);
    });

    it('reads a plain date as UTC midnight and keeps a zoned instant', () => {
      expect(cmd.parseInstant('--from', '2026-01-31')).toBe('2026-01-31T00:00:00.000Z');
      expect(cmd.parseInstant('--from', '2028-02-29')).toBe('2028-02-29T00:00:00.000Z');
      expect(cmd.parseInstant('--to', '2026-01-31T08:00:00Z')).toBe('2026-01-31T08:00:00Z');
      expect(cmd.parseInstant('--to', '2026-01-31T08:00:00.5+02:00')).toBe('2026-01-31T08:00:00.5+02:00');
    });

    it.each(['2026-01-31T08:00:00', '2026-01-31 08:00:00Z', 'yesterday', '2026-13-01'])('refuses "%s"', (value) => {
      expect(() => cmd.parseInstant('--from', value)).toThrow(/--from .*(YYYY-MM-DD|date that exists)/);
    });

    it.each(['2026-02-30', '2026-02-29', '2026-04-31'])('refuses the date %s, which does not exist', (value) => {
      expect(() => cmd.parseInstant('--to', value)).toThrow(`--to is not a date that exists (got "${value}")`);
    });

    it('omits empty filters and sends --user as userId', () => {
      expect(cmd.buildFilterParams({}).toString()).toBe('');
      expect(cmd.buildFilterParams({ from: '', to: '', outcome: '', mode: '', rating: '', signal: '', user: '' }).toString()).toBe('');
      const params = cmd.buildFilterParams({
        from: '2026-01-01',
        to: '2026-02-01',
        outcome: 'error',
        mode: 'deep_research',
        rating: 'none',
        signal: 'llm_retry',
        user: USER,
      });
      expect(Object.fromEntries(params)).toEqual({
        from: '2026-01-01T00:00:00.000Z',
        to: '2026-02-01T00:00:00.000Z',
        outcome: 'error',
        mode: 'deep_research',
        rating: 'none',
        signal: 'llm_retry',
        userId: USER,
      });
      expect(params.has('user')).toBe(false);
    });
  });

  describe('resolveFormat', () => {
    it('defaults to md on the terminal and json for a .json file', () => {
      expect(cmd.resolveFormat(undefined, undefined, cmd.MESSAGE_FORMATS, 'md')).toBe('md');
      expect(cmd.resolveFormat(undefined, '-', cmd.MESSAGE_FORMATS, 'md')).toBe('md');
      expect(cmd.resolveFormat(undefined, 'a/b.JSON', cmd.MESSAGE_FORMATS, 'md')).toBe('json');
      expect(cmd.resolveFormat(undefined, 'b.txt', cmd.MESSAGE_FORMATS, 'md')).toBe('md');
    });

    it('takes jsonl and md from the extension where the route offers it', () => {
      expect(cmd.resolveFormat(undefined, 'c.jsonl', cmd.CHAT_FORMATS, 'md')).toBe('jsonl');
      expect(cmd.resolveFormat(undefined, 'c.md', cmd.EXPORT_FORMATS, 'jsonl')).toBe('md');
      expect(cmd.resolveFormat(undefined, 'c.jsonl', cmd.MESSAGE_FORMATS, 'md')).toBe('md');
      expect(cmd.resolveFormat(undefined, 'c.json', cmd.EXPORT_FORMATS, 'jsonl')).toBe('jsonl');
    });

    it('lets --format win over the extension', () => {
      expect(cmd.resolveFormat('md', 'x.json', cmd.MESSAGE_FORMATS, 'md')).toBe('md');
      expect(cmd.resolveFormat('jsonl', 'x.md', cmd.EXPORT_FORMATS, 'jsonl')).toBe('jsonl');
    });
  });

  describe('routes', () => {
    const owner = `/data-agent/chats/${CHAT}/messages/${MSG}/diagnostics`;

    it('shows one answer from the owner route by default', async () => {
      await run('show', CHAT, MSG);
      expect(mockApiRequest.mock.calls).toEqual([[`${owner}?format=md&level=shareable`]]);
    });

    it('asks for json when --out ends in .json, and honours --format and --level', async () => {
      await run('show', CHAT, MSG, '--out', 'a.json');
      await run('show', CHAT, MSG, '--format', 'json', '--level', 'full');
      expect(paths()).toEqual([`${owner}?format=json&level=shareable`, `${owner}?format=json&level=full`]);
    });

    it('uses the administrator route with --ontology, with one or two ids', async () => {
      await run('show', MSG, '--ontology', ONT);
      await run('show', CHAT, MSG, '--ontology', ONT);
      const admin = `/ontologies/${ONT}/diagnostics/${MSG}?format=md&level=shareable`;
      expect(paths()).toEqual([admin, admin]);
    });

    it('needs both ids without --ontology', async () => {
      await expect(run('show', MSG)).rejects.toThrow('exit 1');
      expect(stderr()).toContain('Give the chat id and the message id.');
      expect(mockApiRequest).not.toHaveBeenCalled();
    });

    it('encodes ids in the path', async () => {
      await cmd.showDiagnostics('a/b', '../c');
      expect(paths()).toEqual(['/data-agent/chats/a%2Fb/messages/..%2Fc/diagnostics?format=md&level=shareable']);
    });

    it('reads a chat from the owner chat route', async () => {
      await run('chat', CHAT);
      await run('chat', CHAT, '--out', 'c.jsonl');
      expect(paths()).toEqual([
        `/data-agent/chats/${CHAT}/diagnostics?format=md&level=shareable`,
        `/data-agent/chats/${CHAT}/diagnostics?format=jsonl&level=shareable`,
      ]);
    });

    it('lists with the filters and paging of the ontology route', async () => {
      respond({ body: { data: page([]) } });
      await run('list', '--ontology', ONT);
      await run('list', '--ontology', ONT, '--from', '2026-01-01', '--rating', 'down', '--user', USER, '--page', '2', '--page-size', '20');
      expect(paths()).toEqual([
        `/ontologies/${ONT}/diagnostics`,
        `/ontologies/${ONT}/diagnostics?from=2026-01-01T00%3A00%3A00.000Z&rating=down&userId=${USER}&page=2&pageSize=20`,
      ]);
    });

    it('exports with the filters, jsonl and shareable by default', async () => {
      await run('export', '--ontology', ONT, '--out', '-');
      await run('export', '--ontology', ONT, '--outcome', 'error', '--mode', 'standard', '--signal', 'slow_call', '--out', 'x.md', '--level', 'full');
      expect(paths()).toEqual([
        `/ontologies/${ONT}/diagnostics/export?format=jsonl&level=shareable`,
        `/ontologies/${ONT}/diagnostics/export?outcome=error&mode=standard&signal=slow_call&format=md&level=full`,
      ]);
    });

    it.each(['list', 'export'])('%s requires --ontology', async (name) => {
      const program = new Command();
      cmd.registerDataAgentCommands(program);
      const sub = program.commands[0].commands[0].commands.find((c) => c.name() === name)!;
      sub.exitOverride().configureOutput({ writeErr: () => undefined });
      await expect(sub.parseAsync([], { from: 'user' })).rejects.toThrow("required option '--ontology <id>' not specified");
    });
  });

  describe('file output', () => {
    const disposition = (name: string) => ({ 'content-disposition': `attachment; filename="${name}"` });

    it.each([
      [null, null],
      ['inline', null],
      ['attachment; filename="../../etc/x"', 'x'],
      ['attachment; filename="..\\..\\windows\\y.json"', 'y.json'],
      ['attachment; filename="my export 1.jsonl"', 'my export 1.jsonl'],
      ['attachment; filename="/abs/z.md"', 'z.md'],
      ['attachment; filename=plain.md', 'plain.md'],
      ['attachment; filename=".."', null],
      ['attachment; filename="."', null],
    ])('reads the file name of %s', (header, expected) => {
      expect(cmd.filenameFromDisposition(header)).toBe(expected);
    });

    it.each([
      ['../../etc/x', 'x'],
      ['a b report.jsonl', 'a b report.jsonl'],
    ])('writes an export named "%s" inside the current directory', async (name, expected) => {
      respond({ text: 'line\n', headers: disposition(name) });
      const result = await cmd.exportDiagnostics({ ontology: ONT });
      expect(result.path).toBe(join(dir, expected));
      expect(readdirSync(dir)).toEqual([expected]);
      expect(readFileSync(result.path!, 'utf-8')).toBe('line\n');
    });

    it('uses its own default name when the API gives none', async () => {
      const result = await cmd.exportDiagnostics({ ontology: ONT, level: 'full', format: 'md' });
      expect(result.path).toBe(join(dir, `diagnostics-ontology-${ONT}-full.md`));
    });

    it('does not overwrite a file named by the API without --force', async () => {
      writeFileSync('kept.jsonl', 'old');
      respond({ text: 'new', headers: disposition('kept.jsonl') });
      await expect(run('export', '--ontology', ONT)).rejects.toThrow('exit 1');
      expect(readFileSync('kept.jsonl', 'utf-8')).toBe('old');
      expect(stderr()).toContain('already exists. Use --force to overwrite it.');
      await run('export', '--ontology', ONT, '--force');
      expect(readFileSync('kept.jsonl', 'utf-8')).toBe('new');
    });

    it.each([
      ['show', ['show', CHAT, MSG]],
      ['chat', ['chat', CHAT]],
      ['export', ['export', '--ontology', ONT]],
    ])('%s refuses to overwrite --out before any request, and overwrites with --force', async (_name, args) => {
      writeFileSync('out.md', 'old');
      respond({ text: 'new document' });
      await expect(run(...args, '--out', 'out.md')).rejects.toThrow('exit 1');
      expect(readFileSync('out.md', 'utf-8')).toBe('old');
      expect(mockApiRequest).not.toHaveBeenCalled();
      expect(stderr()).toContain(`${join(dir, 'out.md')} already exists`);

      await run(...args, '--out', 'out.md', '--force');
      expect(readFileSync('out.md', 'utf-8')).toBe('new document');
      expect(stdout()).toContain(`Wrote ${join(dir, 'out.md')}`);
    });

    it('returns the target path from resolveTarget', () => {
      expect(cmd.resolveTarget(undefined, 'd.md')).toBe(join(dir, 'd.md'));
      writeFileSync('d.md', 'x');
      expect(() => cmd.resolveTarget(undefined, 'd.md')).toThrow('already exists');
      expect(cmd.resolveTarget(undefined, 'd.md', true)).toBe(join(dir, 'd.md'));
    });

    it('writes nothing when the API refuses', async () => {
      respond({ status: 404 });
      await expect(run('show', CHAT, MSG, '--out', 'none.md')).rejects.toThrow('exit 1');
      expect(existsSync('none.md')).toBe(false);
    });

    it('--out - puts the export, and nothing else, on stdout; notices go to stderr', async () => {
      const text = '{"a":1}\n{"a":2}\n';
      respond({ text, headers: { 'x-diagnostics-truncated': 'true', 'x-diagnostics-count': '2', 'x-diagnostics-total': '9' } });
      await run('export', '--ontology', ONT, '--out', '-', '--level', 'full');
      expect(writes).toEqual([text]);
      expect(logs).toEqual([]);
      expect(errs).toEqual([WARNING, 'Exported the newest 2 of 9 answers. Narrow the filters to get the rest.']);
      expect(readdirSync(dir)).toEqual([]);
    });

    it.each([
      ['show', ['show', CHAT, MSG]],
      ['show --out -', ['show', CHAT, MSG, '--out', '-']],
      ['chat --out -', ['chat', CHAT, '--out', '-']],
    ])('%s prints only the document on stdout', async (_name, args) => {
      respond({ text: '# Report' });
      await run(...args, '--level', 'full');
      expect(writes).toEqual(['# Report\n']);
      expect(logs).toEqual([]);
      expect(errs).toEqual([WARNING]);
    });
  });

  describe('truncation notice', () => {
    const notice = 'Exported the newest 500 of 1234 answers. Narrow the filters to get the rest.';

    it('has the exact text', () => {
      expect(cmd.truncationNotice(500, 1234)).toBe(notice);
      expect(cmd.truncationNotice(null, null)).toBe('Exported the newest ? of ? answers. Narrow the filters to get the rest.');
    });

    it('is printed for a truncated export, whatever the case of the header names', async () => {
      respond({ headers: { 'X-DIAGNOSTICS-Truncated': 'true', 'X-Diagnostics-Count': '500', 'x-Diagnostics-TOTAL': '1234' } });
      const result = await cmd.exportDiagnostics({ ontology: ONT });
      expect(result).toMatchObject({ count: 500, total: 1234, truncated: true });
      expect(logs).toContain(notice);
      expect(stdout()).toContain('500');
    });

    it('is absent when the header says false', async () => {
      respond({ headers: { 'x-diagnostics-truncated': 'false', 'x-diagnostics-count': '3', 'x-diagnostics-total': '3' } });
      const result = await cmd.exportDiagnostics({ ontology: ONT });
      expect(result.truncated).toBe(false);
      expect(stdout() + stderr()).not.toContain('Exported the newest');
    });

    it('says "not reported" without a count header', async () => {
      const result = await cmd.exportDiagnostics({ ontology: ONT });
      expect(result).toMatchObject({ count: null, total: null, truncated: false });
      expect(stdout()).toContain('not reported');
    });

    it('reportExport says nothing for a complete stdout export', () => {
      cmd.reportExport({ path: null, bytes: 1, count: 1, total: 1, truncated: false });
      expect([...logs, ...errs, ...writes]).toEqual([]);
    });
  });

  describe('level', () => {
    it('is shareable by default, with no notice', async () => {
      await run('export', '--ontology', ONT);
      expect(paths()[0]).toContain('level=shareable');
      expect(stdout() + stderr()).not.toContain(WARNING);
    });

    it('full prints the notice once before the request and never prompts', async () => {
      let seenBeforeRequest = false;
      mockApiRequest.mockImplementation(async () => {
        seenBeforeRequest = logs.includes(WARNING);
        return new Response('{}');
      });
      const read = jest.spyOn(process.stdin, 'read');
      const on = jest.spyOn(process.stdin, 'on');
      await run('export', '--ontology', ONT, '--level', 'full');
      expect(seenBeforeRequest).toBe(true);
      expect(logs.filter((line) => line === WARNING)).toHaveLength(1);
      expect(read).not.toHaveBeenCalled();
      expect(on).not.toHaveBeenCalled();
    });
  });

  describe('errors', () => {
    const commands: Array<[string, string[], string]> = [
      ['show', ['show', CHAT, MSG], 'data_agent:read'],
      ['chat', ['chat', CHAT], 'data_agent:read'],
      ['show --ontology', ['show', MSG, '--ontology', ONT], 'data_agent:diagnostics'],
      ['list', ['list', '--ontology', ONT], 'data_agent:diagnostics'],
      ['export', ['export', '--ontology', ONT], 'data_agent:diagnostics'],
    ];

    async function failing(args: string[], reply: Reply): Promise<string> {
      respond(reply);
      errs.length = 0;
      await expect(run(...args)).rejects.toThrow('exit 1');
      expect(process.exit).toHaveBeenLastCalledWith(1);
      expect(stdout() + stderr()).not.toContain(TOKEN);
      expect(readdirSync(dir)).toEqual([]);
      expect(writes).toEqual([]);
      return stderr();
    }

    it.each(commands)('%s: 404, and 403 naming the permission', async (_name, args, permission) => {
      expect(await failing(args, { status: 404 })).toContain('Diagnostics are switched off or the id was not found.');
      expect(await failing(args, { status: 403 })).toContain(`Not allowed. This needs the ${permission} permission.`);
    });

    it.each(commands)('%s: 429 with and without Retry-After', async (_name, args) => {
      expect(await failing(args, { status: 429, headers: { 'Retry-After': '41.2' } })).toContain(
        'Too many downloads. Try again in 42 seconds.'
      );
      expect(await failing(args, { status: 429 })).toContain('Too many downloads. Try again later.');
    });

    it.each(commands)('%s: 400 with the message of the API', async (_name, args) => {
      const out = await failing(args, { status: 400, body: { code: 'VALIDATION_FAILED', message: '"to" must be after "from"' } });
      expect(out).toContain('"to" must be after "from" [VALIDATION_FAILED]');
    });

    it('joins several messages and falls back to the status', async () => {
      const many = await cmd.failure(new Response(JSON.stringify({ message: ['a', 'b'] }), { status: 400 }), 'p', 'Failed');
      expect(many.message).toBe('a; b');
      const html = await cmd.failure(new Response('<html>', { status: 502 }), 'p', 'Failed');
      expect(html.message).toBe('Failed (HTTP 502)');
    });

    it('prints an error of the client itself and exits 1', async () => {
      mockApiRequest.mockRejectedValue(new Error('Not authenticated. Run: app auth login'));
      await expect(run('chat', CHAT)).rejects.toThrow('exit 1');
      expect(stderr()).toContain('Not authenticated. Run: app auth login');
      expect(stdout()).toBe('');
    });

    it('prints and writes no token on success either', async () => {
      respond({ text: 'document', headers: { 'content-disposition': 'attachment; filename="d.jsonl"' } });
      await run('export', '--ontology', ONT, '--level', 'full');
      await run('show', CHAT, MSG);
      expect(stdout() + stderr() + readFileSync('d.jsonl', 'utf-8')).not.toContain(TOKEN);
    });
  });

  describe('list output', () => {
    it('prints the columns, the review mark with its footer and a shortened user id', () => {
      cmd.printSummaryPage(page([item()]) as never, ONT);
      const out = stdout();
      expect(out).toContain(`ontology ${ONT}`);
      for (const column of ['TIME (UTC)', 'USER', 'MODE', 'OUTCOME', 'TIER', 'DURATION', 'CALLS', 'COST', 'RATING', 'MESSAGE', 'SIGNALS']) {
        expect(out).toContain(column);
      }
      const row = logs.find((line) => line.includes(MSG))!;
      for (const cell of ['2026-12-20 10:11', 'abcdefgh…', 'standard', 'answer', 'simple', '12.3s', '$0.0123', 'down*', 'repair_used, slow_call']) {
        expect(row).toContain(cell);
      }
      expect(out).not.toContain(USER);
      expect(out).toContain('1 of 41 answers');
      expect(out).toContain('page 2 of 3');
      expect(out).toContain('* the user asked for a review');
      expect(out).toContain('--json prints them whole');
    });

    it('shows dashes for missing figures and no review footer without a request', () => {
      cmd.printSummaryPage(
        page([item({ userId: 'short', tier: null, durationMs: null, llmCalls: null, costUsd: null, rating: null, reviewRequested: false, signals: [] })]) as never,
        ONT
      );
      const row = logs.find((line) => line.includes(MSG))!;
      expect(row).toContain('short');
      expect(row.split(/\s{2,}/).filter((cell) => cell === '-')).toHaveLength(6);
      expect(stdout()).not.toContain('asked for a review');
    });

    it('says when nothing matches', () => {
      cmd.printSummaryPage(page([]) as never, ONT);
      expect(stdout()).toContain('No answers match');
      expect(stdout()).not.toContain('MESSAGE');
    });

    it('--json prints the data of the envelope unchanged', async () => {
      const data = { ...page([item()]), extra: { kept: true } };
      respond({ body: { data } });
      await run('list', '--ontology', ONT, '--json');
      expect(logs).toHaveLength(1);
      expect(JSON.parse(logs[0])).toEqual(data);
    });

    it('prints a table without --json', async () => {
      respond({ body: { data: page([item()]) } });
      await run('list', '--ontology', ONT);
      expect(stdout()).toContain('TIME (UTC)');
    });
  });

  describe('CLI colour rule', () => {
    it('uses no chalk and no ANSI escape in data-agent.ts', () => {
      const source = readFileSync(fileURLToPath(new URL('../../src/commands/data-agent.ts', import.meta.url)), 'utf-8');
      expect(source).not.toMatch(/from ['"]chalk['"]/);
      for (const escape of ['\\x1b[', '\\u001b[', '\\033[', '\x1b[']) expect(source).not.toContain(escape);
    });
  });
});
