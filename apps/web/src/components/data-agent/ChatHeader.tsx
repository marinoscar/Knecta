import { forwardRef, useRef, useState } from 'react';
import type { Ref } from 'react';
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
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {
  Analytics as AnalyticsIcon,
  ArrowBack as ArrowBackIcon,
  ChevronRight as ChevronRightIcon,
  DeleteOutline as DeleteIcon,
  Edit as EditIcon,
  FileDownloadOutlined as DownloadIcon,
  MoreHoriz as MoreIcon,
  Share as ShareIcon,
  Tune as TuneIcon,
} from '@mui/icons-material';
import type { SxProps, Theme } from '@mui/material/styles';
import type { DataChat } from '../../types';
import { RelativeTime, useConfirm } from '../../ui';
import { DiagnosticsDownloadMenu } from '../diagnostics/DiagnosticsDownloadMenu';
import { useDiagnosticsDownload } from '../diagnostics/useDiagnosticsDownload';
import { downloadChatDiagnostics } from '../../services/diagnostics';

export interface ChatHeaderProps {
  chat: DataChat;
  insightsOpen: boolean;
  onToggleInsights: () => void;
  onShare?: () => void;
  /** The ontology's name links to its page; plain text otherwise. */
  linkOntology?: boolean;
  onOpenPreferences?: () => void;
  onRename: (name: string) => Promise<void>;
  /** Called once the user has confirmed the delete. */
  onDelete: () => Promise<void>;
  /** The chat list beside the chat is hidden (from `md` up): with `onShowChatList`, a "Show chat list" button leads the header. */
  chatListCollapsed?: boolean;
  onShowChatList?: () => void;
  /** The "Show chat list" button, so the page can move focus to it when the list is hidden. */
  showChatListButtonRef?: Ref<HTMLButtonElement>;
  /**
   * Offer "Download chat diagnostics" in the More menu (DIAG.6): the owner's
   * chat, with `features.diagnostics.enabled` on, and not a benchmark trial chat.
   */
  diagnosticsEnabled?: boolean;
}

const MENU_ID = 'chat-more-actions';
const DIAGNOSTICS_MENU_ID = 'chat-diagnostics-menu';
const CHAT_DIAGNOSTICS_FORMATS = ['jsonl', 'md'] as const;

/** "Show chat list": brings back the chat list hidden beside a chat. The shell rail's expand chevron. */
export const ShowChatListButton = forwardRef<HTMLButtonElement, { onClick?: () => void; sx?: SxProps<Theme> }>(
  function ShowChatListButton({ onClick, sx }, ref) {
    return (
      <Tooltip title="Show chat list">
        <IconButton
          ref={ref}
          onClick={onClick}
          aria-label="Show chat list"
          aria-expanded="false"
          data-testid="chat-list-show"
          sx={[{ flexShrink: 0, width: 44, height: 44 }, ...(Array.isArray(sx) ? sx : [sx])]}
        >
          <ChevronRightIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    );
  },
);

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
  linkOntology = true,
  onOpenPreferences,
  onRename,
  onDelete,
  chatListCollapsed = false,
  onShowChatList,
  showChatListButtonRef,
  diagnosticsEnabled = false,
}: ChatHeaderProps) {
  const theme = useTheme();
  const isCompact = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  // The chat list is a rail from `md` up; below it the list is its own screen at /agent.
  const showBack = useMediaQuery(theme.breakpoints.down('md'), { noSsr: true });
  const showListButton = chatListCollapsed && Boolean(onShowChatList) && !showBack;
  const confirm = useConfirm();
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  // The format and level menu of "Download chat diagnostics" opens from the More button.
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const diagnostics = useDiagnosticsDownload();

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

      {showListButton && (
        <ShowChatListButton ref={showChatListButtonRef} onClick={onShowChatList} sx={{ ml: -1.5 }} />
      )}

      <Box sx={{ flex: 1, minWidth: 0, pt: showBack || showListButton ? 0.5 : 0 }}>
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
              {linkOntology ? (
                <Link component={RouterLink} to={`/ontologies/${chat.ontologyId}`} color="inherit" underline="hover">
                  {chat.ontology.name}
                </Link>
              ) : (
                chat.ontology.name
              )}
              {' · '}
            </>
          )}
          <RelativeTime value={chat.createdAt} prefix="started" />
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
          ref={moreButtonRef}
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
          {diagnosticsEnabled && (
            <MenuItem onClick={fromMenu(() => setDiagnosticsOpen(true))} aria-haspopup="menu" disabled={diagnostics.busy}>
              <ListItemIcon>
                <DownloadIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText primary="Download chat diagnostics" />
            </MenuItem>
          )}
          <MenuItem onClick={fromMenu(() => void askDelete())}>
            <ListItemIcon>
              <DeleteIcon fontSize="small" />
            </ListItemIcon>
            <ListItemText primary="Delete" />
          </MenuItem>
        </Menu>
        {diagnosticsEnabled && (
          <DiagnosticsDownloadMenu
            id={DIAGNOSTICS_MENU_ID}
            anchorEl={moreButtonRef.current}
            open={diagnosticsOpen}
            onClose={() => setDiagnosticsOpen(false)}
            formats={CHAT_DIAGNOSTICS_FORMATS}
            onDownload={(format, level) => void diagnostics.run(() => downloadChatDiagnostics(chat.id, format, level))}
          />
        )}
        {diagnostics.feedback}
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
