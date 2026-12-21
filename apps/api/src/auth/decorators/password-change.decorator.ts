import { SetMetadata } from '@nestjs/common';

export const ALLOW_DURING_PASSWORD_CHANGE_KEY = 'allowDuringPasswordChange';

/**
 * Marks one of the few routes a session may reach while its user must choose
 * a new password (AUTH.6): `GET /auth/me`, `POST /auth/logout` and
 * `POST /auth/password/change`. (`/auth/refresh` and `/auth/providers` are
 * public.) Every other authenticated route answers 403
 * PASSWORD_CHANGE_REQUIRED; see `JwtAuthGuard`. Do not add it elsewhere.
 */
export const AllowDuringPasswordChange = () => SetMetadata(ALLOW_DURING_PASSWORD_CHANGE_KEY, true);
