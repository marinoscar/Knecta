import type { JobProgressView } from './jobProgress';

/** The sample data of `/admin/settings/sample-data` (#1007): `GET /api/sample-data`. */
export type SampleDataState = 'not_installed' | 'installing' | 'ready' | 'failed' | 'removing';

/** What stops an install before it starts; read only while the sample is not installed or failed. */
export interface SampleDataBlocker {
  code: 'insufficient_privilege' | 'database_exists';
  missing: string[];
  /** What a PostgreSQL administrator runs first. */
  adminSql: string | null;
}

export interface SampleDataView {
  state: SampleDataState;
  /** Ready, with the ontology ready and all its verified questions. */
  complete: boolean;
  databaseName: string;
  sample: {
    key: string;
    title: string;
    description: string;
    tables: number;
    datasets: number;
    questions: number;
    downloadBytes: number;
    downloadHost: string;
    sourceUrl: string;
    licence: string;
  };
  embeddingsAvailable: boolean;
  blocker: SampleDataBlocker | null;
  /** The last install or removal; its `kind` is "install" or "remove". */
  progress: JobProgressView | null;
  errorCode: string | null;
  connection: { id: string; name: string } | null;
  semanticModel: { id: string; name: string } | null;
  ontology: { id: string; name: string; status: string } | null;
  questionsAdded: number;
  installedAt: string | null;
}

/** `details` of the 409 `SAMPLE_DATA_IN_USE` that refuses a removal. */
export interface SampleDataInUse {
  semanticModels: { id: string; name: string }[];
  ontologies: { id: string; name: string }[];
}
