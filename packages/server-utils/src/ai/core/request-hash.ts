import type { Span } from '@sentry/core';
import { GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE, GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE } from './gen-ai-attributes';

const HASH_LENGTH = 16;
const SYSTEM_INSTRUCTION_ROLES = ['system', 'developer'];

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

function setHashAttribute(span: Span, sha256: Sha256Hex, key: string, value: unknown): void {
  try {
    // The JSON as the provider client sends it: keys in insertion order, `cache_control` kept.
    const json = JSON.stringify(value);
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
