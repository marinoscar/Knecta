/**
 * One version of a business ontology beside the list (#1176): the concept it
 * changed or deleted, with its definition, mapping and relationships, and
 * "Restore this concept". A drawer, full screen on a phone. The page of the
 * version shows every element with both sides in full.
 */
import CloseIcon from '@mui/icons-material/Close';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Accordion, AccordionDetails, AccordionSummary, Alert, Box, Button, Chip, Drawer, IconButton, MenuItem, TextField, Typography } from '@mui/material';
import { useCallback, useId, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import { getElementTimeline, getHistoryVersion, type HistoryElement, type HistorySubject, type HistoryVersionDetail } from '../../../services/changeHistory';
import { CardSkeleton, DateTime, EmptyState } from '../../../ui';
import { DiffView, HistoryOfLink, HistoryProblem, RestoreElementButton, VersionActor, VersionChips, WhatChanged, kindNoun, type HistoryPaths, type Restore } from '../../history';
import { displayNameOf } from '../../history/elementText';
import { useHistoryRead } from '../../history/useHistoryRead';
import { fillSentence } from './businessGraphModel';
import { conceptName, sentencePattern, versionConcepts, type VersionConcept } from './versionConcepts';

/** Like the concept drawer, from `sm` up. */
const PANEL_WIDTH = 640;
/** The most elements the API gives at once. */
const ELEMENTS = 200;
/** With more relationships than this, each opens on demand. */
const OPEN_RELATIONSHIPS = 2;

export interface VersionPanelProps {
  subject: HistorySubject;
  paths: HistoryPaths;
  /** The open version; null closes the panel. */
  version: number | null;
  /** The concept shown; null shows the first. */
  lineage: string | null;
  onLineage: (lineageId: string) => void;
  onClose: () => void;
  restore: Restore;
}

const CHANGE_CHIP = { added: { label: 'Added', color: 'success' }, removed: { label: 'Deleted', color: 'error' }, changed: { label: 'Changed', color: 'default' } } as const;
const ChangeChip = ({ change }: Pick<HistoryElement, 'change'>) => <Chip size="small" variant="outlined" {...CHANGE_CHIP[change]} sx={{ flex: 'none' }} />;

const titlesOf = (v: HistoryVersionDetail) => ({ beforeTitle: v.previousVersion === null ? 'before' : `version ${v.previousVersion}`, afterTitle: `version ${v.version}` });

function Diff({ element, version }: { element: HistoryElement; version: HistoryVersionDetail }) {
  if (element.previousKey && element.fields.length === 0) return <Typography variant="body2">Nothing but its name changed.</Typography>;
  return <DiffView kind={element.kind} before={element.before} after={element.after} fields={element.fields} {...titlesOf(version)} layout="single" />;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id}>
      <Typography id={id} variant="subtitle1" component="h3" sx={{ fontWeight: 600, mb: 1 }}>
        {title}
      </Typography>
      {children}
    </Box>
  );
}

function Relationship({ element, version, open, action }: { element: HistoryElement; version: HistoryVersionDetail; open: boolean; action: ReactNode }) {
  const pattern = sentencePattern(element);
  return (
    <Accordion variant="outlined" disableGutters defaultExpanded={open} TransitionProps={{ unmountOnExit: true }}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 44, '& .MuiAccordionSummary-content': { minWidth: 0, alignItems: 'center', gap: 1 } }}>
        <Box sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {pattern ? fillSentence(pattern, (name) => name) : element.key}
          </Typography>
          {pattern && (
            <Typography variant="body2" color="text.secondary">
              {element.key}
            </Typography>
          )}
        </Box>
        <ChangeChip change={element.change} />
      </AccordionSummary>
      <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, alignItems: 'stretch' }}>
        <Diff element={element} version={version} />
        {action && <Box>{action}</Box>}
      </AccordionDetails>
    </Accordion>
  );
}

/** "deleted in version 112". */
const WHAT = { added: 'added', removed: 'deleted', changed: 'changed' } as const;

function ConceptChanges({ concept, version, subject, paths, restore }: { concept: VersionConcept; version: HistoryVersionDetail } & Pick<VersionPanelProps, 'subject' | 'paths' | 'restore'>) {
  const { lineageId, own, mapping, relationships } = concept;
  const known = conceptName(concept);
  const { layer, id } = subject;
  const readName = useCallback(() => getElementTimeline({ layer, id }, lineageId, { pageSize: 1 }), [layer, id, lineageId]);
  const { data: timeline } = useHistoryRead(`${layer} ${id} ${lineageId}`, known === null ? readName : null);

  const kind = own?.kind ?? 'concept';
  const deleted = own?.change === 'removed';
  const isRoot = kind === 'root';
  const name = isRoot ? 'Ontology properties' : (known ?? timeline?.key ?? 'A concept');
  const displayName = own ? displayNameOf(own.kind, own.after ?? own.before) : '';
  /** A part comes back alone only where the concept itself did not change. */
  const partAction = (element: HistoryElement) => !own && <RestoreElementButton element={element} version={version} restore={restore} />;

  return (
    <>
      <Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Typography variant="h6" component="h3" sx={{ overflowWrap: 'anywhere' }}>
            {name}
          </Typography>
          {own && <ChangeChip change={own.change} />}
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {!isRoot && `${displayName && displayName !== name ? `${displayName} · ` : ''}Concept · `}
          {own ? WHAT[own.change] : 'a part of it changed'} in version {version.version}
        </Typography>
        {own?.previousKey && (
          <Typography variant="body2" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
            Renamed from <strong>{own.previousKey}</strong>
          </Typography>
        )}
      </Box>
      {deleted && restore.canRestore && (
        <Typography variant="body2" color="text.secondary">
          Restoring brings back the concept with its mapping and relationships, as a new version. You see everything it changes first.
        </Typography>
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {own && <RestoreElementButton key={own.lineageId} element={own} version={version} restore={restore} />}
        <HistoryOfLink to={paths.element(lineageId)} kind={kind} />
      </Box>
      {own && (
        <Section title={isRoot ? 'Properties' : 'Definition'}>
          <Diff element={own} version={version} />
        </Section>
      )}
      {mapping && (
        <Section title="Mapping">
          <Diff element={mapping} version={version} />
          {!own && <Box sx={{ mt: 1.5 }}>{partAction(mapping)}</Box>}
        </Section>
      )}
      {relationships.length > 0 && (
        <Section title={relationships.length === 1 ? 'Relationship' : `Relationships (${relationships.length})`}>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            {relationships.map((r) => (
              <Relationship key={r.lineageId} element={r} version={version} open={relationships.length <= OPEN_RELATIONSHIPS} action={partAction(r)} />
            ))}
          </Box>
        </Section>
      )}
    </>
  );
}

function VersionBody({ data, lineage, onLineage, ...rest }: { data: HistoryVersionDetail } & Pick<VersionPanelProps, 'subject' | 'paths' | 'restore' | 'lineage' | 'onLineage'>) {
  const concepts = versionConcepts(data.items);
  const asked = concepts.find((c) => c.lineageId === lineage);
  const concept = asked ?? concepts[0];
  if (!concept) {
    return data.action === 'baseline' ? (
      <EmptyState title="Nothing to compare with" body="This is the business ontology as it was when Knecta began to record its changes." />
    ) : (
      <EmptyState title="No concept changed in this version" />
    );
  }
  /** Where only a relationship changed, the version does not name its concept. */
  const nameOf = (c: VersionConcept) => (c.own?.kind === 'root' ? 'Ontology properties' : (conceptName(c) ?? `${kindNoun('concept_relationship')} ${c.relationships[0]?.key ?? ''}`));
  return (
    <>
      {lineage && !asked && <Alert severity="info">The concept you asked for is not among those shown here.</Alert>}
      {concepts.length > 1 && (
        <TextField
          select
          fullWidth
          label={`Changed in this version (${concepts.length}${data.total > data.items.length ? ' or more' : ''})`}
          value={concept.lineageId}
          onChange={(e) => onLineage(e.target.value)}
          SelectProps={{ MenuProps: { PaperProps: { sx: { maxHeight: 400 } } } }}
        >
          {concepts.map((c) => (
            <MenuItem key={c.lineageId} value={c.lineageId} sx={{ minHeight: 44, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
              {nameOf(c)} · {c.own ? WHAT[c.own.change] : 'in part'}
            </MenuItem>
          ))}
        </TextField>
      )}
      <ConceptChanges key={concept.lineageId} concept={concept} version={data} {...rest} />
    </>
  );
}

export function VersionPanel({ subject, paths, version, lineage, onLineage, onClose, restore }: VersionPanelProps) {
  const titleId = useId();
  const { layer, id } = subject;
  const read = useCallback(() => getHistoryVersion({ layer, id }, version ?? 0, { pageSize: ELEMENTS }), [layer, id, version]);
  const { data, loading, error, reload } = useHistoryRead(`${layer} ${id} ${version}`, version === null ? null : read, restore.reloadKey);
  const whole = data && restore.wholeAction(data);

  return (
    <Drawer
      anchor="right"
      open={version !== null}
      onClose={onClose}
      // Above the app bar, like a dialog
      sx={{ zIndex: 'modal' }}
      PaperProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId, sx: { width: { xs: '100%', sm: PANEL_WIDTH }, maxWidth: '100%', display: 'flex', flexDirection: 'column' } }}
    >
      {version !== null && (
        <>
          <Box sx={{ flex: 'none', display: 'flex', alignItems: 'center', gap: 1, px: { xs: 2, sm: 3 }, py: 1, borderBottom: 1, borderColor: 'divider' }}>
            <Typography id={titleId} variant="h6" component="h2" sx={{ flexGrow: 1 }}>
              Version {version}
            </Typography>
            <IconButton aria-label="Close" onClick={onClose} edge="end" sx={{ width: 44, height: 44 }}>
              <CloseIcon />
            </IconButton>
          </Box>
          <Box sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', px: { xs: 2, sm: 3 }, py: 2, display: 'flex', flexDirection: 'column', gap: 2.5 }} aria-busy={loading}>
            {error !== null && <HistoryProblem error={error} listPath={paths.list} onRetry={reload} />}
            {!data && loading && <CardSkeleton rows={6} />}
            {data && (
              <>
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <WhatChanged version={data} layer={layer} />
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 1, typography: 'body2' }}>
                    <VersionActor version={data} />
                    <DateTime value={data.createdAt} />
                    <VersionChips version={data} />
                  </Box>
                </Box>
                <VersionBody data={data} lineage={lineage} onLineage={onLineage} subject={subject} paths={paths} restore={restore} />
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, pt: 2, borderTop: 1, borderColor: 'divider' }}>
                  <Button component={RouterLink} to={paths.version(data.version, data.items.find((e) => e.lineageId === lineage)?.lineageId)} sx={{ minHeight: 44 }}>
                    Open version {data.version}
                  </Button>
                  {whole && !whole.hidden && (
                    <Button onClick={whole.onClick} startIcon={whole.Icon && <whole.Icon />} sx={{ minHeight: 44, textAlign: 'left' }}>
                      {whole.label}
                    </Button>
                  )}
                </Box>
              </>
            )}
          </Box>
        </>
      )}
    </Drawer>
  );
}
