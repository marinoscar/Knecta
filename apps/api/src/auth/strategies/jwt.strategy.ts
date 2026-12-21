import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from '../auth.service';
import { AuthenticatedUser } from '../interfaces/authenticated-user.interface';

/**
 * JWT payload structure
 */
export interface JwtPayload {
  sub: string; // User ID
  email: string;
  roles: string[];
  /**
   * Password change required: set on a web session whose user must choose a
   * new password before anything else (AUTH.4; enforced by AUTH.6).
   */
  pcr?: boolean;
  /**
   * When the session signed in (seconds since the epoch, OIDC `auth_time`).
   * Set at sign-in and kept across refresh: the refresh-token rotation copies
   * the session's sign-in time (`refresh_tokens.created_at`) to the new row.
   * Used by the change-password route for its 10-minute fresh-session rule.
   */
  auth_time?: number;
  /** Set only on MCP access tokens; web tokens never carry it. */
  token_use?: string;
  /** Set only on MCP access tokens (audience = the MCP resource). */
  aud?: string | string[];
}

/**
 * True for a token that must never authenticate a web API request:
 * an MCP access token (`token_use: "mcp"`) or any token with an audience.
 */
export function isNonWebToken(payload: Partial<JwtPayload> | null | undefined): boolean {
  if (!payload) return true;
  return payload.token_use === 'mcp' || payload.aud !== undefined;
}

/**
 * JWT authentication strategy
 *
 * Validates JWT tokens and attaches user information to the request.
 * Tokens are extracted from the Authorization header as Bearer tokens.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    private readonly configService: ConfigService,
    private readonly authService: AuthService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('jwt.secret') || 'fallback-secret',
    });
  }

  /**
   * Validates the JWT payload and returns the user object
   * This method is called after the JWT signature is verified
   */
  async validate(payload: JwtPayload): Promise<AuthenticatedUser> {
    // MCP access tokens work only on the MCP endpoint (MCP.4, #96).
    if (isNonWebToken(payload)) {
      throw new UnauthorizedException('Invalid token');
    }

    const user = await this.authService.validateJwtPayload(payload);

    if (!user) {
      throw new UnauthorizedException('Invalid token');
    }

    const extra: Partial<AuthenticatedUser> = {};
    if (payload.pcr === true) extra.passwordChangeRequired = true;
    if (typeof payload.auth_time === 'number') extra.authTime = payload.auth_time;
    return Object.keys(extra).length ? { ...user, ...extra } : user;
  }
}
