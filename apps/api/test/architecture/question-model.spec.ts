import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { MCP_TOOL_DEFINITIONS } from '../../src/mcp/mcp-tools.service';

/**
 * MDL.7 (#1393, epic #1373): one place decides which model a question runs on.
 *
 * - `ModelChoiceService` decides, and `DataAgentService` asks it, when the
 *   question is stored and again when its answer starts.
 * - The stream and MCP take the model from the message, through
 *   `modelForAnswer`. A benchmark names its own arm.
 * - The columns behind the choice are written and read in few files, and
 *   leave through `model-columns.ts` only.
 * - No MCP tool lists or changes models.
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sourceFiles(path);
    return path.endsWith('.ts') && !/\.(spec|fixture)\.ts$/.test(path) ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const text = (path: string) => files.find((f) => f.path === path)!.text;
const naming = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();

const STREAM = 'data-agent/agent-stream.controller.ts';
const MCP = 'mcp/mcp-tools.service.ts';
const SERVICE = 'data-agent/data-agent.service.ts';

describe('the model of a question (architecture)', () => {
  it('is decided in one service, asked by the service that stores the question', () => {
    // `available-models.service.ts` asks what a question would run on, to say whether one would be answered
    expect(naming(/\b(models|choice)\.(decide|confirm)\(/)).toEqual([SERVICE, 'llm/available-models.service.ts']);
    expect(naming(/\.noteDefault\(/)).toEqual([SERVICE]);
    expect(naming(/\bmayUseModel\b|\busableModels\b/)).toEqual(['llm/available-models.service.ts', 'llm/model-access.service.ts', 'llm/model-choice.service.ts']);
  });

  it('reaches an answer from its message only: on the stream, in MCP, and from the arm of a benchmark', () => {
    expect(naming(/\.executeAgent\(/)).toEqual(['benchmarks/trials/trial-executor.service.ts', STREAM, MCP].sort());
    expect(naming(/\.modelForAnswer\(/)).toEqual([STREAM, MCP]);
    expect(naming(/\.resolveAnswerModel\(/)).toEqual([STREAM, MCP]);
    for (const path of [STREAM, MCP]) expect(text(path)).toMatch(/modelForAnswer\([\s\S]{0,400}resolveAnswerModel\(/);
    expect(text(STREAM)).not.toMatch(/@Body\(|@Query\(|llmProvider|modelId/);
  });

  it('the agent never reads the provider of the chat or a default of a person', () => {
    const agent = files.filter((f) => f.path.startsWith('data-agent/agent/'));
    expect(agent.length).toBeGreaterThan(50);
    expect(agent.filter((f) => /\bllmProvider:|\bdefaultProvider\b|\bdefaultModelId\b/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('the columns behind it are known to three files', () => {
    expect(naming(/\bmodelChoice\b|\blastModelName\b/)).toEqual([SERVICE, 'data-agent/model-columns.ts', 'llm/model-choice.service.ts']);
  });

  it('the name of a person\'s default, which says whether its loss was reported, is known to two files', () => {
    // In `phase-request.ts` it is another thing: a parameter with the name of a provider's own model
    expect(naming(/\bdefaultModelName\b/)).toEqual(['llm/model-choice.service.ts', 'llm/phase-request.ts', 'settings/user-settings/user-settings.service.ts']);
  });

  it('no MCP tool lists or changes models', () => {
    const tools = Object.keys(MCP_TOOL_DEFINITIONS);
    expect(tools).toContain('ask_question');
    expect(tools.filter((name) => /(^|_)models?($|_)/.test(name))).toEqual([]);
    expect(naming(/LlmModelsService|LlmProviderService/).filter((path) => path.startsWith('mcp/') || path.startsWith('oauth/'))).toEqual([]);
  });
});
