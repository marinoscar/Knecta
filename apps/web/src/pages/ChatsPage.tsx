import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Box, Button, Chip, InputAdornment, Menu, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { Add as AddIcon, ForumOutlined as ChatsIcon, Search as SearchIcon, SearchOff as NoMatchIcon } from '@mui/icons-material';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { getDataChats } from '../services/api';
import { useDataAgentFeatures } from '../hooks/useDataAgentFeatures';
import type { DataChat, LastAnswer } from '../types';
import { chatOutcome } from '../utils/chatOutcome';
import { formatRelativeTime } from '../utils/formatRelativeTime';
import { EmptyState, ErrorBanner, ListSkeleton, PageContainer, PageHeader, ResponsiveList, type Column } from '../ui';

/** Chats per page; "Load more" appends the next page. */
export const CHATS_PAGE_SIZE = 30;
/** How long the search field waits after the last key before it asks the API. */
export const CHATS_SEARCH_DEBOUNCE_MS = 300;
/** Ontology chips shown before the rest move into a "More" menu. */
export const MAX_ONTOLOGY_CHIPS = 6;

/** Where "New question" goes: every chat starts from home's composer (epic #397). */
const NEW_QUESTION_PATH = '/';

export interface ChatsPageOntology {
  id: string;
  name: string;
}

export interface ChatsPageProps {
  /** The ontologies offered as filter chips (from the home summary); null while unknown. */
  ontologies: ChatsPageOntology[] | null;
}

export interface ChatDayGroup {
  label: string;
  chats: DataChat[];
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/**
 * Groups chats (newest first) by the day they were last updated: "Today",
 * "Yesterday", "Earlier this month", then one group per month ("November",
 * with the year when it is not this year). Order within a group is kept.
 */
export function groupChatsByDay(chats: DataChat[], now: Date = new Date()): ChatDayGroup[] {
  const today = startOfDay(now);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const groups: ChatDayGroup[] = [];
  const byLabel = new Map<string, ChatDayGroup>();
  for (const chat of chats) {
    const at = new Date(chat.updatedAt);
    let label: string;
    if (at >= today) label = 'Today';
    else if (at >= yesterday) label = 'Yesterday';
    else if (at >= monthStart) label = 'Earlier this month';
    else {
      label = new Intl.DateTimeFormat('en-GB', {
        month: 'long',
        ...(at.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
      }).format(at);
    }
    let group = byLabel.get(label);
    if (!group) {
      group = { label, chats: [] };
      byLabel.set(label, group);
      groups.push(group);
    }
    group.chats.push(chat);
  }
  return groups;
}

/** When a chat was last updated: relative today, "Yesterday", then the date ("12 Dec"). */
function updatedLabel(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const today = startOfDay(now);
  if (at >= today) return formatRelativeTime(iso);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (at >= yesterday) return 'Yesterday';
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  }).format(at);
}

function modeLabel(last: LastAnswer | null | undefined): string | null {
  if (!last) return null;
  return last.mode === 'deep_research' ? 'Deep research' : 'Standard';
}

/** The outcome of the last answer in words, in its status colour when it has one. */
function Outcome({ chat }: { chat: DataChat }) {
  const outcome = chatOutcome(chat.lastAnswer);
  if (!outcome) {
    return (
      <Box component="span" sx={{ color: 'text.secondary' }}>
        No answer yet
      </Box>
    );
  }
  return (
    <Box component="span" sx={{ color: outcome.color ?? 'text.secondary' }}>
      {outcome.label}
    </Box>
  );
}

/** Hides a table's header row on screen; assistive technology still reads the column names. */
const visuallyHiddenHead = {
  '& thead': {
    position: 'absolute',
    width: 1,
    height: 1,
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap',
  },
} as const;

const COLUMNS: Column<DataChat>[] = [
  {
    key: 'title',
    header: 'Chat',
    render: (chat) => (
      <Box
        component={RouterLink}
        to={`/agent/${chat.id}`}
        sx={{
          display: 'flex',
          alignItems: 'center',
          minHeight: 44,
          color: 'text.primary',
          textDecoration: 'none',
          typography: 'body1',
          '&:hover': { textDecoration: 'underline' },
        }}
      >
        {chat.name}
      </Box>
    ),
  },
  { key: 'ontology', header: 'Ontology', render: (chat) => <Box component="span" sx={{ color: 'text.secondary' }}>{chat.ontology?.name ?? ''}</Box> },
  { key: 'mode', header: 'Mode', render: (chat) => <Box component="span" sx={{ color: 'text.secondary' }}>{modeLabel(chat.lastAnswer) ?? ''}</Box> },
  { key: 'outcome', header: 'Outcome', render: (chat) => <Outcome chat={chat} /> },
  {
    key: 'updated',
    header: 'Updated',
    align: 'right',
    render: (chat) => (
      <Box component="span" sx={{ color: 'text.secondary' }}>
        {updatedLabel(chat.updatedAt)}
      </Box>
    ),
  },
];

/** One chat below `md`: a link card with the title, then ontology · mode, then the outcome and time. */
function ChatCard({ chat }: { chat: DataChat }) {
  const meta = [chat.ontology?.name, modeLabel(chat.lastAnswer)].filter(Boolean).join(' · ');
  return (
    <Paper
      variant="outlined"
      component={RouterLink}
      to={`/agent/${chat.id}`}
      sx={{
        display: 'block',
        minHeight: 44,
        px: 2,
        py: 1.5,
        color: 'text.primary',
        textDecoration: 'none',
        '&:hover': { bgcolor: 'action.hover' },
        '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: -2 },
      }}
    >
      <Typography variant="body1" sx={{ overflowWrap: 'anywhere' }}>
        {chat.name}
      </Typography>
      {meta && (
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {meta}
        </Typography>
      )}
      <Typography variant="body2" sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, mt: 0.5 }}>
        <Outcome chat={chat} />
        <Box component="span" sx={{ color: 'text.secondary', flexShrink: 0 }}>
          {updatedLabel(chat.updatedAt)}
        </Box>
      </Typography>
    </Paper>
  );
}

const chipSx = { minHeight: { xs: 44, sm: 36 }, borderRadius: { xs: 22, sm: 18 }, fontSize: '0.9375rem' } as const;

/**
 * The Chats history page: `/agent` with no chat open (HOME.8, #405). Search,
 * ontology filter chips and the user's chats grouped by day, 30 at a time.
 */
export function ChatsPage({ ontologies }: ChatsPageProps) {
  const navigate = useNavigate();
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [ontologyId, setOntologyId] = useState<string | null>(null);
  // "Deep research": only chats whose last answer was a Deep research run (HOME.10)
  const [researchOnly, setResearchOnly] = useState(false);
  const features = useDataAgentFeatures();
  const [chats, setChats] = useState<DataChat[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const moreMenuId = useId();
  const request = useRef(0);

  // The search field asks the API 300 ms after the last key.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), CHATS_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const load = useCallback(
    async (pageNo: number) => {
      const id = ++request.current;
      if (pageNo === 1) setIsLoading(true);
      else setIsLoadingMore(true);
      setError(null);
      try {
        const res = await getDataChats({
          page: pageNo,
          pageSize: CHATS_PAGE_SIZE,
          ...(search ? { search } : {}),
          ...(ontologyId ? { ontologyId } : {}),
          ...(researchOnly ? { mode: 'deep_research' as const } : {}),
        });
        if (id !== request.current) return;
        setChats((prev) => (pageNo === 1 ? res.items : [...prev, ...res.items]));
        setPage(res.page ?? pageNo);
        setTotalPages(res.totalPages);
      } catch (err) {
        if (id !== request.current) return;
        setError(err instanceof Error && err.message ? err.message : 'Failed to load your chats');
      } finally {
        if (id === request.current) {
          setIsLoading(false);
          setIsLoadingMore(false);
        }
      }
    },
    [search, ontologyId, researchOnly],
  );

  // A new search or filter starts again from the first page.
  useEffect(() => {
    void load(1);
  }, [load]);

  const filtered = search !== '' || ontologyId !== null || researchOnly;
  // Offered while Deep research is switched on, and kept while it filters the list.
  const showModeFilter = features?.research?.enabled === true || researchOnly;
  const chipOntologies = ontologies ?? [];
  const shown = chipOntologies.slice(0, MAX_ONTOLOGY_CHIPS);
  const overflow = chipOntologies.slice(MAX_ONTOLOGY_CHIPS);
  const selectedOverflow = overflow.find((o) => o.id === ontologyId) ?? null;
  const clearFilters = () => {
    setSearchInput('');
    setSearch('');
    setOntologyId(null);
    setResearchOnly(false);
  };

  const chip = (key: string, label: string, selected: boolean, onClick: (e: React.MouseEvent<HTMLDivElement>) => void, extra?: Record<string, unknown>) => (
    <Chip
      key={key}
      label={label}
      color={selected ? 'primary' : 'default'}
      variant={selected ? 'filled' : 'outlined'}
      onClick={onClick}
      aria-pressed={selected}
      sx={chipSx}
      {...extra}
    />
  );

  let body;
  if (isLoading && chats.length === 0) {
    body = <ListSkeleton rows={6} />;
  } else if (error && chats.length === 0) {
    body = <ErrorBanner error={error} onRetry={() => void load(1)} />;
  } else if (chats.length === 0) {
    body = filtered ? (
      <EmptyState
        Icon={NoMatchIcon}
        title="No chat matches"
        body="Try other words, or another ontology."
        action={{ key: 'clear', label: 'Clear filters', onClick: clearFilters }}
      />
    ) : (
      <EmptyState
        Icon={ChatsIcon}
        title="No chats yet"
        body="Every chat starts with a question."
        action={{ key: 'ask', label: 'Ask your first question', Icon: AddIcon, to: NEW_QUESTION_PATH }}
      />
    );
  } else {
    const groups = groupChatsByDay(chats);
    body = (
      <Stack spacing={3} aria-busy={isLoading}>
        {groups.map((group) => {
          const headingId = `chats-group-${group.label.replace(/\s+/g, '-').toLowerCase()}`;
          return (
            <Box component="section" key={group.label} aria-labelledby={headingId}>
              <Typography id={headingId} variant="overline" component="h2" color="text.secondary" sx={{ display: 'block', mb: 1, fontWeight: 600 }}>
                {group.label}
              </Typography>
              <Box
                sx={{
                  ...visuallyHiddenHead,
                  '& .MuiTableContainer-root': { border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: 'background.paper' },
                  '& tbody tr:last-of-type td': { borderBottom: 0 },
                }}
              >
                <ResponsiveList
                  items={group.chats}
                  columns={COLUMNS}
                  getKey={(c) => c.id}
                  renderCard={(c) => <ChatCard chat={c} />}
                  onRowClick={(c) => navigate(`/agent/${c.id}`)}
                  aria-label={`Chats, ${group.label}`}
                />
              </Box>
            </Box>
          );
        })}
        {error && <ErrorBanner error={error} onRetry={() => void load(page + 1)} />}
        {page < totalPages && (
          <Box sx={{ display: 'flex', justifyContent: 'center' }}>
            <Button variant="outlined" onClick={() => void load(page + 1)} disabled={isLoadingMore} sx={{ minHeight: 44 }}>
              {isLoadingMore ? 'Loading…' : 'Load more'}
            </Button>
          </Box>
        )}
      </Stack>
    );
  }

  return (
    <PageContainer width="wide">
      <PageHeader title="Chats" primary={{ key: 'new-question', label: 'New question', Icon: AddIcon, to: NEW_QUESTION_PATH }} />
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} sx={{ mb: 3, alignItems: { md: 'center' } }}>
        <TextField
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search your chats"
          size="small"
          inputProps={{ 'aria-label': 'Search your chats', type: 'search' }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          }}
          sx={{ flex: 1, minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 } }}
        />
        {showModeFilter && (
          <Stack direction="row" role="group" aria-label="Filter by answer mode" sx={{ flex: 'none' }}>
            {chip('deep-research', 'Deep research', researchOnly, () => setResearchOnly((v) => !v))}
          </Stack>
        )}
        {chipOntologies.length > 0 && (
          <Stack
            direction="row"
            spacing={1}
            useFlexGap
            role="group"
            aria-label="Filter by ontology"
            sx={{ flexWrap: { xs: 'nowrap', md: 'wrap' }, overflowX: { xs: 'auto', md: 'visible' }, pb: { xs: 0.5, md: 0 } }}
          >
            {chip('all', 'All', ontologyId === null, () => setOntologyId(null))}
            {shown.map((o) => chip(o.id, o.name, ontologyId === o.id, () => setOntologyId(ontologyId === o.id ? null : o.id)))}
            {overflow.length > 0 &&
              chip('more', selectedOverflow ? `More · ${selectedOverflow.name}` : 'More', selectedOverflow !== null, (e) => setMoreAnchor(e.currentTarget), {
                'aria-haspopup': 'menu',
                'aria-controls': moreAnchor ? moreMenuId : undefined,
                'aria-expanded': moreAnchor ? 'true' : undefined,
              })}
          </Stack>
        )}
      </Stack>
      <Menu id={moreMenuId} anchorEl={moreAnchor} open={Boolean(moreAnchor)} onClose={() => setMoreAnchor(null)}>
        {overflow.map((o) => (
          <MenuItem
            key={o.id}
            selected={ontologyId === o.id}
            sx={{ minHeight: 44 }}
            onClick={() => {
              setMoreAnchor(null);
              setOntologyId(ontologyId === o.id ? null : o.id);
            }}
          >
            {o.name}
          </MenuItem>
        ))}
      </Menu>
      {body}
    </PageContainer>
  );
}

export default ChatsPage;
