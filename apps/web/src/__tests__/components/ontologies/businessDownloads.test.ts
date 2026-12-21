import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { server } from '../../mocks/server';
import { download, fetchDownload, type DownloadChoice } from '../../../components/ontologies/business/downloads';
import { attachmentName } from '../../../services/businessOntology';

const YAML = 'application/yaml; charset=utf-8';
const JSON_TYPE = 'application/json; charset=utf-8';
const calls: string[] = [];

/** The API's export: Content-Type by format, Content-Disposition as the controller writes it. */
function exportResponse(stem: string, format: string) {
  const json = format === 'json';
  return new HttpResponse(json ? '{\n  "name": "x"\n}\n' : 'name: x\n', {
    headers: { 'Content-Type': json ? JSON_TYPE : YAML, 'Content-Disposition': `attachment; filename="${stem}.${json ? 'json' : 'yaml'}"` },
  });
}

beforeEach(() => {
  calls.length = 0;
  server.use(
    http.get('*/api/ontologies/:id/business/export', ({ request }) => {
      const url = new URL(request.url);
      calls.push(`${url.pathname}?${url.searchParams}`);
      return exportResponse(`Upstream_operations.${url.searchParams.get('part')}`, url.searchParams.get('format') ?? 'yaml');
    }),
    http.get('*/api/ontologies/:id/business/concepts/:name/export', ({ request, params }) => {
      const url = new URL(request.url);
      calls.push(`${url.pathname}?${url.searchParams}`);
      return exportResponse(String(params.name), url.searchParams.get('format') ?? 'yaml');
    }),
    http.get('*/api/semantic-models/:id/yaml', () => HttpResponse.json({ data: { yaml: 'semantic_model: []\n', name: 'Upstream warehouse' } })),
    http.get('*/api/semantic-models/:id', () =>
      HttpResponse.json({ data: { id: 'sm-1', name: 'Upstream warehouse', model: { semantic_model: [{ name: 'upstream', datasets: [] }] } } }),
    ),
  );
});

const ctx = { ontologyId: 'onto-1', conceptName: 'Well', semanticModelId: 'sm-1' };

describe('business downloads', () => {
  const cases: Array<[DownloadChoice, string, string]> = [
    [{ scope: 'concept', format: 'yaml' }, 'Well.yaml', YAML],
    [{ scope: 'concept', format: 'json' }, 'Well.json', JSON_TYPE],
    [{ scope: 'ontology', format: 'yaml' }, 'Upstream_operations.ontology.yaml', YAML],
    [{ scope: 'ontology', format: 'json' }, 'Upstream_operations.ontology.json', JSON_TYPE],
    [{ scope: 'mapping', format: 'yaml' }, 'Upstream_operations.mapping.yaml', YAML],
    [{ scope: 'mapping', format: 'json' }, 'Upstream_operations.mapping.json', JSON_TYPE],
    [{ scope: 'semantic_model', format: 'yaml' }, 'Upstream_warehouse.semantic_model.yaml', YAML],
    [{ scope: 'semantic_model', format: 'json' }, 'Upstream_warehouse.semantic_model.json', JSON_TYPE],
  ];

  it.each(cases)('%o saves %s as %s', async (choice, fileName, contentType) => {
    const file = await fetchDownload(choice, ctx);
    expect(file.fileName).toBe(fileName);
    expect(file.contentType).toBe(contentType);
    expect(file.text.length).toBeGreaterThan(0);
    if (choice.format === 'json') expect(() => JSON.parse(file.text)).not.toThrow();
  });

  it('asks the export endpoints with the part and format', async () => {
    await fetchDownload({ scope: 'mapping', format: 'json' }, ctx);
    await fetchDownload({ scope: 'concept', format: 'json' }, ctx);
    expect(calls).toEqual(['/api/ontologies/onto-1/business/export?part=mapping&format=json', '/api/ontologies/onto-1/business/concepts/Well/export?format=json']);
  });

  it('the semantic model JSON is the stored model', async () => {
    const file = await fetchDownload({ scope: 'semantic_model', format: 'json' }, ctx);
    expect(JSON.parse(file.text)).toEqual({ semantic_model: [{ name: 'upstream', datasets: [] }] });
  });

  it('fails clearly without a semantic model or a concept', async () => {
    await expect(fetchDownload({ scope: 'semantic_model', format: 'yaml' }, { ontologyId: 'onto-1' })).rejects.toThrow('no semantic model');
    await expect(fetchDownload({ scope: 'concept', format: 'yaml' }, { ontologyId: 'onto-1' })).rejects.toThrow('No concept');
  });

  it('reports an API error', async () => {
    server.use(http.get('*/api/ontologies/:id/business/concepts/:name/export', () => HttpResponse.json({ message: 'Concept "Well" not found' }, { status: 404 })));
    await expect(fetchDownload({ scope: 'concept', format: 'yaml' }, ctx)).rejects.toThrow('Concept "Well" not found');
  });

  describe('saving', () => {
    let createObjectURL: ReturnType<typeof vi.fn>;
    let revokeObjectURL: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      createObjectURL = vi.fn(() => 'blob:x');
      revokeObjectURL = vi.fn();
      Object.assign(window.URL, { createObjectURL, revokeObjectURL });
    });
    afterEach(() => vi.restoreAllMocks());

    it('saves a Blob of the content type under the file name', async () => {
      const clicks: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
        clicks.push(this.download);
      });
      await download({ scope: 'ontology', format: 'yaml' }, ctx);
      expect(clicks).toEqual(['Upstream_operations.ontology.yaml']);
      const blob = createObjectURL.mock.calls[0][0] as Blob;
      expect(blob.type).toBe(YAML);
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:x');
    });
  });
});

describe('attachmentName', () => {
  it('reads quoted, bare and RFC 5987 names', () => {
    expect(attachmentName('attachment; filename="a.yaml"', 'x')).toBe('a.yaml');
    expect(attachmentName('attachment; filename=b.json', 'x')).toBe('b.json');
    expect(attachmentName("attachment; filename*=UTF-8''c%20d.yaml", 'x')).toBe('c d.yaml');
    expect(attachmentName(null, 'x')).toBe('x');
  });
});
