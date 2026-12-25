import { existsSync, readFileSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';

/**
 * DA4.22 (#356) invariant: suggested questions are built in code. The
 * starter-question and follow-up builders, and everything they import
 * (type-only imports aside), reach no LLM or embedding service and no model
 * SDK; the starter-questions service imports none either (it reads verified
 * queries through `listActiveQuestions` only: verified-queries.spec.ts).
 * The question of a clarification reply is resolved in code the same way (#850).
 */
const SRC = join(__dirname, '..', '..', 'src');

const BUILDERS = [
  'ontologies/suggestions/dimensions.ts',
  'ontologies/suggestions/starter-questions.ts',
  'data-agent/agent/suggestions/follow-ups.ts',
];
const QUESTION_RESOLVER = 'data-agent/agent/conversation/resolve-question.ts';
const SERVICE = 'ontologies/suggestions/starter-questions.service.ts';

/** A module path that would bring a model call within reach. */
const MODEL_MODULE = /(^|\/)(llm|embedding)(\/|\.|$)|@langchain|openai|anthropic|LlmService|EmbeddingService|phase-models|data-agent-tracer/i;

/** Value (non type-only) import specifiers of a source text. */
function valueImports(text: string): string[] {
  const out: string[] = [];
  const re = /^\s*import\s+(?!type\s)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[2]);
  const bare = /^\s*import\s+['"]([^'"]+)['"]/gm;
  while ((m = bare.exec(text)) !== null) out.push(m[1]);
  const req = /require\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((m = req.exec(text)) !== null) out.push(m[1]);
  return out;
}

function resolveLocal(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec);
  for (const candidate of [`${base}.ts`, join(base, 'index.ts')]) if (existsSync(candidate)) return candidate;
  return null;
}

/** Every module the file reaches through value imports: local files and package names. */
function closure(entry: string): { files: string[]; packages: string[] } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [join(SRC, entry)];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of valueImports(readFileSync(file, 'utf8'))) {
      const local = resolveLocal(file, spec);
      if (local) queue.push(local);
      else if (!spec.startsWith('.')) packages.add(spec);
    }
  }
  return { files: [...files].map((f) => relative(SRC, f).replace(/\\/g, '/')), packages: [...packages] };
}

describe('suggested questions and clarification replies: no model call (architecture, DA4.22, #850)', () => {
  it.each([...BUILDERS, QUESTION_RESOLVER])('%s reaches no LLM or embedding service', (entry) => {
    const { files, packages } = closure(entry);
    expect(files).toContain(entry);
    expect(files.filter((f) => MODEL_MODULE.test(f))).toEqual([]);
    expect(packages.filter((p) => MODEL_MODULE.test(p))).toEqual([]);
    for (const f of files) {
      const text = readFileSync(join(SRC, f), 'utf8');
      expect({ file: f, llm: /\b(LlmService|EmbeddingService|ChatOpenAI|ChatAnthropic|invoke\()/.test(text) }).toEqual({ file: f, llm: false });
    }
  });

  it('the starter-questions service imports no LLM or embedding service', () => {
    const text = readFileSync(join(SRC, SERVICE), 'utf8');
    const imports = valueImports(text);
    expect(imports.filter((s) => MODEL_MODULE.test(s))).toEqual([]);
    expect(text).not.toMatch(/LlmService|EmbeddingService/);
  });
});
