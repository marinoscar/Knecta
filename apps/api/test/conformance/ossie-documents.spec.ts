/**
 * The 0.3 documents Knecta's downloads give, for the official Apache Ossie
 * validator (#764): `scripts/ossie-conformance.mjs` runs this spec with
 * OSSIE_DOCUMENTS_DIR and validates what it wrote there. Without the variable
 * the documents go to a temporary folder that is removed afterwards.
 *
 * The script holds every expression of a file named `knecta-...` to portable
 * SQL: the two gold models. The replayed generated model is named otherwise.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { load } from 'js-yaml';
import { buildOsiModel } from '../../src/benchmarks/packs/knecta-fixture/osi-model';
import { scalePack } from '../../src/benchmarks/packs/knecta-scale/pack';
import { BusinessOntologyReadService, businessExportFileName, serializeDocument } from '../../src/ontologies/business/business-ontology-read.service';
import { businessModelRowToOntology, ontologyToBusinessModelRow } from '../../src/ontologies/business/business-rows';
import { seedBusinessModel } from '../../src/ontologies/business/business-seed';
import { isValid, validateBusinessModel } from '../../src/ontologies/business/business-validator';
import { replayGeneratedModel } from '../../src/semantic-models/agent/osi/__tests__/helpers/replay-generation';
import { exportToOssie03, validateOssie03Document } from '../../src/semantic-models/agent/osi/ossie-03';
import { toYaml } from '../../src/semantic-models/agent/osi/yaml-serializer';
import { semanticModelExportFileName } from '../../src/semantic-models/export-file-name';

describe('Ossie 0.3 documents of the downloads (#764)', () => {
  const given = process.env.OSSIE_DOCUMENTS_DIR;
  const dir = given || mkdtempSync(join(tmpdir(), 'ossie-documents-'));

  beforeAll(() => mkdirSync(dir, { recursive: true }));
  afterAll(() => {
    if (!given) rmSync(dir, { recursive: true, force: true });
  });

  const write = (fileName: string, body: string) => writeFileSync(join(dir, fileName), body);
  const read = (fileName: string) => load(readFileSync(join(dir, fileName), 'utf8')) as any;

  /** The three downloads of one model, `name` being the name of its row and of its ontology. */
  async function writeDocuments(name: string, model: any) {
    const exported = exportToOssie03(model).document;
    expect(validateOssie03Document(exported)).toMatchObject({ valid: true, problems: [] });
    write(semanticModelExportFileName(name, '0.3', 'yaml'), toYaml(exported as any));

    const seed = seedBusinessModel({ semanticModel: model, ontologyName: name, semanticModelName: name });
    const ontology = businessModelRowToOntology(ontologyToBusinessModelRow(seed.ontology), seed.ontology.concepts);
    const reader = new BusinessOntologyReadService({} as any);
    jest.spyOn(reader, 'loadLayer').mockResolvedValue({
      ontology: { id: 'o1', name, description: null, semanticModelName: name, semanticModel: model },
      document: ontology,
      mappings: seed.mapping.concept_mappings,
    } as any);
    const mapping = await reader.exportMapping('o1', 'yaml', async () => true);
    expect(isValid(validateBusinessModel({ ontology, mapping, semanticModel: model }))).toBe(true);
    expect(mapping.concept_mappings.length).toBeGreaterThan(0);
    write(businessExportFileName(name, 'ontology', 'yaml'), serializeDocument(ontology, 'yaml').body);
    write(businessExportFileName(name, 'mapping', 'yaml'), serializeDocument(mapping, 'yaml').body);

    // Each iri names a file written here, whose document has the name of the reference.
    const written = read(businessExportFileName(name, 'mapping', 'yaml'));
    for (const ref of [written.ontology_ref, written.semantic_model_ref]) {
      expect(ref.iri).toMatch(/^\.\/[^/]+$/);
      expect(existsSync(join(dir, ref.iri))).toBe(true);
      expect(read(ref.iri).name ?? read(ref.iri).semantic_model?.[0]?.name).toBe(ref.name);
    }
  }

  it('writes the gold model of the fixture suite', async () => {
    await writeDocuments('knecta-fixture', buildOsiModel());
  });

  it('writes the gold model of the scale suite', async () => {
    await writeDocuments('knecta-scale', scalePack().model);
  });

  it('writes the replayed generated model', async () => {
    await writeDocuments('replayed-generation', await replayGeneratedModel());
  });
});
