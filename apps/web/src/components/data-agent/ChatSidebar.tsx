import { useState, useMemo, useId } from 'react';
import type { Ref } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Box,
  TextField,
  Button,
  Link,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  IconButton,
  Menu,
  MenuItem,
  Typography,
  Tooltip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
} from '@mui/material';
import {
  Add as AddIcon,
  ChevronLeft as ChevronLeftIcon,
  DeleteOutline as DeleteIcon,
  Edit as EditIcon,
  MoreHoriz as MoreIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import type { DataChat } from '../../types';
import { addDays, useConfirm, useDisplayTimeZone, zonedDateKey } from '../../ui';
import { chatOutcome } from '../../utils/chatOutcome';

interface ChatSidebarProps {
  chats: DataChat[];
  activeChatId?: string;
  onSelectChat: (chatId: string) => void;
  onDeleteChat: (chatId: string) => Promise<void>;
  onRenameChat: (chatId: string, name: string) => Promise<void>;
  isLoading: boolean;
  /**
   * `rail` (default): a fixed-width panel beside the thread, from `md` up.
   * `page`: the whole screen, for `/agent` below `md` where there is no rail.
   */
  variant?: 'rail' | 'page';
  /** Hides the list (rail only): with it, the header has a "Hide chat list" button. */
  onCollapse?: () => void;
  /** The "Hide chat list" button, so the page can move focus to it when the list comes back. */
  collapseButtonRef?: Ref<HTMLButtonElement>;
}

/** Where "New question" goes: every chat starts from home's composer (epic #397). */
export const NEW_QUESTION_PATH = '/';

const SIDEBAR_WIDTH = 280;

interface DateGroup {
  label: string;
  chats: DataChat[];
}

/** Groups by the calendar day, in the display zone, each chat was last updated. */
function groupChatsByDate(chats: DataChat[], timeZone: string): DateGroup[] {
  const today = zonedDateKey(new Date(), timeZone)!;
  const yesterday = addDays(today, -1);
  const sevenDaysAgo = addDays(today, -7);
  const thirtyDaysAgo = addDays(today, -30);

  const groups: DateGroup[] = [
    { label: 'Today', chats: [] },
    { label: 'Yesterday', chats: [] },
    { label: 'Previous 7 Days', chats: [] },
    { label: 'Previous 30 Days', chats: [] },
    { label: 'Older', chats: [] },
  ];

  for (const chat of chats) {
    // An unreadable date sorts before every day: "Older".
    const day = zonedDateKey(chat.updatedAt, timeZone) ?? '';
    if (day >= today) {
      groups[0].chats.push(chat);
    } else if (day >= yesterday) {
      groups[1].chats.push(chat);
    } else if (day >= sevenDaysAgo) {
      groups[2].chats.push(chat);
    } else if (day >= thirtyDaysAgo) {
      groups[3].chats.push(chat);
    } else {
      groups[4].chats.push(chat);
    }
  }

  return groups.filter((group) => group.chats.length > 0);
}

/** The row's status line: the ontology, then the outcome of the last answer when the list carries it. */
function ChatStatusLine({ chat }: { chat: DataChat }) {
  const outcome = chatOutcome(chat.lastAnswer, chat.ontologyAccess);
  const ontologyName = chat.ontology?.name;
  if (!ontologyName && !outcome) return null;
  return (
    <>
      {ontologyName}
      {ontologyName && outcome && ' · '}
      {outcome && (
        <Box component="span" sx={outcome.color ? { color: outcome.color } : undefined}>
          {outcome.label}
        </Box>
      )}
    </>
  );
}

function ChatListItem({
  chat,
  isActive,
  onSelect,
  onRename,
  onDelete,
}: {
  chat: DataChat;
  isActive: boolean;
  onSelect: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const close = () => setAnchor(null);
  const run = (action: () => void) => () => {
    close();
    action();
  };

  return (
    <ListItem
      disablePadding
      secondaryAction={
        <IconButton
          edge="end"
          aria-label={`More actions for ${chat.name}`}
          aria-haspopup="menu"
          aria-controls={anchor ? menuId : undefined}
          aria-expanded={anchor ? 'true' : undefined}
          onClick={(e) => setAnchor(e.currentTarget)}
          sx={{
            width: 44,
            height: 44,
            opacity: 0,
            // Shown on hover, while the row or the button has focus or its menu is open,
            // and always on a touch screen (no hover there). Reachable by Tab throughout.
            '.MuiListItem-root:hover &, .MuiListItem-root:focus-within &, &[aria-expanded="true"]': { opacity: 1 },
            '@media (hover: none)': { opacity: 1 },
          }}
        >
          <MoreIcon fontSize="small" />
        </IconButton>
      }
    >
      <ListItemButton
        selected={isActive}
        onClick={onSelect}
        aria-current={isActive ? 'page' : undefined}
        sx={{ minHeight: 44, pr: 7 }}
      >
        <ListItemText
          primary={chat.name}
          secondary={<ChatStatusLine chat={chat} />}
          primaryTypographyProps={{ noWrap: true, title: chat.name }}
          secondaryTypographyProps={{ noWrap: true, variant: 'body2' }}
        />
      </ListItemButton>
      <Menu
        id={menuId}
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={close}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MenuItem onClick={run(onRename)}>
          <ListItemIcon>
            <EditIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Rename" />
        </MenuItem>
        <MenuItem onClick={run(onDelete)}>
          <ListItemIcon>
            <DeleteIcon fontSize="small" />
          </ListItemIcon>
          <ListItemText primary="Delete" />
        </MenuItem>
      </Menu>
    </ListItem>
  );
}

export function ChatSidebar({
  chats,
  activeChatId,
  onSelectChat,
  onDeleteChat,
  onRenameChat,
  isLoading,
  variant = 'rail',
  onCollapse,
  collapseButtonRef,
}: ChatSidebarProps) {
  const navId = useId();
  const canCollapse = variant === 'rail' && Boolean(onCollapse);
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingChatId, setRenamingChatId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const confirm = useConfirm();

  const filteredChats = useMemo(() => {
    if (!searchQuery.trim()) return chats;
    const query = searchQuery.toLowerCase();
    return chats.filter(
      (chat) =>
        chat.name.toLowerCase().includes(query) ||
        chat.ontology?.name.toLowerCase().includes(query),
    );
  }, [chats, searchQuery]);

  const timeZone = useDisplayTimeZone();
  const groupedChats = useMemo(() => groupChatsByDate(filteredChats, timeZone), [filteredChats, timeZone]);

  const handleRenameClick = (chat: DataChat) => {
    setRenamingChatId(chat.id);
    setRenameValue(chat.name);
  };

  const handleRenameSubmit = async () => {
    if (renamingChatId && renameValue.trim()) {
      await onRenameChat(renamingChatId, renameValue.trim());
      setRenamingChatId(null);
    }
  };

  const handleDeleteClick = async (chat: DataChat) => {
    const ok = await confirm({
      title: 'Delete conversation?',
      body: `“${chat.name}” and its messages will be deleted. This cannot be undone.`,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (ok) await onDeleteChat(chat.id);
  };

  const content = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box sx={{ p: 2, borderBottom: 1, borderColor: 'divider', flex: 'none' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 2 }}>
          <Button
            variant="outlined"
            startIcon={<AddIcon />}
            component={RouterLink}
            to={NEW_QUESTION_PATH}
            sx={{ flex: 1, minWidth: 0, minHeight: 44 }}
          >
            New question
          </Button>
          {canCollapse && (
            <Tooltip title="Hide chat list">
              <IconButton
                ref={collapseButtonRef}
                onClick={onCollapse}
                aria-label="Hide chat list"
                aria-expanded="true"
                aria-controls={navId}
                data-testid="chat-list-hide"
                sx={{ flexShrink: 0, width: 44, height: 44, mr: -1 }}
              >
                <ChevronLeftIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
        </Box>
        <TextField
          fullWidth
          size="small"
          placeholder="Search conversations..."
          inputProps={{ 'aria-label': 'Search conversations' }}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          InputProps={{
            startAdornment: <SearchIcon sx={{ mr: 1, color: 'text.secondary' }} />,
          }}
        />
      </Box>

      <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        {isLoading ? (
          <Typography variant="body2" sx={{ p: 2, color: 'text.secondary' }}>
            Loading conversations...
          </Typography>
        ) : groupedChats.length === 0 ? (
          <Typography variant="body2" sx={{ p: 2, color: 'text.secondary' }}>
            {searchQuery ? 'No matching conversations' : 'No conversations yet'}
          </Typography>
        ) : (
          groupedChats.map((group) => (
            <Box key={group.label} sx={{ mb: 2 }}>
              <Typography
                variant="overline"
                component="h2"
                sx={{
                  px: 2,
                  py: 1,
                  display: 'block',
                  color: 'text.secondary',
                  fontWeight: 'bold',
                }}
              >
                {group.label}
              </Typography>
              <List disablePadding>
                {group.chats.map((chat) => (
                  <ChatListItem
                    key={chat.id}
                    chat={chat}
                    isActive={chat.id === activeChatId}
                    onSelect={() => onSelectChat(chat.id)}
                    onRename={() => handleRenameClick(chat)}
                    onDelete={() => void handleDeleteClick(chat)}
                  />
                ))}
              </List>
            </Box>
          ))
        )}
        {variant === 'rail' && (
        <Box sx={{ px: 2, pt: 1, pb: 2 }}>
          <Link component={RouterLink} to="/agent" underline="hover" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
            All chats
          </Link>
        </Box>
        )}
      </Box>

      {/* Rename Dialog */}
      <Dialog open={renamingChatId !== null} onClose={() => setRenamingChatId(null)} aria-labelledby="rename-conversation-title" fullWidth maxWidth="xs">
        <DialogTitle id="rename-conversation-title">Rename conversation</DialogTitle>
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
                handleRenameSubmit();
              } else if (e.key === 'Escape') {
                setRenamingChatId(null);
              }
            }}
            sx={{ mt: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenamingChatId(null)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={handleRenameSubmit}
            disabled={!renameValue.trim()}
          >
            Rename
          </Button>
        </DialogActions>
      </Dialog>

    </Box>
  );

  if (variant === 'page') {
    return (
      <Box component="nav" aria-label="Conversations" sx={{ flex: 1, minWidth: 0, minHeight: 0, overflow: 'hidden', bgcolor: 'background.paper' }}>
        {content}
      </Box>
    );
  }

  return (
    // A rail panel beside the thread: the surface colour, a divider on its right, its own scroll.
    <Box
      component="nav"
      id={navId}
      aria-label="Conversations"
      sx={{
        width: SIDEBAR_WIDTH,
        flexShrink: 0,
        borderRight: 1,
        borderColor: 'divider',
        bgcolor: 'background.paper',
        minHeight: 0,
        overflow: 'hidden',
      }}
    >
      {content}
    </Box>
  );
}
