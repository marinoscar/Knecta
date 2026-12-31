/**
 * The export of an ontology package on its page (OSL.10, #1513): the job of
 * this person, its card while it runs and when it is ready, and a
 * `?package=<jobId>` link from "work in progress". The page places `status`
 * under its header; the export window calls `prepare`.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, Box } from '@mui/material';
import { downloadExcelFile, startExcelExport, type ExcelJob, type ExcelRoutes } from '../../../services/excelWorkbooks';
import { ExcelExportCard } from '../../excel/ExcelExportCard';
import type { ExcelSubject } from '../../excel/excelSubject';
import { errorText } from '../../excel/excelText';
import { forgetClosed, readClosed, useExcelJob, writeClosed } from '../../excel/useExcelJob';
import { PackageFacts } from './PackageFacts';
import { NOT_INCLUDED, PACKAGE_EXPORT_CODES, PACKAGE_EXPORT_STEPS } from './packageText';

export const packageRoutes = (ontologyId: string): ExcelRoutes => ({ base: `/ontologies/${ontologyId}/package`, template: '' });

export interface PackageExportOptions {
  /** False while the ontology cannot be shown: nothing is read. */
  enabled: boolean;
  /** The semantic model's name, when there is one the person may use. */
  modelName: string | null;
  /** No concept has data: the package holds no data links. */
  withoutLinks: boolean;
}

export interface PackageExport {
  /** Starts the export and returns the job's id; a refusal is thrown. */
  prepare: () => Promise<string>;
  job: ExcelJob | null;
  status: ReactNode;
}

function inPackage(job: ExcelJob, modelName: string | null, withoutLinks: boolean): string {
  if (job.progress.steps.some((s) => s.key === 'read_model' && s.state === 'skipped')) return 'The ontology. It has no semantic model.';
  const model = modelName ? `the semantic model ${modelName}` : 'the semantic model';
  return withoutLinks ? `Ontology and ${model}` : `Ontology, its data links and ${model}`;
}

export function usePackageExport(ontologyId: string, name: string, { enabled, modelName, withoutLinks }: PackageExportOptions): PackageExport {
  const routes = useMemo(() => packageRoutes(ontologyId), [ontologyId]);
  const jobs = useExcelJob(routes, 'export', enabled);
  const { job, show, start } = jobs;
  const base = routes.base;
  const [closed, setClosed] = useState<string[]>(() => readClosed(base));
  const [error, setError] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    setClosed(readClosed(base));
    setError(null);
  }, [base]);

  const prepare = useCallback(async () => {
    setError(null);
    return start(() => startExcelExport(routes));
  }, [start, routes]);

  const linked = searchParams.get('package');
  useEffect(() => {
    if (!linked || !enabled) return;
    forgetClosed(base, linked);
    setClosed(readClosed(base));
    void show(linked)
      .catch(() => null)
      .then(() =>
        setSearchParams(
          (params) => {
            const next = new URLSearchParams(params);
            next.delete('package');
            return next;
          },
          { replace: true },
        ),
      );
    // Only another link runs this again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked, enabled, base]);

  const subject: ExcelSubject = {
    routes,
    noun: 'ontology',
    name,
    stepWords: PACKAGE_EXPORT_STEPS,
    codeWords: PACKAGE_EXPORT_CODES,
    exportWords: {
      label: 'Package export',
      preparing: 'Preparing your package',
      stopBody: 'No package is made. You can export again at any time.',
      waits: 'The package',
      ready: 'Your package is ready',
      stopped: 'No package was made.',
      failed: 'The package could not be made',
      details: (done) => (
        <Box sx={{ mt: 2 }}>
          <PackageFacts
            rows={[
              { label: 'In the package', value: inPackage(done, modelName, withoutLinks) },
              { label: 'Not included', value: NOT_INCLUDED },
            ]}
          />
        </Box>
      ),
    },
  };

  const shown =
    job &&
    !closed.includes(job.jobId) &&
    !(job.progress.status === 'completed' && (!job.file || new Date(job.file.availableUntil).getTime() < Date.now()));

  const status = (
    <>
      {error && (
        <Alert severity="error" onClose={() => setError(null)} sx={{ mb: 2, flex: 'none' }}>
          {error}
        </Alert>
      )}
      {shown && (
        <ExcelExportCard
          subject={subject}
          job={job}
          jobs={jobs}
          onClose={() => {
            writeClosed(base, job.jobId);
            setClosed(readClosed(base));
          }}
          onRetry={() => void prepare().catch((err: unknown) => setError(errorText(err, PACKAGE_EXPORT_CODES)))}
          onDownload={() => downloadExcelFile(routes, job.jobId, job.file!.name)}
        />
      )}
    </>
  );

  return { prepare, job, status };
}
