import type { PrismaService } from '../../prisma/prisma.service';
import type { AdminDiagnosticsFilters } from './dto/admin-diagnostics-query.dto';
import type { RatingScope } from './admin-diagnostics.sql';

/** The rated messages: `down` when any feedback on the message is down, else `up`. */
export function splitRatings(rows: ReadonlyArray<{ messageId: string; rating: 'up' | 'down' }>): { up: string[]; down: string[] } {
  const down = new Set(rows.filter((r) => r.rating === 'down').map((r) => r.messageId));
  const all = new Set(rows.map((r) => r.messageId));
  return { up: [...all].filter((id) => !down.has(id)), down: [...down] };
}

/**
 * The rating filter as message ids, read through Prisma. The rating of a
 * message is `down` when any feedback on it is down, else `up` when any is
 * up. Ratings and ids only: never a comment. `ontologyId` null means every
 * ontology.
 */
export async function ratingScope(
  prisma: PrismaService,
  ontologyId: string | null,
  rating: AdminDiagnosticsFilters['rating'],
): Promise<RatingScope> {
  if (!rating) return {};
  const rows = await prisma.dataAgentAnswerFeedback.findMany({
    where: { ...(ontologyId === null ? {} : { ontologyId }), ...(rating === 'down' ? { rating: 'down' as const } : {}) },
    select: { messageId: true, rating: true },
  });
  if (rating === 'none') return { exclude: [...new Set((rows ?? []).map((r) => r.messageId))] };
  const { up, down } = splitRatings(rows ?? []);
  return { include: rating === 'down' ? down : up };
}
