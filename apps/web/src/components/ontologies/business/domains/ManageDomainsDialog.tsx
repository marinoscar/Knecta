/**
 * "Edit domains" (SMQ.21): the domains of the ontology as a list, each with
 * the menu the phone list has (Rename, Merge into, Remove). The bubbles of the
 * Domains view carry no controls, so this is where a domain is edited on a
 * larger screen.
 */
import { Box, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, Link, List, ListItem, Tooltip, Typography } from '@mui/material';
import { Add as AddIcon, Close as CloseIcon, MoreVert as MoreIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../../ui';
import { NO_CONCEPTS_TEXT } from '../domainsModel';

const nf = new Intl.NumberFormat('en');

export interface ManageDomainsDialogProps {
  open: boolean;
  domains: ReadonlyArray<{ name: string; description: string | null; concepts: number }>;
  busy: boolean;
  onClose: () => void;
  /** Open the actions of a domain at the button. */
  onOpenMenu: (domain: string, anchor: HTMLElement) => void;
  onAdd: () => void;
  onDescribe: (domain: string) => void;
}

/** The button that opens a domain's actions; shared by this list and the phone list. */
export function DomainMenuButton({ domain, disabled, onOpen }: { domain: string; disabled?: boolean; onOpen: (domain: string, anchor: HTMLElement) => void }) {
  return (
    <Tooltip title="Domain actions">
      <span>
        <IconButton
          edge="end"
          aria-label={`Actions for ${domain}`}
          aria-haspopup="menu"
          disabled={disabled}
          onClick={(e) => {
            e.stopPropagation();
            onOpen(domain, e.currentTarget);
          }}
          sx={{ minWidth: 44, minHeight: 44 }}
        >
          <MoreIcon />
        </IconButton>
      </span>
    </Tooltip>
  );
}

export function ManageDomainsDialog({ open, domains, busy, onClose, onOpenMenu, onAdd, onDescribe }: ManageDomainsDialogProps) {
  const { isPhone } = useBreakpoint();
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="manage-domains-title">
      <DialogTitle id="manage-domains-title" sx={{ pr: 7 }}>
        Edit domains
        <IconButton aria-label="Close" onClick={onClose} sx={{ position: 'absolute', right: 8, top: 8, width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      {/* `colorScheme`: the content scrolls, and its scrollbar follows the theme instead of the browser's light default. */}
      <DialogContent dividers sx={{ colorScheme: (theme) => theme.palette.mode }}>
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'flex-start', sm: 'center' }, gap: 2, mb: 1 }}>
          <DialogContentText sx={{ flex: 1 }}>
            {domains.length === 0 ? 'There is no domain yet.' : 'Rename or describe a domain, merge it into another, or remove it. No concept is deleted.'}
          </DialogContentText>
          <Button variant="outlined" startIcon={<AddIcon />} onClick={onAdd} disabled={busy} sx={{ minHeight: 44, flex: 'none' }}>
            Add domain
          </Button>
        </Box>
        {domains.length > 0 && (
          <List disablePadding aria-label="Domains">
            {domains.map((d) => (
              <ListItem key={d.name} divider disableGutters secondaryAction={<DomainMenuButton domain={d.name} disabled={busy} onOpen={onOpenMenu} />} sx={{ minHeight: 56, gap: 2, pr: 7 }}>
                <Box sx={{ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }}>
                  <Typography fontWeight={600}>{d.name}</Typography>
                  {d.description ? (
                    <Typography variant="body2" color="text.secondary">
                      {d.description}
                    </Typography>
                  ) : (
                    <Link
                      component="button"
                      type="button"
                      variant="body2"
                      disabled={busy}
                      onClick={() => onDescribe(d.name)}
                      aria-label={`Add a description to ${d.name}`}
                      sx={{ minHeight: 44, textAlign: 'left' }}
                    >
                      Add a description
                    </Link>
                  )}
                </Box>
                <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                  {d.concepts === 0 ? NO_CONCEPTS_TEXT : `${nf.format(d.concepts)} ${d.concepts === 1 ? 'concept' : 'concepts'}`}
                </Typography>
              </ListItem>
            ))}
          </List>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
