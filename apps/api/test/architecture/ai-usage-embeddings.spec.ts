import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * #990 (epic #984): every embedding call writes a usage row, because the only
 * way to a provider is `EmbeddingService.getProvider`, which wraps it. An
 * embedding client built anywhere else would be counted nowhere.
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
const naming = (pattern: RegExp) => files.filter((f) => pattern.test(f.text)).map((f) => f.path);

describe('Embedding calls are recorded (architecture)', () => {
  it('only src/embedding/ names the embedding client of a provider or calls the embeddings endpoint', () => {
    const found = naming(/\b(Azure)?OpenAIEmbeddings\b|\.embeddings\.create\(/);
    expect(found).toEqual(['embedding/providers/openai-embedding.provider.ts']);
  });

  it('only EmbeddingService builds a provider, and wraps it', () => {
    expect(naming(/new\s+OpenAIEmbeddingProvider\(/)).toEqual(['embedding/embedding.service.ts']);
    expect(naming(/new\s+RecordingEmbeddingProvider\(/)).toEqual(['embedding/embedding.service.ts']);
  });
});
