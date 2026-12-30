import { Avatar, Box, Typography } from '@mui/material';
import { GroupOutlined } from '@mui/icons-material';
import type { ReactNode } from 'react';

import type { AccessSubject } from '../../services/access';

const initialsOf = (name: string): string =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0] ?? '')
    .join('')
    .toUpperCase();

const counted = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const peopleText = (n: number): string => counted(n, 'person', 'people');
/** Connections, semantic models and ontologies together. */
export const itemsText = (n: number): string => counted(n, 'item', 'items');

/** "Group · 2 people", or the email of a person (nothing when it is already the name). */
export function subjectDetail({ kind, name, detail }: AccessSubject): string {
  if (kind === 'group') return `Group · ${peopleText(Number(detail))}`;
  return String(detail) === name ? '' : String(detail);
}

export function PrincipalAvatar({ name, group = false, size = 36 }: { name: string; group?: boolean; size?: number }) {
  return (
    <Avatar aria-hidden sx={{ width: size, height: size, fontSize: size * 0.38, bgcolor: 'primary.main', color: 'primary.contrastText' }}>
      {group ? <GroupOutlined sx={{ fontSize: size * 0.58 }} /> : initialsOf(name) || '?'}
    </Avatar>
  );
}

/** Who (an avatar, a name, a second line) and, at the end, what they may do. */
export function PrincipalRow({ avatar, name, secondary, end }: { avatar: ReactNode; name: ReactNode; secondary?: ReactNode; end: ReactNode }) {
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minHeight: 60, py: 0.75 }}>
      {avatar}
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
          {name}
        </Typography>
        {secondary && (
          <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>
            {secondary}
          </Typography>
        )}
      </Box>
      <Box sx={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: 0.5 }}>{end}</Box>
    </Box>
  );
}

/** One choice of the person or group search. */
export function PrincipalOption({ subject }: { subject: AccessSubject }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }}>
      <PrincipalAvatar name={subject.name} group={subject.kind === 'group'} size={32} />
      <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        <Typography variant="body2">{subject.name}</Typography>
        <Typography variant="caption" color="text.secondary">
          {subjectDetail(subject)}
        </Typography>
      </Box>
    </Box>
  );
}
