import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { AI_FEATURES } from '../../src/ai-usage/ai-usage-features';

/**
 * #989: every chat model call writes one row of `ai_usage_events`, in the name
 * of a person and a feature (docs/specs/AI-USAGE.md, "How usage is counted").
 * It holds because every chat model is built in `src/llm/`, where the recorder
 * is attached, and because every entry point sets a usage context.
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

/** Without comments: they name these functions too. */
const files = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''),
}));
const matching = (pattern: RegExp) => files.filter(({ text }) => pattern.test(text)).map(({ path }) => path).sort();

/** Every way to get a chat model from `LlmService`, and the helpers of `domains-llm.ts`. */
const GETS_A_MODEL =
  /\b(getChatModel|getChatModelFromConfig|getChatModelForPhase|getToolCallingModel|getPhaseModels|getSemanticModelPhaseModels|getProviderTestModels|domainsChatModel|domainsChatModelWithWindow)\s*\(/;

/**
 * The files that get a chat model, with the features their calls are recorded
 * under. For a new one: set the context where its work starts (`startAiUsage`,
 * `src/ai-usage/ai-usage-context.ts`), then add it here.
 */
const FEATURES_OF: Record<string, Array<(typeof AI_FEATURES)[number]>> = {
  'benchmarks/control/control-arm.service.ts': ['benchmarks'],
  'data-agent/agent/agent.service.ts': ['data_agent', 'deep_research', 'benchmarks'],
  'llm/llm-models.service.ts': ['provider_test'],
  'llm/llm-providers.controller.ts': ['provider_test'],
  'ontologies/business/domain-suggestion.service.ts': ['domain_suggestions'],
  'semantic-models/agent/agent.service.ts': ['semantic_model_generation', 'benchmarks'],
  'semantic-models/dataset-queries/dataset-query-draft.service.ts': ['semantic_model_drafts'],
  'semantic-models/domains/domains-llm.ts': ['domain_suggestions'],
  'semantic-models/domains/semantic-model-domains.service.ts': ['domain_suggestions'],
  'semantic-models/drafts/drafts.service.ts': ['semantic_model_drafts'],
  'semantic-models/suggestions/suggestions.service.ts': ['semantic_model_suggestions'],
};

/** Where each feature is set. */
const ENTRY_POINTS: Record<string, string[]> = {
  data_agent: ['data-agent/agent/agent.service.ts'],
  deep_research: ['data-agent/agent/agent.service.ts'],
  semantic_model_generation: ['semantic-models/runs/semantic-run-jobs.service.ts'],
  semantic_model_suggestions: ['semantic-models/suggestions/suggestions.service.ts', 'semantic-models/suggestions/synonym-jobs.service.ts'],
  semantic_model_drafts: ['semantic-models/dataset-queries/dataset-query-draft.service.ts', 'semantic-models/drafts/drafts.service.ts'],
  domain_suggestions: ['ontologies/business/domain-suggestion.service.ts', 'semantic-models/domains/semantic-model-domains.service.ts'],
  provider_test: ['llm/llm-models.service.ts', 'llm/llm-providers.controller.ts'],
  benchmarks: ['benchmarks/suites/suite-jobs.ts', 'benchmarks/trials/trial-executor.service.ts'],
};

describe('the AI usage ledger (architecture)', () => {
  it('a chat model is built only under src/llm/', () => {
    // The LangChain classes, a class made from one, and LangChain's own factory
    const built = matching(
      /\b(new|class\s+\w+\s+extends)\s+(Base|Azure)?Chat(Model|OpenAI|Anthropic|Google|Vertex|Bedrock|Mistral|Ollama|Groq|Cohere|DeepSeek|XAI|Databricks|Snowflake|Fireworks|Together)\w*\b|\binitChatModel\s*\(/,
    );
    expect(built.length).toBeGreaterThan(0);
    expect(built.filter((path) => !path.startsWith('llm/'))).toEqual([]);
  });

  it('src/llm/ attaches the recorder to each one it returns', () => {
    const service = files.find(({ path }) => path === 'llm/llm.service.ts')!.text;
    const provider = service.slice(service.indexOf('private createModelFromDbConfig('));
    const returned = provider.match(/return (this\.recordingUsage\(|createOpenAiChatModel\(|new \w*Chat\w+\()/g) ?? [];
    expect(returned.length).toBeGreaterThan(5);
    expect(new Set(returned)).toEqual(new Set(['return this.recordingUsage(']));
  });

  it('only src/ai-usage/ writes a usage row', () => {
    const writers = matching(/\baiUsageEvent\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|upsert)\b/);
    expect(writers).toEqual(['ai-usage/ai-usage-recorder.ts']);
    expect(matching(/INSERT\s+INTO\s+"?ai_usage_events|UPDATE\s+"?ai_usage_events/i)).toEqual([]);
  });

  it('every file that gets a chat model is listed with its features', () => {
    expect(matching(GETS_A_MODEL).filter((path) => path !== 'llm/llm.service.ts')).toEqual(Object.keys(FEATURES_OF).sort());
  });

  it('every feature of a listed file is set where its work starts', () => {
    for (const feature of new Set(Object.values(FEATURES_OF).flat())) {
      expect(ENTRY_POINTS).toHaveProperty(feature);
      for (const path of ENTRY_POINTS[feature]) {
        const text = files.find((file) => file.path === path)?.text ?? '';
        expect([path, /\b(startAiUsage|withAiUsageDefault)\s*\(/.test(text) && text.includes(`'${feature}'`)]).toEqual([path, true]);
      }
    }
  });
});
