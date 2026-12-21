import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Link,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {
  Analytics as AnalyticsIcon,
  ArrowBack as ArrowBackIcon,
  DeleteOutline as DeleteIcon,
  Edit as EditIcon,
  MoreHoriz as MoreIcon,
  Share as ShareIcon,
  Tune as TuneIcon,
} from '@mui/icons-material';
import type { DataChat } from '../../types';
import { useConfirm } from '../../ui';
import { formatRelativeTime } from '../../utils/formatRelativeTime';

export interface ChatHeaderProps {
  chat: DataChat;
  insightsOpen: boolean;
  onToggleInsights: () => void;
  onShare?: () => void;
  onOpenPreferences?: () => void;
  onRename: (name: string) => Promise<void>;
  /** Called once the user has confirmed the delete. */
  onDelete: () => Promise<void>;
}

const MENU_ID = 'chat-more-actions';

/**
 * The chat's header (epic #397, mock 5): the title as the page's `h1`, "Asking
 * {ontology} · started {when}", then the labelled "Insights" and "Share"
 * buttons and a "More" menu (Rename, Preferences, Delete). Below `sm` a back
 * arrow leads to the chat list and Insights and Share move into the menu.
 */
export function ChatHeader({
  chat,
  insightsOpen,
  onToggleInsights,
  onShare,
  onOpenPreferences,
  onRename,
  onDelete,
}: ChatHeaderProps) {
  const theme = useTheme();
  const isCompact = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  // The chat list is a rail from `md` up; below it the list is its own screen at /agent.
  const showBack = useMediaQuery(theme.breakpoints.down('md'), { noSsr: true });
  const confirm = useConfirm();
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');

  const closeMore = () => setMoreAnchor(null);
  const fromMenu = (action: () => void) => () => {
    closeMore();
    action();
  };

  const startRename = () => {
    setRenameValue(chat.name);
    setRenaming(true);
  };

  const saveRename = async () => {
    const name = renameValue.trim();
    if (!name) return;
    await onRename(name);
    setRenaming(false);
  };

  const askDelete = async () => {
    const ok = await confirm({
      title: 'Delete conversation?',
      body: `“${chat.name}” and its messages will be deleted. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (ok) await onDelete();
  };

  const buttonSx = { minHeight: { xs: 44, sm: 36 }, flexShrink: 0 };

  return (
    <Box
      component="header"
      sx={{
        px: { xs: 1, sm: 3 },
        py: 1.5,
        gap: 1,
        borderBottom: 1,
        borderColor: 'divider',
        display: 'flex',
        alignItems: 'flex-start',
        bgcolor: 'background.paper',
        flexShrink: 0,
      }}
    >
      {showBack && (
        <IconButton
          component={RouterLink}
          to="/agent"
          aria-label="Back to chats"
          sx={{ flexShrink: 0, width: 44, height: 44 }}
        >
          <ArrowBackIcon />
        </IconButton>
      )}

      <Box sx={{ flex: 1, minWidth: 0, pt: showBack ? 0.5 : 0 }}>
        <Typography
          variant="h6"
          component="h1"
          data-testid="chat-title"
          title={chat.name}
          sx={{
            // Wraps to two lines, then truncates.
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            overflowWrap: 'anywhere',
            lineHeight: 1.3,
          }}
        >
          {chat.name}
        </Typography>
        <Typography variant="body2" color="text.secondary" noWrap data-testid="chat-subtitle">
          {chat.ontology && (
            <>
              Asking{' '}
              <Link component={RouterLink} to={`/ontologies/${chat.ontologyId}`} color="inherit" underline="hover">
                {chat.ontology.name}
              </Link>
              {' · '}
            </>
          )}
          started {formatRelativeTime(chat.createdAt)}
        </Typography>
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
        {!isCompact && (
          <>
            <Button variant="outlined" color="inherit" aria-pressed={insightsOpen} onClick={onToggleInsights} sx={buttonSx}>
              Insights
            </Button>
            {onShare && (
              <Button variant="outlined" color="inherit" onClick={onShare} sx={buttonSx}>
                Share
              </Button>
            )}
          </>
        )}
        <IconButton
          aria-label="More actions"
          aria-haspopup="menu"
          aria-controls={moreAnchor ? MENU_ID : undefined}
          aria-expanded={moreAnchor ? 'true' : undefined}
          onClick={(e) => setMoreAnchor(e.currentTarget)}
          sx={{ width: 44, height: 44 }}
        >
          <MoreIcon />
        </IconButton>
        <Menu
          id={MENU_ID}
          anchorEl={moreAnchor}
          open={Boolean(moreAnchor)}
          onClose={closeMore}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
          transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        >
          {isCompact && (
            <MenuItem onClick={fromMenu(onToggleInsights)}>
              <ListItemIcon>
                <AnalyticsIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText primary={insightsOpen ? 'Hide insights' : 'Insights'} />
            </MenuItem>
          )}
          {isCompact && onShare && (
            <MenuItem onClick={fromMenu(onShare)}>
              <ListItemIcon>
                <ShareIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText primary="Share" />
            </MenuItem>
          )}
          <MenuItem onClick={fromMenu(startRename)}>
            <ListItemIcon>
              <EditIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Rename" />
          </MenuItem>
          {onOpenPreferences && (
            <MenuItem onClick={fromMenu(onOpenPreferences)}>
              <ListItemIcon>
                <TuneIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText primary="Preferences" />
            </MenuItem>
          )}
          <MenuItem onClick={fromMenu(() => void askDelete())}>
            <ListItemIcon>
              <DeleteIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Delete" />
          </MenuItem>
        </Menu>
      </Box>

      <Dialog open={renaming} onClose={() => setRenaming(false)} aria-labelledby="rename-chat-title" fullWidth maxWidth="xs">
        <DialogTitle id="rename-chat-title">Rename conversation</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            label="Name"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void saveRename();
              }
            }}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenaming(false)}>Cancel</Button>
          <Button variant="contained" onClick={() => void saveRename()} disabled={!renameValue.trim()}>
            Save
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
