import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #817: an answer is stopped by the chat owner through the web API only. The
 * stream controller is the one caller of `requestStop`, and nothing under
 * `src/mcp/` names it or the controller.
 */
const SRC = join(__dirname, '..', '..', 'src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map((path) => ({
  path: relative(SRC, path).replace(/\\/g, '/'),
  text: readFileSync(path, 'utf8'),
}));

describe('Stopping an answer (architecture)', () => {
  it('only the stream controller asks for a stop', () => {
    expect(files.filter((f) => /\.requestStop\(/.test(f.text)).map((f) => f.path)).toEqual(['data-agent/agent-stream.controller.ts']);
  });

  it('no MCP file reaches the route', () => {
    const offenders = files.filter(
      (f) => f.path.startsWith('mcp/') && /\b(requestStop|stopAnswer|AgentStreamController)\b/.test(f.text),
    );
    expect(offenders.map((f) => f.path)).toEqual([]);
  });
});
