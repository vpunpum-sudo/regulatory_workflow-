import { supabaseSignOut, supabaseUser } from './supabase-auth';
import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';

/**
 * VITE_AUTH_MODE=access: the site sits behind Cloudflare Access. The browser already has the Access
 * cookie, which Access turns into a signed header for the API, so the page keeps no token of its own.
 */
export const accessMode = import.meta.env.VITE_AUTH_MODE === 'access';

/** VITE_AUTH_MODE=supabase: e-mail and password against the central Supabase Auth (see supabase-auth.ts). */
export const supabaseMode = import.meta.env.VITE_AUTH_MODE === 'supabase';

// OIDC Authorization Code + PKCE against the Dev/Test Keycloak realm (ADR-005).
const oidc = new UserManager({
  authority: import.meta.env.VITE_OIDC_ISSUER ?? 'http://localhost:8080/realms/workflow-dev',
  client_id: 'workflow-web',
  redirect_uri: `${window.location.origin}/callback`,
  post_logout_redirect_uri: `${window.location.origin}/`,
  response_type: 'code',
  scope: 'openid profile email',
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  automaticSilentRenew: true,
});

/** What the page uses of the sign-in library; in Access mode there is nothing to sign in to or out of here. */
export const userManager = supabaseMode
  ? {
      getUser: supabaseUser,
      signinRedirect: async () => { window.location.reload(); },
      signoutRedirect: supabaseSignOut,
      signinRedirectCallback: async (): Promise<User> => { throw new Error('not used'); },
    }
  : accessMode
  ? {
      getUser: async (): Promise<User | null> => null,
      signinRedirect: async () => { window.location.reload(); },
      signoutRedirect: async () => { window.location.href = '/cdn-cgi/access/logout'; },
      signinRedirectCallback: async (): Promise<User> => { throw new Error('not used'); },
    }
  : oidc;

export async function currentUser(): Promise<User | null> {
  // Access mode: whoever reached the page is signed in; /api/me tells who. A stand-in keeps the page logic unchanged.
  if (accessMode) return { access_token: '', profile: {} } as unknown as User;
  if (window.location.pathname === '/callback') {
    const user = await userManager.signinRedirectCallback();
    window.history.replaceState({}, '', '/#/inbox');
    return user;
  }
  const user = await userManager.getUser();
  return user && !user.expired ? user : null;
}
