/** The concepts without data, with how far each one is (BF.10). */
import { useState } from 'react';
import { CheckCircle as ConfirmedIcon, ChevronRight as OpenIcon, ErrorOutline as AgainIcon } from '@mui/icons-material';
import { Box, Button, List, ListItemButton, ListItemIcon, ListItemText, Paper, TextField, Typography, useTheme } from '@mui/material';

import { statusColors } from '../business/businessGraphStyle';
import type { ConceptView } from './connectModel';
import { countOf, listText } from './connectText';

const FILTER_FROM = 12;

/** Filled when each attribute has a field, amber when some have, hollow without a table. The words beside it say the same. */
function Dot({ view }: { view: ConceptView }) {
  const theme = useTheme();
  if (view.state === 'confirmed') return <ConfirmedIcon color="success" fontSize="small" aria-hidden />;
  if (view.state === 'again') return <AgainIcon color="warning" fontSize="small" aria-hidden />;
  const colors = statusColors(theme);
  const status = view.dataset === null ? 'none' : view.strength === 'strong' && view.attributes.every((a) => a.field !== null) ? 'mapped' : 'partial';
  return (
    <Box
      aria-hidden
      sx={{ width: 10, height: 10, ml: '5px', borderRadius: '50%', border: `1.5px solid ${colors[status]}`, bgcolor: status === 'none' ? 'transparent' : colors[status] }}
    />
  );
}

export interface ConceptListProps {
  views: ConceptView[];
  total: number;
  /** The concept that is open beside the list. */
  selected: string | null;
  onOpen: (concept: string) => void;
  onMore?: () => void;
  loadingMore: boolean;
  /** Each row leads to a screen of its own. */
  phone: boolean;
}

export function ConceptList({ views, total, selected, onOpen, onMore, loadingMore, phone }: ConceptListProps) {
  const [text, setText] = useState('');
  const wanted = text.trim().toLowerCase();
  const shown = wanted ? views.filter((v) => v.label.toLowerCase().includes(wanted) || v.concept.toLowerCase().includes(wanted)) : views;
  return (
    <Paper component="nav" variant="outlined" aria-label="Concepts without data" sx={{ p: 1.5, minWidth: 0 }}>
      <Typography variant="body2" color="text.secondary" sx={{ px: 1, pt: 0.5 }}>
        {views.length < total ? `${views.length.toLocaleString('en-US')} of ${countOf(total, 'concept')}` : countOf(total, 'concept')}
      </Typography>
      {total > FILTER_FROM && (
        <TextField size="small" fullWidth value={text} onChange={(e) => setText(e.target.value)} placeholder="Find a concept" inputProps={{ 'aria-label': 'Find a concept' }} sx={{ mt: 1, '& .MuiInputBase-root': { minHeight: 44 } }} />
      )}
      <List disablePadding sx={{ mt: 1 }}>
        {shown.map((v) => (
          <li key={v.concept}>
            <ListItemButton
              selected={v.concept === selected}
              aria-current={v.concept === selected ? 'true' : undefined}
              onClick={() => onOpen(v.concept)}
              sx={{ borderRadius: 1, minHeight: 56, px: 1 }}
            >
              <ListItemIcon sx={{ minWidth: 32 }}>
                <Dot view={v} />
              </ListItemIcon>
              <ListItemText primary={v.label} secondary={listText(v)} sx={{ minWidth: 0, overflowWrap: 'anywhere' }} />
              {phone && <OpenIcon color="action" aria-hidden />}
            </ListItemButton>
          </li>
        ))}
      </List>
      {shown.length === 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
          {onMore ? 'None of the concepts read so far has this name.' : 'No concept has this name.'}
        </Typography>
      )}
      {onMore && (
        <Button fullWidth disabled={loadingMore} onClick={onMore} sx={{ mt: 1, minHeight: 44 }}>
          {loadingMore ? 'Reading...' : 'Show more concepts'}
        </Button>
      )}
    </Paper>
  );
}
