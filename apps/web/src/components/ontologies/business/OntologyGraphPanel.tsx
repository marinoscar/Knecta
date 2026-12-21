/**
 * The Graph tab of an ontology (BO.9): the Business, Mapping and Physical
 * views behind one view switch, with the view state in the URL
 * (`?view=business|mapping|physical&concept=<name>&tab=<tab>`) so a view can be shared.
 * A selected concept opens the concept drawer (BO.10) beside the graph.
 *
 * Business and Mapping draw the neighbourhood of one concept (BO.7). The
 * default entry is the neighbourhood of the most connected concept, until
 * BO.12 adds Domains. Physical draws the dataset graph of `GET /graph`.
 * Data comes only through `services/businessOntology.ts`.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Box, Button, CircularProgress, FormControlLabel, Switch } from '@mui/material';
import { AutoAwesomeOutlined as SeedIcon, HubOutlined as ConceptIcon } from '@mui/icons-material';
import {
  getBusinessModel,
  getMostConnectedConcept,
  getNeighbourhood,
  listConcepts,
  seedBusinessModel,
} from '../../../services/businessOntology';
import type { BusinessModelSummary, ConceptWriteResult, Neighbourhood } from '../../../services/businessOntology';
import type { GraphNode, OntologyGraph as OntologyGraphData } from '../../../types';
import { EmptyState, ErrorBanner, useConfirm } from '../../../ui';
import type { GraphViewMode } from './GraphToolbar';
import type { NeighbourhoodDepth, UnconnectedShelf } from './BusinessGraph';
import type { MetricGroupSelection } from '../OntologyGraph';
import { attachKpis } from './businessGraphModel';
import { ConceptDrawer } from './ConceptDrawer';
import { mappingDocumentName, parseConceptTab, type ConceptTab } from './conceptDetailModel';
import { download, type DownloadChoice } from './downloads';

// Both graphs pull in the graph library: their own chunk, loaded on first use.
const BusinessGraph = lazy(() => import('./BusinessGraph'));
const OntologyGraph = lazy(() => import('../OntologyGraph').then((m) => ({ default: m.OntologyGraph })));

/** Concepts listed in the "Not connected" shelf before "Show all". */
export const SHELF_SIZE = 5;
/** Cards asked for in one neighbourhood (BO.7 default; the canvas holds at most 150). */
export const NEIGHBOURHOOD_LIMIT = 60;

const VIEWS: GraphViewMode[] = ['business', 'mapping', 'physical'];

export function parseView(value: string | null): GraphViewMode {
  return VIEWS.includes(value as GraphViewMode) ? (value as GraphViewMode) : 'business';
}

export interface OntologyGraphPanelProps {
  ontologyId: string;
  canWrite: boolean;
  /** The dataset graph (Physical view, and KPIs in the business views). */
  graph: OntologyGraphData | null;
  graphLoading?: boolean;
  /** Name of the semantic model, for the concept drawer's Data tab. */
  semanticModelName?: string | null;
  /** The semantic model, for the drawer's "Semantic model" download (BO.11). */
  semanticModelId?: string | null;
  onPhysicalNodeClick?: (node: GraphNode) => void;
  onMetricGroupClick?: (group: MetricGroupSelection) => void;
  /** Physical view: select (and centre) this dataset from outside (the inspector's "Related datasets"). */
  physicalSelectedId?: string | null;
  onPhysicalSelectionChange?: (id: string | null) => void;
}

function Centered({ children }: { children: React.ReactNode }) {
  return <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', p: 2 }}>{children}</Box>;
}

export function OntologyGraphPanel({
  ontologyId,
  canWrite,
  graph,
  graphLoading,
  semanticModelName,
  semanticModelId,
  onPhysicalNodeClick,
  onMetricGroupClick,
  physicalSelectedId,
  onPhysicalSelectionChange,
}: OntologyGraphPanelProps) {
  const [params, setParams] = useSearchParams();
  const view = parseView(params.get('view'));
  const selected = params.get('concept');
  const conceptTab = parseConceptTab(params.get('tab'));

  const [model, setModel] = useState<BusinessModelSummary | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [centre, setCentre] = useState<string | null>(selected);
  const [expand, setExpand] = useState<string | undefined>(undefined);
  const [depth, setDepth] = useState<NeighbourhoodDepth>(1);
  const [hood, setHood] = useState<Neighbourhood | null>(null);
  const [hoodLoading, setHoodLoading] = useState(false);
  const [hoodError, setHoodError] = useState<string | null>(null);
  const [shelf, setShelf] = useState<UnconnectedShelf | null>(null);
  const [showFields, setShowFields] = useState(false);
  const [showMetrics, setShowMetrics] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [hoodKey, setHoodKey] = useState(0);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // Unsaved edits in the drawer's YAML or mapping editor (BO.11): leaving asks first.
  const confirm = useConfirm();
  const dirty = useRef(false);
  const handleDirtyChange = useCallback((value: boolean) => {
    dirty.current = value;
  }, []);
  const guard = useCallback(
    <A extends unknown[]>(fn: (...args: A) => void) =>
      async (...args: A) => {
        if (dirty.current) {
          const leave = await confirm({
            title: 'Discard your changes?',
            body: 'The YAML you edited is not saved. Leaving the editor throws the changes away.',
            confirmLabel: 'Discard changes',
            cancelLabel: 'Keep editing',
            destructive: true,
          });
          if (!leave) return;
          dirty.current = false;
        }
        fn(...args);
      },
    [confirm],
  );

  const updateParams = useCallback(
    (changes: Record<string, string | null>) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(changes)) {
            if (value === null) next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  // The business model record: does this ontology have concepts yet?
  useEffect(() => {
    let cancelled = false;
    setModelError(null);
    getBusinessModel(ontologyId)
      .then((m) => !cancelled && setModel(m))
      .catch((err: unknown) => !cancelled && setModelError(err instanceof Error ? err.message : 'Failed to load the business model'));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, reloadKey]);

  const hasConcepts = !!model && model.exists && model.counts.entityTypes > 0;
  const businessView = view !== 'physical';

  // The centre: the concept in the URL, else the most connected one.
  useEffect(() => {
    if (!businessView || !hasConcepts || centre) return undefined;
    let cancelled = false;
    getMostConnectedConcept(ontologyId)
      .then((name) => !cancelled && setCentre(name))
      .catch((err: unknown) => !cancelled && setHoodError(err instanceof Error ? err.message : 'Failed to load concepts'));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, businessView, hasConcepts, centre]);

  // The neighbourhood of the centre.
  useEffect(() => {
    if (!businessView || !hasConcepts || !centre) return undefined;
    let cancelled = false;
    setHoodLoading(true);
    setHoodError(null);
    getNeighbourhood(ontologyId, centre, { depth, limit: NEIGHBOURHOOD_LIMIT, expand })
      .then((h) => !cancelled && setHood(h))
      .catch((err: unknown) => !cancelled && setHoodError(err instanceof Error ? err.message : 'Failed to load the concept'))
      .finally(() => !cancelled && setHoodLoading(false));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, businessView, hasConcepts, centre, expand, depth, hoodKey]);

  // Concepts not connected to anything (the shelf).
  useEffect(() => {
    if (!businessView || !hasConcepts) return undefined;
    let cancelled = false;
    listConcepts(ontologyId, { connected: false, type: 'entity', sort: 'name', pageSize: SHELF_SIZE })
      .then((page) => !cancelled && setShelf({ total: page.total, items: page.items }))
      .catch(() => !cancelled && setShelf(null)); // the shelf is optional; the graph still works
    return () => {
      cancelled = true;
    };
  }, [ontologyId, businessView, hasConcepts]);

  const handleViewChange = useMemo(() => guard((next: GraphViewMode) => updateParams({ view: next === 'business' ? null : next })), [guard, updateParams]);
  // Clearing the selection also drops the drawer's tab.
  const handleSelect = useMemo(
    () => guard((name: string | null) => updateParams(name === null ? { concept: null, tab: null } : { concept: name })),
    [guard, updateParams],
  );
  const handleTabChange = useMemo(() => guard((tab: ConceptTab) => updateParams({ tab: tab === 'overview' ? null : tab })), [guard, updateParams]);
  const handleCloseDrawer = useMemo(() => guard(() => updateParams({ concept: null, tab: null })), [guard, updateParams]);
  const handleOpenPhysical = useMemo(() => guard(() => updateParams({ view: 'physical', concept: null, tab: null })), [guard, updateParams]);
  // After a save in the drawer: reload the model and the graph, and follow a rename.
  const handleConceptSaved = useCallback(
    (result?: ConceptWriteResult) => {
      dirty.current = false;
      if (result?.renamedFrom) {
        const renamed = result.concept.name;
        setCentre((c) => (c === result.renamedFrom ? renamed : c));
        updateParams({ concept: renamed });
      }
      setHoodKey((k) => k + 1);
    },
    [updateParams],
  );
  const handleDownload = useCallback(
    (choice: DownloadChoice) => {
      setDownloadError(null);
      download(choice, { ontologyId, conceptName: selected, semanticModelId }).catch((err: unknown) =>
        setDownloadError(err instanceof Error ? err.message : 'The download failed'),
      );
    },
    [ontologyId, selected, semanticModelId],
  );
  // Recentring (double tap, "Centre here", the shelf) asks for one neighbourhood at the current depth.
  const handleDepthChange = useCallback((next: NeighbourhoodDepth) => {
    setExpand(undefined);
    setDepth(next);
  }, []);
  const handleRecentre = useMemo(
    () =>
      guard((name: string) => {
        setExpand(undefined);
        setCentre(name);
        updateParams({ concept: name });
      }),
    [guard, updateParams],
  );

  // KPIs of the selected concept, attached through the mapping as on the cards.
  const selectedKpis = useMemo(() => (hood && selected ? (attachKpis(hood.concepts, graph)[selected] ?? []) : []), [hood, graph, selected]);

  const handleSeed = async () => {
    setSeeding(true);
    try {
      await seedBusinessModel(ontologyId);
      setReloadKey((k) => k + 1);
    } catch (err) {
      setModelError(err instanceof Error ? err.message : 'Failed to create the business model');
    } finally {
      setSeeding(false);
    }
  };

  const spinner = (
    <Centered>
      <CircularProgress aria-label="Loading graph" />
    </Centered>
  );

  if (view === 'physical') {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <Box sx={{ flex: 'none', px: 1.5, pt: 0.5 }}>
          <FormControlLabel control={<Switch checked={showFields} onChange={(e) => setShowFields(e.target.checked)} />} label="Show Fields" />
          <FormControlLabel control={<Switch checked={showMetrics} onChange={(e) => setShowMetrics(e.target.checked)} />} label="Show Metrics" />
        </Box>
        <Box sx={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>
          {graphLoading ? (
            spinner
          ) : graph ? (
            <Suspense fallback={spinner}>
              <OntologyGraph
                graph={graph}
                onNodeClick={onPhysicalNodeClick}
                onMetricGroupClick={onMetricGroupClick}
                showFields={showFields}
                showMetrics={showMetrics}
                toolbarProps={{ view, onViewChange: handleViewChange, views: VIEWS }}
                selectedNodeId={physicalSelectedId}
                onSelectionChange={onPhysicalSelectionChange}
              />
            </Suspense>
          ) : (
            <Centered>
              <EmptyState title="No graph data available" />
            </Centered>
          )}
        </Box>
      </Box>
    );
  }

  const physicalButton = (
    <Button onClick={() => handleViewChange('physical')} sx={{ mt: 1 }}>
      Show the Physical view
    </Button>
  );

  if (modelError) {
    return (
      <Box sx={{ p: 2 }}>
        <ErrorBanner error={modelError} onClose={() => setModelError(null)} />
        {physicalButton}
      </Box>
    );
  }
  if (!model) return spinner;

  if (!hasConcepts) {
    return (
      <Centered>
        <Box sx={{ textAlign: 'center' }}>
          <EmptyState
            Icon={ConceptIcon}
            title="No business model yet"
            body={
              canWrite
                ? 'Create a draft from the semantic model: one concept per dataset, its fields as attributes and its joins as relationships. You can then rename and describe them.'
                : 'Nobody has described the business concepts of this ontology yet. The datasets are in the Physical view.'
            }
            action={{
              key: 'seed',
              label: seeding ? 'Creating...' : 'Create from the semantic model',
              Icon: SeedIcon,
              onClick: () => void handleSeed(),
              disabled: seeding,
              hidden: !canWrite,
            }}
          />
          {physicalButton}
        </Box>
      </Centered>
    );
  }

  if (hoodError) {
    return (
      <Box sx={{ p: 2 }}>
        <ErrorBanner error={hoodError} onClose={() => setHoodError(null)} />
        {physicalButton}
      </Box>
    );
  }
  if (!hood || (hoodLoading && hood.center !== centre)) return spinner;

  return (
    <>
      <Suspense fallback={spinner}>
        <BusinessGraph
          neighbourhood={hood}
          view={view}
          onViewChange={handleViewChange}
          physicalGraph={graph}
          selectedConcept={selected}
          onSelectConcept={handleSelect}
          onRecentre={handleRecentre}
          depth={depth}
          onDepthChange={handleDepthChange}
          onExpandGroup={setExpand}
          unconnected={shelf}
        />
      </Suspense>
      <ConceptDrawer
        ontologyId={ontologyId}
        conceptName={selected}
        tab={conceptTab}
        onTabChange={handleTabChange}
        onClose={handleCloseDrawer}
        onOpenConcept={handleRecentre}
        canWrite={canWrite}
        kpis={selectedKpis}
        mappingName={model.exists ? mappingDocumentName(model.name) : null}
        semanticModelName={semanticModelName}
        onOpenPhysical={handleOpenPhysical}
        onDownload={handleDownload}
        modelName={model.exists ? model.name : null}
        hasSemanticModel={!!semanticModelId}
        onConceptSaved={handleConceptSaved}
        onDirtyChange={handleDirtyChange}
      />
      {downloadError && (
        <Box sx={{ position: 'absolute', left: 16, right: 16, bottom: 16, zIndex: 2 }}>
          <ErrorBanner error={downloadError} onClose={() => setDownloadError(null)} />
        </Box>
      )}
    </>
  );
}
