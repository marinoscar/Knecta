/**
 * The path from a connection to an answer (#1509), drawn. `full` is four cards
 * with a question, a sentence, an example and a count; `strip` is one line of
 * four parts with "you are here". The names and texts are those of `FLOW`
 * (`flowText.ts`), the order never changes, and the arrows are drawn. It is an
 * ordered list, so a screen reader hears the steps and the current one.
 */
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Link, Paper, Typography } from '@mui/material';
import {
  AccountTreeOutlined as SemanticModelIcon,
  ArrowDownward as DownIcon,
  ArrowForward as RightIcon,
  ChatBubbleOutline as AgentIcon,
  HubOutlined as OntologyIcon,
  StorageOutlined as ConnectionIcon,
} from '@mui/icons-material';
import { FLOW } from './flowText';

export type FlowKey = keyof typeof FLOW;

export const FLOW_ORDER: readonly FlowKey[] = ['connection', 'semanticModel', 'ontology', 'dataAgent'];

export interface FlowStep {
  /** `full`: the person's own example of the part. */
  example?: ReactNode;
  /** `full`: the count under the card. */
  count?: ReactNode;
  /** The person's own names, links, or an action (`strip`, and a `full` card without an example). */
  detail?: ReactNode;
}

const ICONS = {
  connection: { Icon: ConnectionIcon, color: 'text.secondary' },
  semanticModel: { Icon: SemanticModelIcon, color: 'primary.main' },
  ontology: { Icon: OntologyIcon, color: 'secondary.main' },
  dataAgent: { Icon: AgentIcon, color: 'success.main' },
} as const;

/** A link of the flow: 44 px high below `sm`. Without `to` it is plain text. */
export function FlowLink({ to, onClick, children }: { to?: string; onClick?: () => void; children: ReactNode }) {
  if (!to && !onClick) return <Box component="span">{children}</Box>;
  return (
    <Link
      {...(to ? { component: RouterLink, to } : { component: 'button' as const, type: 'button' as const, onClick })}
      variant="body2"
      sx={{ display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 28 }, textAlign: 'left', overflowWrap: 'anywhere', fontWeight: 600, verticalAlign: 'middle' }}
    >
      {children}
    </Link>
  );
}

export interface DataFlowProps {
  size: 'full' | 'strip';
  /** The part of the page the flow is on. */
  current: FlowKey;
  steps: Partial<Record<FlowKey, FlowStep>>;
  'aria-label'?: string;
}

export function DataFlow({ size, current, steps, 'aria-label': ariaLabel = 'From a connection to an answer' }: DataFlowProps) {
  const full = size === 'full';
  return (
    <Box
      component="ol"
      aria-label={ariaLabel}
      sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, alignItems: 'stretch', gap: 4.5, listStyle: 'none', m: 0, p: 0 }}
    >
      {FLOW_ORDER.map((key, index) => {
        const part = FLOW[key];
        const step = steps[key] ?? {};
        const here = key === current;
        const { Icon, color } = ICONS[key];
        return (
          <Box component="li" key={key} aria-current={here ? 'step' : undefined} sx={{ position: 'relative', flex: { md: '1 1 0' }, minWidth: 0, display: 'flex' }}>
            {index > 0 && (
              <Box
                aria-hidden
                data-testid="flow-arrow"
                sx={{
                  position: 'absolute',
                  display: 'flex',
                  color: 'secondary.main',
                  top: { xs: -30, md: '50%' },
                  left: { xs: '50%', md: -30 },
                  transform: { xs: 'translateX(-50%)', md: 'translateY(-50%)' },
                }}
              >
                <DownIcon sx={{ display: { md: 'none' }, fontSize: 24 }} />
                <RightIcon sx={{ display: { xs: 'none', md: 'block' }, fontSize: 24 }} />
              </Box>
            )}
            <Paper
              variant="outlined"
              sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', p: full ? 2 : 1.5, gap: full ? 1 : 0.5, ...(here && !full && { borderColor: 'primary.main', borderWidth: 2 }) }}
            >
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <Icon aria-hidden sx={{ color, fontSize: 20 }} />
                <Typography component="span" variant="subtitle2" sx={{ fontWeight: 700 }}>
                  {part.name}
                </Typography>
                {here && (
                  <Typography component="span" variant="caption" color="primary" sx={{ fontWeight: 600 }}>
                    · you are here
                  </Typography>
                )}
              </Box>
              <Typography variant={full ? 'body1' : 'caption'} color={full ? 'text.primary' : 'text.secondary'} component="p" sx={{ fontWeight: full ? 600 : 400, m: 0 }}>
                {part.question}
              </Typography>
              {full && (
                <Typography variant="body2" color="text.secondary" sx={{ m: 0 }}>
                  {part.sentence}
                </Typography>
              )}
              {full && step.example && (
                <Box sx={{ mt: 'auto', p: 1.5, borderRadius: 1, bgcolor: 'background.default', minWidth: 0, overflowWrap: 'anywhere' }}>{step.example}</Box>
              )}
              {step.detail && (
                <Box sx={{ mt: full && !step.example ? 'auto' : 0, minWidth: 0, overflowWrap: 'anywhere', typography: 'body2' }}>{step.detail}</Box>
              )}
              {full && step.count && (
                <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0, ...(!step.example && !step.detail && { mt: 'auto' }) }}>
                  {step.count}
                </Typography>
              )}
            </Paper>
          </Box>
        );
      })}
    </Box>
  );
}
