import { Session as InspectorSession } from 'node:inspector';
import { parentPort, workerData } from 'node:worker_threads';
import type { DebugImage, Event, ScopeData, Session, StackFrame } from '@sentry/core';
import {
  applyScopeDataToEvent,
  createEventEnvelope,
  createSessionEnvelope,
  generateSpanId,
  getEnvelopeEndpointWithUrlEncodedAuth,
  makeSession,
  normalizeUrlToBase,
  stripSentryFramesAndReverse,
  updateSession,
  uuid4,
} from '@sentry/core';
import { callFrameToStackFrame, watchdogTimer } from '@sentry/core/server';
import { createGetModuleFromFilename } from '@sentry/server-utils';
import { makeNodeTransport } from '../../transports';
import type { WorkerStartData } from './common';

type VoidFunction = () => void;

const options: WorkerStartData = workerData;
let session: Session | undefined;
let sentAnrEvents = 0;
let mainDebugImages: Record<string, string> = {};

function log(msg: string): void {
  if (options.debug) {
    // oxlint-disable-next-line sdk/no-unsandboxed-console -- runs in a worker thread, where the SDK does not instrument the console
    console.log(`[ANR Worker] ${msg}`);
  }
}

const url = getEnvelopeEndpointWithUrlEncodedAuth(options.dsn, options.tunnel, options.sdkMetadata.sdk);
const transport = makeNodeTransport({
  url,
  recordDroppedEvent: () => {
    //
  },
});

async function sendAbnormalSession(): Promise<void> {
  // of we have an existing session passed from the main thread, send it as abnormal
  if (session) {
    log('Sending abnormal session');

    updateSession(session, {
      status: 'abnormal',
      abnormal_mechanism: 'anr_foreground',
      release: options.release,
      environment: options.environment,
    });

    const envelope = createSessionEnvelope(session, options.dsn, options.sdkMetadata, options.tunnel);
    // Log the envelope so to aid in testing
    log(JSON.stringify(envelope));

    await transport.send(envelope);

    try {
      // Notify the main process that the session has ended so the session can be cleared from the scope
      parentPort?.postMessage('session-ended');
    } catch {
      // ignore
    }
  }
}

log('Started');

function prepareStackFrames(stackFrames: StackFrame[] | undefined): StackFrame[] | undefined {
  if (!stackFrames) {
    return undefined;
  }

  // Strip Sentry frames and reverse the stack frames so they are in the correct order
  const strippedFrames = stripSentryFramesAndReverse(stackFrames);

  // If we have an app root path, rewrite the filenames to be relative to the app root
  if (options.appRootPath) {
    for (const frame of strippedFrames) {
      if (!frame.filename) {
        continue;
      }

      frame.filename = normalizeUrlToBase(frame.filename, options.appRootPath);
    }
  }

  return strippedFrames;
}

function applyDebugMeta(event: Event): void {
  if (Object.keys(mainDebugImages).length === 0) {
    return;
  }

  const normalisedDebugImages = options.appRootPath ? {} : mainDebugImages;
  if (options.appRootPath) {
    for (const [path, debugId] of Object.entries(mainDebugImages)) {
      normalisedDebugImages[normalizeUrlToBase(path, options.appRootPath)] = debugId;
    }
  }

  const filenameToDebugId = new Map<string, string>();

  for (const exception of event.exception?.values || []) {
    for (const frame of exception.stacktrace?.frames || []) {
      const filename = frame.abs_path || frame.filename;
      if (filename && normalisedDebugImages[filename]) {
        filenameToDebugId.set(filename, normalisedDebugImages[filename]);
      }
    }
  }

  if (filenameToDebugId.size > 0) {
    const images: DebugImage[] = [];
    for (const [code_file, debug_id] of filenameToDebugId.entries()) {
      images.push({
        type: 'sourcemap',
        code_file,
        debug_id,
      });
    }
    event.debug_meta = { images };
  }
}

function applyScopeToEvent(event: Event, scope: ScopeData): void {
  applyScopeDataToEvent(event, scope);

  if (!event.contexts?.trace) {
    const { traceId, parentSpanId, propagationSpanId } = scope.propagationContext;
    event.contexts = {
      trace: {
        trace_id: traceId,
        span_id: propagationSpanId || generateSpanId(),
        parent_span_id: parentSpanId,
      },
      ...event.contexts,
    };
  }
}

async function sendAnrEvent(frames?: StackFrame[], scope?: ScopeData): Promise<void> {
  if (sentAnrEvents >= options.maxAnrEvents) {
    return;
  }

  sentAnrEvents += 1;

  await sendAbnormalSession();

  log('Sending event');

  const event: Event = {
    event_id: uuid4(),
    contexts: options.contexts,
    release: options.release,
    environment: options.environment,
    dist: options.dist,
    platform: 'node',
    level: 'error',
    exception: {
      values: [
        {
          type: 'ApplicationNotResponding',
          value: `Application Not Responding for at least ${options.anrThreshold} ms`,
          stacktrace: { frames: prepareStackFrames(frames) },
          // This ensures the UI doesn't say 'Crashed in' for the stack trace
          mechanism: { type: 'ANR' },
        },
      ],
    },
    tags: options.staticTags,
  };

  if (scope) {
    applyScopeToEvent(event, scope);
  }

  applyDebugMeta(event);

  const envelope = createEventEnvelope(event, options.dsn, options.sdkMetadata, options.tunnel);
  // Log the envelope to aid in testing
  log(JSON.stringify(envelope));

  await transport.send(envelope);
  await transport.flush(2000);

  if (sentAnrEvents >= options.maxAnrEvents) {
    // Delay for 5 seconds so that stdio can flush if the main event loop ever restarts.
    // This is mainly for the benefit of logging or debugging.
    // oxlint-disable-next-line sdk/require-timer-unref -- runs in the ANR worker thread and exits it on purpose
    setTimeout(() => {
      process.exit(0);
    }, 5_000);
  }
}

let debuggerPause: VoidFunction | undefined;

if (options.captureStackTrace) {
  log('Connecting to debugger');

  const session = new InspectorSession();
  session.connectToMainThread();

  log('Connected to debugger');

  // Collect scriptId -> url map so we can look up the filenames later
  const scripts = new Map<string, string>();

  session.on('Debugger.scriptParsed', event => {
    scripts.set(event.params.scriptId, event.params.url);
  });

  session.on('Debugger.paused', event => {
    if (event.params.reason !== 'other') {
      return;
    }

    try {
      log('Debugger paused');

      // copy the frames
      const callFrames = [...event.params.callFrames];

      const getModuleName = options.appRootPath ? createGetModuleFromFilename(options.appRootPath) : () => undefined;
      const stackFrames = callFrames.map(frame =>
        callFrameToStackFrame(frame, scripts.get(frame.location.scriptId), getModuleName),
      );

      // Runtime.evaluate may never return if the event loop is blocked indefinitely
      // In that case, we want to send the event anyway
      // oxlint-disable-next-line sdk/require-timer-unref -- sends the ANR event if the debugger never answers, so it has to fire
      const getScopeTimeout = setTimeout(() => {
        sendAnrEvent(stackFrames).then(null, () => {
          log('Sending ANR event failed.');
        });
      }, 5_000);

      // Evaluate a script in the currently paused context
      session.post(
        'Runtime.evaluate',
        {
          // Grab the trace context from the current scope
          expression: 'global.__SENTRY_GET_SCOPES__();',
          // Don't re-trigger the debugger if this causes an error
          silent: true,
          // Serialize the result to json otherwise only primitives are supported
          returnByValue: true,
        },
        (err, param) => {
          if (err) {
            log(`Error executing script: '${err.message}'`);
          }

          clearTimeout(getScopeTimeout);

          const scopes = param?.result ? (param.result.value as ScopeData) : undefined;

          session.post('Debugger.resume');
          session.post('Debugger.disable');

          sendAnrEvent(stackFrames, scopes).then(null, () => {
            log('Sending ANR event failed.');
          });
        },
      );
    } catch (e) {
      session.post('Debugger.resume');
      session.post('Debugger.disable');
      throw e;
    }
  });

  debuggerPause = () => {
    try {
      session.post('Debugger.enable', () => {
        session.post('Debugger.pause');
      });
    } catch {
      //
    }
  };
}

function createHrTimer(): { getTimeMs: () => number; reset: VoidFunction } {
  let lastPoll = process.hrtime.bigint();

  return {
    getTimeMs: (): number => {
      return Number((process.hrtime.bigint() - lastPoll) / 1_000_000n);
    },
    reset: (): void => {
      lastPoll = process.hrtime.bigint();
    },
  };
}

function watchdogTimeout(): void {
  log('Watchdog timeout');

  if (debuggerPause) {
    log('Pausing debugger to capture stack trace');
    debuggerPause();
  } else {
    log('Capturing event without a stack trace');
    sendAnrEvent().then(null, () => {
      log('Sending ANR event failed on watchdog timeout.');
    });
  }
}

const { poll } = watchdogTimer(createHrTimer, options.pollInterval, options.anrThreshold, watchdogTimeout);

parentPort?.on('message', (msg: { session: Session | undefined; debugImages?: Record<string, string> }) => {
  if (msg.session) {
    session = makeSession(msg.session);
  }

  if (msg.debugImages) {
    mainDebugImages = msg.debugImages;
  }

  poll();
});

// Signal that the worker is fully set up: the inspector session (when capturing stack traces) is
// connected to the main thread and the watchdog is armed. Consumers that restart the worker can wait
// for this before blocking the event loop, since the main-thread inspector stays open across restarts
// and gives no signal that the new worker has reconnected.
parentPort?.postMessage('worker-ready');
