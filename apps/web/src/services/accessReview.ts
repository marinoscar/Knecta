/** Who can reach what, for administrators (docs/specs/ACCESS-CONTROL.md, "Access review"). */
import type { GrantLevel, ItemOwner, SharedItemType } from '../types';
import type { AccessGrant, AccessSubject } from './access';
import { api } from './api';
import { errorFromResponse, fetchWithSession, readBody } from './http';

/** `ownerId` of the items that nobody owns. */
export const NO_OWNER = 'none';

export const SHARED_WITH = ['private', 'some', 'everyone'] as const;
export type SharedWith = (typeof SHARED_WITH)[number];

export interface AccessReviewFilters {
  q?: string;
  type?: SharedItemType;
  /** A person's id, or `NO_OWNER`. */
  ownerId?: string;
  /** What this person or group can reach; the two go together. */
  subjectKind?: AccessSubject['kind'];
  subjectId?: string;
  shared?: SharedWith;
}

export interface AccessReviewRow {
  type: SharedItemType;
  id: string;
  name: string;
  owner: ItemOwner | null;
  everyone: GrantLevel | null;
  /** The first few people and groups; `grantCount` has them all, without everyone. */
  grants: AccessGrant[];
  grantCount: number;
  /** Active people who can use it, administrators left out. */
  peopleCount: number;
}

export interface AccessReviewPage {
  items: AccessReviewRow[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type AccessExportFormat = 'csv' | 'xlsx';

export interface AccessExportFile {
  blob: Blob;
  filename: string;
  truncated: boolean;
  count: number | null;
  total: number | null;
}

function query(values: object): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(values)) if (value !== undefined && value !== '') params.set(name, String(value));
  return params.toString();
}

export const getAccessReview = (filters: AccessReviewFilters & { page: number; pageSize: number }, signal?: AbortSignal): Promise<AccessReviewPage> =>
  api.get<AccessReviewPage>(`/access/review?${query(filters)}`, { signal });

/** The same as a file: one row for each way a person got to an item. */
export async function downloadAccessReview(filters: AccessReviewFilters, format: AccessExportFormat): Promise<AccessExportFile> {
  const response = await fetchWithSession(api, `/access/review/export?${query({ ...filters, format })}`, { method: 'GET' });
  if (!response.ok) throw await errorFromResponse(response, 'Download failed');
  const numberOf = (name: string) => {
    const value = response.headers.get(name);
    return value !== null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
  };
  const named = response.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/i)?.[1];
  return {
    blob: await readBody(() => response.blob()),
    filename: named ?? `knecta-access.${format}`,
    truncated: response.headers.get('X-Access-Truncated') === 'true',
    count: numberOf('X-Access-Count'),
    total: numberOf('X-Access-Total'),
  };
}
