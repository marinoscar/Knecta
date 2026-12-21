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
