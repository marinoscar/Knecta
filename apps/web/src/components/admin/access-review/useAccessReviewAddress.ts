// The filters and the page of the access review live in the address, so that
// other screens link to it with a filter set, and Back shows the same list.
import { useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';

import { ACCESS_REVIEW_PATH } from '../../../config/adminSections';
import type { AccessSubject } from '../../../services/access';
import { NO_OWNER, SHARED_WITH, type AccessReviewFilters } from '../../../services/accessReview';
import type { SharedItemType } from '../../../types';
import { KINDS } from '../../access/ShareDialog';

export type SubjectKey = Pick<AccessSubject, 'kind' | 'id'>;

export const PAGE_SIZES = [10, 20, 50, 100];
const PAGE_SIZE = 20;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const subjectParams = (subject: SubjectKey | null) => ({ subjectKind: subject?.kind ?? '', subjectId: subject?.id ?? '' });

/** The review with only what a person or group can reach, or with what one person owns. */
export function accessReviewLink({ subject, ownerId }: { subject?: SubjectKey; ownerId?: string }): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries({ ownerId: ownerId ?? '', ...subjectParams(subject ?? null) })) if (value) params.set(name, value);
  return `${ACCESS_REVIEW_PATH}?${params}`;
}

export interface AccessReviewAddress {
  /** What the API is asked for; stable while the address stays the same. */
  filters: AccessReviewFilters;
  page: number;
  pageSize: number;
  /** Change filters; goes back to the first page. */
  setFilters: (filters: { q?: string; type?: string; ownerId?: string; shared?: string; subject?: SubjectKey | null; pageSize?: string }) => void;
  setPage: (page: number) => void;
  clear: () => void;
}

export function useAccessReviewAddress(): AccessReviewAddress {
  const [params, setParams] = useSearchParams();
  const oneOf = <T extends string>(name: string, values: readonly T[]): T | undefined => values.find((v) => v === params.get(name));
  // What the API would refuse is left out: an address can be typed by hand
  const idOf = (name: string) => (UUID.test(params.get(name) ?? '') ? (params.get(name) as string) : undefined);

  const q = params.get('q')?.trim().slice(0, 200) || undefined;
  const type = oneOf('type', Object.keys(KINDS) as SharedItemType[]);
  const ownerId = oneOf('ownerId', [NO_OWNER]) ?? idOf('ownerId');
  const kind = oneOf('subjectKind', ['user', 'group'] as const);
  const id = idOf('subjectId');
  const subjectKind = id ? kind : undefined;
  const subjectId = kind && id;
  const shared = oneOf('shared', SHARED_WITH);
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1);
  const pageSize = PAGE_SIZES.find((n) => String(n) === params.get('pageSize')) ?? PAGE_SIZE;

  const change = useCallback(
    (values: Record<string, string>) =>
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [name, value] of Object.entries(values)) {
            if (value && !(name === 'pageSize' && value === String(PAGE_SIZE))) next.set(name, value);
            else next.delete(name);
          }
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );

  const setFilters = useCallback<AccessReviewAddress['setFilters']>(
    ({ subject, ...values }) => change({ page: '', ...values, ...(subject !== undefined && subjectParams(subject)) }),
    [change],
  );
  const setPage = useCallback((next: number) => change({ page: next > 1 ? String(next) : '' }), [change]);
  const clear = useCallback(() => change({ page: '', q: '', type: '', ownerId: '', shared: '', ...subjectParams(null) }), [change]);

  const filters = useMemo<AccessReviewFilters>(() => ({ q, type, ownerId, subjectKind, subjectId, shared }), [q, type, ownerId, subjectKind, subjectId, shared]);
  return { filters, page, pageSize, setFilters, setPage, clear };
}
