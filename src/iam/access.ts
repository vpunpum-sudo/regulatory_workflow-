import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { AuthenticationError, type IdentityClaims, type TokenVerifier } from './oidc.js';
import type { IncomingMessage } from 'node:http';

/**
 * Sign-in with Cloudflare Access. Access sits in front of the Worker, authenticates the person with
 * the organization's identity provider and adds a signed JWT in "Cf-Access-Jwt-Assertion". The
 * Worker checks that signature (never trusts the header on its own), the issuer (the team domain)
 * and the audience (the Access application's AUD tag).
 *
 * Access carries who the person is, not their teams and roles: those live in the platform's own
 * tables (claims.managedLocally), so a sign-in never rewrites them.
 */
export interface AccessOptions {
  /** e.g. "https://example.cloudflareaccess.com" */
  teamDomain: string;
  /** The application's AUD tag. */
  audience: string;
  keys?: JWTVerifyGetKey;
  clockToleranceSec?: number;
}

export const ACCESS_HEADER = 'cf-access-jwt-assertion';

export class AccessVerifier implements TokenVerifier {
  private readonly keys: JWTVerifyGetKey;
  private readonly issuer: string;

  constructor(private readonly opts: AccessOptions) {
    this.issuer = opts.teamDomain.replace(/\/$/, '');
    if (!/^https:\/\/[a-z0-9.-]+$/i.test(this.issuer)) throw new Error('ACCESS_TEAM_DOMAIN must be an https origin');
    if (!opts.audience) throw new Error('ACCESS_AUD is required');
    this.keys = opts.keys ?? createRemoteJWKSet(new URL(`${this.issuer}/cdn-cgi/access/certs`));
  }

  async verify(token: string): Promise<IdentityClaims> {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, this.keys, {
        issuer: this.issuer,
        audience: this.opts.audience,
        algorithms: ['RS256'],
        clockTolerance: this.opts.clockToleranceSec ?? 30,
        requiredClaims: ['sub', 'exp', 'iat'],
      }));
    } catch (err) {
      throw new AuthenticationError(`invalid access token: ${(err as Error).message}`);
    }
    const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : null;
    // Service tokens have no e-mail and no user: they are not people and cannot sign in here.
    if (!email) throw new AuthenticationError('access token has no e-mail (service tokens are not accepted)');
    return {
      subject: payload.sub!,
      username: email,
      email,
      name: typeof payload.name === 'string' ? payload.name : null,
      groups: [],
      roles: [],
      managedLocally: true,
    };
  }
}

/** Reads the token Access adds to every request it lets through. */
export function accessToken(headers: IncomingMessage['headers']): string {
  const v = headers[ACCESS_HEADER];
  if (typeof v !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(v)) throw new AuthenticationError('missing access token');
  return v;
}
