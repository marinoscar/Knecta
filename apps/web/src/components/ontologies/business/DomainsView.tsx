/**
 * Domains (BO.12): where a large ontology opens. One bubble per domain, sized
 * by its number of concepts; the number on a line is how many links cross
 * between two domains; amber text under a domain says how many of its
 * concepts lack data or disagree. A click opens Explore on the domain's most
 * connected concept, filtered to the domain.
 *
 * Colour is never the only signal: every bubble carries its name. Keyboard
 * and screen-reader users get the same domains as a list of buttons.
 *
 * On a phone (BO.15) the bubbles become that list, visible: one row per
 * domain with its concept count and attention text, 56 px high.
 *
 * Editing (SMQ.21, `ontologies:write`): the header offers "Suggest domains",
 * "Use the semantic model's domains" and, beside the bubbles, "Edit domains"
 * (the domains as a list). A domain in a list has a menu: Rename, Merge into,
 * Remove. The bubbles themselves carry no controls. "Unassigned" is not a
 * domain: its entry opens Browse on the concepts without one. An ontology
 * without a domain shows what a domain is and how to get some.
 *
 * A domain without concepts (#1292) is a dashed bubble with no fill. Opening
 * it starts a new concept in it; for a reader there is nothing to open.
 *
 * A reader has no "Edit domains", so the descriptions are shown as plain text
 * (#1319): beside the drawing (below it under `md`), or in the rows of the phone
 * list.
 */
import { useCallback, useId, useMemo, useState } from 'react';
import { Box, Button, List, ListItem, ListItemButton, ListItemText, Typography, useTheme } from '@mui/material';
import type { Theme } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { Add as AddIcon, AutoAwesome as SuggestIcon, BubbleChartOutlined as DomainsIcon, ChevronRight as OpenIcon } from '@mui/icons-material';
import type { Core, StylesheetJson } from 'cytoscape';
import { UNASSIGNED_DOMAIN } from '../../../services/businessOntology';
import type { BusinessSummary } from '../../../services/businessOntology';
import { domainColour } from '../../../theme/brand';
import { EmptyState, useBreakpoint } from '../../../ui';
import { GraphCanvas } from '../graph/GraphCanvas';
import type { GraphLegendItem } from '../graph/GraphCanvas';
import { fitGraph, zoomBy, ZOOM_STEP } from '../graph/graphCamera';
import { graphFontFamily } from '../graph/graphStyle';
import { useGraphPng } from '../graph/useGraphPng';
import { GraphToolbar } from './GraphToolbar';
import { useGraphFullscreenContext } from './graphFullscreen';
import type { GraphToolbarProps } from './GraphToolbar';
import { NO_CONCEPTS_TEXT, attentionText, buildDomainElements, bubbleTextWidth, domainsCountText, needsAttention } from './domainsModel';
import { DomainMenuButton } from './domains/ManageDomainsDialog';
import { useBusinessDomains } from './domains/useBusinessDomains';
import { useDomainEditing } from './domains/useDomainEditing';
import type { DomainEditing } from './domains/useDomainEditing';

export type ScaleToolbarProps = Omit<GraphToolbarProps, 'onFit' | 'onZoomIn' | 'onZoomOut' | 'countText'>;

const nf = new Intl.NumberFormat('en');

export interface DomainsViewProps {
  summary: BusinessSummary;
  /** A domain opens Explore; "Unassigned" opens Browse on the concepts without a domain (the panel decides). */
  onOpenDomain: (domain: string) => void;
  toolbarProps: ScaleToolbarProps;
  /** Editing (SMQ.21): the ontology, `ontologies:write`, its semantic model, and what to do after a write. */
  ontologyId?: string;
  canWrite?: boolean;
  semanticModelId?: string | null;
  onDomainsChanged?: () => void;
  /** Start a new concept in a domain that has none (`ontologies:write`). */
  onNewConcept?: (domain: string) => void;
}

interface DomainsBodyProps extends Pick<DomainsViewProps, 'summary' | 'onOpenDomain' | 'toolbarProps'> {
  editing: DomainEditing;
  /** Undefined for a reader. */
  onNewConcept?: (domain: string) => void;
  /** Description by domain name, for a reader; empty for a writer and until read. */
  descriptions: ReadonlyMap<string, string>;
}

/** True when the ontology has a domain: "Unassigned" alone is no domain. */
export function hasDomains(summary: BusinessSummary): boolean {
  return summary.domains.some((d) => d.name !== UNASSIGNED_DOMAIN);
}

const conceptsText = (n: number) => `${nf.format(n)} ${n === 1 ? 'concept' : 'concepts'}`;

/** What opening a domain's entry does, in words: Explore, a new concept, or Browse for the concepts without a domain. */
export function openDomainLabel(d: { name: string; concepts: number }): string {
  if (d.concepts === 0) return `New concept in ${d.name}, no concepts yet`;
  return d.name === UNASSIGNED_DOMAIN ? `Browse the ${conceptsText(d.concepts)} without a domain` : `Explore ${d.name}, ${d.concepts} ${d.concepts === 1 ? 'concept' : 'concepts'}`;
}

/** What choosing a domain does; null when there is nothing to do (a reader on an empty domain). */
function opener(d: { name: string; concepts: number }, onOpenDomain: (domain: string) => void, onNewConcept?: (domain: string) => void) {
  if (d.concepts > 0) return () => onOpenDomain(d.name);
  return onNewConcept ? () => onNewConcept(d.name) : null;
}

/** No domain yet: what a domain is, and the ways to get some. */
function NoDomains({ editing, onBrowse }: { editing: DomainEditing; onBrowse: () => void }) {
  return (
    <Box sx={{ textAlign: 'center', maxWidth: 560, mx: 'auto' }}>
      <EmptyState
        Icon={DomainsIcon}
        title="No domains yet"
        body={
          editing.canEdit
            ? 'A domain is a part of the business, such as Sales or Finance, that groups the concepts that belong together. No concept has a domain yet. Let the AI suggest domains, or set the domain of a concept in Browse.'
            : 'A domain is a part of the business, such as Sales or Finance, that groups the concepts that belong together. No concept has a domain yet. Browse them as a list instead.'
        }
        action={{ key: 'add', label: 'Add domain', Icon: AddIcon, onClick: editing.add, disabled: editing.busy, hidden: !editing.canEdit }}
        secondary={{ key: 'suggest', label: 'Suggest domains', Icon: SuggestIcon, onClick: editing.suggest, disabled: editing.busy, hidden: !editing.canEdit }}
      />
      <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 1, mt: { xs: -2, sm: -4 }, pb: 2, '& .MuiButton-root': { minHeight: 44 } }}>
        {editing.fillFromModel && (
          <Button variant="outlined" onClick={editing.fillFromModel} disabled={editing.busy}>
            Use the semantic model's domains
          </Button>
        )}
        <Button onClick={onBrowse}>Browse the concepts</Button>
      </Box>
    </Box>
  );
}

/** Font size of the smallest text in a bubble (what needs attention). */
const ATTENTION_FONT = 12.5;

export function buildDomainsStylesheet(theme: Theme): StylesheetJson {
  const p = theme.palette;
  const font = graphFontFamily(theme);
  return [
    {
      selector: 'node.domain',
      style: {
        shape: 'ellipse',
        width: 'data(size)',
        height: 'data(size)',
        'background-color': 'data(color)',
        'background-opacity': p.mode === 'dark' ? 0.2 : 0.12,
        'border-width': 3,
        'border-color': 'data(color)',
        label: 'data(label)',
        'text-wrap': 'wrap',
        'text-max-width': 'data(textWidth)',
        'text-valign': 'center',
        'text-halign': 'center',
        'font-family': font,
        'font-size': 15,
        'font-weight': 600,
        'line-height': 1.35,
        color: p.text.primary,
        'min-zoomed-font-size': 6,
        'overlay-opacity': 0,
        'underlay-color': p.text.primary,
        'underlay-opacity': 0,
        'underlay-padding': 6,
        'underlay-shape': 'ellipse',
      },
    },
    { selector: 'node.domain.empty', style: { 'background-opacity': 0, 'border-style': 'dashed', 'border-width': 2, color: p.text.secondary } },
    { selector: 'node.domain.attention', style: { 'text-margin-y': -8 } },
    { selector: 'node.domain:selected', style: { 'underlay-opacity': 0.15, 'border-width': 4 } },
    {
      selector: 'node.attentionLabel',
      style: {
        width: 1,
        height: 1,
        'background-opacity': 0,
        'border-width': 0,
        label: 'data(label)',
        'font-family': font,
        'font-size': ATTENTION_FONT,
        'font-weight': 600,
        color: p.warning.main,
        'text-valign': 'center',
        'text-halign': 'center',
        'text-wrap': 'wrap',
        'text-max-width': 'data(textWidth)',
        'min-zoomed-font-size': 6,
        events: 'no',
      },
    },
    {
      selector: 'edge.domainLink',
      style: {
        'curve-style': 'straight',
        width: 'data(width)',
        'line-color': p.text.disabled,
        label: 'data(label)',
        'font-family': font,
        'font-size': 12,
        color: p.text.primary,
        'text-background-color': p.background.paper,
        'text-background-opacity': 1,
        'text-background-padding': '4px',
        'text-background-shape': 'round-rectangle',
        'text-border-color': p.divider,
        'text-border-width': 1,
        'text-border-opacity': 1,
        'min-zoomed-font-size': 6,
        'overlay-opacity': 0,
        events: 'no',
      },
    },
  ] as StylesheetJson;
}

function domainsLegend(theme: Theme, hasEmpty: boolean): GraphLegendItem[] {
  const p = theme.palette;
  const empty: GraphLegendItem[] = hasEmpty
    ? [{ key: 'empty', label: 'Dashed: no concepts yet', swatch: { type: 'node', shape: 'pill', borderColor: p.text.secondary, borderWidth: 2, fill: 'transparent', dashed: true } }]
    : [];
  return [
    { key: 'size', label: 'Circle size: number of concepts', swatch: { type: 'dot', color: p.text.secondary, hollow: true } },
    { key: 'links', label: 'Line and number: relationships between two domains', swatch: { type: 'edge', color: p.text.disabled } },
    { key: 'attention', label: 'Amber text: data needs attention', swatch: { type: 'dot', color: p.warning.main } },
    ...empty,
  ];
}

/** The phone form of Domains: a list of domains with counts (BO.15). */
export function DomainsList({ summary, onOpenDomain, toolbarProps, editing, onNewConcept, descriptions }: DomainsBodyProps) {
  const listId = useId();
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <GraphToolbar {...toolbarProps} actions={[...(toolbarProps.actions ?? []), ...editing.actions]} countText={domainsCountText(summary)} />
      <Box component="nav" aria-label="Domains" sx={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto' }}>
        {!hasDomains(summary) ? (
          <NoDomains editing={editing} onBrowse={() => onOpenDomain(UNASSIGNED_DOMAIN)} />
        ) : (
          <List disablePadding>
            {summary.domains.map((d, index) => {
              const description = descriptions.get(d.name);
              const descriptionId = description ? `${listId}-${index}` : undefined;
              const attention = needsAttention(d.attention) ? attentionText(d.attention) : null;
              const menu = editing.canEdit && d.name !== UNASSIGNED_DOMAIN;
              const open = opener(d, onOpenDomain, onNewConcept);
              const row = (
                <>
                  <ListItemText
                    primary={d.name}
                    primaryTypographyProps={{ fontWeight: 600, sx: { overflowWrap: 'anywhere' } }}
                    secondary={
                      description ? (
                        <>
                          <Box component="span" id={descriptionId} sx={{ display: 'block', color: 'text.secondary', fontWeight: 400, overflowWrap: 'anywhere' }}>
                            {description}
                          </Box>
                          {attention}
                        </>
                      ) : (
                        attention
                      )
                    }
                    secondaryTypographyProps={{ color: 'warning.main', fontWeight: 600 }}
                  />
                  <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                    {d.concepts === 0 ? NO_CONCEPTS_TEXT : conceptsText(d.concepts)}
                  </Typography>
                  {!menu && open && <OpenIcon fontSize="small" color="action" aria-hidden />}
                </>
              );
              return (
                <ListItem
                  key={d.name}
                  disablePadding
                  divider
                  secondaryAction={menu ? <DomainMenuButton domain={d.name} disabled={editing.busy} onOpen={editing.openMenu} /> : undefined}
                >
                  {open ? (
                    <ListItemButton onClick={open} aria-label={openDomainLabel(d)} aria-describedby={descriptionId} sx={{ minHeight: 56, gap: 1, pr: menu ? 8 : undefined }}>
                      {row}
                    </ListItemButton>
                  ) : (
                    <Box sx={{ display: 'flex', alignItems: 'center', width: '100%', minHeight: 56, gap: 1, px: 2 }}>{row}</Box>
                  )}
                </ListItem>
              );
            })}
          </List>
        )}
      </Box>
    </Box>
  );
}

/** Positions come with the elements (computed in code), so there is nothing to lay out. */
const presetLayout = () => {};

export function DomainsView({ summary, onOpenDomain, toolbarProps, ontologyId, canWrite, semanticModelId, onDomainsChanged, onNewConcept }: DomainsViewProps) {
  const { isPhone } = useBreakpoint();
  // "Edit domains" on a phone too: it is where a writer reads and adds the descriptions (#1292).
  const editing = useDomainEditing({ ontologyId, canWrite, semanticModelId, summary, onChanged: onDomainsChanged, manageAction: true });
  // The editing hook reads the domains for a writer only, so there is one request either way.
  // A failed read leaves the view without descriptions.
  const { list } = useBusinessDomains(ontologyId ?? '', !canWrite && !!ontologyId, summary);
  const descriptions = useMemo(
    () => new Map(canWrite ? [] : list.flatMap((d): Array<[string, string]> => (d.description ? [[d.name, d.description]] : []))),
    [canWrite, list],
  );
  const body = { summary, onOpenDomain, toolbarProps, editing, onNewConcept: canWrite ? onNewConcept : undefined, descriptions };
  return (
    <>
      {isPhone ? <DomainsList {...body} /> : <DomainsBubbles {...body} />}
      {editing.overlays}
    </>
  );
}

/** What the domains are, as text beside the drawing, below it on a narrow window: nothing when no domain has a description. */
function DomainDescriptions({ summary, descriptions }: Pick<DomainsBodyProps, 'summary' | 'descriptions'>) {
  const titleId = useId();
  const fullscreen = !!useGraphFullscreenContext()?.active;
  const described = summary.domains.filter((d) => descriptions.has(d.name));
  if (described.length === 0) return null;
  return (
    <Box
      role="region"
      aria-labelledby={titleId}
      // It scrolls, so the keyboard must reach it.
      tabIndex={0}
      sx={{
        flex: 'none',
        width: { xs: 'auto', md: 300 },
        maxHeight: { xs: 'min(30%, 160px)', md: 'none' },
        overflowY: 'auto',
        colorScheme: (theme) => theme.palette.mode,
        px: 2,
        py: 1,
        // In full screen the zoom buttons float over the bottom right corner: no text ends under them.
        ...(fullscreen ? { pr: { xs: 9, md: 2 }, pb: { xs: 1, md: 20 } } : {}),
        borderTop: { xs: 1, md: 0 },
        borderLeft: { md: 1 },
        borderColor: { xs: 'divider', md: 'divider' },
        bgcolor: 'background.paper',
        '&:focus-visible': { outline: 2, outlineColor: 'primary.main', outlineOffset: -2 },
      }}
    >
      <Typography id={titleId} component="h3" variant="subtitle2">
        What belongs in each domain
      </Typography>
      <Box component="dl" sx={{ m: 0, overflowWrap: 'anywhere' }}>
        {described.map((d) => (
          <Box key={d.name} sx={{ mt: 0.5 }}>
            <Typography component="dt" variant="body2" fontWeight={600}>
              {d.name}
            </Typography>
            <Typography component="dd" variant="body2" color="text.secondary" sx={{ m: 0 }}>
              {descriptions.get(d.name)}
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

function DomainsBubbles({ summary, onOpenDomain, toolbarProps, editing, onNewConcept, descriptions }: DomainsBodyProps) {
  const theme = useTheme();
  const [cy, setCy] = useState<Core | null>(null);
  const mode = theme.palette.mode;

  const elements = useMemo(() => {
    // No domain: the empty state says so (one "Unassigned" bubble would not).
    const base = hasDomains(summary) ? buildDomainElements(summary) : [];
    const out: typeof base = [];
    for (const el of base) {
      if (el.data.kind !== 'domain') {
        out.push(el);
        continue;
      }
      const size = Number(el.data.size);
      const attention = String(el.data.attentionText ?? '');
      const textWidth = `${bubbleTextWidth(size)}px`;
      out.push({
        ...el,
        data: {
          ...el.data,
          color: domainColour(mode, Number(el.data.index)),
          label: `${String(el.data.name)}\n${String(el.data.countText)}`,
          textWidth,
        },
      });
      if (attention && el.position) {
        out.push({
          group: 'nodes',
          data: { id: `${String(el.data.id)}:attention`, kind: 'attentionLabel', label: attention, textWidth },
          classes: 'attentionLabel',
          position: { x: el.position.x, y: el.position.y + Math.max(26, size * 0.24) },
        });
      }
    }
    return out;
  }, [summary, mode]);

  const stylesheet = useMemo(() => buildDomainsStylesheet(theme), [theme]);
  const hasEmpty = hasDomains(summary) && summary.domains.some((d) => d.concepts === 0);
  const legend = useMemo(() => domainsLegend(theme, hasEmpty), [theme, hasEmpty]);
  const png = useGraphPng({
    cy,
    view: 'domains',
    viewLabel: 'Domains view',
    stylesheet,
    legend,
    ready: elements.length > 0,
    smallestText: ATTENTION_FONT,
  });

  const handleTap = useCallback(
    (data: Record<string, unknown>) => {
      if (data.kind !== 'domain') return;
      opener({ name: String(data.name), concepts: Number(data.concepts) }, onOpenDomain, onNewConcept)?.();
    },
    [onOpenDomain, onNewConcept],
  );

  return (
    <Box sx={{ position: 'relative', width: '100%', height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Above both the drawing and the descriptions, so it keeps the full width. */}
      <GraphToolbar
        {...toolbarProps}
        actions={[...(toolbarProps.actions ?? []), ...editing.actions, png.action]}
        onFit={() => fitGraph(cy)}
        onZoomIn={() => zoomBy(cy, ZOOM_STEP)}
        onZoomOut={() => zoomBy(cy, 1 / ZOOM_STEP)}
        countText={domainsCountText(summary)}
      />
      <Box sx={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: { xs: 'column', md: 'row' } }}>
        {/* The canvas takes what the descriptions leave, and fits itself again when they arrive. */}
        <Box sx={{ position: 'relative', flex: '1 1 0', minWidth: 0, minHeight: 0 }}>
          <GraphCanvas
            elements={elements}
            stylesheet={stylesheet}
            layout={presetLayout}
            legend={legend}
            legendPlacement="bottom-left"
            onNodeTap={handleTap}
            onCy={setCy}
            ariaLabel={`Domains of the ontology: ${domainsCountText(summary)}`}
            emptyState={<NoDomains editing={editing} onBrowse={() => onOpenDomain(UNASSIGNED_DOMAIN)} />}
          />
          {/* The same domains for the keyboard and screen readers. */}
          <Box component="nav" aria-label="Domains" sx={visuallyHidden}>
            <Typography component="h3">Domains</Typography>
            <ul>
              {summary.domains.map((d) => {
                const open = opener(d, onOpenDomain, onNewConcept);
                return <li key={d.name}>{open ? <Button onClick={open}>{openDomainLabel(d)}</Button> : `${d.name}, no concepts yet`}</li>;
              })}
            </ul>
          </Box>
        </Box>
        <DomainDescriptions summary={summary} descriptions={descriptions} />
      </Box>
      {png.dialog}
    </Box>
  );
}

export default DomainsView;
