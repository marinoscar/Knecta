/**
 * SCE.5 (#1339): the context of a semantic model reaches a prompt through one
 * seam. A builder takes it as an argument and writes it with `contextBlock`,
 * first; what a call is given is chosen by `RunCallContext` in a run and by
 * `ModelContextService` on a stored model; no other code reads the text of the
 * context into a prompt, and no log line or audit row holds it.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

const SRC = join(__dirname, '..', '..', 'src', 'semantic-models');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => {
  const text = readFileSync(path, 'utf8');
  // Comments name these things to explain them
  return { path: relative(SRC, path).replace(/\\/g, '/'), text, code: text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '') };
});
const naming = (pattern: RegExp) => files.filter((f) => pattern.test(f.code)).map((f) => f.path).sort();
const source = (path: string) => files.find((f) => f.path === path)!.code;

/** What stands between the parenthesis that follows each match and the one that closes it. */
function argumentsOf(code: string, opening: RegExp): string[] {
  return [...code.matchAll(opening)].map((match) => {
    let depth = 1;
    let end = match.index! + match[0].length;
    for (; end < code.length && depth > 0; end++) depth += code[end] === '(' ? 1 : code[end] === ')' ? -1 : 0;
    return code.slice(match.index! + match[0].length, end - 1);
  });
}

/** The files whose prompts start with the block of the context. */
const BUILDERS = [
  'agent/prompts/cross-source-relationships-prompt.ts',
  'agent/prompts/describe-dataset-prompt.ts',
  'agent/prompts/generate-relationships-prompt.ts',
  'agent/prompts/propose-metrics-prompt.ts',
  'agent/prompts/repair-metrics-prompt.ts',
  'agent/prompts/verify-prompt.ts',
  'dataset-queries/dataset-query-draft.prompt.ts',
  'domains/suggest-domains-prompt.ts',
  'drafts/prompts/relationship-draft.prompt.ts',
  'suggestions/suggestion-prompt.ts',
];
/** Builders that hand the context to one of the above. */
const DELEGATES: Record<string, string> = {
  'drafts/prompts/dataset-draft.prompt.ts': 'buildDescribeDatasetPrompt',
  'drafts/prompts/metric-draft.prompt.ts': 'buildProposeMetricsPrompt',
};
/** The services that call a model on a stored model. */
const STORED_MODEL_SERVICES = [
  'dataset-queries/dataset-query-draft.service.ts',
  'domains/semantic-model-domains.service.ts',
  'drafts/drafts.service.ts',
  'suggestions/suggestions.service.ts',
];

describe('Generation context (architecture)', () => {
  it('only the builders write the context into a prompt, each as the first thing of it', () => {
    expect(naming(/\bcontextBlock\(/).filter((p) => p !== 'context/context-block.ts')).toEqual(BUILDERS);
    for (const path of BUILDERS) {
      const code = source(path);
      const calls = code.match(/contextBlock\(/g)!.length;
      expect({ path, first: code.match(/`\$\{contextBlock\(/g)?.length }).toEqual({ path, first: calls });
    }
  });

  it('every builder of a prompt writes the context or hands it on to one that does', () => {
    const exported = files.flatMap((f) => [...f.code.matchAll(/export (?:function|const) (build\w*Prompt)\b/g)].map((m) => ({ path: f.path, name: m[1] })));
    expect(exported.length).toBeGreaterThanOrEqual(15);
    for (const { path, name } of exported) {
      // The retry adds to a prompt that was built
      if (name === 'buildQueryDraftRetryPrompt') continue;
      const [body] = source(path).slice(source(path).indexOf(` ${name}`)).split(/\nexport /);
      const passes = DELEGATES[path] ? body.includes(`${DELEGATES[path]}({`) && /\bcontext: p\.context\b/.test(body) : /contextBlock\(/.test(body);
      expect({ name, passes }).toEqual({ name, passes: true });
    }
  });

  it('only the block writes the headings of the context', () => {
    expect(naming(/## (Instructions and Business Context from the user|Reference documents)/)).toEqual(['context/context-block.ts']);
  });

  it('a run reads its typed text for a prompt through the seam only', () => {
    expect(naming(/state\.instructions/)).toEqual([
      // Passes on what `RunCallContext` previews, or the text when the run has none
      'agent/context-check.ts',
      // Stores the context of the run with its model
      'agent/nodes/persist-model.ts',
      'agent/nodes/read-context.ts',
      'context/run-call-context.ts',
    ]);
  });

  it.each(STORED_MODEL_SERVICES)('%s reads the saved context only to hand it to ModelContextService', (path) => {
    const code = source(path);
    const read = code.match(/\.generationContext\b/g)!.length;
    const handed = code.match(/resolveRequestContext\([\w?]+\.generationContext,/g)!.length;
    expect(handed).toBe(read);
    expect(code).toMatch(/modelContext\.open\(/);
    expect(code).toMatch(/typedContext\(/);
  });

  it('no builder and no service that calls a model reads the parts or sections of a context', () => {
    const callers = [...BUILDERS, ...Object.keys(DELEGATES), ...STORED_MODEL_SERVICES, ...naming(/^agent\/(nodes|describe|metrics)\//)];
    const reading = files.filter(
      (f) => (callers.includes(f.path) || /^agent\/(nodes|describe|metrics)\//.test(f.path)) && /semanticModelContext(Part|Section)\b/.test(f.code),
    );
    // The stored run context moves to the model that was created
    expect(reading.map((f) => f.path)).toEqual(['agent/nodes/persist-model.ts']);
  });

  it('no log line and no audit row holds a text of the context or the name of a file', () => {
    const written = files.flatMap((f) =>
      argumentsOf(f.code, /(?:logger\.(?:log|warn|error|debug|verbose)|auditEvent\.create(?:Many)?)\(/g).map((args) => ({ path: f.path, args })),
    );
    expect(written.length).toBeGreaterThan(50);
    const forbidden =
      /\bgenerationContext\b(?!Length|\??\.length)|\.(prefix|targeted|instructions|notes|documents)\b(?!\.length)|\b(part|section|doc|document|file)s?\.(text|title|heading|name|fileName)\b(?!\??\.length)/;
    expect(written.filter((w) => forbidden.test(w.args)).map((w) => `${w.path}: ${w.args}`)).toEqual([]);
  });
});
