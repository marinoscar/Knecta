/**
 * Sharing an item with a second person of a journey, through the Share API
 * (docs/API.md, "Sharing"). A new connection, semantic model or ontology is
 * private to its owner, so another person reaches it only after this.
 */
import { expect, type APIRequestContext } from '@playwright/test';

/** Where the Share routes of each item live. */
export type SharedItem = 'ontologies' | 'semantic-models' | 'connections';

/**
 * Gives `email` the `level` on an item, as the person whose web session token is
 * `ownerToken` (its owner or an administrator). The person must have signed in
 * once, so that there is a user to share with.
 */
export async function shareItem(
  request: APIRequestContext,
  ownerToken: string,
  item: SharedItem,
  id: string,
  email: string,
  level: 'use' | 'edit',
): Promise<void> {
  const headers = { authorization: `Bearer ${ownerToken}` };
  const found = await request.get(`/api/access/subjects?q=${encodeURIComponent(email)}`, { headers });
  expect(found.status(), await found.text()).toBe(200);
  const person = (await found.json()).data.find((s: { kind: string; detail: string }) => s.kind === 'user' && s.detail === email);
  expect(person, `${email} has signed in`).toBeTruthy();
  const shared = await request.put(`/api/${item}/${id}/access`, { headers, data: { subject: { kind: 'user', id: person.id }, level } });
  expect(shared.status(), await shared.text()).toBe(200);
}
