import { FAAS_CRON, FAAS_TRIGGER, HTTP_RESPONSE_STATUS_CODE } from '@sentry/conventions/attributes';
import type { IntegrationFn, MonitorConfig, RequestEventData, Scope, Span } from '@sentry/core';
import {
  _INTERNAL_safeDateNow,
  captureCheckIn,
  debug,
  defineIntegration,
  getIsolationScope,
  getRootSpan,
  GLOBAL_OBJ,
  parseStringToURLObject,
  spanToJSON,
  stripUrlQueryAndFragment,
} from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';

const INTEGRATION_NAME = 'VercelCrons' as const;

// Same as in `@sentry/nextjs`. The integration does not know the `maxDuration` of the function, so the limit is high.
export const MAX_RUNTIME_MINUTES = 60 * 12;

type GlobalWithVercelCrons = typeof GLOBAL_OBJ & {
  /** The JSON of the `crons` array of `vercel.json`. The SDK build plugins set it at build time. */
  _sentryVercelCronsConfig?: string;
};

type MonitoredCron = {
  /** The path of `vercel.json`, which can include a query string. */
  path: string;
  pathname: string;
  schedule: string;
  monitorSlug: string;
  monitorConfig: MonitorConfig;
};

type RunningCheckIn = {
  checkInId: string;
  cron: MonitoredCron;
  startTimeInSeconds: number;
};

const _vercelCronsIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      const crons = getInjectedVercelCrons();
      if (!crons.length) {
        return;
      }

      const runningCheckIns = new WeakMap<Span, RunningCheckIn>();
      // A request can start more than one root span (e.g. with `startNewTrace`). A cron run gets one check-in.
      const monitoredRequests = new WeakSet<Scope>();

      client.on('spanStart', span => {
        if (getRootSpan(span) !== span) {
          return;
        }

        const isolationScope = getIsolationScope();
        if (monitoredRequests.has(isolationScope)) {
          return;
        }

        const cron = findCronOfRequest(crons, isolationScope.getScopeData().sdkProcessingMetadata.normalizedRequest);
        if (!cron) {
          return;
        }

        monitoredRequests.add(isolationScope);
        span.setAttributes({ [FAAS_CRON]: cron.schedule, [FAAS_TRIGGER]: 'timer' });
        runningCheckIns.set(span, startCheckIn(cron));
      });

      client.on('spanEnd', span => {
        const checkIn = runningCheckIns.get(span);
        if (!checkIn) {
          return;
        }

        runningCheckIns.delete(span);
        finishCheckIn(span, checkIn);
      });
    },
  };
}) satisfies IntegrationFn;

/**
 * Sends Crons check-ins for the cron jobs of `vercel.json`, which Vercel runs as GET requests with a `vercel-cron`
 * user agent. The monitor slug is the path of the cron job, and its schedule is the monitor config.
 * The root span of the request gets the `faas.cron` and `faas.trigger` attributes.
 *
 * A check-in starts and finishes with the root span of the request, so tracing must be enabled (any sample rate).
 * The SDK build plugin injects the cron jobs. Without them, this integration does nothing.
 */
export const vercelCronsIntegration = defineIntegration(_vercelCronsIntegration);

function getInjectedVercelCrons(): MonitoredCron[] {
  const cronsJson = (GLOBAL_OBJ as GlobalWithVercelCrons)._sentryVercelCronsConfig;
  if (!cronsJson) {
    return [];
  }

  let crons: unknown;
  try {
    crons = JSON.parse(cronsJson);
  } catch {
    DEBUG_BUILD && debug.warn(`[${INTEGRATION_NAME}] Could not parse the cron jobs of vercel.json.`);
    return [];
  }

  return Array.isArray(crons) ? crons.filter(isVercelCron).map(toMonitoredCron) : [];
}

function isVercelCron(cron: unknown): cron is { path: string; schedule: string } {
  return (
    typeof cron === 'object' &&
    cron !== null &&
    'path' in cron &&
    typeof cron.path === 'string' &&
    'schedule' in cron &&
    typeof cron.schedule === 'string'
  );
}

function toMonitoredCron({ path, schedule }: { path: string; schedule: string }): MonitoredCron {
  return {
    path,
    pathname: stripUrlQueryAndFragment(path),
    schedule,
    // Same slug as in `@sentry/nextjs`.
    monitorSlug: path,
    monitorConfig: { maxRuntime: MAX_RUNTIME_MINUTES, schedule: { type: 'crontab', value: schedule } },
  };
}

function findCronOfRequest(crons: MonitoredCron[], request: RequestEventData | undefined): MonitoredCron | undefined {
  const userAgent = request?.headers?.['user-agent'];
  if (!request?.url || !userAgent?.includes('vercel-cron')) {
    return undefined;
  }

  const url = parseStringToURLObject(request.url);
  if (!url) {
    return undefined;
  }

  // Two cron jobs can have the same pathname and differ only in their query string.
  const path = `${url.pathname}${url.search}`;
  const cronWithSamePath = crons.find(cron => cron.path === path);
  if (cronWithSamePath) {
    return cronWithSamePath;
  }

  // Without the same query string, the pathname identifies a cron job only when no other cron job has it.
  const cronsWithSamePathname = crons.filter(cron => cron.pathname === url.pathname);
  return cronsWithSamePathname.length === 1 ? cronsWithSamePathname[0] : undefined;
}

function startCheckIn(cron: MonitoredCron): RunningCheckIn {
  const checkInId = captureCheckIn({ monitorSlug: cron.monitorSlug, status: 'in_progress' }, cron.monitorConfig);
  DEBUG_BUILD && debug.log(`[${INTEGRATION_NAME}] Started check-in "${checkInId}" for "${cron.monitorSlug}".`);

  return { checkInId, cron, startTimeInSeconds: _INTERNAL_safeDateNow() / 1000 };
}

function finishCheckIn(span: Span, { checkInId, cron, startTimeInSeconds }: RunningCheckIn): void {
  const status = hasCronRunFailed(span) ? 'error' : 'ok';

  // Sends the monitor config again, in case the `in_progress` check-in got lost.
  captureCheckIn(
    {
      checkInId,
      monitorSlug: cron.monitorSlug,
      status,
      duration: _INTERNAL_safeDateNow() / 1000 - startTimeInSeconds,
    },
    cron.monitorConfig,
  );
  DEBUG_BUILD && debug.log(`[${INTEGRATION_NAME}] Finished check-in "${checkInId}" with status "${status}".`);
}

function hasCronRunFailed(span: Span): boolean {
  const { status, attributes } = spanToJSON(span);
  const statusCode = attributes[HTTP_RESPONSE_STATUS_CODE];

  // Vercel does not follow redirects, so a 3xx response means that the cron job did not run.
  return (!!status && status !== 'ok') || (typeof statusCode === 'number' && statusCode >= 300);
}
