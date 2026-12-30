import { Box, MenuItem, TextField } from '@mui/material';
import { useEffect, useRef, useState } from 'react';

import { getSubject, searchPeople, type AccessSubject } from '../../../services/access';
import { NO_OWNER, type SharedWith } from '../../../services/accessReview';
import type { SharedItemType } from '../../../types';
import { KINDS, kindLabel } from '../../access/ShareDialog';
import { SubjectSearch } from '../../access/SubjectSearch';
import { useDebounced } from '../../semantic-models/tables/TableSearchField';
import type { AccessReviewAddress, SubjectKey } from './useAccessReviewAddress';

const NOBODY: AccessSubject = { kind: 'user', id: NO_OWNER, name: 'No owner', detail: 'Administrators manage it' };
const NOBODY_FIRST = [NOBODY];
const TYPES = (Object.keys(KINDS) as SharedItemType[]).map((type) => [type, kindLabel(type)] as const);
const SHARED: Record<SharedWith, string> = { private: 'Private', some: 'With people or groups', everyone: 'With everyone' };

function Select({ label, all, value, options, onChange }: { label: string; all: string; value: string; options: ReadonlyArray<readonly [string, string]>; onChange: (value: string) => void }) {
  return (
    <TextField
      select
      size="small"
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      SelectProps={{ displayEmpty: true }}
      InputLabelProps={{ shrink: true }}
      sx={{ minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 } }}
    >
      {[['', all] as const, ...options].map(([v, text]) => (
        <MenuItem key={v} value={v} sx={{ minHeight: 44 }}>
          {text}
        </MenuItem>
      ))}
    </TextField>
  );
}

/** The person or group an address names only by its id; `active` is false for a disabled person. */
export function useNamedSubject(subject: SubjectKey | null): { value: AccessSubject | null; active: boolean; remember: (subject: AccessSubject | null) => void } {
  const [known, setKnown] = useState<{ subject: AccessSubject; active: boolean } | null>(null);
  const { kind, id } = subject ?? {};
  const match = known && known.subject.kind === kind && known.subject.id === id ? known : null;
  const missing = kind !== undefined && id !== undefined && match === null;

  useEffect(() => {
    if (!missing || !kind || !id) return undefined;
    let live = true;
    getSubject({ kind, id }).then(
      (found) => live && setKnown(found),
      // Deleted, or not readable now: the filter stays, and can be taken away
      () => live && setKnown({ subject: { kind, id, name: kind === 'group' ? 'Unknown group' : 'Unknown person', detail: kind === 'group' ? 0 : '' }, active: true }),
    );
    return () => {
      live = false;
    };
  }, [missing, kind, id]);

  return {
    value: !kind || !id ? null : (match?.subject ?? { kind, id, name: '…', detail: '' }),
    active: match?.active ?? true,
    // What a search offers here is active, or its state does not matter
    remember: (next) => next && setKnown({ subject: next, active: true }),
  };
}

export interface AccessReviewFilterBarProps {
  address: AccessReviewAddress;
  subject: ReturnType<typeof useNamedSubject>;
}

export function AccessReviewFilterBar({ address: { filters, setFilters }, subject }: AccessReviewFilterBarProps) {
  const { q = '', type = '', ownerId, shared = '' } = filters;

  const [text, setText] = useState(q);
  const settled = useDebounced(text);
  // The text the address was given last: another one there came from a link or from "Clear filters"
  const sent = useRef(q);
  useEffect(() => {
    if (settled.trim() === sent.current) return;
    sent.current = settled.trim();
    setFilters({ q: sent.current });
  }, [settled, setFilters]);
  useEffect(() => {
    if (q === sent.current) return;
    sent.current = q;
    setText(q);
  }, [q]);

  const owner = useNamedSubject(ownerId && ownerId !== NO_OWNER ? { kind: 'user', id: ownerId } : null);

  return (
    <Box
      role="search"
      aria-label="Filter the access review"
      sx={{ display: 'grid', gap: 2, mb: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' } }}
    >
      <TextField
        label="Search by name"
        size="small"
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        inputProps={{ maxLength: 200 }}
        sx={{ '& .MuiInputBase-root': { minHeight: 44 } }}
      />
      <Select label="Type" all="All types" value={type} options={TYPES} onChange={(next) => setFilters({ type: next })} />
      <SubjectSearch
        label="Owner"
        placeholder="All owners"
        search={searchPeople}
        noneText="No person found."
        first={NOBODY_FIRST}
        value={ownerId === NO_OWNER ? NOBODY : owner.value}
        onChange={(next) => {
          if (next?.id !== NO_OWNER) owner.remember(next);
          setFilters({ ownerId: next?.id ?? '' });
        }}
      />
      <SubjectSearch
        label="Who can reach it"
        placeholder="Any person or group"
        value={subject.value}
        onChange={(next) => {
          subject.remember(next);
          setFilters({ subject: next });
        }}
      />
      <Select label="Shared" all="Shared or not" value={shared} options={Object.entries(SHARED)} onChange={(next) => setFilters({ shared: next })} />
    </Box>
  );
}
