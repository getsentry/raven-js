import type { Client } from '../../client';
import { getClient } from '../../currentScopes';

/**
 * Servers wrapped at module scope, before `Sentry.init()`, such as on Cloudflare where `init` runs in the first
 * request.
 */
const serversWrappedBeforeInit = new Set<object>();

/**
 * Module-scope servers are few. The cap stops an app that never calls `init` but wraps a server per request from
 * holding every server forever.
 */
const MAX_SERVERS_WRAPPED_BEFORE_INIT = 100;

/**
 * Emits `afterWrapMcpServer` for a freshly wrapped server, or holds up to 100 servers until a client inits.
 */
export function notifyMcpServerWrapped(server: object): void {
  const client = getClient();
  if (!client) {
    if (serversWrappedBeforeInit.size < MAX_SERVERS_WRAPPED_BEFORE_INIT) {
      serversWrappedBeforeInit.add(server);
    }

    return;
  }

  client.emit('afterWrapMcpServer', server);
}

/**
 * Emits `afterWrapMcpServer` on the client for every server wrapped before it existed.
 * Runs after the client set up its integrations, so they receive the servers.
 */
export function emitMcpServersWrappedBeforeInit(client: Client): void {
  for (const server of serversWrappedBeforeInit) {
    client.emit('afterWrapMcpServer', server);
  }

  serversWrappedBeforeInit.clear();
}
