import { Box, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import type { HomeRecentChat, LastAnswer } from '../../types';
import { formatRelativeTime } from '../../utils/formatRelativeTime';
import { ListSkeleton } from '../../ui';
import { HomeListBox, HomeSection, SectionLoadError } from './HomeSection';

export interface ChatOutcome {
  label: string;
  /** Theme colour of the line, when it differs from the muted default. */
  color?: string;
}

/** The outcome of a chat's last answer, in words, from `lastAnswer` (never the message text). */
export function chatOutcome(last: LastAnswer | null): ChatOutcome | null {
  if (!last) return null;
  switch (last.status) {
    case 'running':
      return last.mode === 'deep_research'
        ? { label: 'Deep research running', color: 'secondary.main' }
        : { label: 'Running' };
    case 'answered':
      if (last.verified) return { label: 'Verified answer' };
      if (last.caveatCount > 0) {
        return { label: `Answered, ${last.caveatCount} ${last.caveatCount === 1 ? 'caveat' : 'caveats'}` };
      }
      return { label: 'Answered' };
    case 'cannot_answer':
      return { label: 'Could not answer' };
    case 'clarification':
      return { label: 'Needs your reply' };
    case 'failed':
      return { label: 'Failed', color: 'error.main' };
    default:
      return null;
  }
}

export interface RecentChatsProps {
  chats: HomeRecentChat[] | null;
  /** The section failed to load (`sectionErrors`). */
  failed?: boolean;
  isLoading?: boolean;
  onRetry?: () => void;
  /** At most this many rows (3 on a desktop, 2 on a phone). */
  max?: number;
}

/** "Pick up where you left off": the user's latest chats with their outcome. */
export function RecentChats({ chats, failed = false, isLoading = false, onRetry, max = 3 }: RecentChatsProps) {
  let body;
  if (isLoading) {
    body = <ListSkeleton rows={max} />;
  } else if (failed) {
    body = <SectionLoadError onRetry={onRetry} />;
  } else if (!chats || chats.length === 0) {
    body = (
      <Typography variant="body2" color="text.secondary">
        Your chats will appear here.
      </Typography>
    );
  } else {
    body = (
      <HomeListBox>
        {chats.slice(0, max).map((chat) => {
          const outcome = chatOutcome(chat.lastAnswer);
          return (
            <li key={chat.id}>
              <Box
                component={RouterLink}
                to={`/agent/${chat.id}`}
                sx={{
                  display: 'block',
                  px: 2,
                  py: 1.5,
                  minHeight: 44,
                  color: 'text.primary',
                  textDecoration: 'none',
                  '&:hover': { bgcolor: 'action.hover' },
                  '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: -2 },
                }}
              >
                <Typography variant="body1" sx={{ overflowWrap: 'anywhere' }}>
                  {chat.name}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  {chat.ontologyName} · {formatRelativeTime(chat.updatedAt)}
                  {outcome && (
                    <>
                      {' · '}
                      <Box component="span" sx={outcome.color ? { color: outcome.color } : undefined}>
                        {outcome.label}
                      </Box>
                    </>
                  )}
                </Typography>
              </Box>
            </li>
          );
        })}
      </HomeListBox>
    );
  }

  return (
    <HomeSection title="Pick up where you left off" action={{ label: 'All chats', to: '/agent' }} data-testid="home-recent-chats">
      {body}
    </HomeSection>
  );
}
