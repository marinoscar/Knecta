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
 */
import { useCallback, useMemo, useState } from 'react';
import { Box, Button, List, ListItemButton, ListItemText, Typography, useTheme } from '@mui/material';
import type { Theme } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { BubbleChartOutlined as DomainsIcon, ChevronRight as OpenIcon } from '@mui/icons-material';
import type { Core, StylesheetJson } from 'cytoscape';
import type { BusinessSummary } from '../../../services/businessOntology';
import { domainColour } from '../../../theme/brand';
import { EmptyState, useBreakpoint } from '../../../ui';
import { GraphCanvas } from '../graph/GraphCanvas';
import type { GraphLegendItem } from '../graph/GraphCanvas';
import { fitGraph, zoomBy, ZOOM_STEP } from '../graph/graphCamera';
import { graphFontFamily } from '../graph/graphStyle';
import { GraphToolbar } from './GraphToolbar';
import type { GraphToolbarProps } from './GraphToolbar';
import { attentionText, buildDomainElements, domainsCountText, needsAttention } from './domainsModel';

export type ScaleToolbarProps = Omit<GraphToolbarProps, 'onFit' | 'onZoomIn' | 'onZoomOut' | 'countText'>;

export interface DomainsViewProps {
  summary: BusinessSummary;
  onOpenDomain: (domain: string) => void;
  toolbarProps: ScaleToolbarProps;
}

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
        'font-size': 12.5,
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

const nf = new Intl.NumberFormat('en');

/** The phone form of Domains: a list of domains with counts (BO.15). */
export function DomainsList({ summary, onOpenDomain, toolbarProps }: DomainsViewProps) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <GraphToolbar {...toolbarProps} countText={domainsCountText(summary)} />
      <Box component="nav" aria-label="Domains" sx={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto' }}>
        {summary.domains.length === 0 ? (
          <EmptyState Icon={DomainsIcon} title="No domains yet" body="Concepts have no domain. Browse them as a list instead." />
        ) : (
          <List disablePadding>
            {summary.domains.map((d) => {
              const attention = needsAttention(d.attention) ? attentionText(d.attention) : null;
              return (
                <ListItemButton
                  key={d.name}
                  divider
                  onClick={() => onOpenDomain(d.name)}
                  aria-label={`Explore ${d.name}, ${d.concepts} ${d.concepts === 1 ? 'concept' : 'concepts'}`}
                  sx={{ minHeight: 56, gap: 1 }}
                >
                  <ListItemText
                    primary={d.name}
                    primaryTypographyProps={{ fontWeight: 600 }}
                    secondary={attention}
                    secondaryTypographyProps={{ color: 'warning.main', fontWeight: 600 }}
                  />
                  <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                    {`${nf.format(d.concepts)} ${d.concepts === 1 ? 'concept' : 'concepts'}`}
                  </Typography>
                  <OpenIcon fontSize="small" color="action" aria-hidden />
                </ListItemButton>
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

export function DomainsView(props: DomainsViewProps) {
  const { isPhone } = useBreakpoint();
  return isPhone ? <DomainsList {...props} /> : <DomainsBubbles {...props} />;
}

function DomainsBubbles({ summary, onOpenDomain, toolbarProps }: DomainsViewProps) {
  const theme = useTheme();
  const [cy, setCy] = useState<Core | null>(null);
  const mode = theme.palette.mode;

  const elements = useMemo(() => {
    const base = buildDomainElements(summary);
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
            onFit={() => fitGraph(cy)}
            onZoomIn={() => zoomBy(cy, ZOOM_STEP)}
            onZoomOut={() => zoomBy(cy, 1 / ZOOM_STEP)}
            countText={domainsCountText(summary)}
          />
        }
        emptyState={<EmptyState Icon={DomainsIcon} title="No domains yet" body="Concepts have no domain. Browse them as a list instead." />}
      />
      {/* The same domains for the keyboard and screen readers. */}
      <Box component="nav" aria-label="Domains" sx={visuallyHidden}>
        <Typography component="h3">Domains</Typography>
        <ul>
          {summary.domains.map((d) => (
            <li key={d.name}>
              <Button onClick={() => onOpenDomain(d.name)}>
                {`Explore ${d.name}, ${d.concepts} ${d.concepts === 1 ? 'concept' : 'concepts'}`}
              </Button>
            </li>
          ))}
        </ul>
      </Box>
    </Box>
  );
}

export default DomainsView;
