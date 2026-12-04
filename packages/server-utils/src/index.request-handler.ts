// The web `Request` handler wrapper, on its own entry with no Node.js imports, so Cloudflare can use
// it on workers without the `nodejs_compat` compatibility flag.
export { wrapServerRequestHandler } from './utils/wrapServerRequestHandler';
export type { ServerRequestHandlerConfig } from './utils/wrapServerRequestHandler';
export { addServerTimingTraceHeader } from './utils/serverTimingTraceHeader';
// Lets the `nodejs_compat`-free entry of Cloudflare hash gen_ai requests without `node:crypto`.
export { setGenAiRequestHashFunction } from './ai/core/request-hash';
export { sha256Hex } from './ai/core/sha256';
