// The parts of a version that the list, its cards and the pages of one version
// share (#1173): what changed, and who changed it.
import AutoModeIcon from '@mui/icons-material/AutoMode';
import { Avatar, Box, Typography } from '@mui/material';

import type { HistoryLayer, HistoryVersion } from '../../services/changeHistory';
import { SUBJECT_NOUN, actorName, versionSentence } from './versionSentence';

/** The sentence, the person's reason under it, and a note when a change before it was not recorded. */
export function WhatChanged({ version, layer }: { version: HistoryVersion; layer: HistoryLayer }) {
  return (
    <Box sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
      <Typography variant="body2">
        {versionSentence(version, layer).map((part, i) =>
          typeof part === 'string' ? (
            part
          ) : (
            <Box key={i} component="span" sx={layer === 'model' ? { fontFamily: 'monospace' } : { fontWeight: 600 }}>
              {part.name}
            </Box>
          ),
        )}
      </Typography>
      {version.reason && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
          Reason: {version.reason}
        </Typography>
      )}
      {version.untrackedBefore && (
        <Typography variant="body2" color="warning.main" sx={{ mt: 0.25 }}>
          Something changed this {SUBJECT_NOUN[layer]} outside the history before this version
        </Typography>
      )}
    </Box>
  );
}

const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .map((word) => word[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

export function VersionActor({ version }: { version: Pick<HistoryVersion, 'actor' | 'action'> }) {
  const name = actorName(version);
  return (
    <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
      <Avatar component="span" aria-hidden sx={{ width: 28, height: 28, fontSize: '0.75rem', ...(version.actor ? { bgcolor: 'primary.main', color: 'primary.contrastText' } : {}) }}>
        {version.actor?.displayName ? initialsOf(version.actor.displayName) : name === 'Knecta' ? <AutoModeIcon sx={{ fontSize: 16 }} /> : '?'}
      </Avatar>
      <Box component="span" sx={{ overflowWrap: 'anywhere' }}>
        {name}
      </Box>
    </Box>
  );
}
