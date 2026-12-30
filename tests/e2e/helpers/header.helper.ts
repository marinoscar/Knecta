import type { Page } from '@playwright/test';

/** Choose an action that the header of an ontology or a semantic model keeps in "More" (Import, Rebuild, Delete, ...). */
export async function chooseInMore(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
