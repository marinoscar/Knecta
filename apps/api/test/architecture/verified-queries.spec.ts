import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * Epic #108 invariant (DA2.15): a verified query is created or changed only
 * by a signed-in user with ontologies:write. No agent tool, MCP tool, model
 * output or background job creates one.
 *
 * Checked on the source: the service's write methods are called only from
 * VerifiedQueriesController (and the re-validation only from the ontology
 * rebuild), the table is written only by the service, and neither the Data
 * Agent nor the MCP server can reach the service.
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

const SERVICE = 'ontologies/verified-queries/verified-queries.service.ts';
const CONTROLLER = 'ontologies/verified-queries/verified-queries.controller.ts';
const WRITE_METHODS = ['create', 'update', 'delete', 'validate'];

describe('verified queries: only a user action writes them (architecture)', () => {
  it('only the controller, the grounding service, the ontology rebuild and the module import the service', () => {
    const importers = files
      .filter((f) => f.path !== SERVICE && /verified-queries\.service['"]/.test(f.text))
      .map((f) => f.path)
      .sort();
    expect(importers).toEqual(
      [
        CONTROLLER,
        'ontologies/grounding/grounding.service.ts',
        'ontologies/ontologies.module.ts',
        'ontologies/ontologies.service.ts',
        // Starter questions (DA4.22): reads the active questions only
        'ontologies/suggestions/starter-questions.service.ts',
      ].sort(),
    );
  });

  it('the starter questions service only reads (listActiveQuestions)', () => {
    const text = files.find((f) => f.path === 'ontologies/suggestions/starter-questions.service.ts')!.text;
    const calls = [...text.matchAll(/verifiedQueriesService\??\.(\w+)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    expect([...new Set(calls)]).toEqual(['listActiveQuestions']);
  });

  it('the grounding service only reads (findSimilar)', () => {
    const text = files.find((f) => f.path === 'ontologies/grounding/grounding.service.ts')!.text;
    const calls = [...text.matchAll(/verifiedQueriesService\??\.(\w+)/g)].map((m) => m[1]);
    expect(calls.length).toBeGreaterThan(0);
    expect([...new Set(calls)]).toEqual(['findSimilar']);
  });

  it('the ontology service only re-validates on rebuild', () => {
    const text = files.find((f) => f.path === 'ontologies/ontologies.service.ts')!.text;
    const calls = [...new Set([...text.matchAll(/verifiedQueriesService\??\.(\w+)/g)].map((m) => m[1]))];
    expect(calls).toEqual(['revalidateForOntology']);
    const rebuild = text.slice(text.indexOf('async rebuild('), text.indexOf('async getGraph('));
    expect(rebuild).toContain('revalidateForOntology');
  });

  it('the write methods are called only from the controller', () => {
    const controller = files.find((f) => f.path === CONTROLLER)!.text;
    for (const m of WRITE_METHODS) expect(controller).toContain(`this.service.${m}(`);
    // Nobody else holds the service under any name and calls a write method on it
    for (const f of files) {
      if (f.path === SERVICE || f.path === CONTROLLER) continue;
      if (!/VerifiedQueriesService/.test(f.text)) continue;
      for (const m of WRITE_METHODS) {
        expect({ file: f.path, call: new RegExp(`verifiedQueriesService\\??\\.${m}\\(`).test(f.text) }).toEqual({ file: f.path, call: false });
      }
    }
  });

  it('only the service writes the data_agent_verified_queries table', () => {
    const writers = files
      .filter((f) => /dataAgentVerifiedQuery\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/.test(f.text))
      .map((f) => f.path);
    expect(writers).toEqual([SERVICE]);
    const raw = files.filter((f) => /data_agent_verified_queries/.test(f.text) && f.path !== SERVICE).map((f) => f.path);
    expect(raw).toEqual([]);
  });

  it('the Data Agent, the MCP server and the jobs cannot reach the service', () => {
    const offending = files
      .filter((f) => /^(data-agent|mcp|oauth|semantic-models|data-imports)\//.test(f.path))
      .filter((f) => /VerifiedQueriesService|dataAgentVerifiedQuery/.test(f.text))
      .map((f) => f.path);
    expect(offending).toEqual([]);
  });

  it('OntologiesModule does not export the service', () => {
    const mod = files.find((f) => f.path === 'ontologies/ontologies.module.ts')!.text;
    const exportsBlock = mod.slice(mod.indexOf('exports:'));
    expect(exportsBlock).not.toContain('VerifiedQueriesService');
  });
});
