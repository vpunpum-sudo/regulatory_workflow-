// What the Workers runtime provides. Declared here so the Node typecheck does not need the Workers type package.
declare module 'cloudflare:workers' {
  export const env: Record<string, any>;
  export class DurableObject {
    protected ctx: {
      container?: {
        running: boolean;
        images: Record<string, unknown>;
        start(opts: { image: unknown; enableInternet?: boolean; env?: Record<string, string> }): void;
        getTcpPort(port: number): { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };
        setInactivityTimeout(ms: number): Promise<void>;
      };
    };
    protected env: Record<string, any>;
    constructor(ctx: unknown, env: unknown);
  }
}
