/**
 * The concept details drawer (BO.10, #212): selecting a concept in the
 * Business or Mapping view opens everything about it, meaning first and data
 * last, in tabs: Overview, Attributes, Relationships, Rules, Data and YAML.
 *
 * A right drawer, 640 px from `sm` up and full width on a phone. It is not
 * modal: the graph stays visible and usable beside it, so selecting another
 * card swaps the concept. State lives in the URL (`?concept=<name>&tab=<tab>`,
 * owned by `OntologyGraphPanel`). Escape closes it, and focus goes back to
 * where it was before it opened.
 *
 * Data comes from `GET /business/concepts/:name` (BO.4, status from BO.6),
 * the concept mapping, and the value types its attributes use.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, Chip, Drawer, IconButton, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import { Close as CloseIcon, FileDownloadOutlined as DownloadIcon } from '@mui/icons-material';
import { getConcept, getConceptMapping } from '../../../services/businessOntology';
import type { ConceptDetail, ConceptMappingResponse } from '../../../services/businessOntology';
import { APP_BAR_HEIGHT, CardSkeleton, ErrorBanner, aboveBottomBar } from '../../../ui';
import { BUILTIN_VALUE_TYPES } from './businessGraphModel';
import {
  CONCEPT_TABS,
  conceptLabel,
  conceptRules,
  inheritedLinks,
  type ConceptTab,
  type ValueTypeInfo,
} from './conceptDetailModel';
import { MappingStatusLabel } from './ConceptDrawerParts';
import { ConceptOverviewTab } from './ConceptOverviewTab';
import { ConceptAttributesTab } from './ConceptAttributesTab';
import { ConceptRelationshipsTab } from './ConceptRelationshipsTab';
import { ConceptRulesTab } from './ConceptRulesTab';
import { ConceptDataTab } from './ConceptDataTab';
import { ConceptYamlTab } from './ConceptYamlTab';

/** Width of the drawer from `sm` up. */
export const CONCEPT_DRAWER_WIDTH = 640;
/** Height of the phone app bar (the shell's Toolbar below `sm`). */
const PHONE_APP_BAR_HEIGHT = 56;

export interface ConceptDrawerProps {
  ontologyId: string;
  /** The selected concept; null closes the drawer. */
  conceptName: string | null;
  tab: ConceptTab;
  onTabChange: (tab: ConceptTab) => void;
  onClose: () => void;
  /** A concept link: recentre the graph on it and open it. */
  onOpenConcept?: (name: string) => void;
  /** `ontologies:write`: shows "Edit YAML", "Edit mapping" and "Add a relationship in YAML". */
  canWrite: boolean;
  /** KPI names of the semantic model attached to this concept (from the graph). */
  kpis?: string[];
  /** Name of the mapping document, for the Data tab. */
  mappingName?: string | null;
  semanticModelName?: string | null;
  /** "Open in Physical view" of the Data tab. */
  onOpenPhysical?: () => void;
  /** Header "Download" (BO.11). Disabled until given. */
  onDownload?: () => void;
  /** "Edit mapping" of the Data tab (BO.11). Disabled until given. */
  onEditMapping?: () => void;
  /** "See concepts with a similar attribute" (Browse, BO.12). Disabled until given. */
  onFindSimilar?: (concept: ConceptDetail) => void;
  /** Bump to load the concept again (after an edit). */
  reloadKey?: number;
}

const TAB_LABELS: Record<ConceptTab, string> = {
  overview: 'Overview',
  attributes: 'Attributes',
  relationships: 'Relationships',
  rules: 'Rules',
  data: 'Data',
  yaml: 'YAML',
};

function tabCount(tab: ConceptTab, detail: ConceptDetail | null): number | null {
  if (!detail) return null;
  if (tab === 'attributes') return detail.attributes.length + detail.flags.length;
  if (tab === 'relationships') return detail.links.length + inheritedLinks(detail).length;
  if (tab === 'rules') return conceptRules(detail).length;
  return null;
}

/** Value types of the attributes: display name and built-in, fetched once per concept. */
async function loadValueTypes(ontologyId: string, detail: ConceptDetail): Promise<Record<string, ValueTypeInfo>> {
  const names = [...new Set(detail.attributes.map((a) => a.concepts[0]).filter((n): n is string => !!n && !BUILTIN_VALUE_TYPES.has(n)))];
  const results = await Promise.allSettled(names.map((n) => getConcept(ontologyId, n)));
  const out: Record<string, ValueTypeInfo> = {};
  results.forEach((r, i) => {
    if (r.status !== 'fulfilled') return;
    const vt = r.value;
    const builtin = vt.kindOf.find((k) => BUILTIN_VALUE_TYPES.has(k)) ?? null;
    out[names[i]] = { displayName: vt.displayName, builtin };
  });
  return out;
}

export function ConceptDrawer({
  ontologyId,
  conceptName,
  tab,
  onTabChange,
  onClose,
  onOpenConcept,
  canWrite,
  kpis,
  mappingName,
  semanticModelName,
  onOpenPhysical,
  onDownload,
  onEditMapping,
  onFindSimilar,
  reloadKey = 0,
}: ConceptDrawerProps) {
  const open = conceptName !== null;
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<ConceptMappingResponse | null>(null);
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [valueTypes, setValueTypes] = useState<Record<string, ValueTypeInfo>>({});
  const [editRequested, setEditRequested] = useState(false);
  const [retry, setRetry] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);

  // Load the concept, its mapping and its value types.
  useEffect(() => {
    if (!conceptName) return undefined;
    let cancelled = false;
    setError(null);
    setMapping(null);
    setMappingError(null);
    setDetail((d) => (d?.name === conceptName ? d : null));
    getConcept(ontologyId, conceptName)
      .then(async (d) => {
        if (cancelled) return;
        setDetail(d);
        const types = await loadValueTypes(ontologyId, d);
        if (!cancelled) setValueTypes(types);
      })
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : 'Failed to load the concept'));
    getConceptMapping(ontologyId, conceptName)
      .then((m) => !cancelled && setMapping(m))
      .catch((err: unknown) => !cancelled && setMappingError(err instanceof Error ? err.message : 'Failed to load the mapping'));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, conceptName, reloadKey, retry]);

  useEffect(() => setEditRequested(false), [conceptName]);

  // Focus: into the drawer when it opens, back where it was when it closes.
  useEffect(() => {
    if (open && !wasOpen.current) {
      const active = document.activeElement;
      returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
      // After the drawer has rendered.
      requestAnimationFrame(() => headingRef.current?.focus());
    } else if (!open && wasOpen.current) {
      const target = returnFocus.current;
      returnFocus.current = null;
      if (target && target.isConnected) target.focus();
    }
    wasOpen.current = open;
  }, [open]);

  // Escape closes, unless something on top (a dialog, a menu) handled it.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const openYaml = useCallback(() => {
    setEditRequested(true);
    onTabChange('yaml');
  }, [onTabChange]);

  const shown = detail && detail.name === conceptName ? detail : null;
  const attributeCount = shown ? shown.attributes.length + shown.flags.length : 0;
  const relationshipCount = shown ? shown.links.length : 0;

  return (
    <Drawer
      anchor="right"
      variant="persistent"
      open={open}
      PaperProps={{
        component: 'aside',
        'aria-label': 'Concept details',
        'data-testid': 'concept-drawer',
        sx: {
          width: { xs: '100%', sm: CONCEPT_DRAWER_WIDTH },
          maxWidth: '100%',
          top: { xs: PHONE_APP_BAR_HEIGHT, sm: APP_BAR_HEIGHT },
          bottom: aboveBottomBar(),
          height: 'auto',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        },
      } as object}
    >
      {open && (
        <>
          {/* Header: never scrolls, never pushed off screen. */}
          <Box sx={{ flex: 'none', px: { xs: 2, sm: 3 }, pt: 2 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
              <Chip label={shown?.type === 'ValueType' ? 'Value type' : 'Concept'} color="primary" size="small" sx={{ flex: 'none' }} />
              <Typography
                ref={headingRef}
                tabIndex={-1}
                variant="h5"
                component="h2"
                title={shown ? conceptLabel(shown) : conceptName}
                sx={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', outline: 'none' }}
              >
                {shown ? conceptLabel(shown) : conceptName}
              </Typography>
              <Box sx={{ display: { xs: 'none', sm: 'flex' }, gap: 1, flex: 'none' }}>
                {canWrite && (
                  <Button variant="outlined" size="small" onClick={openYaml} disabled={!shown}>
                    Edit YAML
                  </Button>
                )}
                <Button variant="outlined" size="small" startIcon={<DownloadIcon />} onClick={onDownload} disabled={!onDownload || !shown}>
                  Download
                </Button>
              </Box>
              <Tooltip title="Close">
                <IconButton onClick={onClose} aria-label="Close concept details" edge="end" sx={{ flex: 'none' }}>
                  <CloseIcon />
                </IconButton>
              </Tooltip>
            </Box>
            {/* On a phone the actions take their own line. */}
            <Box sx={{ display: { xs: 'flex', sm: 'none' }, gap: 1, mt: 1 }}>
              {canWrite && (
                <Button variant="outlined" size="small" onClick={openYaml} disabled={!shown} sx={{ minHeight: 44 }}>
                  Edit YAML
                </Button>
              )}
              <Button variant="outlined" size="small" startIcon={<DownloadIcon />} onClick={onDownload} disabled={!onDownload || !shown} sx={{ minHeight: 44 }}>
                Download
              </Button>
            </Box>
            {shown && (
              <Box
                data-testid="concept-summary"
                sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 0.5, mt: 1, color: 'text.secondary', typography: 'body2' }}
              >
                {shown.domain && (
                  <span>
                    Domain:{' '}
                    <Box component="strong" sx={{ color: 'text.primary' }}>
                      {shown.domain}
                    </Box>
                  </span>
                )}
                <span>
                  {attributeCount === 1 ? '1 attribute' : `${attributeCount} attributes`} ·{' '}
                  {relationshipCount === 0 ? 'no relationships' : relationshipCount === 1 ? '1 relationship' : `${relationshipCount} relationships`}
                </span>
                {(shown.status || shown.calculated) && <MappingStatusLabel status={shown.status} calculated={shown.calculated} />}
              </Box>
            )}
            <Tabs
              value={tab}
              onChange={(_e, value: ConceptTab) => onTabChange(value)}
              variant="scrollable"
              scrollButtons="auto"
              allowScrollButtonsMobile
              aria-label="Concept sections"
              sx={{ mt: 1, borderBottom: 1, borderColor: 'divider' }}
            >
              {CONCEPT_TABS.map((t) => {
                const count = tabCount(t, shown);
                return <Tab key={t} value={t} id={`concept-tab-${t}`} aria-controls="concept-tabpanel" label={count === null ? TAB_LABELS[t] : `${TAB_LABELS[t]} · ${count}`} />;
              })}
            </Tabs>
          </Box>

          {/* Body: the only part that scrolls. */}
          <Box
            id="concept-tabpanel"
            role="tabpanel"
            aria-labelledby={`concept-tab-${tab}`}
            sx={{ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overflowX: 'hidden', px: { xs: 2, sm: 3 }, pt: 1, pb: 3 }}
          >
            {error && <ErrorBanner error={error} onRetry={() => setRetry((r) => r + 1)} />}
            {!error && !shown && <CardSkeleton rows={4} />}
            {shown && tab === 'overview' && (
              <ConceptOverviewTab
                detail={shown}
                valueTypes={valueTypes}
                kpis={kpis}
                onOpenConcept={onOpenConcept}
                onTabChange={onTabChange}
                onAddRelationship={canWrite ? openYaml : undefined}
                onFindSimilar={onFindSimilar ? () => onFindSimilar(shown) : undefined}
              />
            )}
            {shown && tab === 'attributes' && <ConceptAttributesTab detail={shown} valueTypes={valueTypes} />}
            {shown && tab === 'relationships' && (
              <ConceptRelationshipsTab
                detail={shown}
                onOpenConcept={onOpenConcept}
                onAddRelationship={canWrite ? openYaml : undefined}
                onFindSimilar={onFindSimilar ? () => onFindSimilar(shown) : undefined}
              />
            )}
            {shown && tab === 'rules' && <ConceptRulesTab detail={shown} />}
            {shown && tab === 'data' && (
              <ConceptDataTab
                detail={shown}
                mapping={mapping}
                mappingError={mappingError}
                valueTypes={valueTypes}
                mappingName={mappingName}
                semanticModelName={semanticModelName}
                canWrite={canWrite}
                onEditMapping={onEditMapping}
                onOpenPhysical={onOpenPhysical}
              />
            )}
            {shown && tab === 'yaml' && (
              <ConceptYamlTab ontologyId={ontologyId} detail={shown} canWrite={canWrite} editRequested={editRequested} onSaved={() => setRetry((r) => r + 1)} />
            )}
          </Box>
        </>
      )}
    </Drawer>
  );
}

export default ConceptDrawer;
