import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

/**
 * The authenticated principal attached to every MCP request. `userId` is the
 * stable subject from the identity provider (Supabase Auth user id in production).
 */
export interface AuthenticatedUser {
  userId: string;
  email?: string;
  clientId: string;
  scopes: string[];
}

export function userFromAuthInfo(info: AuthInfo | undefined): AuthenticatedUser | undefined {
  const userId = info?.extra?.['userId'];
  if (!info || typeof userId !== 'string' || userId.length === 0) return undefined;
  const email = info.extra?.['email'];
  return {
    userId,
    clientId: info.clientId,
    scopes: info.scopes,
    ...(typeof email === 'string' ? { email } : {}),
  };
}

/**
 * Verifies OAuth 2.1 / OIDC access tokens (JWTs) against the issuer's JWKS.
 * Works with any standards-compliant issuer, including Supabase Auth.
 * NOTE: implemented and unit-tested with locally generated keys; not yet tested
 * against a live Supabase project.
 */
export class JwtTokenVerifier implements OAuthTokenVerifier {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    private readonly opts: {
      issuer: string;
      jwksUrl: string;
      audience?: string;
      /** Injected for tests. */
      keySet?: Parameters<typeof jwtVerify>[1];
    },
  ) {
    this.jwks = createRemoteJWKSet(new URL(opts.jwksUrl));
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    let payload: JWTPayload;
    try {
      const keySet = (this.opts.keySet ?? this.jwks) as Parameters<typeof jwtVerify>[1];
      const result = await jwtVerify(token, keySet as never, {
        issuer: this.opts.issuer,
        ...(this.opts.audience ? { audience: this.opts.audience } : {}),
        algorithms: ['RS256', 'ES256', 'EdDSA'],
      });
      payload = result.payload;
    } catch {
      throw new InvalidTokenError('Invalid or expired access token');
    }
    // Supabase OAuth tokens carry the user in `sub` (and `user_id`). Tokens for the
    // anon or service_role keys have no user and are never accepted here.
    const subject = typeof payload.sub === 'string' && payload.sub ? payload.sub : typeof payload['user_id'] === 'string' ? (payload['user_id'] as string) : '';
    if (!subject) throw new InvalidTokenError('Token has no subject');
    if (typeof payload['role'] === 'string' && payload['role'] !== 'authenticated') throw new InvalidTokenError('Token is not a user token');
    const scope = typeof payload['scope'] === 'string' ? payload['scope'] : '';
    const clientId =
      (typeof payload['client_id'] === 'string' && payload['client_id']) ||
      (typeof payload['azp'] === 'string' && payload['azp']) ||
      'unknown-client';
    return {
      token,
      clientId,
      scopes: scope.split(' ').filter(Boolean),
      ...(payload.exp ? { expiresAt: payload.exp } : {}),
      extra: {
        userId: subject,
        ...(typeof payload['email'] === 'string' ? { email: payload['email'] } : {}),
      },
    };
  }
}

/**
 * Local development only: maps fixed bearer tokens to users. Refused in
 * production by config validation.
 */
export class DevTokenVerifier implements OAuthTokenVerifier {
  private readonly tokens: Map<string, { userId: string }>;

  constructor(entries: { token: string; userId: string }[]) {
    this.tokens = new Map(entries.map((e) => [e.token, { userId: e.userId }]));
  }

  static parse(raw: string[]): { token: string; userId: string; plan?: string }[] {
    return raw.map((entry) => {
      const [token, userId, plan] = entry.split(':');
      if (!token || !userId || token.length < 16) {
        throw new Error('DEV_AUTH_TOKENS entries must be "token:userId[:plan]" with a token of 16+ characters');
      }
      return { token, userId, ...(plan ? { plan } : {}) };
    });
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const hit = this.tokens.get(token);
    if (!hit) throw new InvalidTokenError('Invalid access token');
    return {
      token,
      clientId: 'dev-client',
      scopes: [],
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      extra: { userId: hit.userId },
    };
  }
}
