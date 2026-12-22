/**
 * Small pieces shared by the tabs of the concept drawer (BO.10): the data
 * status with its dot and words, a concept name that recentres the graph,
 * a section heading, a monospace expression and a relationship sentence.
 */
import type { ReactNode } from 'react';
import { Box, Chip, Link, Tooltip, Typography, useTheme } from '@mui/material';
import type { MappingStatus } from '../../../services/businessOntology';
import { statusColors } from './businessGraphStyle';
import { STATUS_HELP, STATUS_LABELS, sentenceParts } from './conceptDetailModel';

/**
 * A data status: a dot (hollow for "No data yet") and its words; colour is never the only signal.
 * With `concept` (the status is a concept's own, not an attribute's or a relationship's) the label
 * carries what the status means as a tooltip and description (#508): "No dataset is mapped to this concept".
 */
export function MappingStatusLabel({
  status,
  calculated,
  concept = false,
}: {
  status: MappingStatus | null | undefined;
  calculated?: boolean;
  /** The status of a concept itself: adds the helper text of `STATUS_HELP`. */
  concept?: boolean;
}) {
  const theme = useTheme();
  if (calculated) {
    return (
      <Typography component="span" variant="body2" color="secondary.main" data-status="calculated">
        Calculated
      </Typography>
    );
  }
  if (!status) {
    return (
      <Typography component="span" variant="body2" color="text.secondary">
        —
      </Typography>
    );
  }
  const color = statusColors(theme)[status];
  const help = concept ? STATUS_HELP[status] : undefined;
  const label = (
    <Box component="span" data-status={status} tabIndex={help ? 0 : undefined} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, whiteSpace: 'nowrap' }}>
      <Box
        component="span"
        aria-hidden
        sx={{ width: 9, height: 9, borderRadius: '50%', flex: 'none', bgcolor: status === 'none' ? 'transparent' : color, border: `1.5px solid ${color}` }}
      />
      <Typography component="span" variant="body2">
        {STATUS_LABELS[status]}
      </Typography>
    </Box>
  );
  // `describeChild`: the visible words stay the name; the helper is the description.
  return help ? (
    <Tooltip title={help} describeChild enterTouchDelay={0}>
      {label}
    </Tooltip>
  ) : (
    label
  );
}

/** A concept name that opens (recentres on) that concept. Plain text without a handler. */
export function ConceptLink({ name, label, onOpen }: { name: string; label?: string; onOpen?: (name: string) => void }) {
  const text = label ?? name;
  if (!onOpen) return <>{text}</>;
  return (
    <Link component="button" type="button" onClick={() => onOpen(name)} sx={{ font: 'inherit', verticalAlign: 'baseline', textAlign: 'left' }}>
      {text}
    </Link>
  );
}

/** An upper-case section heading with an optional count and note ("Attributes · 4 of 22"). */
export function SectionHeading({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 3, mb: 1, minWidth: 0 }}>
      <Typography
        component="h3"
        variant="overline"
        color="text.secondary"
        sx={{ flex: 1, minWidth: 0, lineHeight: 1.6, letterSpacing: '0.08em', fontWeight: 600, overflowWrap: 'anywhere' }}
      >
        {children}
      </Typography>
      {action}
    </Box>
  );
}

/** An expression or identifier, in monospace, wrapping anywhere so it never pushes the drawer wider. */
export function Code({ children, block }: { children: ReactNode; block?: boolean }) {
  return (
    <Typography
      component={block ? 'div' : 'code'}
      variant="body2"
      sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere', whiteSpace: block ? 'pre-wrap' : undefined }}
    >
      {children}
    </Typography>
  );
}

/**
 * A table cell's content that wraps at word boundaries. `ResponsiveList`
 * keeps every column but the growing one on one line, which a 640 px drawer
 * cannot afford: the drawer's columns get a width and wrap inside it.
 */
export function Wrap({ children }: { children: ReactNode }) {
  return <Box sx={{ whiteSpace: 'normal', overflowWrap: 'break-word', minWidth: 0 }}>{children}</Box>;
}

/** A small outlined tag ("Must hold", "Calculated", "from Asset"). */
export function Tag({ label, color }: { label: string; color?: 'default' | 'secondary' | 'primary' }) {
  return <Chip size="small" variant="outlined" color={color ?? 'default'} label={label} sx={{ flex: 'none', maxWidth: '100%' }} />;
}

/**
 * A relationship sentence with each concept as a link ("{Order} is placed by
 * {Customer}"). The concept the drawer is about is plain text.
 */
export function RelationshipSentence({
  pattern,
  self,
  displayName,
  onOpenConcept,
}: {
  pattern: string;
  self: string;
  displayName: (name: string) => string;
  onOpenConcept?: (name: string) => void;
}) {
  return (
    <>
      {sentenceParts(pattern).map((part, i) =>
        'text' in part ? (
          <span key={i}>{part.text}</span>
        ) : (
          <span key={i}>
            {part.concept === self ? (
              <strong>{displayName(part.concept)}</strong>
            ) : (
              <ConceptLink name={part.concept} label={displayName(part.concept)} onOpen={onOpenConcept} />
            )}
            {part.role ? ` (${part.role})` : null}
          </span>
        ),
      )}
    </>
  );
}

/**
 * On a phone the YAML and mapping editors are read-only (BO.15): this note
 * takes the place of the Edit button, so a writer knows why it is missing.
 */
export function EditOnLargerScreen() {
  return (
    <Typography
      component="span"
      variant="body2"
      color="text.secondary"
      data-testid="edit-on-larger-screen"
      sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}
    >
      Edit on a larger screen
    </Typography>
  );
}
