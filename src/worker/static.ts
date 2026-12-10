/**
 * Worker for the free plan: the web app is served from static assets (see wrangler.jsonc) and this code only
 * answers /api/*, which is not hosted here yet. The full system is src/worker/index.ts (Containers, paid plan).
 */
export default {
  async fetch(): Promise<Response> {
    return new Response(
      JSON.stringify({ error: 'unavailable', message: 'The API is not hosted on this deployment yet. See docs/phase6/13-cloudflare-deploy.md.' }),
      { status: 503, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
    );
  },
};
