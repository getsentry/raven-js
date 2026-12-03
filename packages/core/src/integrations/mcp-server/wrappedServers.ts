import type { Client } from '../../client';
import { getClient } from '../../currentScopes';

// Servers wrapped at module scope, before `Sentry.init()`, such as on Cloudflare where `init` runs in the first request.
const serversWrappedBeforeInit = new Set<object>();

/**
 * Emits `afterWrapMcpServer` for a freshly wrapped server, or holds the server until a client inits.
 */
export function notifyMcpServerWrapped(server: object): void {
  const client = getClient();
  if (!client) {
    serversWrappedBeforeInit.add(server);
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
