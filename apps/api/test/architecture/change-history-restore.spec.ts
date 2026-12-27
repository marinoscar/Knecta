import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * CH.6 (#1167), CH.7 (#1168): a restore is a person's action. Its service is used by its own
 * controller only: no MCP tool, no Data Agent code, no OAuth code and no
 * background job reaches it. It changes a semantic model, never what an
 * ontology holds, and audits ids and codes only.
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({ path: relative(SRC, path).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }));
const naming = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path).sort();
const SERVICE = 'semantic-models/history/element-restore.service.ts';
const MODEL_SERVICE = 'semantic-models/history/model-restore.service.ts';
const modelService = () => files.find((f) => f.path === MODEL_SERVICE)!.text;
const service = () => files.find((f) => f.path === SERVICE)!.text;

describe('Restoring from the change history (architecture)', () => {
  it('only its controller and module use a restore service', () => {
    expect(naming(/element-restore\.service['"]|\bElementRestoreService\b/)).toEqual([
      'semantic-models/history/element-restore.controller.ts',
      SERVICE,
      'semantic-models/semantic-models.module.ts',
    ]);
    // The module does not hand it to another one
    const moduleText = files.find((f) => f.path === 'semantic-models/semantic-models.module.ts')!.text;
    expect(moduleText.slice(moduleText.lastIndexOf('exports:'))).not.toMatch(/ElementRestoreService/);
  });

  it('only its controller and module use the restore of a whole model (#1168)', () => {
    expect(naming(/model-restore\.service['"]|\bModelRestoreService\b/)).toEqual([
      'semantic-models/history/model-restore.controller.ts',
      MODEL_SERVICE,
      'semantic-models/semantic-models.module.ts',
    ]);
    expect(naming(/model-restore-plan['"]/)).toEqual([MODEL_SERVICE]);
    const moduleText = files.find((f) => f.path === 'semantic-models/semantic-models.module.ts')!.text;
    expect(moduleText.slice(moduleText.lastIndexOf('exports:'))).not.toMatch(/ModelRestoreService/);
  });

  it('the restore of a whole model sends nothing to the data source and calls no model (#1168)', () => {
    expect(modelService()).not.toMatch(/from '[^']*\/(discovery|connections|llm|dataset-queries)\/|ElementCheckService/);
  });

  it('the write of a prepared element is used by the restore only', () => {
    expect(naming(/\b(createPrepared|replacePrepared|checkPlanned)\b/)).toEqual([
      'semantic-models/elements/element-authoring.service.ts',
      'semantic-models/elements/element-check.service.ts',
      SERVICE,
    ]);
  });

  it('MCP, OAuth, the Data Agent and the jobs do not reach it, and no MCP tool restores', () => {
    const reached = naming(/element-restore|model-restore|restore-refusals/);
    expect(reached.filter((p) => /^(mcp|oauth|data-agent|common\/jobs)\//.test(p))).toEqual([]);
    for (const text of [service(), modelService()]) expect(text).not.toMatch(/JobRunner|@Cron|@Interval|@OnEvent/);
    const mcp = files.filter((f) => f.path.startsWith('mcp/'));
    expect(mcp.length).toBeGreaterThan(0);
    expect(mcp.filter((f) => /['"`][a-z_]*restore[a-z_]*['"`]/.test(f.text)).map((f) => f.path)).toEqual([]);
  });

  it('never writes what an ontology holds', () => {
    for (const text of [service(), modelService()]) expect(text).not.toMatch(/\.(dataAgentVerifiedQuery|ontologyConcept\w*|ontologyBusinessModel|ontology)\.(create|update|delete|upsert)/);
  });

  it('logs and audits ids and codes: never the reason or what an element holds', () => {
    const text = service();
    const logs = text.match(/this\.logger\.\w+\([^;]*;/g) ?? [];
    expect(logs).toHaveLength(1);
    expect(logs[0]).not.toMatch(/reason|key|fragment|message/i);
    expect(text).toMatch(/meta: \(elementId\) => \(\{ semanticModelId: r\.id, fromVersion: r\.from, modelVersion: r\.version \+ 1, elementIds: elementId \? \[elementId\] : \[\], kind, checkStatus \}\),/);
  });

  it('logs ids and versions, and audits counts too, for a whole model (#1168)', () => {
    const text = modelService();
    const logs = text.match(/this\.logger\.\w+\([^;]*;/g) ?? [];
    expect(logs).toEqual(['this.logger.log(`Model ${id}: restored to version ${from} (version ${version})`);']);
    expect(text).toMatch(/meta: \{ semanticModelId: id, fromVersion: meta\.restoredFromVersion, modelVersion: version \+ 1, counts \} as/);
  });
});
