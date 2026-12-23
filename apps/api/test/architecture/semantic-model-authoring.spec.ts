import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #620 (epic #618): a person adds or replaces an element of a semantic model.
 * No MCP tool, agent node or Data Agent code can.
 *
 * Checked on the source: nothing under `mcp/` or `data-agent/` imports the
 * authoring or check service, their controller, or the module files that hold
 * the create and replace code.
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

const PRIVATE = /element-authoring\.(service|controller)['"]|element-check\.service['"]|element-replace['"]|candidate-fragment['"]|\b(ElementAuthoringService|ElementCheckService)\b/;
const users = () => files.filter((f) => PRIVATE.test(f.text)).map((f) => f.path);

describe('element authoring is a person\'s action (architecture)', () => {
  it('no MCP or Data Agent code reaches it', () => {
    expect(files.some((f) => f.path.startsWith('mcp/'))).toBe(true);
    expect(files.some((f) => f.path.startsWith('data-agent/'))).toBe(true);
    expect(users().filter((p) => p.startsWith('mcp/') || p.startsWith('data-agent/'))).toEqual([]);
  });

  it('only the elements code and its module use it', () => {
    const outside = users().filter((p) => !p.startsWith('semantic-models/elements/') && p !== 'semantic-models/semantic-models.module.ts');
    expect(outside).toEqual([]);
  });
});
