import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { RateLimiter, clientIpOf } from '../../oauth/rate-limiter';

/** Password sign-in attempts per client address per window. */
export const LOGIN_RATE_LIMIT = 10;
export const LOGIN_RATE_WINDOW_MS = 60 * 1000;

/** The limiter shared by every use of the guard. */
@Injectable()
export class LoginRateLimiter extends RateLimiter {
  constructor() {
    super('auth.login', LOGIN_RATE_LIMIT, LOGIN_RATE_WINDOW_MS);
  }
}

/**
 * Rate limit per client address on `POST /api/auth/login`: 10 per minute,
 * then 429 TOO_MANY_REQUESTS with `Retry-After`.
 *
 * A fixed-window limiter counted in PostgreSQL (the one dynamic client
 * registration also uses) rather than `@fastify/rate-limit`: no new
 * dependency, and the limit holds across API processes. It sits beside the
 * per-email lockout, which lives in the database too.
 * The address comes from `clientIpOf`: the socket peer, or, behind our
 * nginx (a private peer), the right-most public X-Forwarded-For entry.
 * Runs as a guard so it counts before the body is validated.
 */
@Injectable()
export class LoginRateLimitGuard implements CanActivate {
  constructor(private readonly limiter: LoginRateLimiter) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest();
    const result = await this.limiter.hit(clientIpOf(req));
    if (!result.allowed) {
      http.getResponse().header('Retry-After', String(result.retryAfterSeconds));
      throw new HttpException(
        {
          code: 'TOO_MANY_REQUESTS',
          message: 'Too many sign-in attempts from this address. Try again later.',
          details: { retryAfterSeconds: result.retryAfterSeconds },
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
