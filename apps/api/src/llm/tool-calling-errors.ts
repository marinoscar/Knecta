/**
 * Provider errors that say a function tool call cannot be made the way it was
 * requested (#848). Pure: status and message only.
 *
 * - The model takes function tools or a reasoning effort in Chat Completions,
 *   not both (HTTP 400 naming tools and `reasoning_effort`).
 * - The Responses API is not offered where the request went: an Azure OpenAI
 *   resource, region or API version without it (HTTP 400 naming the Responses
 *   API, or 404 "Resource not found").
 *
 * A model that does not exist, a bad key, a rate limit or a server error is
 * none of these: the same request without a reasoning effort would fail too.
 */
export function isToolCallShapeError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as { status?: unknown; response?: { status?: unknown }; message?: unknown };
  const status = e.status ?? e.response?.status;
  const message = typeof e.message === 'string' ? e.message : '';
  if (status !== 400 && status !== 404) return false;
  if (/responses api/i.test(message)) return true;
  if (status === 404) return /resource not found/i.test(message);
  return /\btools?\b/i.test(message) && /reasoning[_. ]effort/i.test(message);
}
