/* oxlint-disable no-bitwise, typescript/no-non-null-assertion -- SHA-256 works on fixed-size arrays of 32-bit words */
import { debug } from '@sentry/core';
import type { Span } from '@sentry/core';
import { DEBUG_BUILD } from '../../debug-build';
import { GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE, GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE } from './gen-ai-attributes';

const HASH_LENGTH = 16;
const SYSTEM_INSTRUCTION_ROLES = ['system', 'developer'];

// Frameworks move cache breakpoints between calls without changing the content.
const CACHE_CONTROL_KEY = 'cache_control';

// SHA-256 round constants (FIPS 180-4, section 4.2.2).
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

function rotateRight(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * The lowercase hex SHA-256 digest of a string's UTF-8 bytes. `node:crypto` is not available on every runtime
 * that runs the AI integrations (e.g. Vercel Edge), and WebCrypto is async, so this is computed in JS.
 */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const blockBytes = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(blockBytes);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  const bitLength = bytes.length * 8;
  view.setUint32(blockBytes - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(blockBytes - 4, bitLength >>> 0);

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < blockBytes; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = rotateRight(w15, 7) ^ rotateRight(w15, 18) ^ (w15 >>> 3);
      const s1 = rotateRight(w2, 17) ^ rotateRight(w2, 19) ^ (w2 >>> 10);
      w[i] = w[i - 16]! + s0 + w[i - 7]! + s1;
    }

    let a = hash[0]!;
    let b = hash[1]!;
    let c = hash[2]!;
    let d = hash[3]!;
    let e = hash[4]!;
    let f = hash[5]!;
    let g = hash[6]!;
    let h = hash[7]!;
    for (let i = 0; i < 64; i++) {
      const t1 =
        (h + (rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)) + ((e & f) ^ (~e & g)) + K[i]! + w[i]!) | 0;
      const t2 = ((rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    hash[0]! += a;
    hash[1]! += b;
    hash[2]! += c;
    hash[3]! += d;
    hash[4]! += e;
    hash[5]! += f;
    hash[6]! += g;
    hash[7]! += h;
  }

  return Array.from(hash, word => word.toString(16).padStart(8, '0')).join('');
}

/**
 * JSON with sorted object keys and without `cache_control` members, as `gen_ai.*.hash` defines it.
 * Unlike `JSON.stringify` with a sorting replacer, this also sorts integer-like keys, which JS objects
 * always enumerate first. Throws on cycles and BigInts, like `JSON.stringify`.
 */
function canonicalJson(value: unknown, ancestors: unknown[]): string | undefined {
  const json = value as { toJSON?: () => unknown } | null | undefined;
  const resolved = typeof json?.toJSON === 'function' ? json.toJSON() : value;
  if (resolved === null || typeof resolved !== 'object') {
    return JSON.stringify(resolved);
  }
  if (ancestors.includes(resolved)) {
    throw new TypeError('Cannot hash a circular structure');
  }

  ancestors.push(resolved);
  let result: string;
  if (Array.isArray(resolved)) {
    result = `[${resolved.map(item => canonicalJson(item, ancestors) ?? 'null').join(',')}]`;
  } else {
    const members: string[] = [];
    for (const key of Object.keys(resolved).sort()) {
      const member =
        key === CACHE_CONTROL_KEY ? undefined : canonicalJson((resolved as Record<string, unknown>)[key], ancestors);
      if (member !== undefined) {
        members.push(`${JSON.stringify(key)}:${member}`);
      }
    }
    result = `{${members.join(',')}}`;
  }
  ancestors.pop();
  return result;
}

function setHashAttribute(span: Span, key: string, value: unknown): void {
  try {
    const json = canonicalJson(value, []);
    if (json !== undefined) {
      span.setAttribute(key, sha256Hex(json).slice(0, HASH_LENGTH));
    }
  } catch (error) {
    DEBUG_BUILD && debug.warn(`Failed to compute ${key}:`, error);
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
    message =>
      !message ||
      typeof message !== 'object' ||
      !SYSTEM_INSTRUCTION_ROLES.includes((message as { role?: unknown }).role as string),
  );
  return end === -1 ? messages : messages.slice(0, end);
}

/**
 * Set `gen_ai.tool.definitions.hash` and `gen_ai.system_instructions.hash` from the request values as the
 * caller passed them. They tell a changed prompt prefix apart from an expired provider cache, so they are set
 * whether or not inputs are recorded. Only recording spans pay for the hashing.
 */
export function setRequestHashAttributes(span: Span, tools: unknown, systemInstructions: unknown): void {
  if (!span.isRecording()) {
    return;
  }
  if (Array.isArray(tools) && tools.length > 0) {
    setHashAttribute(span, GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE, tools);
  }
  if ((typeof systemInstructions === 'string' || Array.isArray(systemInstructions)) && systemInstructions.length > 0) {
    setHashAttribute(span, GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE, systemInstructions);
  }
}
