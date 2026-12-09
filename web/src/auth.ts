import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';

// OIDC Authorization Code + PKCE against the Dev/Test Keycloak realm (ADR-005).
export const userManager = new UserManager({
  authority: import.meta.env.VITE_OIDC_ISSUER ?? 'http://localhost:8080/realms/workflow-dev',
  client_id: 'workflow-web',
  redirect_uri: `${window.location.origin}/callback`,
  post_logout_redirect_uri: `${window.location.origin}/`,
  response_type: 'code',
  scope: 'openid profile email',
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  automaticSilentRenew: true,
});

export async function currentUser(): Promise<User | null> {
  if (window.location.pathname === '/callback') {
    const user = await userManager.signinRedirectCallback();
    window.history.replaceState({}, '', '/#/inbox');
    return user;
  }
  const user = await userManager.getUser();
  return user && !user.expired ? user : null;
}
