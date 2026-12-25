/**
 * Tells the header that a request may have started background work (#830), so
 * its "N running" button need not wait for the next poll. No service or page
 * calls it: the API client does, from the status of the answer.
 */
const listeners = new Set<() => void>();

export function onWorkStarted(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** 202 is the answer of work that goes on, 201 of a new run, import or ontology. A chat's own 201s start none that is listed. */
export function announceWork(endpoint: string, status: number): void {
  if (status === 202 || (status === 201 && !endpoint.startsWith('/data-agent/'))) listeners.forEach((listener) => listener());
}
