/**
 * The Graph tab of an ontology (BO.9): the Business, Mapping and Physical
 * views behind one view switch, with the view state in the URL
 * (`?view=business|mapping|physical&concept=<name>&tab=<tab>`) so a view can be shared.
 * A selected concept opens the concept drawer (BO.10) beside the graph.
 *
 * Business and Mapping start from an entry (BO.12, `?entry=`): Domains (the
 * default past 60 concepts), Explore (the neighbourhood of one concept, BO.7,
 * with search by meaning), Browse (the "kind of" tree and the concept table)
 * or the Overview (every concept at once). Each entry keeps its state in the
 * URL: Explore `centre`, `depth`, `limit`, `domain`, `q`, `rel`; Browse
 * `bdomain`, `filter`, `bq`, `page`, `kind`; the Overview `arrange`
 * (domain, flow, grid) and `show` (dots, names, attributes), each left out
 * at its default (#512). Physical draws the dataset graph
 * (`PhysicalGraphView`), whose data is loaded when a view needs it (#698,
 * `usePhysicalGraph`). The business data comes only through `services/businessOntology.ts`.
 *
 * Domains are edited in three places (SMQ.21, `ontologies:write`): the
 * drawer's Domain fact, Browse's "Assign domain…" and the Domains view. After
 * such a write the slices on screen are read again in place (summary,
 * overview, the neighbourhood, the Browse page) and the open drawer reloads.
 *
 * While entity concepts have no mapping (#508; the summary's status counts),
 * a user with `ontologies:write` sees "N concepts are not mapped to data"
 * above the view, with "Map from the semantic model"
 * (`UnmappedConceptsNotice`). After it maps a concept the same slices are read
 * again. Not shown in full screen.
 *
 * The same place says when the model is above the API's safety limit or links
 * of the view were left out (`LayerNotice`, #699).
 *
 * With `ontologies:write`, "New concept" in the toolbar and "Edit" in the
 * drawer open the concept form (BF.4, `conceptForm/`). Anything inside the
 * panel can open it with `useConceptForm()`.
 *
 * On a phone (below `sm`, BO.15) the tab opens on Browse, the list, with a
 * "Show graph" action; Domains is a list of domains; the drawer covers the
 * screen and its editors are read-only.
 *
 * Full screen (#467, `GraphFullscreenFrame`): the panel can cover the window
 * with only the graph and its tools. It is not in the URL, and the panel does
 * not remount, so every view keeps its state on the way in and out.
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Box, Button, CircularProgress, Link, Typography } from '@mui/material';
import {
  Add as AddIcon,
  AutoAwesomeOutlined as SeedIcon,
  HubOutlined as ConceptIcon,
  ScatterPlotOutlined as OverviewIcon,
  TableChartOutlined as WorkbookIcon,
} from '@mui/icons-material';
import {
  UNASSIGNED_DOMAIN,
  getBusinessModel,
  getBusinessOverview,
  getBusinessSummary,
  getMostConnectedConcept,
  getNeighbourhood,
  listConcepts,
  seedBusinessModel,
} from '../../../services/businessOntology';
import type {
  BusinessModelSummary,
  BusinessOverview,
  BusinessSearchResult,
  BusinessSummary,
  ConceptWriteResult,
  Neighbourhood,
} from '../../../services/businessOntology';
import type { OntologyGraphOverview } from '../../../types';
import { downloadExcelTemplate, ontologyExcelRoutes } from '../../../services/excelWorkbooks';
import { errorText, TEMPLATE_EXAMPLES } from '../../excel/excelText';
import { EmptyState, ErrorBanner, useBreakpoint, useConfirm } from '../../../ui';
import type { GraphEntry, GraphViewMode, ToolbarAction } from './GraphToolbar';
import { BusinessSearchField } from './BusinessSearchField';
import type { ScaleToolbarProps } from './DomainsView';
import { parseBrowseFlag } from './browseModel';
import type { BrowseState } from './browseModel';
import { EXPLORE_LIMIT_STEP, parseDepth, parseLimit } from './exploreModel';
import { DEFAULT_ARRANGE, defaultShow, parseArrange, parseShow } from './overviewLayout';
import type { OverviewArrange, OverviewShow } from './overviewLayout';
import type { ExploreDepth } from './exploreModel';
import type { UnconnectedShelf } from './BusinessGraph';
import { usePhysicalGraph } from '../../../hooks/usePhysicalGraph';
import { attachKpis } from './businessGraphModel';
import { useDomainEditing } from './domains/useDomainEditing';
import { ConceptDrawer } from './ConceptDrawer';
import { ConceptFormProvider, useConceptForm } from './conceptForm/ConceptFormProvider';
import type { ConceptFormSaved } from './conceptForm/ConceptFormDrawer';
import { mappingDocumentName, parseConceptTab, type ConceptTab } from './conceptDetailModel';
import { download, type DownloadChoice } from './downloads';
import { LayerNotice, neighbourhoodLinksCut, overviewLinksCut } from './LayerNotice';
import { GraphFullscreenFrame } from './GraphFullscreenFrame';
import { useGraphFullscreenContext } from './graphFullscreen';
import { WaitsForData } from '../businessOnly';
import { DataSteps } from '../DataSteps';
import { GraphToolbar } from './GraphToolbar';
import { UnmappedConceptsNotice } from './UnmappedConceptsNotice';

// Both graphs pull in the graph library: their own chunk, loaded on first use.
// The scale views (BO.12) are chunks of their own as well.
const ExploreView = lazy(() => import('./ExploreView'));
const DomainsView = lazy(() => import('./DomainsView'));
const OverviewView = lazy(() => import('./OverviewView'));
const BrowseView = lazy(() => import('./BrowseView'));
const PhysicalGraphView = lazy(() => import('../PhysicalGraphView'));

/** Concepts listed in the "Not connected" shelf before "Show all". */
export const SHELF_SIZE = 5;
/** Cards asked for in one neighbourhood (BO.7 default; the canvas holds at most 150). */
export const NEIGHBOURHOOD_LIMIT = EXPLORE_LIMIT_STEP;
/** Past this many concepts the Graph tab opens on Domains instead of Explore. */
export const DOMAINS_DEFAULT_THRESHOLD = 60;

const ENTRIES: GraphEntry[] = ['domains', 'explore', 'browse', 'overview'];

/** The entry in the URL, else the default: Browse on a phone, else by the ontology's size. */
export function parseEntry(value: string | null, conceptCount: number, isPhone = false, onlyDomains = false): GraphEntry {
  if (ENTRIES.includes(value as GraphEntry)) return value as GraphEntry;
  // Domains but no concept yet (#1292): the domains are what there is to see, on a phone too.
  if (onlyDomains) return 'domains';
  if (isPhone) return 'browse';
  return conceptCount > DOMAINS_DEFAULT_THRESHOLD ? 'domains' : 'explore';
}

const VIEWS: GraphViewMode[] = ['business', 'mapping', 'physical'];

export function parseView(value: string | null): GraphViewMode {
  return VIEWS.includes(value as GraphViewMode) ? (value as GraphViewMode) : 'business';
}

export interface OntologyGraphPanelProps {
  ontologyId: string;
  canWrite: boolean;
  /** The person may also read semantic models: concepts without data lead to the matching screen (#1237). */
  canConnect?: boolean;
  /** Name of the semantic model, for the concept drawer's Data tab. */
  semanticModelName?: string | null;
  /** The semantic model, for the drawer's "Semantic model" download (BO.11). */
  semanticModelId?: string | null;
  /** "Start from Excel", offered while the ontology has no concepts and may be imported into (#1267). */
  onStartFromExcel?: () => void;
  /** Told after a write here that can change the concepts or their links. */
  onConceptsChanged?: () => void;
  /** Size of the data graph, shown in the Physical view (#1508). */
  graphCounts?: { nodes: number; relationships: number };
  /** Shown first in the full-screen toolbar. */
  ontologyName?: string;
  /** Told the overview of the dataset graph when a view has loaded it. */
  onDatasetOverview?: (overview: OntologyGraphOverview) => void;
  /** Told when full screen starts or ends (the page hides its header and tabs). */
  onFullscreenChange?: (active: boolean) => void;
  /**
   * The height in px of the notice above the view (#508), 0 without one: the page
   * grows its panel by it, so the view keeps the height it has without the notice.
   */
  onNoticeHeightChange?: (height: number) => void;
  /** Opens the choice of a semantic model, from the steps of an ontology without one (#1507). */
  onChooseModel?: () => void;
  /** Named in those steps to a person who cannot choose one. */
  ownerName?: string | null;
  /** The person closed the steps (on a phone) for this visit. */
  stepsClosed?: boolean;
  onCloseSteps?: () => void;
  /** The height in px the steps need when there is no graph below them, else 0. */
  onContentHeightChange?: (height: number) => void;
}

function Centered({ children }: { children: React.ReactNode }) {
  return <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', p: 2 }}>{children}</Box>;
}

export function OntologyGraphPanel({ ontologyName, onFullscreenChange, ...props }: OntologyGraphPanelProps) {
  const [params] = useSearchParams();
  // The concept drawer is open (business views): the floating tools keep clear of it.
  const drawerOpen = !!params.get('concept') && parseView(params.get('view')) !== 'physical';
  return (
    <GraphFullscreenFrame ontologyName={ontologyName} drawerOpen={drawerOpen} onActiveChange={onFullscreenChange}>
      <ConceptFormProvider ontologyId={props.ontologyId}>
        <GraphPanelBody {...props} />
      </ConceptFormProvider>
    </GraphFullscreenFrame>
  );
}

function GraphPanelBody({
  ontologyId,
  canWrite,
  canConnect,
  semanticModelName,
  semanticModelId,
  onStartFromExcel,
  onConceptsChanged,
  graphCounts,
  onDatasetOverview,
  onNoticeHeightChange,
  onChooseModel,
  ownerName,
  stepsClosed,
  onCloseSteps,
  onContentHeightChange,
}: Omit<OntologyGraphPanelProps, 'ontologyName' | 'onFullscreenChange'>) {
  const [params, setParams] = useSearchParams();
  const { isPhone } = useBreakpoint();
  const view = parseView(params.get('view'));
  // No semantic model (#1229): nothing is asked about data, and the views of data say that they wait.
  const businessOnly = semanticModelId === null;
  const selected = params.get('concept');
  const conceptTab = parseConceptTab(params.get('tab'));

  const [model, setModel] = useState<BusinessModelSummary | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  // Explore's centre: the URL's, else the concept in the URL, else the most connected one.
  const centreParam = params.get('centre') ?? selected;
  /** undefined until asked; null when there is no concept to centre on. */
  const [defaultCentre, setDefaultCentre] = useState<string | null | undefined>(undefined);
  const centre = centreParam ?? defaultCentre ?? null;
  const depth = parseDepth(params.get('depth'));
  const limit = parseLimit(params.get('limit'));
  const domainFilter = params.get('domain');
  const q = params.get('q') ?? '';
  const highlight = params.get('rel');
  const [summary, setSummary] = useState<BusinessSummary | null>(null);
  const [overview, setOverview] = useState<BusinessOverview | null>(null);
  const [sliceError, setSliceError] = useState<string | null>(null);
  const [expand, setExpand] = useState<string | undefined>(undefined);
  const [hood, setHood] = useState<Neighbourhood | null>(null);
  const [hoodLoading, setHoodLoading] = useState(false);
  const [hoodError, setHoodError] = useState<string | null>(null);
  const [shelf, setShelf] = useState<UnconnectedShelf | null>(null);
  const [showFields, setShowFields] = useState(false);
  const [showMetrics, setShowMetrics] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);
  const [hoodKey, setHoodKey] = useState(0);
  // Bumped after a write that can change a domain: the slices on screen are read again, in place.
  const [slicesKey, setSlicesKey] = useState(0);
  const summaryKey = useRef(0);
  const overviewKey = useRef(0);
  const conceptsChanged = useRef(onConceptsChanged);
  conceptsChanged.current = onConceptsChanged;
  useEffect(() => {
    if (slicesKey > 0) conceptsChanged.current?.();
  }, [slicesKey]);
  // Bumped after a domain write outside the drawer: the open drawer loads its concept again.
  const [drawerKey, setDrawerKey] = useState(0);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState<string | null>(null);
  const downloadTemplate = () => {
    setTemplateError(null);
    downloadExcelTemplate(ontologyExcelRoutes(ontologyId)).catch((err: unknown) => setTemplateError(errorText(err)));
  };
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
  const conceptCount = model?.counts.entityTypes ?? 0;
  /** Domains, and no concept in them yet (#1292). */
  const domainsOnly = !!model && !hasConcepts && (model.counts.domains ?? 0) > 0;
  const entry = parseEntry(params.get('entry'), conceptCount, isPhone, domainsOnly);
  const exploring = businessView && hasConcepts && entry === 'explore';
  // The dataset graph: its overview gives the concept cards their KPIs, the rest waits for the Physical view.
  const physical = usePhysicalGraph({ ontologyId, needsOverview: exploring && !businessOnly, physical: !businessView && !businessOnly });
  const datasetOverview = physical.overview;
  useEffect(() => {
    if (datasetOverview) onDatasetOverview?.(datasetOverview);
  }, [datasetOverview, onDatasetOverview]);
  const [kpiErrorClosed, setKpiErrorClosed] = useState(false);

  // The default centre: the most connected concept (of the domain, when filtered).
  useEffect(() => {
    if (!exploring || centreParam) return undefined;
    let cancelled = false;
    setDefaultCentre(undefined);
    getMostConnectedConcept(ontologyId, domainFilter ?? undefined)
      .then((name) => !cancelled && setDefaultCentre(name))
      .catch((err: unknown) => !cancelled && setHoodError(err instanceof Error ? err.message : 'Failed to load concepts'));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, exploring, centreParam, domainFilter]);

  // The neighbourhood of the centre.
  useEffect(() => {
    if (!exploring || !centre) return undefined;
    let cancelled = false;
    setHoodLoading(true);
    setHoodError(null);
    getNeighbourhood(ontologyId, centre, { depth, limit, expand })
      .then((h) => !cancelled && setHood(h))
      .catch((err: unknown) => !cancelled && setHoodError(err instanceof Error ? err.message : 'Failed to load the concept'))
      .finally(() => !cancelled && setHoodLoading(false));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, exploring, centre, expand, depth, limit, hoodKey]);

  // The summary: Domains draws it, Browse counts its filter chips with it, and its status
  // counts tell a user who can write how many concepts have no mapping (#508).
  const needsSummary = businessView && ((domainsOnly && entry === 'domains') || (hasConcepts && (entry === 'domains' || entry === 'browse' || canWrite)));
  useEffect(() => {
    if (!needsSummary || (summary && summaryKey.current === slicesKey)) return undefined;
    let cancelled = false;
    getBusinessSummary(ontologyId)
      .then((s) => {
        if (cancelled) return;
        summaryKey.current = slicesKey;
        setSummary(s);
      })
      .catch((err: unknown) => !cancelled && entry === 'domains' && setSliceError(err instanceof Error ? err.message : 'Failed to load the domains'));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, needsSummary, summary, entry, slicesKey]);

  // The overview: every concept as a dot.
  const needsOverview = businessView && hasConcepts && entry === 'overview';
  useEffect(() => {
    if (!needsOverview || (overview && overviewKey.current === slicesKey)) return undefined;
    let cancelled = false;
    getBusinessOverview(ontologyId)
      .then((o) => {
        if (cancelled) return;
        overviewKey.current = slicesKey;
        setOverview(o);
      })
      .catch((err: unknown) => !cancelled && setSliceError(err instanceof Error ? err.message : 'Failed to load the overview'));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, needsOverview, overview, slicesKey]);

  // Concepts not connected to anything (the shelf).
  useEffect(() => {
    if (!exploring) return undefined;
    let cancelled = false;
    listConcepts(ontologyId, { connected: false, type: 'entity', sort: 'name', pageSize: SHELF_SIZE })
      .then((page) => !cancelled && setShelf({ total: page.total, items: page.items }))
      .catch(() => !cancelled && setShelf(null)); // the shelf is optional; the graph still works
    return () => {
      cancelled = true;
    };
  }, [ontologyId, exploring, slicesKey]);

  const handleViewChange = useMemo(() => guard((next: GraphViewMode) => updateParams({ view: next === 'business' ? null : next })), [guard, updateParams]);
  // Clearing the selection also drops the drawer's tab. Selecting never recentres: while the
  // centre comes from `concept` or the default, it is pinned in the URL first.
  const handleSelect = useMemo(
    () =>
      guard((name: string | null) => {
        const pin: Record<string, string> = !params.get('centre') && centre ? { centre } : {};
        updateParams(name === null ? { ...pin, concept: null, tab: null } : { ...pin, concept: name });
      }),
    [guard, updateParams, params, centre],
  );
  const handleTabChange = useMemo(() => guard((tab: ConceptTab) => updateParams({ tab: tab === 'overview' ? null : tab })), [guard, updateParams]);
  const handleCloseDrawer = useMemo(() => guard(() => updateParams({ concept: null, tab: null })), [guard, updateParams]);
  const handleOpenPhysical = useMemo(() => guard(() => updateParams({ view: 'physical', concept: null, tab: null })), [guard, updateParams]);
  // After a save in the drawer: reload the neighbourhood, and follow a rename (the selected
  // concept and, when it was the centre, the centre too).
  const handleConceptSaved = useCallback(
    (result?: ConceptWriteResult) => {
      dirty.current = false;
      const renamedFrom = result?.renamedFrom;
      if (renamedFrom) {
        const renamed = result.concept.name;
        setDefaultCentre((c) => (c === renamedFrom ? renamed : c));
        setParams(
          (prev) => {
            const next = new URLSearchParams(prev);
            next.set('concept', renamed);
            if (next.get('centre') === renamedFrom) next.set('centre', renamed);
            return next;
          },
          { replace: true },
        );
      }
      setHoodKey((k) => k + 1);
      // The YAML can change the domain: the domain slices follow.
      setSlicesKey((k) => k + 1);
    },
    [setParams],
  );
  // The concept form saved (BF.4): everything on screen follows, and the concept is shown.
  const handleFormSaved = ({ concept, created, renamedFrom, another }: ConceptFormSaved) => {
    setReloadKey((k) => k + 1);
    setHoodKey((k) => k + 1);
    setSlicesKey((k) => k + 1);
    setDrawerKey((k) => k + 1);
    if (another) return;
    if (renamedFrom) setDefaultCentre((c) => (c === renamedFrom ? concept.name : c));
    const recentre = created ? entry === 'explore' : !!renamedFrom && params.get('centre') === renamedFrom;
    updateParams({ concept: concept.name, ...(created ? { tab: null, rel: null } : {}), ...(recentre ? { centre: concept.name } : {}) });
  };
  const { openNew: openNewConcept, openEdit: openConceptForm } = useConceptForm({
    onSaved: handleFormSaved,
    onOpenYaml: (name) => updateParams({ concept: name, tab: 'yaml' }),
  });
  // A domain changed in the drawer: the slices follow; the drawer reloads itself.
  const handleDrawerDomainChanged = useCallback(() => {
    setReloadKey((k) => k + 1);
    setHoodKey((k) => k + 1);
    setSlicesKey((k) => k + 1);
  }, []);
  // A domain changed in Browse or the Domains view: the model's counts, the slices and the open drawer follow.
  const handleDomainsChanged = useCallback(() => {
    setReloadKey((k) => k + 1);
    setHoodKey((k) => k + 1);
    setSlicesKey((k) => k + 1);
    setDrawerKey((k) => k + 1);
  }, []);
  // "Add domain" on an ontology with neither concept nor domain (#1292).
  const firstDomain = useDomainEditing({ ontologyId, canWrite: canWrite && businessOnly && !!model && !hasConcepts && !domainsOnly, onChanged: handleDomainsChanged });
  // "Map from the semantic model" mapped concepts (#508): the model record, the slices and the drawer follow.
  const handleMapped = useCallback(() => {
    setReloadKey((k) => k + 1);
    setHoodKey((k) => k + 1);
    setSlicesKey((k) => k + 1);
    setDrawerKey((k) => k + 1);
  }, []);
  const fullscreen = useGraphFullscreenContext()?.active ?? false;
  // The notice's slot is measured and told to the page, which grows the panel by it.
  const [noticeSlot, setNoticeSlot] = useState<HTMLElement | null>(null);
  const noticeHeightRef = useRef(onNoticeHeightChange);
  noticeHeightRef.current = onNoticeHeightChange;
  useEffect(() => {
    if (!noticeSlot) return undefined;
    const report = () => noticeHeightRef.current?.(Math.ceil(noticeSlot.getBoundingClientRect().height));
    report();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(report);
    observer?.observe(noticeSlot);
    return () => {
      observer?.disconnect();
      noticeHeightRef.current?.(0);
    };
  }, [noticeSlot]);
  // The steps of an ontology without a concept are all there is: the page makes room for them.
  const [stepsBox, setStepsBox] = useState<HTMLElement | null>(null);
  const contentHeightRef = useRef(onContentHeightChange);
  contentHeightRef.current = onContentHeightChange;
  useEffect(() => {
    if (!stepsBox) return undefined;
    // With the 1px border of the panel around it, so it needs no scroll bar of its own.
    const report = () => contentHeightRef.current?.(Math.ceil(stepsBox.getBoundingClientRect().height) + 2);
    report();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(report);
    observer?.observe(stepsBox);
    return () => {
      observer?.disconnect();
      contentHeightRef.current?.(0);
    };
  }, [stepsBox]);
  // Full screen is for the graph; on a phone the person can close the steps.
  const showSteps = businessOnly && !fullscreen && !(isPhone && stepsClosed);
  const stepsProps = { canConnect, onChooseModel, ownerName, onClose: isPhone ? onCloseSteps : undefined };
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
  const handleRecentre = useMemo(
    () =>
      guard((name: string) => {
        setExpand(undefined);
        updateParams({ centre: name, concept: name, rel: null });
      }),
    [guard, updateParams],
  );

  // --- BO.12: entries, search and the scale views ---------------------------------
  const handleEntryChange = useMemo(() => guard((next: GraphEntry) => updateParams({ entry: next })), [guard, updateParams]);
  const handleSearch = useCallback(
    (text: string) => updateParams(text ? { q: text, entry: 'explore' } : { q: null, rel: null }),
    [updateParams],
  );
  const handlePickResult = useMemo(
    () => guard((result: BusinessSearchResult) => {
      if (!result.concept) return;
      setExpand(undefined);
      updateParams({
        entry: 'explore',
        centre: result.concept,
        concept: result.concept,
        rel: result.type === 'relationship' ? result.key : null,
        domain: null,
        limit: null,
      });
    }),
    [guard, updateParams],
  );
  const handleOpenDomain = useMemo(
    () => guard((domain: string) => {
      // "Unassigned" is not a domain to explore: its concepts are a list in Browse.
      if (domain === UNASSIGNED_DOMAIN) {
        updateParams({ entry: 'browse', bdomain: UNASSIGNED_DOMAIN, filter: null, bq: null, page: null, kind: null });
        return;
      }
      setExpand(undefined);
      setDefaultCentre(undefined);
      updateParams({ entry: 'explore', domain, centre: null, concept: null, rel: null, limit: null });
    }),
    [guard, updateParams],
  );
  const handleOpenFromOverview = useMemo(
    () => guard((name: string) => {
      setExpand(undefined);
      updateParams({ entry: 'explore', centre: name, concept: name, domain: null, rel: null, limit: null });
    }),
    [guard, updateParams],
  );
  // The Overview's arrangement and detail (#512): in the URL, left out at their defaults.
  const overviewCount = overview?.names.length ?? conceptCount;
  const overviewArrange = parseArrange(params.get('arrange'));
  const overviewShow = parseShow(params.get('show'), overviewCount);
  const handleArrangeChange = useCallback(
    (next: OverviewArrange) => updateParams({ arrange: next === DEFAULT_ARRANGE ? null : next }),
    [updateParams],
  );
  const handleShowChange = useCallback(
    (next: OverviewShow) => updateParams({ show: next === defaultShow(overviewCount) ? null : next }),
    [updateParams, overviewCount],
  );
  const handleDepthChange = useCallback(
    (next: ExploreDepth) => {
      setExpand(undefined);
      updateParams({ depth: next === 1 ? null : String(next), limit: null });
    },
    [updateParams],
  );
  const handleShowMore = useCallback((next: number) => updateParams({ limit: String(next) }), [updateParams]);
  const handleShowAllUnconnected = useCallback(
    () => updateParams({ entry: 'browse', filter: 'unconnected', bdomain: null, bq: null, page: null, kind: null }),
    [updateParams],
  );
  const browseState: BrowseState = {
    domain: params.get('bdomain'),
    flag: parseBrowseFlag(params.get('filter')),
    q: params.get('bq') ?? '',
    page: Math.max(1, Math.floor(Number(params.get('page'))) || 1),
    kind: params.get('kind'),
  };
  const handleBrowseChange = useCallback(
    (changes: Partial<BrowseState>) => {
      const next: Record<string, string | null> = {};
      if ('domain' in changes) next.bdomain = changes.domain ?? null;
      if ('flag' in changes) next.filter = changes.flag ?? null;
      if ('q' in changes) next.bq = changes.q || null;
      if ('page' in changes) next.page = changes.page && changes.page > 1 ? String(changes.page) : null;
      if ('kind' in changes) next.kind = changes.kind ?? null;
      updateParams(next);
    },
    [updateParams],
  );
  const searchField = <BusinessSearchField value={q} onSearch={handleSearch} />;
  const newConcept: ToolbarAction[] = canWrite ? [{ key: 'new-concept', label: 'New concept', Icon: AddIcon, onClick: guard(openNewConcept), prominent: true }] : [];
  const toolbarProps: ScaleToolbarProps = {
    view,
    onViewChange: handleViewChange,
    entry,
    onEntryChange: handleEntryChange,
    availableEntries: ['domains', 'explore', 'browse'],
    search: searchField,
    actions: [
      ...(entry === 'overview' ? [] : [{ key: 'overview', label: 'Show every concept', Icon: OverviewIcon, onClick: () => handleEntryChange('overview') }]),
      ...newConcept,
    ],
  };

  // KPIs of the selected concept, attached through the mapping as on the cards.
  const selectedKpis = useMemo(() => (hood && selected ? (attachKpis(hood.concepts, physical.overview)[selected] ?? []) : []), [hood, physical.overview, selected]);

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

  /** A view of an ontology without data that is not drawn yet, under the view switch. */
  const waiting = (content: ReactNode) => (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <GraphToolbar view={view} onViewChange={handleViewChange} views={VIEWS} search={null} />
      <Box sx={{ flex: '1 1 0', minHeight: 0, overflow: 'auto' }}>
        <Centered>{content}</Centered>
      </Box>
    </Box>
  );
  // Without a semantic model every concept is without data: that is no reason to mark a domain (#1229).
  // Memoized: the Domains view reads the domains again when its summary changes.
  const domainsSummary = useMemo(
    () => (businessOnly && summary ? { ...summary, domains: summary.domains.map((d) => ({ ...d, attention: { ...d.attention, none: 0 } })) } : summary),
    [businessOnly, summary],
  );

  if (businessOnly && view !== 'business') return waiting(<WaitsForData area={view} />);

  if (view === 'physical') {
    return (
      <Suspense fallback={spinner}>
        <PhysicalGraphView
          ontologyId={ontologyId}
          semanticModelId={semanticModelId}
          physical={physical}
          showFields={showFields}
          onShowFieldsChange={setShowFields}
          showMetrics={showMetrics}
          onShowMetricsChange={setShowMetrics}
          toolbarProps={{ view, onViewChange: handleViewChange, views: VIEWS }}
          graphCounts={graphCounts}
        />
      </Suspense>
    );
  }

  const physicalButton = businessOnly ? null : (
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

  const startFromExcel = { key: 'excel', label: 'Start from Excel', Icon: WorkbookIcon, onClick: onStartFromExcel, hidden: !canWrite || !onStartFromExcel };
  const templateLink =
    canWrite && onStartFromExcel ? (
      <>
        <Link component="button" type="button" variant="body2" onClick={downloadTemplate} sx={{ minHeight: 44 }}>
          Download a blank template
        </Link>
        <Typography variant="body2" color="text.secondary">
          {TEMPLATE_EXAMPLES}
        </Typography>
        <ErrorBanner error={templateError} onClose={() => setTemplateError(null)} />
      </>
    ) : undefined;

  const emptyText = canWrite
    ? 'Start with the areas of your business, or write the first concept. You can do both in Excel with your team. No data is needed.'
    : 'Nobody has added business concepts to this ontology yet.';
  /** The ways to add the first concept, inside step 1 (#1507). */
  const describeActions = (empty: boolean) =>
    canWrite ? (
      <>
        <Button variant="contained" startIcon={<AddIcon />} onClick={() => openNewConcept()} sx={{ minHeight: 44 }}>
          {/* With domains the toolbar below has "New concept": not the same name twice. */}
          {empty ? 'New concept' : 'Write the first concept'}
        </Button>
        {empty && (
          <Button variant="outlined" startIcon={<AddIcon />} onClick={firstDomain.add} sx={{ minHeight: 44 }}>
            Add domain
          </Button>
        )}
        {onStartFromExcel && (
          <Button variant="outlined" startIcon={<WorkbookIcon />} onClick={onStartFromExcel} sx={{ minHeight: 44 }}>
            Start from Excel
          </Button>
        )}
        {templateLink && <Box sx={{ flexBasis: '100%' }}>{templateLink}</Box>}
      </>
    ) : undefined;

  if (!hasConcepts && !domainsOnly && businessOnly) {
    if (showSteps) {
      return (
        <>
          <Box sx={{ height: '100%', overflow: 'auto' }}>
            <Box ref={setStepsBox}>
              <GraphToolbar view={view} onViewChange={handleViewChange} views={VIEWS} search={null} />
              <Box sx={{ p: { xs: 1, sm: 1.5 } }}>
                <DataSteps concepts={0} describe={{ text: emptyText, actions: describeActions(true) }} {...stepsProps} />
              </Box>
            </Box>
          </Box>
          {firstDomain.overlays}
        </>
      );
    }
    return (
      <>
        {waiting(
          <EmptyState
            Icon={ConceptIcon}
            title="No concepts yet"
            body={emptyText}
            action={{ key: 'new-concept', label: 'New concept', Icon: AddIcon, onClick: openNewConcept, hidden: !canWrite }}
            secondary={[{ key: 'add-domain', label: 'Add domain', Icon: AddIcon, onClick: firstDomain.add, hidden: !canWrite }, startFromExcel]}
            footer={templateLink}
          />,
        )}
        {firstDomain.overlays}
      </>
    );
  }

  if (!hasConcepts && !domainsOnly) {
    return (
      <Centered>
        <Box sx={{ textAlign: 'center' }}>
          <EmptyState
            Icon={ConceptIcon}
            title="No business model yet"
            body={
              canWrite
                ? 'Create a draft from the semantic model: one concept per table, its fields as attributes and its joins as relationships. You can then rename and describe them.'
                : 'Nobody has described the business concepts of this ontology yet. The tables are in the Physical view.'
            }
            action={{
              key: 'seed',
              label: seeding ? 'Creating...' : 'Create from the semantic model',
              Icon: SeedIcon,
              onClick: () => void handleSeed(),
              disabled: seeding,
              hidden: !canWrite,
            }}
            secondary={startFromExcel}
            footer={templateLink}
          />
          {physicalButton}
        </Box>
      </Centered>
    );
  }

  if (sliceError) {
    return (
      <Box sx={{ p: 2 }}>
        <ErrorBanner error={sliceError} onClose={() => setSliceError(null)} />
        <Button onClick={() => handleEntryChange('browse')} sx={{ mt: 1 }}>
          Browse the concepts as a list
        </Button>
      </Box>
    );
  }

  // Concepts without a mapping (#508): the notice sits above the view, which keeps the rest of the height.
  // The frame is the same with and without a notice, so the view below never remounts.
  const unmapped = canWrite && !businessOnly && !fullscreen ? (summary?.status.none ?? 0) : 0;
  // Every slice says whether the layer was cut (#699): the one on screen, or another until it is here.
  const slice = (entry === 'explore' ? hood : entry === 'overview' ? overview : null) ?? summary ?? hood ?? overview;
  const linksCut = entry === 'explore' ? neighbourhoodLinksCut(hood) : entry === 'overview' ? overviewLinksCut(overview) : null;
  const frame = (content: ReactNode) => (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Box
        ref={setNoticeSlot}
        data-testid="graph-notice-slot"
        sx={{ flex: 'none', display: fullscreen ? 'none' : 'block', '&:not(:empty)': { px: { xs: 1, sm: 1.5 }, pt: { xs: 1, sm: 1.5 } }, '& > * + *': { mt: 1 } }}
      >
        {showSteps && (
          <DataSteps
            concepts={conceptCount}
            emptyTitle="Your business has no concepts yet"
            describe={{ text: 'Write the first concept in one of your domains.', actions: describeActions(false) }}
            {...stepsProps}
          />
        )}
        <LayerNotice slice={slice} linksCut={linksCut} />
        {canWrite && !businessOnly && <UnmappedConceptsNotice ontologyId={ontologyId} canConnect={canConnect} unmapped={unmapped} onMapped={handleMapped} />}
      </Box>
      <Box sx={{ flex: '1 1 0', minHeight: 0, position: 'relative' }}>
        <Box sx={{ position: 'absolute', inset: 0 }}>{content}</Box>
      </Box>
    </Box>
  );

  // The concept drawer (BO.10) opens for `?concept=` on every entry: Explore cards, Browse rows.
  const drawer = (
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
      onOpenPhysical={businessOnly ? undefined : handleOpenPhysical}
      onDownload={handleDownload}
      modelName={model.exists ? model.name : null}
      hasSemanticModel={!!semanticModelId}
      semanticModelId={semanticModelId}
      businessOnly={businessOnly}
      onConceptSaved={handleConceptSaved}
      onDirtyChange={handleDirtyChange}
      onDomainChanged={handleDrawerDomainChanged}
      reloadKey={drawerKey}
      onEdit={(concept) => openConceptForm(concept.name, concept.status)}
    />
  );
  const downloadBanner = downloadError && (
    <Box sx={{ position: 'absolute', left: 16, right: 16, bottom: 16, zIndex: 2 }}>
      <ErrorBanner error={downloadError} onClose={() => setDownloadError(null)} />
    </Box>
  );

  // The graph works without its KPIs, but does not leave them out silently.
  const kpiBanner = physical.error && !physical.overview && !kpiErrorClosed && (
    <Box sx={{ position: 'absolute', left: 16, right: 16, bottom: 16, zIndex: 2 }}>
      <ErrorBanner error="Couldn't load the KPIs of the concepts." onRetry={physical.retry} onClose={() => setKpiErrorClosed(true)} />
    </Box>
  );

  const renderEntry = (): ReactNode => {
    if (domainsOnly && entry !== 'domains') {
      return (
        <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
          <GraphToolbar {...toolbarProps} search={null} actions={[]} />
          <Box sx={{ flex: '1 1 0', minHeight: 0, overflow: 'auto' }}>
            <Centered>
              <EmptyState
                Icon={ConceptIcon}
                title="No concepts yet"
                body={canWrite ? 'Write the first concept in one of your domains.' : 'Nobody has added business concepts to this ontology yet.'}
                action={{ key: 'new-concept', label: 'New concept', Icon: AddIcon, onClick: openNewConcept, hidden: !canWrite }}
              />
            </Centered>
          </Box>
        </Box>
      );
    }
    if (entry === 'domains') {
      return (
        <>
          <Suspense fallback={spinner}>
            {domainsSummary ? (
              <DomainsView
                summary={domainsSummary}
                onOpenDomain={handleOpenDomain}
                toolbarProps={toolbarProps}
                ontologyId={ontologyId}
                canWrite={canWrite}
                semanticModelId={semanticModelId}
                onDomainsChanged={handleDomainsChanged}
                onNewConcept={canWrite ? guard(openNewConcept) : undefined}
              />
            ) : (
              spinner
            )}
          </Suspense>
          {drawer}
          {downloadBanner}
        </>
      );
    }
    if (entry === 'overview') {
      return (
        <>
          <Suspense fallback={spinner}>
            {overview ? (
              <OverviewView
                overview={overview}
                onOpenConcept={handleOpenFromOverview}
                toolbarProps={toolbarProps}
                ontologyId={ontologyId}
                arrange={overviewArrange}
                show={overviewShow}
                onArrangeChange={handleArrangeChange}
                onShowChange={handleShowChange}
              />
            ) : (
              spinner
            )}
          </Suspense>
          {drawer}
          {downloadBanner}
        </>
      );
    }
    if (entry === 'browse') {
      return (
        <>
          <Suspense fallback={spinner}>
            <BrowseView
              ontologyId={ontologyId}
              summary={summary}
              state={browseState}
              onChange={handleBrowseChange}
              onOpenConcept={(name) => handleSelect(name)}
              toolbarProps={{ ...toolbarProps, actions: newConcept }}
              businessOnly={businessOnly}
              onShowGraph={isPhone ? () => handleEntryChange('explore') : undefined}
              canWrite={canWrite}
              reloadKey={slicesKey}
              onDomainsChanged={handleDomainsChanged}
            />
          </Suspense>
          {drawer}
          {downloadBanner}
        </>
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
    if (!centreParam && defaultCentre === null) {
      return (
        <Centered>
          <Box sx={{ textAlign: 'center' }}>
            <EmptyState
              Icon={ConceptIcon}
              title={domainFilter ? `No concepts in ${domainFilter}` : 'No concept to start from'}
              body="Browse the concepts as a list, or search for one."
            />
            <Button onClick={() => updateParams({ entry: 'browse', domain: null })} sx={{ mt: 1 }}>
              Browse the concepts
            </Button>
          </Box>
        </Centered>
      );
    }
    if (!hood || (hoodLoading && hood.center !== centre)) return spinner;

    return (
      <>
        <Suspense fallback={spinner}>
          <ExploreView
            ontologyId={ontologyId}
            neighbourhood={hood}
            conceptCount={conceptCount}
            depth={depth}
            onDepthChange={handleDepthChange}
            limit={limit}
            onShowMore={handleShowMore}
            domain={domainFilter}
            onClearDomain={() => updateParams({ domain: null })}
            q={q}
            onCloseSearch={() => handleSearch('')}
            onPickResult={handlePickResult}
            highlightRelationship={highlight}
            activeResultKey={highlight ?? (q ? centre : null)}
            view={view}
            onViewChange={handleViewChange}
            entry={entry}
            onEntryChange={handleEntryChange}
            availableEntries={toolbarProps.availableEntries}
            search={searchField}
            toolbarActions={toolbarProps.actions}
            kpiSource={physical.overview}
            selectedConcept={selected}
            onSelectConcept={handleSelect}
            onRecentre={handleRecentre}
            onExpandGroup={setExpand}
            unconnected={shelf}
            onShowAllUnconnected={handleShowAllUnconnected}
          />
        </Suspense>
        {drawer}
        {downloadBanner || kpiBanner}
      </>
    );
  };

  return frame(renderEntry());
}
