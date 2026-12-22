/**
 * The "Download PNG" action of a graph view (#537): the toolbar action and the
 * dialog it opens. The view says what it draws (stylesheet, legend, painter);
 * the title comes from the graph panel, which knows the ontology.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTheme } from '@mui/material';
import { FileDownloadOutlined as DownloadIcon } from '@mui/icons-material';
import type { Core, StylesheetJson } from 'cytoscape';
import type { ToolbarAction } from '../business/GraphToolbar';
import { saveFile } from '../business/downloads';
import { useGraphFullscreenContext, useHoldTools } from '../business/graphFullscreen';
import type { GraphLegendItem } from './GraphCanvas';
import { GraphPngDialog, SMALL_TEXT_NOTICE } from './GraphPngDialog';
import type { GraphPngChoice } from './GraphPngDialog';
import { MIN_FILE_TEXT_PX, estimateScale, measureWholeGraph, pngFileName, renderGraphPng, snapshotGraph } from './graphPng';
import type { GraphPngPainter, ModelBox, PngViewSlug } from './graphPng';

export const DOWNLOAD_PNG_LABEL = 'Download PNG';
export const FALLBACK_4K_WARNING = 'The file was saved in 4K: this browser could not make it in 8K.';
export const PNG_FAILED = 'The picture could not be made. Try 4K, or "Current view only".';

/** Lets the progress state show before the browser is busy drawing. */
const PAINT_DELAY_MS = 32;

export interface GraphPngPainting {
  painter: GraphPngPainter;
  /** Something is missing from the picture: shown once the file is saved. */
  warning?: string;
}

export interface GraphPngOptions {
  cy: Core | null;
  /** Used in the file name. */
  view: PngViewSlug;
  /** Used in the title. */
  viewLabel: string;
  stylesheet: StylesheetJson;
  legend: GraphLegendItem[];
  /** False while the graph is empty or its layout is running. */
  ready: boolean;
  /** Font size, in model units, of the smallest body text of a concept; null when the text has a size of its own. */
  smallestText: number | null;
  /** Prepare the text painted over the canvas; `area` is null for the whole diagram. */
  prepare?: (area: ModelBox | null) => GraphPngPainting | Promise<GraphPngPainting>;
  /** Anything else to say before the download. */
  notice?: (area: ModelBox | null) => string | null;
}

export function useGraphPng(options: GraphPngOptions): { action: ToolbarAction; dialog: ReactNode } {
  const theme = useTheme();
  const ontologyName = useGraphFullscreenContext()?.ontologyName || 'Ontology';
  const { cy, view, viewLabel, stylesheet, legend, ready, smallestText, prepare, notice } = options;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  /** The whole diagram, measured once per opening for the small-text notice. */
  const [whole, setWhole] = useState<ModelBox | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The tools stay unfolded in full screen while the dialog is open.
  useHoldTools('download-png', open);

  useEffect(() => {
    if (!open || !cy || smallestText === null) return undefined;
    const timer = setTimeout(() => {
      try {
        setWhole(measureWholeGraph(snapshotGraph(cy), stylesheet));
      } catch {
        setWhole(null); // the notice is a hint: the download itself reports what goes wrong
      }
    }, PAINT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [open, cy, stylesheet, smallestText]);

  const reset = useCallback(() => {
    setError(null);
    setWarnings([]);
  }, []);

  const noticesFor = (choice: GraphPngChoice): string[] => {
    const out: string[] = [];
    if (choice.area === 'whole' && whole && smallestText !== null) {
      const scale = estimateScale({ ...choice, legend, theme }, whole);
      if (smallestText * scale < MIN_FILE_TEXT_PX) out.push(SMALL_TEXT_NOTICE);
    }
    const own = cy ? notice?.(choice.area === 'whole' ? null : cy.extent()) : null;
    if (own) out.push(own);
    return out;
  };

  const download = async (choice: GraphPngChoice) => {
    if (!cy || busy) return;
    reset();
    setBusy(true);
    try {
      const snapshot = snapshotGraph(cy);
      const preparing = prepare?.(choice.area === 'whole' ? null : snapshot.extent);
      await new Promise((resolve) => setTimeout(resolve, PAINT_DELAY_MS));
      const painting = await preparing;
      const date = new Date();
      const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).format(date);
      const file = await renderGraphPng({
        ...choice,
        snapshot,
        stylesheet,
        theme,
        legend,
        title: ontologyName,
        subtitle: `${viewLabel} \u00b7 ${day}`,
        painter: painting?.painter,
      });
      if (!mounted.current) return;
      saveFile({ blob: file.blob, fileName: pngFileName(ontologyName, view, file.size, date) });
      const differs = [file.size !== choice.size ? FALLBACK_4K_WARNING : null, painting?.warning ?? null].filter((text): text is string => !!text);
      setWarnings(differs);
      if (differs.length === 0) setOpen(false);
    } catch {
      setError(PNG_FAILED);
    } finally {
      setBusy(false);
    }
  };

  const action: ToolbarAction = {
    key: 'download-png',
    label: DOWNLOAD_PNG_LABEL,
    Icon: DownloadIcon,
    disabled: !ready || !cy,
    onClick: () => {
      reset();
      setWhole(null);
      setOpen(true);
    },
  };

  return {
    action,
    dialog: (
      <GraphPngDialog
        open={open}
        busy={busy}
        error={error}
        warnings={warnings}
        noticesFor={noticesFor}
        onDownload={(choice) => void download(choice)}
        onChange={reset}
        onClose={() => setOpen(false)}
      />
    ),
  };
}
