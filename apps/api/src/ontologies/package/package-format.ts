/**
 * The ontology package (OSL.10, #1513; `docs/specs/ONTOLOGY.md`, "Package"):
 * one `.knecta.zip` with an ontology, its data links and its semantic model.
 * This is the one definition of the format, for the export and the import.
 */
import { z } from 'zod';

export const PACKAGE_FORMAT = 'knecta.package/v1';
export const PACKAGE_EXTENSION = '.knecta.zip';
export const PACKAGE_CONTENT_TYPE = 'application/zip';

/** The only names a package may hold, all at the top. `mapping` and `semanticModel` may be absent. */
export const PACKAGE_ENTRIES = {
  manifest: 'manifest.json',
  ontology: 'ontology.json',
  mapping: 'mapping.json',
  semanticModel: 'semantic-model.json',
  readme: 'README.txt',
} as const;

export const PACKAGE_MAX_BYTES = 20 * 1024 * 1024;
export const PACKAGE_MAX_UNPACKED_BYTES = 60 * 1024 * 1024;
export const PACKAGE_MAX_ENTRIES = 10;

/** What a package never holds, as the manifest lists it: fixed codes, each with the words of the README. */
export const PACKAGE_NOT_INCLUDED = {
  data_values: 'Data values from the data sources, sample values included',
  connection_details: 'Hosts, ports, user names, passwords and connection options',
  chats_and_answers: 'Chats and answers',
  sharing: 'Sharing: who may use or edit anything',
  change_history: 'Change history',
  verified_questions: 'Verified questions',
  generation_context: 'The notes and files the semantic model was generated from',
  review_decisions: 'Review decisions',
  check_up_results: 'Results of the Ontology Doctor',
} as const;

const count = z.number().int().min(0);

export const packageManifestSchema = z.object({
  format: z.literal(PACKAGE_FORMAT),
  exportedAt: z.string().datetime(),
  ontology: z.object({
    id: z.string(),
    name: z.string(),
    layerVersion: count,
    /** Entity concepts, as the screens count them. */
    concepts: count,
  }),
  semanticModel: z
    .object({
      id: z.string(),
      name: z.string(),
      version: count,
      /** Datasets of the model. */
      tables: count,
      sources: z.array(
        z.object({
          key: z.string(),
          connectionName: z.string(),
          dbType: z.string(),
          databaseName: z.string().nullable(),
          /** Datasets that read this source; a query over several counts in each. */
          tables: count,
        }),
      ),
    })
    .nullable(),
  /** Every entry but the manifest, by name. */
  files: z.record(z.string(), z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: count })),
  notIncluded: z.array(z.string()),
});

export type PackageManifest = z.infer<typeof packageManifestSchema>;
