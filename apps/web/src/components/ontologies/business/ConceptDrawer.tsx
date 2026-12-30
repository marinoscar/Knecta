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
 * On a phone (BO.15) it covers the screen below the app bar, the tabs
 * scroll sideways, and the YAML and mapping are read-only ("Edit on a larger
 * screen"); Download stays.
 *
 * Data comes from `GET /business/concepts/:name` (BO.4, status from BO.6),
 * the concept mapping, and the value types its attributes use.
 *
 * With `ontologies:write` the Domain fact of an entity concept is a picker
 * (SMQ.21), on a phone too: choosing a domain saves it with `domains/assign`
 * for this one concept, with the layer version as If-Match. "Edit" opens the
 * concept form (BF.4), also on a phone.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, Drawer, IconButton, Snackbar, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import { Close as CloseIcon, EditOutlined as EditIcon, FileDownloadOutlined as DownloadIcon } from '@mui/icons-material';
import { UNASSIGNED_DOMAIN, assignConceptDomain, domainWriteError, getConcept, getConceptMapping, isStaleLayer } from '../../../services/businessOntology';
import type { ConceptDetail, ConceptMappingResponse, ConceptWriteResult } from '../../../services/businessOntology';
import { APP_BAR_HEIGHT, CardSkeleton, ErrorBanner, aboveBottomBar, useBreakpoint } from '../../../ui';
import { HistoryOfLink } from '../../history/ElementHistoryLink';
import { conceptHistoryPath } from '../../history/historyPaths';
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
import { ConceptMappingEditor } from './ConceptMappingEditor';
import { DownloadMenu } from './DownloadMenu';
import { DOMAINS_NOT_LOADED_MESSAGE, useBusinessDomains } from './domains/useBusinessDomains';
import { useGraphFullscreenContext } from './graphFullscreen';
import type { DownloadChoice } from './downloads';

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
  /** A choice of the header's Download menu (BO.11). Download is disabled until given. */
  onDownload?: (choice: DownloadChoice) => void;
  /** Name of the business model, for the file names of the Download menu. */
  modelName?: string | null;
  /** False when the ontology has no semantic model to download. */
  hasSemanticModel?: boolean;
  /** For the path of a concept's data on the Data tab (#1509). */
  semanticModelId?: string | null;
  /** The ontology has no data connected: the Data tab says so. */
  businessOnly?: boolean;
  /** After a save in the YAML or mapping editor: reload the graph (and follow a rename). */
  onConceptSaved?: (result?: ConceptWriteResult) => void;
  /** Unsaved edits in an editor; the owner asks before leaving them (`useConfirm`). */
  onDirtyChange?: (dirty: boolean) => void;
  /** "See concepts with a similar attribute" (Browse, BO.12). Disabled until given. */
  onFindSimilar?: (concept: ConceptDetail) => void;
  /** Bump to load the concept again (after an edit). */
  reloadKey?: number;
  /** After the Domain fact saved a domain (SMQ.21): refresh the slices on screen. */
  onDomainChanged?: () => void;
  /** Open the concept form (BF.4), on a phone too: "Edit" of an entity concept, shown when given. */
  onEdit?: (concept: ConceptDetail) => void;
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
  modelName,
  hasSemanticModel,
  semanticModelId,
  businessOnly,
  onConceptSaved,
  onDirtyChange,
  onFindSimilar,
  reloadKey = 0,
  onDomainChanged,
  onEdit,
}: ConceptDrawerProps) {
  const open = conceptName !== null;
  // Full screen (#467): over the right edge from top to bottom; a bottom sheet on a phone.
  const fullscreen = !!useGraphFullscreenContext()?.active;
  const { isPhone } = useBreakpoint();
  const sheet = fullscreen && isPhone;
  // Editing needs a larger screen: on a phone nothing in the drawer opens an editor.
  const canEdit = canWrite && !isPhone;
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<ConceptMappingResponse | null>(null);
  const [mappingError, setMappingError] = useState<string | null>(null);
  const [valueTypes, setValueTypes] = useState<Record<string, ValueTypeInfo>>({});
  const [editRequested, setEditRequested] = useState(false);
  const [mappingEditing, setMappingEditing] = useState(false);
  const [downloadAnchor, setDownloadAnchor] = useState<HTMLElement | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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

  useEffect(() => {
    setEditRequested(false);
    setMappingEditing(false);
  }, [conceptName]);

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

  const handleConceptSaved = useCallback(
    (message: string, result: ConceptWriteResult) => {
      setNotice(message);
      // A rename changes the selected concept, which loads it; otherwise load it again here.
      if (!result.renamedFrom) setRetry((r) => r + 1);
      onConceptSaved?.(result);
    },
    [onConceptSaved],
  );
  const handleMappingSaved = useCallback(
    (message: string) => {
      setMappingEditing(false);
      setNotice(message);
      setRetry((r) => r + 1);
      onConceptSaved?.();
    },
    [onConceptSaved],
  );
  const openDownloads = (e: React.MouseEvent<HTMLElement>) => setDownloadAnchor(e.currentTarget);

  const shown = detail && detail.name === conceptName ? detail : null;

  // The Domain fact as a picker (SMQ.21): entity concepts only, since domains group those.
  const canAssignDomain = canWrite && shown?.type === 'EntityType';
  // Read again whenever the concept was (a save moves the layer version on).
  const domains = useBusinessDomains(ontologyId, open && canWrite, detail);
  const [domainBusy, setDomainBusy] = useState(false);
  const [domainError, setDomainError] = useState<string | null>(null);
  useEffect(() => setDomainError(null), [conceptName]);
  const handleAssignDomain = async (domain: string | null) => {
    if (!shown) return;
    setDomainBusy(true);
    setDomainError(null);
    try {
      const held = await domains.current();
      if (!held) {
        setDomainError(DOMAINS_NOT_LOADED_MESSAGE);
        return;
      }
      const result = await assignConceptDomain(ontologyId, [shown.name], domain, held.layerVersion);
      domains.accept(result);
      setNotice(domain ? `${conceptLabel(shown)} is now in ${domain}` : `${conceptLabel(shown)} is now ${UNASSIGNED_DOMAIN}`);
      setRetry((r) => r + 1);
      onDomainChanged?.();
    } catch (err) {
      if (isStaleLayer(err)) {
        await domains.reload();
        setRetry((r) => r + 1);
        onDomainChanged?.();
      }
      setDomainError(domainWriteError(err));
    } finally {
      setDomainBusy(false);
    }
  };
  const editingYaml = editRequested && canEdit && tab === 'yaml';
  // One editor at a time: not while the YAML or the mapping is being edited.
  const editButton = onEdit && canWrite && shown?.type === 'EntityType' && !editingYaml && !mappingEditing && (
    <Button variant="contained" size="small" startIcon={<EditIcon />} onClick={() => onEdit(shown)} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
      Edit
    </Button>
  );
  const attributeCount = shown ? shown.attributes.length + shown.flags.length : 0;
  const relationshipCount = shown ? shown.links.length : 0;

  return (
    <Drawer
      anchor={sheet ? 'bottom' : 'right'}
      variant="persistent"
      open={open}
      PaperProps={{
        component: 'aside',
        'aria-label': 'Concept details',
        'data-testid': 'concept-drawer',
        sx: {
          width: { xs: '100%', sm: CONCEPT_DRAWER_WIDTH },
          maxWidth: '100%',
          ...(sheet
            ? { top: 'auto', bottom: 0, height: '72%', borderTopLeftRadius: 16, borderTopRightRadius: 16 }
            : fullscreen
              ? { top: 0, bottom: 0, height: 'auto' }
              : { top: { xs: PHONE_APP_BAR_HEIGHT, sm: APP_BAR_HEIGHT }, bottom: aboveBottomBar(), height: 'auto' }),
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
                {!isPhone && editButton}
                {canEdit && !editingYaml && (
                  <Button variant="outlined" size="small" onClick={openYaml} disabled={!shown}>
                    Edit YAML
                  </Button>
                )}
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<DownloadIcon />}
                  onClick={openDownloads}
                  disabled={!onDownload || !shown}
                  aria-haspopup="menu"
                  aria-expanded={downloadAnchor ? 'true' : undefined}
                >
                  Download
                </Button>
              </Box>
              <Tooltip title="Close">
                <IconButton onClick={onClose} aria-label="Close concept details" edge="end" sx={{ flex: 'none', minWidth: 44, minHeight: 44 }}>
                  <CloseIcon />
                </IconButton>
              </Tooltip>
            </Box>
            {/* On a phone the actions take their own line. */}
            <Box sx={{ display: { xs: 'flex', sm: 'none' }, gap: 1, mt: 1 }}>
              {isPhone && editButton}
              <Button
                variant="outlined"
                size="small"
                startIcon={<DownloadIcon />}
                onClick={openDownloads}
                disabled={!onDownload || !shown}
                aria-haspopup="menu"
                sx={{ minHeight: 44 }}
              >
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
                {(shown.status || shown.calculated) && <MappingStatusLabel status={shown.status} calculated={shown.calculated} concept />}
                {/* Not while something is edited: the link leaves the page. */}
                <HistoryOfLink to={conceptHistoryPath(ontologyId, shown.name)} kind="concept" disabled={editingYaml || mappingEditing} />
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
                onAddRelationship={canEdit ? openYaml : undefined}
                onFindSimilar={onFindSimilar ? () => onFindSimilar(shown) : undefined}
                domainEditor={
                  canAssignDomain ? { domains: domains.list, busy: domainBusy, onAssign: (domain) => void handleAssignDomain(domain), error: domainError } : undefined
                }
              />
            )}
            {shown && tab === 'attributes' && <ConceptAttributesTab detail={shown} valueTypes={valueTypes} />}
            {shown && tab === 'relationships' && (
              <ConceptRelationshipsTab
                detail={shown}
                onOpenConcept={onOpenConcept}
                onAddRelationship={canEdit ? openYaml : undefined}
                onFindSimilar={onFindSimilar ? () => onFindSimilar(shown) : undefined}
              />
            )}
            {shown && tab === 'rules' && <ConceptRulesTab detail={shown} />}
            {shown && tab === 'data' && (
              <ConceptDataTab
                ontologyId={ontologyId}
                semanticModelId={semanticModelId}
                detail={shown}
                mapping={mapping}
                mappingError={mappingError}
                valueTypes={valueTypes}
                mappingName={mappingName}
                semanticModelName={semanticModelName}
                canWrite={canWrite}
                businessOnly={businessOnly}
                onEditMapping={canEdit ? () => setMappingEditing(true) : undefined}
                readOnlyOnPhone={isPhone}
                onOpenPhysical={onOpenPhysical}
                mappingEditor={
                  canEdit && mappingEditing ? (
                    <ConceptMappingEditor
                      ontologyId={ontologyId}
                      detail={shown}
                      mapping={mapping}
                      onCancel={() => setMappingEditing(false)}
                      onSaved={handleMappingSaved}
                      onDirtyChange={onDirtyChange}
                    />
                  ) : null
                }
              />
            )}
            {shown && tab === 'yaml' && (
              <ConceptYamlTab
                ontologyId={ontologyId}
                detail={shown}
                canWrite={canWrite}
                editRequested={editRequested}
                onEditRequestChange={setEditRequested}
                mapping={mapping}
                onSaved={handleConceptSaved}
                onDirtyChange={onDirtyChange}
              />
            )}
          </Box>
        </>
      )}
      {shown && onDownload && (
        <DownloadMenu
          anchorEl={downloadAnchor}
          onClose={() => setDownloadAnchor(null)}
          onChoose={onDownload}
          conceptName={shown.name}
          modelName={modelName}
          semanticModelName={semanticModelName}
          hasSemanticModel={hasSemanticModel}
        />
      )}
      <Snackbar
        open={notice !== null}
        autoHideDuration={5000}
        onClose={() => setNotice(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity="success" variant="filled" onClose={() => setNotice(null)} sx={{ width: '100%' }}>
          {notice}
        </Alert>
      </Snackbar>
    </Drawer>
  );
}

export default ConceptDrawer;
