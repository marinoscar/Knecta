/** The signed-in person's background work (#830): `GET /api/jobs/mine`. */
import type { JobProgressView } from '../types/jobProgress';
import { api } from './api';

export interface MyJob {
  /** The registered job type, for example "ontology_build". */
  type: string;
  /** Unique within its type. */
  id: string;
  /** Its id is null while it does not exist or once it was deleted; its name when nobody knows it any more. */
  subject: { kind: string; id: string | null; name: string | null };
  progress: JobProgressView;
  /** The page of this app that shows the job. */
  href: string;
}

export interface MyJobs {
  /** Newest first, at most 20: what runs, and what ended in the last 24 hours. */
  items: MyJob[];
  /** Job types that could not be read. */
  unavailable: string[];
}

export const getMyJobs = (): Promise<MyJobs> => api.get<MyJobs>('/jobs/mine');
