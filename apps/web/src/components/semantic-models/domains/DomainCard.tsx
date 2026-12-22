/**
 * One domain of a semantic model as a card (SMQ.21, mock 5): name, status,
 * description, how many datasets it holds and where it came from, with its
 * actions (`semantic_models:write` only): Accept a suggested domain, Edit,
 * and a menu with "Merge into…" and Remove.
 */
import { useId, useState } from 'react';
import { Box, Button, IconButton, Link, Menu, MenuItem, Paper, Typography } from '@mui/material';
import { MoreVert as MoreIcon } from '@mui/icons-material';
import type { ModelDomain } from '../../../services/semanticModelDomains';
import { DOMAIN_ORIGIN_TEXT, DomainStatusChip, UNASSIGNED_LABEL, plural } from './DomainParts';

export interface DomainCardProps {
  domain: ModelDomain;
  /** The datasets table shows this domain. */
  active: boolean;
  canWrite: boolean;
  busy: boolean;
  /** False when the model has no other domain to merge into. */
  canMerge: boolean;
  onShow: () => void;
  onAccept: () => void;
  onEdit: () => void;
  onMerge: () => void;
  onRemove: () => void;
}

const CARD_SX = { p: 2, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 } as const;
/** The card whose datasets the table shows. */
const ACTIVE_SX = { borderColor: 'primary.main' } as const;

/** "12 datasets", as a link that shows them in the table below. */
function CountLink({ count, name, onShow }: { count: number; name: string; onShow: () => void }) {
  return (
    <Link
      component="button"
      type="button"
      variant="body2"
      onClick={onShow}
      aria-label={`Show the ${plural(count, 'dataset', 'datasets')} of ${name}`}
      sx={{ minHeight: 44, textAlign: 'left', alignSelf: 'flex-start' }}
    >
      {plural(count, 'dataset', 'datasets')}
    </Link>
  );
}

export function DomainCard({ domain, active, canWrite, busy, canMerge, onShow, onAccept, onEdit, onMerge, onRemove }: DomainCardProps) {
  const titleId = useId();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const choose = (action: () => void) => () => {
    setMenu(null);
    action();
  };
  return (
    <Paper variant="outlined" component="li" aria-labelledby={titleId} data-domain={domain.name} sx={[CARD_SX, active && ACTIVE_SX]}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1 }}>
        <Typography id={titleId} variant="subtitle1" component="h3" sx={{ fontWeight: 600, overflowWrap: 'anywhere', minWidth: 0 }}>
          {domain.name}
        </Typography>
        <DomainStatusChip status={domain.status} />
      </Box>
      <Typography variant="body2" color={domain.description ? 'text.primary' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
        {domain.description || 'No description'}
      </Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, mt: 'auto' }}>
        <CountLink count={domain.datasetCount} name={domain.name} onShow={onShow} />
        <Typography variant="body2" color="text.secondary">
          {`${DOMAIN_ORIGIN_TEXT[domain.origin]}.`}
        </Typography>
      </Box>
      {canWrite && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
          {domain.status === 'suggested' && (
            <Button variant="contained" size="small" onClick={onAccept} disabled={busy} aria-label={`Accept ${domain.name}`}>
              Accept
            </Button>
          )}
          <Button variant="outlined" size="small" onClick={onEdit} disabled={busy} aria-label={`Edit ${domain.name}`}>
            Edit
          </Button>
          <IconButton
            aria-label={`More actions for ${domain.name}`}
            aria-haspopup="menu"
            onClick={(e) => setMenu(e.currentTarget)}
            disabled={busy}
            sx={{ width: 44, height: 44, ml: 'auto' }}
          >
            <MoreIcon />
          </IconButton>
          <Menu anchorEl={menu} open={menu !== null} onClose={() => setMenu(null)}>
            <MenuItem onClick={choose(onMerge)} disabled={!canMerge} sx={{ minHeight: 44 }}>
              Merge into…
            </MenuItem>
            <MenuItem onClick={choose(onRemove)} sx={{ minHeight: 44, color: 'error.main' }}>
              Remove
            </MenuItem>
          </Menu>
        </Box>
      )}
    </Paper>
  );
}

/** The datasets with no domain, as a card. */
export function UnassignedCard({ count, active, onShow }: { count: number; active: boolean; onShow: () => void }) {
  const titleId = useId();
  return (
    <Paper variant="outlined" component="li" aria-labelledby={titleId} data-domain="" sx={[CARD_SX, { borderStyle: 'dashed' }, active && ACTIVE_SX]}>
      <Typography id={titleId} variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
        {UNASSIGNED_LABEL}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {count === 0 ? 'Every dataset has a domain.' : 'Datasets with no domain yet. Pick one for each in the table below.'}
      </Typography>
      <Box sx={{ mt: 'auto' }}>
        <CountLink count={count} name={UNASSIGNED_LABEL} onShow={onShow} />
      </Box>
    </Paper>
  );
}
