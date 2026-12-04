import type { Span } from '@sentry/core';
import {
  GEN_AI_INPUT_MESSAGES_HASH_ATTRIBUTE,
  GEN_AI_INPUT_MESSAGES_PREFIX_HASH_ATTRIBUTE,
  GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE,
  GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE,
} from './gen-ai-attributes';

const HASH_LENGTH = 16;
const SYSTEM_INSTRUCTION_ROLES = ['system', 'developer'];
// OpenAI Responses API input items that the model produced, besides `assistant` messages and the `*_call` items.
const MODEL_OUTPUT_ITEM_TYPES = ['reasoning', 'mcp_list_tools'];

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

function isModelOutput(item: unknown): boolean {
  const { role, type } = (item ?? {}) as { role?: unknown; type?: unknown };
  return (
    role === 'assistant' ||
    (typeof type === 'string' && (MODEL_OUTPUT_ITEM_TYPES.includes(type) || type.endsWith('_call')))
  );
}

// Apps move the `cache_control` breakpoint to the newest message on each call, so it must not change the hash of
// the older messages.
function withoutCacheControl(key: string, value: unknown): unknown {
  return key === 'cache_control' ? undefined : value;
}

function setMessageHashAttributes(span: Span, sha256: Sha256Hex, messages: unknown): void {
  if (!Array.isArray(messages)) {
    return;
  }
  const items = messages.slice(getLeadingSystemMessages(messages).length);
  if (items.length === 0) {
    return;
  }

  // The prefix ends before the model's latest turn: skip the messages after it, then the turn itself. It equals the
  // full message list of the call that produced that turn.
  let prefixEnd = items.length;
  while (prefixEnd > 0 && !isModelOutput(items[prefixEnd - 1])) {
    prefixEnd--;
  }
  while (prefixEnd > 0 && isModelOutput(items[prefixEnd - 1])) {
    prefixEnd--;
  }

  try {
    // Each message is serialized once: the JSON of a list is `[` + its items joined by `,` + `]`.
    const parts = items.map(item => JSON.stringify(item, withoutCacheControl) ?? 'null');
    span.setAttribute(GEN_AI_INPUT_MESSAGES_HASH_ATTRIBUTE, sha256(`[${parts.join(',')}]`).slice(0, HASH_LENGTH));
    if (prefixEnd > 0) {
      const prefixJson = `[${parts.slice(0, prefixEnd).join(',')}]`;
      span.setAttribute(GEN_AI_INPUT_MESSAGES_PREFIX_HASH_ATTRIBUTE, sha256(prefixJson).slice(0, HASH_LENGTH));
    }
  } catch {
    // Messages that JSON can't represent, such as BigInts and cycles, get no hash.
  }
}

/**
 * Set the `gen_ai.*.hash` attributes of the tool definitions, system instructions, and input messages from the
 * request values as the caller passed them. Pass `undefined` messages for a request that continues a conversation
 * stored by the provider. The hashes tell a changed prompt prefix apart from an expired provider cache, so they are
 * set whether or not inputs are recorded. Only recording spans pay for the hashing.
 */
export function setRequestHashAttributes(
  span: Span,
  tools: unknown,
  systemInstructions: unknown,
  messages: unknown,
): void {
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
  setMessageHashAttributes(span, sha256, messages);
}
