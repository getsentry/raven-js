import type { EventHint } from '../types/event';

/**
 * How the Dedupe integration treats an error event. The client sets it before event processors run.
 *
 * - `ignore`: The error is never sent. Dedupe does not compare it and does not remember it.
 */
export type DedupeContext = { mode: 'ignore' };

const dedupeContexts = new WeakMap<EventHint, DedupeContext>();

/** Sets how the Dedupe integration treats the error event of this hint. */
export function setDedupeContext(hint: EventHint, context: DedupeContext): void {
  dedupeContexts.set(hint, context);
}

/** Gets how the Dedupe integration treats the error event of this hint. */
export function getDedupeContext(hint: EventHint): DedupeContext | undefined {
  return dedupeContexts.get(hint);
}
