import { Box, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import type { HomeAttentionItem } from '../../types';
import { RelativeTime } from '../../ui';
import { LLM_PROVIDERS_ADMIN_PATH } from '../data-agent/NoLlmProviderBanner';
import { HomeListBox, HomeSection, SectionLoadError, StatusDot } from './HomeSection';

export interface AttentionView {
  title: string;
  detail: ReactNode;
  to: string;
}

const SEVERITY_COLOR: Record<HomeAttentionItem['severity'], string> = {
  error: 'error.main',
  warning: 'warning.main',
  info: 'info.main',
};

/** What an attention item says and where it leads. The text always names the problem. */
export function describeAttention(item: HomeAttentionItem): AttentionView {
  const name = item.entityName ?? 'An ontology';
  // The row is a link: the time is not a focus stop of its own.
  const when = item.at ? <RelativeTime value={item.at} interactive={false} /> : null;
  switch (item.kind) {
    case 'no_llm_provider':
      return {
        title: 'No AI provider is configured',
        detail: 'Add one so the Data Agent can answer questions.',
        to: LLM_PROVIDERS_ADMIN_PATH,
      };
    case 'semantic_model_run_failed':
      return {
        title: 'Semantic model run failed',
        detail: (
          <>
            {item.entityName ?? 'A semantic model'}
            {when && <>, {when}</>}. See the error and retry.
          </>
        ),
        to: item.entityId ? `/semantic-models/${item.entityId}` : '/semantic-models',
      };
    case 'ontology_needs_treatment': {
      const n = item.count ?? 0;
      return {
        title: `${name} needs treatment`,
        detail: `${n > 0 ? `${n} breaking ${n === 1 ? 'change' : 'changes'}` : 'Breaking changes'} in the source. Open the Doctor.`,
        to: item.entityId ? `/ontologies/${item.entityId}?section=doctor` : '/ontologies',
      };
    }
    case 'ontology_failed':
      return {
        title: `${name} failed to build`,
        detail: 'Open it to see the error and rebuild it.',
        to: item.entityId ? `/ontologies/${item.entityId}` : '/ontologies',
      };
    case 'ontology_out_of_date':
      return {
        title: `${name} is out of date`,
        detail: <>Its semantic model changed{when && <> {when}</>}. Rebuild the ontology.</>,
        to: item.entityId ? `/ontologies/${item.entityId}` : '/ontologies',
      };
    case 'draft_concepts': {
      const n = item.count ?? 0;
      return {
        title: n > 0 ? `${n} draft ${n === 1 ? 'concept waits' : 'concepts wait'} for review` : 'Draft concepts wait for review',
        detail: `${name}. Review them in the business view.`,
        to: item.entityId ? `/ontologies/${item.entityId}?view=business` : '/ontologies',
      };
    }
    default:
      return { title: 'Something needs your attention', detail: '', to: '/' };
  }
}

export interface AttentionListProps {
  items: HomeAttentionItem[] | null;
  failed?: boolean;
  onRetry?: () => void;
  /** At most this many items. */
  max?: number;
}

/** "Needs your attention": problems the user can fix. Nothing is rendered when there are none. */
export function AttentionList({ items, failed = false, onRetry, max = 3 }: AttentionListProps) {
  if (!failed && (!items || items.length === 0)) return null;

  return (
    <HomeSection title="Needs your attention" data-testid="home-attention">
      {failed ? (
        <SectionLoadError onRetry={onRetry} />
      ) : (
        <HomeListBox>
          {(items ?? []).slice(0, max).map((item, i) => {
            const view = describeAttention(item);
            return (
              <li key={`${item.kind}-${item.entityId ?? i}`}>
                <Box
                  component={RouterLink}
                  to={view.to}
                  sx={{
                    display: 'flex',
                    alignItems: 'baseline',
                    gap: 1.5,
                    px: 2,
                    py: 1.5,
                    minHeight: 44,
                    color: 'text.primary',
                    textDecoration: 'none',
                    '&:hover': { bgcolor: 'action.hover' },
                    '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: -2 },
                  }}
                >
                  <Box sx={{ alignSelf: 'flex-start', pt: 1 }}>
                    <StatusDot color={SEVERITY_COLOR[item.severity]} />
                  </Box>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body1" sx={{ overflowWrap: 'anywhere' }}>
                      {view.title}
                    </Typography>
                    {view.detail && (
                      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                        {view.detail}
                      </Typography>
                    )}
                  </Box>
                </Box>
              </li>
            );
          })}
        </HomeListBox>
      )}
    </HomeSection>
  );
}
