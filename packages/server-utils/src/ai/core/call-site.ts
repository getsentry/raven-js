import { debug } from '@sentry/core';
import type { Span } from '@sentry/core';
import { filenameIsInApp } from '@sentry/core/server';
import { CODE_FILE_PATH, CODE_FUNCTION, CODE_LINE_NUMBER } from '@sentry/conventions/attributes';
import { DEBUG_BUILD } from '../../debug-build';

// Enough to get past the SDK, Node and library frames that sit between a tracing channel subscriber and the
// user's call. With a boundary, the first collected frame is usually the call site itself.
const CALL_SITE_FRAME_LIMIT = 20;

/** The SDK function that user or library code called. Frames from it inward are not the call site. */
export type GenAiCallSiteBoundary = (...args: never[]) => unknown;

type StackHolder = { stack?: unknown };
type PendingCallSite = { holder: StackHolder; calledFromLibrary: boolean };

// `Error.captureStackTrace` only collects the frames. V8 builds `stack` on first access, so reading the frames
// happens once the span ends, not while the request starts.
const pendingCallSites = new WeakMap<Span, PendingCallSite>();

/**
 * Records where in the user's code the request of a gen_ai span was made. Call it synchronously, while the
 * caller is on the stack, and only for LLM request spans.
 *
 * Pass `boundary` when the user, or a library, called an SDK function directly, such as a method of an
 * instrumented client: that function and every frame inside it are skipped. Without it, the span was started
 * from inside the instrumented library, such as from a tracing channel subscriber, and the call site is the
 * first in-app frame outside of the library.
 */
export function captureGenAiCallSite(span: Span, boundary?: GenAiCallSiteBoundary): void {
  // Not every runtime has it. Without it, the stack would have to be captured with `new Error()`, which formats
  // it right away.
  if (!(Error.captureStackTrace as typeof Error.captureStackTrace | undefined) || !span.isRecording()) {
    return;
  }

  const holder: StackHolder = {};
  const stackTraceLimit = Error.stackTraceLimit;
  Error.stackTraceLimit = CALL_SITE_FRAME_LIMIT;
  try {
    Error.captureStackTrace(holder, boundary || captureGenAiCallSite);
  } finally {
    Error.stackTraceLimit = stackTraceLimit;
  }
  pendingCallSites.set(span, { holder, calledFromLibrary: !boundary });
}

/** Sets the `code.*` attributes from the call site that {@link captureGenAiCallSite} recorded for the span. */
export function setGenAiCallSiteAttributes(span: Span): void {
  const pending = pendingCallSites.get(span);
  if (!pending) {
    return;
  }
  pendingCallSites.delete(span);

  try {
    const callSite = findCallSite(readCallSites(pending.holder), pending.calledFromLibrary);
    if (callSite) {
      span.setAttributes({
        [CODE_FILE_PATH]: callSite.filename,
        [CODE_FUNCTION]: callSite.function,
        [CODE_LINE_NUMBER]: callSite.lineno,
      });
    }
  } catch (error) {
    DEBUG_BUILD && debug.warn('[gen_ai] Could not read the call site', error);
  }
}

// Formatting the frames into a string and parsing it back costs more than the rest of the span, so read V8's
// structured call sites instead.
function readCallSites(holder: StackHolder): NodeJS.CallSite[] | undefined {
  // oxlint-disable-next-line typescript/unbound-method -- it's put back on `Error` unchanged
  const prepareStackTrace = Error.prepareStackTrace;
  Error.prepareStackTrace = (_error, callSites) => callSites;
  try {
    const callSites = holder.stack;
    return Array.isArray(callSites) ? callSites : undefined;
  } finally {
    Error.prepareStackTrace = prepareStackTrace;
  }
}

function findCallSite(
  callSites: NodeJS.CallSite[] | undefined,
  calledFromLibrary: boolean,
): { filename: string; function: string | undefined; lineno: number | undefined } | undefined {
  // SDK frames are not in-app when the SDK is installed in `node_modules`, but they are when it's linked
  // or bundled. Either way, the library's frames come after them.
  let pastLibrary = !calledFromLibrary;
  for (const callSite of callSites || []) {
    const fileName = callSite.getFileName();
    const filename = fileName?.startsWith('file://') ? decodeURI(fileName.slice('file://'.length)) : fileName;
    if (!filename || !filenameIsInApp(filename, callSite.isNative())) {
      pastLibrary = true;
    } else if (pastLibrary) {
      return {
        filename,
        function: callSite.getFunctionName() || undefined,
        lineno: callSite.getLineNumber() ?? undefined,
      };
    }
  }
  return undefined;
}
