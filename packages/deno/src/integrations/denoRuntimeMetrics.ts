import { SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { _INTERNAL_safeDateNow, defineIntegration, metrics } from '@sentry/core';

const INTEGRATION_NAME = 'DenoRuntimeMetrics' as const;
const DEFAULT_INTERVAL_MS = 30_000;
const MIN_INTERVAL_MS = 1_000;

export interface DenoRuntimeMetricsOptions {
  /**
   * Which metrics to collect.
   *
   * Default on (4 metrics):
   * - `memRss` — Resident Set Size (actual memory footprint)
   * - `memHeapUsed` — V8 heap currently in use
   * - `memHeapTotal` — total V8 heap allocated
   * - `uptime` — process uptime (detect restarts/crashes)
   *
   * Default off (opt-in):
   * - `memExternal` — external memory (JS objects outside the V8 isolate)
   *
   * Note: CPU utilization and event loop metrics are not available in Deno.
   */
  collect?: {
    memRss?: boolean;
    memHeapUsed?: boolean;
    memHeapTotal?: boolean;
    memExternal?: boolean;
    uptime?: boolean;
  };
  /**
   * How often to collect metrics, in milliseconds.
   * Minimum allowed value is 1000ms.
   * @default 30000
   * @minimum 1000
   */
  collectionIntervalMs?: number;
}

/**
 * Automatically collects Deno runtime metrics and emits them to Sentry.
 *
 * @example
 * ```ts
 * Sentry.init({
 *   integrations: [
 *     Sentry.denoRuntimeMetricsIntegration(),
 *   ],
 * });
 * ```
 */
export const denoRuntimeMetricsIntegration = defineIntegration((options: DenoRuntimeMetricsOptions = {}) => {
  const rawInterval = options.collectionIntervalMs ?? DEFAULT_INTERVAL_MS;
  let collectionIntervalMs: number;
  if (!Number.isFinite(rawInterval)) {
    // oxlint-disable-next-line sdk/no-unsandboxed-console -- runs when the integration is created, usually before `init()` instruments the console
    console.warn(
      `[Sentry] denoRuntimeMetricsIntegration: collectionIntervalMs (${rawInterval}) is invalid. Using default of ${DEFAULT_INTERVAL_MS}ms.`,
    );
    collectionIntervalMs = DEFAULT_INTERVAL_MS;
  } else if (rawInterval < MIN_INTERVAL_MS) {
    // oxlint-disable-next-line sdk/no-unsandboxed-console -- runs when the integration is created, usually before `init()` instruments the console
    console.warn(
      `[Sentry] denoRuntimeMetricsIntegration: collectionIntervalMs (${rawInterval}) is below the minimum of ${MIN_INTERVAL_MS}ms. Using minimum of ${MIN_INTERVAL_MS}ms.`,
    );
    collectionIntervalMs = MIN_INTERVAL_MS;
  } else {
    collectionIntervalMs = rawInterval;
  }
  const collect = {
    // Default on
    memRss: true,
    memHeapUsed: true,
    memHeapTotal: true,
    uptime: true,
    // Default off
    memExternal: false,
    ...options.collect,
  };

  let intervalId: number | undefined;
  let prevFlushTime: number = 0;

  /* oxlint-disable sdk/valid-span-origin -- a metric origin; trace origin categories apply to spans and logs */
  const METRIC_ATTRIBUTES_BYTE = { unit: 'byte', attributes: { [SENTRY_ORIGIN]: 'auto.deno.runtime_metrics' } };
  const METRIC_ATTRIBUTES_SECOND = { unit: 'second', attributes: { [SENTRY_ORIGIN]: 'auto.deno.runtime_metrics' } };
  /* oxlint-enable sdk/valid-span-origin */

  function collectMetrics(): void {
    const now = _INTERNAL_safeDateNow();
    const elapsed = now - prevFlushTime;

    if (collect.memRss || collect.memHeapUsed || collect.memHeapTotal || collect.memExternal) {
      const mem = Deno.memoryUsage();
      if (collect.memRss) {
        metrics.gauge('deno.runtime.mem.rss', mem.rss, METRIC_ATTRIBUTES_BYTE);
      }
      if (collect.memHeapUsed) {
        metrics.gauge('deno.runtime.mem.heap_used', mem.heapUsed, METRIC_ATTRIBUTES_BYTE);
      }
      if (collect.memHeapTotal) {
        metrics.gauge('deno.runtime.mem.heap_total', mem.heapTotal, METRIC_ATTRIBUTES_BYTE);
      }
      if (collect.memExternal) {
        metrics.gauge('deno.runtime.mem.external', mem.external, METRIC_ATTRIBUTES_BYTE);
      }
    }

    if (collect.uptime && elapsed > 0) {
      metrics.count('deno.runtime.process.uptime', elapsed / 1000, METRIC_ATTRIBUTES_SECOND);
    }

    prevFlushTime = now;
  }

  return {
    name: INTEGRATION_NAME,

    setup(): void {
      prevFlushTime = _INTERNAL_safeDateNow();

      // Guard against double setup (e.g. re-init).
      if (intervalId) {
        clearInterval(intervalId);
      }
      // setInterval in Deno returns a number at runtime (global API, not node:timers).
      // @types/node in the monorepo overrides the global type to NodeJS.Timeout, so we cast.
      intervalId = setInterval(collectMetrics, collectionIntervalMs) as unknown as number;
      Deno.unrefTimer(intervalId);
    },

    teardown(): void {
      if (intervalId) {
        clearInterval(intervalId);
        intervalId = undefined;
      }
    },
  };
});
