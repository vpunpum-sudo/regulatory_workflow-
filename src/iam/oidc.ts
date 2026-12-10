import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

/**
 * Bearer-token verification for the API (ADR-005). The application only knows OIDC: issuer,
 * audience and the provider's signing keys. Keycloak in Dev/Test; the organization's IdP later (D05).
 */

export interface IdentityClaims {
  subject: string;
  username: string;
  email: string | null;
  name: string | null;
  /** Group paths from the IdP, e.g. "/org/team_b". */
  groups: string[];
  /** Realm roles from the IdP. */
  roles: string[];
  /**
   * True when the IdP does not carry groups and roles (Cloudflare Access): teams and roles are
   * managed in the platform's own tables and a sign-in must not overwrite them.
   */
  managedLocally?: boolean;
}

export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export interface TokenVerifier {
  verify(token: string): Promise<IdentityClaims>;
}

export interface OidcOptions {
  issuer: string;
  audience: string;
  /** Override for tests; by default keys are fetched from the issuer's JWKS endpoint and cached. */
  keys?: JWTVerifyGetKey;
  clockToleranceSec?: number;
  /** Where the issuer publishes its signing keys. Default: the Keycloak path under the issuer. */
  jwksUrl?: string;
  /**
   * A central IdP that only proves who the person is (e.g. Supabase Auth): the platform keeps teams
   * and roles itself, the e-mail is required and must be verified, and the user name is the e-mail.
   */
  managedLocally?: boolean;
  /** With managedLocally: accept only tokens whose e-mail is verified (default true). */
  requireVerifiedEmail?: boolean;
}

export class OidcVerifier implements TokenVerifier {
  private readonly keys: JWTVerifyGetKey;

  constructor(private readonly opts: OidcOptions) {
    this.keys = opts.keys ?? createRemoteJWKSet(new URL(opts.jwksUrl ?? `${opts.issuer.replace(/\/$/, '')}/protocol/openid-connect/certs`));
  }

  async verify(token: string): Promise<IdentityClaims> {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.keys, {
        issuer: this.opts.issuer,
        audience: this.opts.audience,
        algorithms: ['RS256', 'ES256', 'PS256'],
        clockTolerance: this.opts.clockToleranceSec ?? 30,
        requiredClaims: ['sub', 'exp', 'iat'],
      }));
    } catch (err) {
      throw new AuthenticationError(`invalid token: ${(err as Error).message}`);
    }
    if (this.opts.managedLocally) return this.managedClaims(payload);
    const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    return {
      subject: payload.sub!,
      username: typeof payload.preferred_username === 'string' ? payload.preferred_username : payload.sub!,
      email: typeof payload.email === 'string' ? payload.email : null,
      name: typeof payload.name === 'string' ? payload.name : null,
      groups: strings(payload.groups),
      roles: strings(payload.roles),
    };
  }

  private managedClaims(payload: import('jose').JWTPayload): IdentityClaims {
    const meta = (payload.user_metadata ?? {}) as Record<string, unknown>;
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!email) throw new AuthenticationError('token has no e-mail');
    if (this.opts.requireVerifiedEmail !== false && payload.email_verified !== true && meta.email_verified !== true) {
      throw new AuthenticationError('e-mail is not verified');
    }
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    return {
      subject: payload.sub!,
      username: email,
      email,
      name: str(payload.name) ?? str(meta.full_name) ?? str(meta.name),
      groups: [],
      roles: [],
      managedLocally: true,
    };
  }
}

/** Reads "Authorization: Bearer <token>". */
export function bearerToken(header: string | undefined): string {
  const m = /^Bearer\s+([A-Za-z0-9._~+/-]+=*)$/.exec(header ?? '');
  if (!m) throw new AuthenticationError('missing bearer token');
  return m[1]!;
}
