/**
 * The refusals of the API about access to connections, semantic models and
 * ontologies, in plain words. The API client throws them for every command.
 */

const SENTENCES: Record<string, string> = {
  ACCESS_LEVEL_REQUIRED: 'You can use this item, but not change it. Ask its owner or an administrator for more access.',
  ONTOLOGY_ACCESS_REMOVED: 'You no longer have access to the ontology of this chat. Ask its owner or an administrator if you still need it.',
  CONNECTION_ACCESS_REQUIRED: 'This needs access to a connection of the semantic model. Ask the owner of the connection or an administrator to share it with you.',
  CONNECTION_CREATION_RESTRICTED: 'Only administrators can create connections or change how they connect. Ask an administrator.',
};

/** The API answers the same for an id that does not exist and for an item of others, and so does the CLI. */
const ITEM_NOT_FOUND = /^(Connection|Semantic model|Ontology) with ID .* not found$/s;

const notFoundText = (item: string): string =>
  `This ${item.toLowerCase()} doesn't exist, or you don't have access to it. Check the id, or ask its owner to share it with you.`;

export class AccessRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message);
    this.name = 'AccessRefusedError';
  }
}

/** Throws when `response` is such a refusal. Any other answer is left unread. */
export async function throwIfNoAccess(response: Response): Promise<void> {
  if (response.status !== 403 && response.status !== 404) return;
  let body: { code?: unknown; message?: unknown } | null;
  try {
    body = (await response.clone().json()) as typeof body;
  } catch {
    return; // not JSON
  }
  const code = typeof body?.code === 'string' ? body.code : undefined;
  if (response.status === 403) {
    if (code && Object.hasOwn(SENTENCES, code)) throw new AccessRefusedError(`${SENTENCES[code]} [${code}]`, 403, code);
    return;
  }
  const item = ITEM_NOT_FOUND.exec(typeof body?.message === 'string' ? body.message : '')?.[1];
  if (item) throw new AccessRefusedError(notFoundText(item), 404, code);
}
