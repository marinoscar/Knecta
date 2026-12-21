/**
 * "View SQL" on an answer card (DA4.21, #355) opens the Insights panel and
 * brings its SQL section into view. The panel loads the SQL from the answer's
 * traces after it opens, so the section is looked for until it appears.
 *
 * The section is found by `data-insights-section="sql"` (the root of
 * `SqlQueriesSection`); failing that, by its "SQL" heading inside the panel.
 */

export const INSIGHTS_PANEL_SELECTOR = '[data-insights-panel]';
export const INSIGHTS_SQL_SELECTOR = '[data-insights-section="sql"]';

/** The SQL section of the open Insights panel, or null. */
export function findInsightsSqlSection(root: ParentNode = document): HTMLElement | null {
  const marked = root.querySelector<HTMLElement>(INSIGHTS_SQL_SELECTOR);
  if (marked) return marked;
  const panels = root.querySelectorAll<HTMLElement>(INSIGHTS_PANEL_SELECTOR);
  for (const panel of Array.from(panels)) {
    const heading = Array.from(panel.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, .MuiTypography-subtitle2')).find((el) =>
      /^sql\b/i.test((el.textContent ?? '').trim()),
    );
    if (heading) return (heading.closest('.MuiBox-root') as HTMLElement | null) ?? heading;
  }
  return null;
}

/**
 * Scroll the SQL section into view once it appears (polls up to `timeoutMs`).
 * Returns a cancel function.
 */
export function focusInsightsSql(timeoutMs = 4000, intervalMs = 100): () => void {
  const started = Date.now();
  let timer: number | undefined;
  const tick = () => {
    const section = findInsightsSqlSection();
    if (section) {
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (Date.now() - started < timeoutMs) timer = window.setTimeout(tick, intervalMs);
  };
  timer = window.setTimeout(tick, 0);
  return () => window.clearTimeout(timer);
}

/** The group of a research finding's queries in the open Insights panel (DA4.16), or null. */
export function findInsightsFindingGroup(findingId: string, root: ParentNode = document): HTMLElement | null {
  const groups = root.querySelectorAll<HTMLElement>('[data-insights-finding]');
  for (const g of Array.from(groups)) {
    if (g.getAttribute('data-insights-finding') === findingId) return g;
  }
  return null;
}

/**
 * "View queries" of a research finding (DA4.16, #349): once the panel shows
 * the finding's group, open it and scroll it into view (polls up to
 * `timeoutMs`). Returns a cancel function.
 */
export function focusInsightsFinding(findingId: string, timeoutMs = 4000, intervalMs = 100): () => void {
  const started = Date.now();
  let timer: number | undefined;
  const tick = () => {
    const group = findInsightsFindingGroup(findingId);
    if (group) {
      // The group's own summary is its first; inner buttons are left alone
      const summary = group.querySelector<HTMLElement>('.MuiAccordionSummary-root');
      if (summary?.getAttribute('aria-expanded') === 'false') summary.click();
      group.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    if (Date.now() - started < timeoutMs) timer = window.setTimeout(tick, intervalMs);
  };
  timer = window.setTimeout(tick, 0);
  return () => window.clearTimeout(timer);
}
