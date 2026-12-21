import { BadRequestException } from '@nestjs/common';
import type { BenchmarkQuestion } from '../suites/questions';

const invalid = (message: string) => new BadRequestException({ code: 'INVALID_BENCHMARK', message });

/**
 * The questions a benchmark runs, in suite order: the given ids (narrowed by
 * the categories when both are given), or the categories, or all; plus the
 * parent of every follow-up so it can reuse the parent's chat (§8.4).
 * Used by `BenchmarksService.start` and by the estimate, so both count the
 * same trials. 400 `INVALID_BENCHMARK` for an unknown id or category, or an
 * empty selection.
 */
export function selectBenchmarkQuestions(
  all: readonly BenchmarkQuestion[],
  ids?: string[],
  categories?: string[],
): BenchmarkQuestion[] {
  const byId = new Map(all.map((q) => [q.id, q]));
  let wanted: Set<string>;
  if (ids) {
    const unknown = ids.filter((id) => !byId.has(id));
    if (unknown.length > 0) throw invalid(`Unknown question ids: ${unknown.slice(0, 20).join(', ')}`);
    wanted = new Set(ids);
    if (categories) {
      const cats = new Set(categories);
      wanted = new Set([...wanted].filter((id) => cats.has(byId.get(id)!.category)));
    }
  } else if (categories) {
    const known = new Set(all.map((q) => q.category as string));
    const unknown = categories.filter((c) => !known.has(c));
    if (unknown.length > 0) throw invalid(`Unknown categories: ${unknown.join(', ')}`);
    const cats = new Set(categories);
    wanted = new Set(all.filter((q) => cats.has(q.category)).map((q) => q.id));
  } else {
    wanted = new Set(all.map((q) => q.id));
  }
  for (const id of [...wanted]) {
    let parent = byId.get(id)?.followUpOf;
    while (parent && byId.has(parent) && !wanted.has(parent)) {
      wanted.add(parent);
      parent = byId.get(parent)?.followUpOf;
    }
  }
  const selected = all.filter((q) => wanted.has(q.id));
  if (selected.length === 0) throw invalid('No question selected');
  return selected;
}
