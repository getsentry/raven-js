import type { Span } from '@sentry/core';
import { GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE, GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE } from './gen-ai-attributes';

const HASH_LENGTH = 16;
const SYSTEM_INSTRUCTION_ROLES = ['system', 'developer'];

// Frameworks move cache breakpoints between calls without changing the content.
const CACHE_CONTROL_KEY = 'cache_control';

type Sha256Hex = (input: string) => string;

// Set by each runtime SDK's `init()`, so SDKs with `node:crypto` don't bundle the plain-JS fallback.
let runtimeSha256Hex: Sha256Hex | undefined;

/**
 * Set the SHA-256 function of the runtime: `node:crypto` where it exists, else the plain-JS `sha256Hex`.
 * Until a runtime SDK sets one, the `gen_ai.*.hash` attributes are not set.
 */
export function setGenAiRequestHashFunction(sha256: Sha256Hex): void {
  runtimeSha256Hex = sha256;
}

/**
 * JSON with sorted object keys and without `cache_control` members, as `gen_ai.*.hash` defines it.
 * Like `JSON.stringify`, it throws on BigInts and on cycles.
 */
export function canonicalJson(value: unknown): string | undefined {
  // Fast path: native `JSON.stringify`, with each object copied with sorted keys. JS objects enumerate
  // integer-like keys first, so a copy can't keep them sorted: then it falls back to the slow path.
  let fallback = false;
  const json = JSON.stringify(value, (key, item: unknown) => {
    if (key === CACHE_CONTROL_KEY) {
      return undefined;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return item;
    }
    const sorted: Record<string, unknown> = {};
    for (const itemKey of Object.keys(item).sort()) {
      // Integer-like keys start with a digit. Other keys that do only cost the slow path.
      fallback ||= itemKey >= '0' && itemKey < ':';
      sorted[itemKey] = (item as Record<string, unknown>)[itemKey];
    }
    return sorted;
  });
  return fallback ? canonicalJsonSlow(value) : json;
}

/**
 * The reference implementation of `canonicalJson`, which builds the JSON by hand.
 */
export function canonicalJsonSlow(value: unknown): string | undefined {
  const json = value as { toJSON?: () => unknown } | null | undefined;
  const resolved = typeof json?.toJSON === 'function' ? json.toJSON() : value;
  if (resolved === null || typeof resolved !== 'object') {
    return JSON.stringify(resolved);
  }
  if (Array.isArray(resolved)) {
    return `[${resolved.map(item => canonicalJsonSlow(item) ?? 'null').join(',')}]`;
  }
  const members: string[] = [];
  for (const key of Object.keys(resolved).sort()) {
    const member =
      key === CACHE_CONTROL_KEY ? undefined : canonicalJsonSlow((resolved as Record<string, unknown>)[key]);
    if (member !== undefined) {
      members.push(`${JSON.stringify(key)}:${member}`);
    }
  }
  return `{${members.join(',')}}`;
}

function setHashAttribute(span: Span, sha256: Sha256Hex, key: string, value: unknown): void {
  try {
    const json = canonicalJson(value);
    if (json !== undefined) {
      span.setAttribute(key, sha256(json).slice(0, HASH_LENGTH));
    }
  } catch {
    // Values that JSON can't represent, such as BigInts and cycles, get no hash.
  }
}

/**
 * The messages with a `system` or `developer` role at the start of a message list. The start of the list is
 * part of a provider's cached prefix; system messages later in the conversation are not.
 */
export function getLeadingSystemMessages(messages: unknown): unknown[] {
  if (!Array.isArray(messages)) {
    return [];
  }
  const end = messages.findIndex(
    message => !SYSTEM_INSTRUCTION_ROLES.includes((message as { role?: unknown } | null)?.role as string),
  );
  return end === -1 ? messages : messages.slice(0, end);
}

/**
 * Set `gen_ai.tool.definitions.hash` and `gen_ai.system_instructions.hash` from the request values as the
 * caller passed them. They tell a changed prompt prefix apart from an expired provider cache, so they are set
 * whether or not inputs are recorded. Only recording spans pay for the hashing.
 */
export function setRequestHashAttributes(span: Span, tools: unknown, systemInstructions: unknown): void {
  const sha256 = runtimeSha256Hex;
  if (!sha256 || !span.isRecording()) {
    return;
  }
  if (Array.isArray(tools) && tools.length > 0) {
    setHashAttribute(span, sha256, GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE, tools);
  }
  if ((typeof systemInstructions === 'string' || Array.isArray(systemInstructions)) && systemInstructions.length > 0) {
    setHashAttribute(span, sha256, GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE, systemInstructions);
  }
}
