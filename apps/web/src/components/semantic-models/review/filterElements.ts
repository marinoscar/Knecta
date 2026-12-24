/**
 * A filter the API of `GET /elements` does not have (#646). Every page of the
 * list is read and filtered here, so the count and the pages are those of the
 * whole list, never of the page on screen.
 */
import { listElements, type ElementPage, type ElementQuery, type ModelElement } from '../../../services/semanticModelElements';

const READ_PAGE = 100;
const SHOWN_PAGE = 50;

/** One page of the elements that `keep` keeps, in the API's order. */
export async function listElementsWhere(modelId: string, query: ElementQuery, keep: (e: ModelElement) => boolean, page: number): Promise<ElementPage> {
  const found: ModelElement[] = [];
  let answer: ElementPage;
  let read = 0;
  do {
    read += 1;
    answer = await listElements(modelId, { ...query, page: read, pageSize: READ_PAGE });
    found.push(...answer.items.filter(keep));
  } while (read < answer.totalPages);
  return {
    items: found.slice((page - 1) * SHOWN_PAGE, page * SHOWN_PAGE),
    total: found.length,
    page,
    pageSize: SHOWN_PAGE,
    totalPages: Math.ceil(found.length / SHOWN_PAGE),
    modelVersion: answer.modelVersion,
  };
}
