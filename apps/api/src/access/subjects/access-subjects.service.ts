import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { escapeLike } from '../../common/utils/like';
import { RateLimiter } from '../../oauth/rate-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import type { AccessSubjectsQuery } from './dto/access-subjects.dto';

export const SUBJECT_LOOKUPS_PER_MINUTE = 60;

export interface AccessSubjectView {
  kind: 'user' | 'group';
  id: string;
  name: string;
  /** The email of a person, the number of members of a group. */
  detail: string | number;
}

interface SubjectRow {
  kind: 'user' | 'group';
  id: string;
  name: string;
  email: string | null;
  members: number | null;
}

/** Finds the people and groups an item can be shared with (ACC.2, #1376). Never logs the text. */
@Injectable()
export class AccessSubjectsService {
  private readonly limiter = new RateLimiter('access.subjects', SUBJECT_LOOKUPS_PER_MINUTE, 60_000);

  constructor(private readonly prisma: PrismaService) {}

  /** Counts one lookup of the user; 429 `RATE_LIMITED` over the limit. */
  async assertRate(userId: string): Promise<void> {
    const hit = await this.limiter.hit(userId);
    if (hit.allowed) return;
    throw new HttpException(
      { code: 'RATE_LIMITED', message: 'Too many searches; try again later', details: { retryAfterSeconds: hit.retryAfterSeconds } },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Names that start with the text come first, so that a short text is not
   * filled up by emails that hold it somewhere. An invitation is not a user
   * yet, and so is never found.
   */
  async search({ q, limit }: AccessSubjectsQuery): Promise<AccessSubjectView[]> {
    const start = `${escapeLike(q)}%`;
    const anywhere = `%${start}`;
    const rows = await this.prisma.$queryRaw<SubjectRow[]>`
      SELECT kind, id, name, email, members
      FROM (
        SELECT 'user' AS kind, u.id, coalesce(nullif(u.display_name, ''), nullif(u.provider_display_name, ''), u.email) AS name,
          u.email, NULL::int AS members
        FROM users u
        WHERE u.is_active
        UNION ALL
        SELECT 'group', g.id, g.name, NULL, (SELECT count(*)::int FROM user_group_members m WHERE m.group_id = g.id)
        FROM user_groups g
      ) subjects
      WHERE name ILIKE ${anywhere} OR email ILIKE ${anywhere}
      ORDER BY (name ILIKE ${start}) DESC, lower(name), kind, id
      LIMIT ${limit}`;
    return rows.map(({ kind, id, name, email, members }) => ({ kind, id, name, detail: (kind === 'user' ? email : members) ?? '' }));
  }
}
