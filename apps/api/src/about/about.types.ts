export interface AboutApiInfo {
  commit: string | null;
  commitShort: string | null;
  ref: string | null;
  builtAt: string | null;
  startedAt: string;
  uptimeSeconds: number;
  nodeVersion: string;
  environment: string;
}

export interface AboutDatabaseInfo {
  status: 'up' | 'down';
  latestMigration: string | null;
  appliedMigrations: number | null;
}

export interface AboutRepositoryInfo {
  url: string;
  commitUrl: string | null;
}

export interface AboutInfo {
  api: AboutApiInfo;
  database: AboutDatabaseInfo;
  repository: AboutRepositoryInfo;
}
