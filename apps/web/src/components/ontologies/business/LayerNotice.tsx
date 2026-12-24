/**
 * What the business screens say when they do not hold everything (#699): the
 * business model is above the API's safety limit, so its slices cover only
 * part of it (`layerTruncated`, with the true totals), or some links of the
 * view were left out (`linksCut`). One notice per screen: the Graph tab shows
 * it above the view, the Glossary above the list. Nothing when all is there.
 */
import { Alert, AlertTitle, Typography } from '@mui/material';
import type { BusinessOverview, LayerSlice, LayerTotals, Neighbourhood } from '../../../services/businessOntology';
import { OVERVIEW_MAX_LINES } from './overviewModel';

const nf = new Intl.NumberFormat('en');
const counted = (n: number, one: string, many: string) => `${nf.format(n)} ${n === 1 ? one : many}`;

export const LAYER_NOTICE_TITLE = 'Part of this business model is not shown';

/** Links drawn of the links there are. */
export interface LinksCut {
  shown: number;
  total: number;
}

/** The true size of the model and what the screen covers. */
export function layerNoticeText(totals: LayerTotals | undefined): string {
  const size = totals
    ? `It has ${counted(totals.concepts, 'concept', 'concepts')} (with value types) and ${counted(totals.relationships, 'relationship', 'relationships')}. `
    : '';
  return `${size}Lists, filters and links cover only the part that is loaded, business concepts first.`;
}

export function linksCutText({ shown, total }: LinksCut): string {
  return `Showing ${nf.format(shown)} of ${counted(total, 'link', 'links')}. Open a concept to see its links.`;
}

/** Links a neighbourhood left out to stay within its size; null when it has them all. */
export function neighbourhoodLinksCut(hood: Neighbourhood | null): LinksCut | null {
  if (!hood?.relationshipsTruncated) return null;
  const shown = hood.relationships.length;
  return { shown, total: Math.max(shown, hood.relationshipTotal ?? shown) };
}

/** Links the overview does not draw: left out by the API, or past the lines the canvas draws. */
export function overviewLinksCut(overview: BusinessOverview | null): LinksCut | null {
  if (!overview) return null;
  const received = Math.floor(overview.links.length / 2);
  const total = Math.max(received, overview.linkTotal ?? received);
  const shown = Math.min(received, OVERVIEW_MAX_LINES);
  return shown < total ? { shown, total } : null;
}

export interface LayerNoticeProps {
  /** Any slice of the screen: each one says whether the layer was cut. */
  slice: LayerSlice | null;
  linksCut?: LinksCut | null;
}

export function LayerNotice({ slice, linksCut = null }: LayerNoticeProps) {
  const cut = !!slice?.layerTruncated;
  if (!cut && !linksCut) return null;
  return (
    <Alert
      severity="info"
      role="status"
      data-testid="layer-notice"
      sx={{
        overflowWrap: 'anywhere',
        py: { xs: 0.25, sm: 0.5 },
        px: { xs: 1.5, sm: 2 },
        '& .MuiAlert-icon': { display: { xs: 'none', sm: 'flex' } },
        '& .MuiAlert-message': { minWidth: 0 },
      }}
    >
      {cut && (
        <>
          <AlertTitle sx={{ m: 0, typography: { xs: 'subtitle2', sm: 'subtitle1' }, fontWeight: 600 }}>{LAYER_NOTICE_TITLE}</AlertTitle>
          <Typography component="p" sx={{ typography: { xs: 'caption', sm: 'body2' }, m: 0 }}>
            {layerNoticeText(slice?.layerTotals)}
          </Typography>
        </>
      )}
      {linksCut && (
        <Typography component="p" sx={{ typography: { xs: 'caption', sm: 'body2' }, m: 0 }}>
          {linksCutText(linksCut)}
        </Typography>
      )}
    </Alert>
  );
}
