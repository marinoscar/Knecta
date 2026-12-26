import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #516 (epic #514): diagnostic bundles hold questions, SQL and prompts, and
 * are read through the web API only. Nothing under `src/mcp/` imports the
 * diagnostics code. Nor the Answers code (ANS.2, #973), which returns the
 * questions of every user, nor the usage code (QU.3, #1054), which says what
 * they asked.
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

const mcpFiles = sourceFiles(join(SRC, 'mcp')).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8'),
}));

const IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"]([^'"]+)['"]/g;

describe('MCP never reaches diagnostics (architecture)', () => {
  it('finds the MCP sources', () => {
    expect(mcpFiles.length).toBeGreaterThan(0);
  });

  it('no file under src/mcp/ imports from data-agent/diagnostics', () => {
    const offenders = mcpFiles.flatMap((f) =>
      [...f.text.matchAll(IMPORT)].filter((m) => /(^|\/)diagnostics(\/|$)/.test(m[1])).map((m) => `${f.path} -> ${m[1]}`),
    );
    expect(offenders).toEqual([]);
  });

  it('no file under src/mcp/ imports from data-agent/answers', () => {
    const offenders = mcpFiles.flatMap((f) =>
      [...f.text.matchAll(IMPORT)].filter((m) => /(^|\/)answers(\/|\.|$)/.test(m[1])).map((m) => `${f.path} -> ${m[1]}`),
    );
    expect(offenders).toEqual([]);
    expect(mcpFiles.filter((f) => /\b(AnswersService|VerifiedQueryAnswersService)\b/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('no file under src/mcp/ imports from data-agent/usage or reads its tables', () => {
    const offenders = mcpFiles.flatMap((f) =>
      [...f.text.matchAll(IMPORT)].filter((m) => /data-agent\/usage(\/|$)|(^|\/)answer-(usage|suggestions)/.test(m[1])).map((m) => `${f.path} -> ${m[1]}`),
    );
    expect(offenders).toEqual([]);
    expect(mcpFiles.filter((f) => /\b(AnswerUsageRecorder|AnswerUsageService|AnswerSuggestionsService|UsageGroupsReader|dataAgentAnswerUsage\w*|dataAgentQuerySuggestionDismissal)\b|data_agent_(answer_usage|query_suggestion)/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('no MCP file names the diagnostics service', () => {
    expect(mcpFiles.filter((f) => /\b(DiagnosticsService|buildBundle|redactBundle)\b/.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
