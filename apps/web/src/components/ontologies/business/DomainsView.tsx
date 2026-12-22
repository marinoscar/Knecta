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
 * where no concept has a domain shows what a domain is and how to get some.
 */
import { useCallback, useMemo, useState } from 'react';
import { Box, Button, List, ListItem, ListItemButton, ListItemText, Typography, useTheme } from '@mui/material';
import type { Theme } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { AutoAwesome as SuggestIcon, BubbleChartOutlined as DomainsIcon, ChevronRight as OpenIcon } from '@mui/icons-material';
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
import type { GraphToolbarProps } from './GraphToolbar';
import { attentionText, buildDomainElements, domainsCountText, needsAttention } from './domainsModel';
import { DomainMenuButton } from './domains/ManageDomainsDialog';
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
}

interface DomainsBodyProps extends Pick<DomainsViewProps, 'summary' | 'onOpenDomain' | 'toolbarProps'> {
  editing: DomainEditing;
}

/** True when a concept has a domain: "Unassigned" alone is no domain. */
export function hasDomains(summary: BusinessSummary): boolean {
  return summary.domains.some((d) => d.name !== UNASSIGNED_DOMAIN);
}

const conceptsText = (n: number) => `${nf.format(n)} ${n === 1 ? 'concept' : 'concepts'}`;

/** What opening a domain's entry does, in words: Explore, or Browse for the concepts without a domain. */
export function openDomainLabel(d: { name: string; concepts: number }): string {
  return d.name === UNASSIGNED_DOMAIN ? `Browse the ${conceptsText(d.concepts)} without a domain` : `Explore ${d.name}, ${d.concepts} ${d.concepts === 1 ? 'concept' : 'concepts'}`;
}

/** No concept has a domain: what a domain is, and the ways to get some. */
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
        action={{ key: 'suggest', label: 'Suggest domains', Icon: SuggestIcon, onClick: editing.suggest, disabled: editing.busy, hidden: !editing.canEdit }}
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

function domainsLegend(theme: Theme): GraphLegendItem[] {
  const p = theme.palette;
  return [
    { key: 'size', label: 'Circle size: number of concepts', swatch: { type: 'dot', color: p.text.secondary, hollow: true } },
    { key: 'links', label: 'Line and number: relationships between two domains', swatch: { type: 'edge', color: p.text.disabled } },
    { key: 'attention', label: 'Amber text: data needs attention', swatch: { type: 'dot', color: p.warning.main } },
  ];
}

/** The phone form of Domains: a list of domains with counts (BO.15). */
export function DomainsList({ summary, onOpenDomain, toolbarProps, editing }: DomainsBodyProps) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <GraphToolbar {...toolbarProps} actions={[...editing.actions, ...(toolbarProps.actions ?? [])]} countText={domainsCountText(summary)} />
      <Box component="nav" aria-label="Domains" sx={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto' }}>
        {!hasDomains(summary) ? (
          <NoDomains editing={editing} onBrowse={() => onOpenDomain(UNASSIGNED_DOMAIN)} />
        ) : (
          <List disablePadding>
            {summary.domains.map((d) => {
              const attention = needsAttention(d.attention) ? attentionText(d.attention) : null;
              const menu = editing.canEdit && d.name !== UNASSIGNED_DOMAIN;
              return (
                <ListItem
                  key={d.name}
                  disablePadding
                  divider
                  secondaryAction={menu ? <DomainMenuButton domain={d.name} disabled={editing.busy} onOpen={editing.openMenu} /> : undefined}
                >
                  <ListItemButton onClick={() => onOpenDomain(d.name)} aria-label={openDomainLabel(d)} sx={{ minHeight: 56, gap: 1, pr: menu ? 8 : undefined }}>
                    <ListItemText
                      primary={d.name}
                      primaryTypographyProps={{ fontWeight: 600 }}
                      secondary={attention}
                      secondaryTypographyProps={{ color: 'warning.main', fontWeight: 600 }}
                    />
                    <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                      {conceptsText(d.concepts)}
                    </Typography>
                    {!menu && <OpenIcon fontSize="small" color="action" aria-hidden />}
                  </ListItemButton>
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

export function DomainsView({ summary, onOpenDomain, toolbarProps, ontologyId, canWrite, semanticModelId, onDomainsChanged }: DomainsViewProps) {
  const { isPhone } = useBreakpoint();
  // On a phone each row of the list has the menu; beside the bubbles the header offers the list.
  const editing = useDomainEditing({ ontologyId, canWrite, semanticModelId, summary, onChanged: onDomainsChanged, manageAction: !isPhone });
  const body = { summary, onOpenDomain, toolbarProps, editing };
  return (
    <>
      {isPhone ? <DomainsList {...body} /> : <DomainsBubbles {...body} />}
      {editing.overlays}
    </>
  );
}

function DomainsBubbles({ summary, onOpenDomain, toolbarProps, editing }: DomainsBodyProps) {
  const theme = useTheme();
  const [cy, setCy] = useState<Core | null>(null);
  const mode = theme.palette.mode;

  const elements = useMemo(() => {
    // No concept has a domain: the empty state says so (one "Unassigned" bubble would not).
    const base = hasDomains(summary) ? buildDomainElements(summary) : [];
    const out: typeof base = [];
    for (const el of base) {
      if (el.data.kind !== 'domain') {
        out.push(el);
        continue;
      }
      const size = Number(el.data.size);
      const attention = String(el.data.attentionText ?? '');
      const textWidth = `${Math.round(size * 0.82)}px`;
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
  const legend = useMemo(() => domainsLegend(theme), [theme]);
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
      if (data.kind === 'domain') onOpenDomain(String(data.name));
    },
    [onOpenDomain],
  );

  return (
    <Box sx={{ position: 'relative', width: '100%', height: '100%' }}>
      <GraphCanvas
        elements={elements}
        stylesheet={stylesheet}
        layout={presetLayout}
        legend={legend}
        legendPlacement="bottom-left"
        onNodeTap={handleTap}
        onCy={setCy}
        ariaLabel={`Domains of the ontology: ${domainsCountText(summary)}`}
        toolbar={
          <GraphToolbar
            {...toolbarProps}
            actions={[...editing.actions, ...(toolbarProps.actions ?? []), png.action]}
            onFit={() => fitGraph(cy)}
            onZoomIn={() => zoomBy(cy, ZOOM_STEP)}
            onZoomOut={() => zoomBy(cy, 1 / ZOOM_STEP)}
            countText={domainsCountText(summary)}
          />
        }
        emptyState={<NoDomains editing={editing} onBrowse={() => onOpenDomain(UNASSIGNED_DOMAIN)} />}
      />
      {png.dialog}
      {/* The same domains for the keyboard and screen readers. */}
      <Box component="nav" aria-label="Domains" sx={visuallyHidden}>
        <Typography component="h3">Domains</Typography>
        <ul>
          {summary.domains.map((d) => (
            <li key={d.name}>
              <Button onClick={() => onOpenDomain(d.name)}>{openDomainLabel(d)}</Button>
            </li>
          ))}
        </ul>
      </Box>
    </Box>
  );
}

export default DomainsView;
