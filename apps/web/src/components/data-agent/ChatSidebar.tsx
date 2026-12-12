import { useState, useMemo } from 'react';
import {
  Box,
  Drawer,
  TextField,
  Button,
  List,
  ListItem,
  ListItemButton,
  ListItemText,
  IconButton,
  Typography,
  Chip,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  useTheme,
  useMediaQuery,
} from '@mui/material';
import {
  Add as AddIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import type { DataChat } from '../../types';
import { useConfirm } from '../../ui';

interface ChatSidebarProps {
  chats: DataChat[];
  activeChatId?: string;
  onNewChat: () => void;
  onSelectChat: (chatId: string) => void;
  onDeleteChat: (chatId: string) => Promise<void>;
  onRenameChat: (chatId: string, name: string) => Promise<void>;
  isLoading: boolean;
  open: boolean;
  onClose: () => void;
}

const SIDEBAR_WIDTH = 280;

interface DateGroup {
  label: string;
  chats: DataChat[];
}

function groupChatsByDate(chats: DataChat[]): DateGroup[] {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const sevenDaysAgo = new Date(today);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
  const thirtyDaysAgo = new Date(today);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

  const groups: DateGroup[] = [
    { label: 'Today', chats: [] },
    { label: 'Yesterday', chats: [] },
    { label: 'Previous 7 Days', chats: [] },
    { label: 'Previous 30 Days', chats: [] },
    { label: 'Older', chats: [] },
  ];

  for (const chat of chats) {
    const chatDate = new Date(chat.updatedAt);
    if (chatDate >= today) {
      groups[0].chats.push(chat);
    } else if (chatDate >= yesterday) {
      groups[1].chats.push(chat);
    } else if (chatDate >= sevenDaysAgo) {
      groups[2].chats.push(chat);
    } else if (chatDate >= thirtyDaysAgo) {
      groups[3].chats.push(chat);
    } else {
      groups[4].chats.push(chat);
    }
  }

  return groups.filter((group) => group.chats.length > 0);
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
  const theme = useTheme();

  return (
    <ListItem
      disablePadding
      secondaryAction={
        <Box
          sx={{
            display: 'flex',
            gap: 0.5,
            opacity: 0,
            // Shown on hover, while a control in the row has focus, and always on a touch screen (no hover there).
            '.MuiListItem-root:hover &, .MuiListItem-root:focus-within &': { opacity: 1 },
            '@media (hover: none)': { opacity: 1 },
          }}
        >
          <IconButton edge="end" size="small" onClick={onRename} aria-label={`Rename ${chat.name}`}>
            <EditIcon fontSize="small" />
          </IconButton>
          <IconButton edge="end" size="small" onClick={onDelete} aria-label={`Delete ${chat.name}`}>
            <DeleteIcon fontSize="small" />
          </IconButton>
        </Box>
      }
    >
      <ListItemButton
        selected={isActive}
        onClick={onSelect}
        sx={{
          '&.Mui-selected': {
            backgroundColor: theme.palette.action.selected,
            '&:hover': {
              backgroundColor: theme.palette.action.hover,
            },
          },
        }}
      >
        <ListItemText
          primary={chat.name}
          secondary={
            chat.ontology && (
              <Chip
                label={chat.ontology.name}
                size="small"
                variant="outlined"
                sx={{ mt: 0.5, fontSize: '0.7rem', height: 20 }}
              />
            )
          }
          primaryTypographyProps={{
            noWrap: true,
            fontSize: '0.875rem',
          }}
        />
      </ListItemButton>
    </ListItem>
  );
}

export function ChatSidebar({
  chats,
  activeChatId,
  onNewChat,
  onSelectChat,
  onDeleteChat,
  onRenameChat,
  isLoading,
  open,
  onClose,
}: ChatSidebarProps) {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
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

  const groupedChats = useMemo(() => groupChatsByDate(filteredChats), [filteredChats]);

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
        <Button
          variant="contained"
          fullWidth
          startIcon={<AddIcon />}
          onClick={onNewChat}
          sx={{ mb: 2 }}
        >
          New Chat
        </Button>
        <TextField
          fullWidth
          size="small"
          placeholder="Search conversations..."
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
                variant="caption"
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
      </Box>

      {/* Rename Dialog */}
      <Dialog open={renamingChatId !== null} onClose={() => setRenamingChatId(null)}>
        <DialogTitle>Rename Conversation</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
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

  if (isMobile) {
    return (
      <Drawer
        variant="temporary"
        open={open}
        onClose={onClose}
        sx={{
          width: SIDEBAR_WIDTH,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: SIDEBAR_WIDTH,
            boxSizing: 'border-box',
          },
        }}
      >
        {content}
      </Drawer>
    );
  }

  // Desktop: Don't render sidebar at all when closed
  if (!open) {
    return null;
  }

  return (
    // A rail panel beside the thread: the surface colour, a divider on its right, its own scroll.
    <Box
      component="nav"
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
