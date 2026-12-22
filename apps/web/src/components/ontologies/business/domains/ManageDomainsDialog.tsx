/**
 * "Edit domains" (SMQ.21): the domains of the ontology as a list, each with
 * the menu the phone list has (Rename, Merge into, Remove). The bubbles of the
 * Domains view carry no controls, so this is where a domain is edited on a
 * larger screen.
 */
import { Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, IconButton, List, ListItem, ListItemText, Tooltip } from '@mui/material';
import { MoreVert as MoreIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../../ui';

const nf = new Intl.NumberFormat('en');

export interface ManageDomainsDialogProps {
  open: boolean;
  domains: ReadonlyArray<{ name: string; concepts: number }>;
  busy: boolean;
  onClose: () => void;
  /** Open the actions of a domain at the button. */
  onOpenMenu: (domain: string, anchor: HTMLElement) => void;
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

export function ManageDomainsDialog({ open, domains, busy, onClose, onOpenMenu }: ManageDomainsDialogProps) {
  const { isPhone } = useBreakpoint();
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" fullScreen={isPhone} aria-labelledby="manage-domains-title">
      <DialogTitle id="manage-domains-title">Edit domains</DialogTitle>
      {/* `colorScheme`: the content scrolls, and its scrollbar follows the theme instead of the browser's light default. */}
      <DialogContent dividers sx={{ colorScheme: (theme) => theme.palette.mode }}>
        {domains.length === 0 ? (
          <DialogContentText>No concept has a domain yet.</DialogContentText>
        ) : (
          <>
            <DialogContentText sx={{ mb: 1 }}>Rename a domain, merge it into another, or remove it. No concept is deleted.</DialogContentText>
            <List disablePadding aria-label="Domains">
              {domains.map((d) => (
                <ListItem key={d.name} divider disableGutters secondaryAction={<DomainMenuButton domain={d.name} disabled={busy} onOpen={onOpenMenu} />} sx={{ minHeight: 56, pr: 7 }}>
                  <ListItemText
                    primary={d.name}
                    primaryTypographyProps={{ fontWeight: 600, sx: { overflowWrap: 'anywhere' } }}
                    secondary={`${nf.format(d.concepts)} ${d.concepts === 1 ? 'concept' : 'concepts'}`}
                  />
                </ListItem>
              ))}
            </List>
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
