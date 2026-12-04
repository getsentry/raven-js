export type {
  Breadcrumb,
  BreadcrumbHint,
  Log,
  LogSeverityLevel,
  Metric,
  PolymorphicRequest,
  RequestEventData,
  SdkInfo,
  Event,
  EventHint,
  ErrorEvent,
  Exception,
  FeatureFlagsIntegration,
  Session,
  SeverityLevel,
  Span,
  StackFrame,
  Stacktrace,
  Thread,
  User,
} from '@sentry/core';

export type { DenoOptions } from './types';

export {
  addEventProcessor,
  addBreadcrumb,
  addIntegration,
  captureException,
  captureEvent,
  captureMessage,
  parameterize,
  captureFeedback,
  close,
  createTransport,
  continueTrace,
  lastEventId,
  flush,
  getClient,
  isInitialized,
  isEnabled,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
  setCurrentClient,
  Scope,
  SDK_VERSION,
  setContext,
  setExtra,
  setExtras,
  setTag,
  setTags,
  setAttribute,
  setAttributes,
  setUser,
  setConversationId,
  getSpanStatusFromHttpCode,
  setHttpStatus,
  withScope,
  withIsolationScope,
  captureCheckIn,
  withMonitor,
  setMeasurement,
  getActiveSpan,
  getRootSpan,
  getTraceData,
  getTraceMetaTags,
  startSpan,
  startInactiveSpan,
  startSpanManual,
  startNewTrace,
  bindScopeToEmitter,
  suppressTracing,
  withActiveSpan,
  getSpanDescendants,
  eventFiltersIntegration,
  linkedErrorsIntegration,
  functionToStringIntegration,
  requestDataIntegration,
  captureConsoleIntegration,
  consoleIntegration,
  dedupeIntegration,
  extraErrorDataIntegration,
  rewriteFramesIntegration,
  moduleMetadataIntegration,
  supabaseIntegration,
  instrumentSupabaseClient,
  zodErrorsIntegration,
  // oxlint-disable-next-line typescript/no-deprecated
  SEMANTIC_ATTRIBUTE_SENTRY_OP,
  // oxlint-disable-next-line typescript/no-deprecated
  SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN,
  SEMANTIC_ATTRIBUTE_SENTRY_SAMPLE_RATE,
  startSession,
  captureSession,
  endSession,
  spanToStaticSpanJSON,
  spanToJSON,
  spanToTraceHeader,
  spanToBaggageHeader,
  updateSpanName,
  createConsolaReporter,
  featureFlagsIntegration,
  growthbookIntegration,
  metrics,
  withStaticSpan,
  // oxlint-disable-next-line typescript/no-deprecated
  withStreamedSpan,
  logger,
  consoleLoggingIntegration,
  spanStreamingIntegration,
} from '@sentry/core';
export {
  handleTunnelRequestIfMatched,
  isTunnelRequest,
  trpcMiddleware,
  wrapMcpServerWithSentry,
} from '@sentry/core/server';
export type { TunnelRequestLike } from '@sentry/core/server';
export { serveTunnelIntegration } from './integrations/serveTunnel';
export { getTunnelPath, handleTunnelRequest } from '@sentry/core';
export type { HandleTunnelRequestOptions, ServerTunnelOptions } from '@sentry/core';
export {
  instrumentPostgresJsSql,
  prismaIntegration,
  instrumentOpenAiClient,
  instrumentAnthropicAiClient,
  instrumentGoogleGenAIClient,
  instrumentMistralAiClient,
  instrumentTypeSafeClient,
  createLangChainCallbackHandler,
  instrumentLangChainEmbeddings,
  instrumentStateGraph,
  instrumentStateGraphCompile,
  instrumentCreateReactAgent,
} from '@sentry/server-utils';
export type { FlueOptions } from '@sentry/server-utils';

export { DenoClient } from './client';

export {
  getDefaultIntegrations,
  getDefaultIntegrationsWithoutPerformance,
  init,
  initWithoutDefaultIntegrations,
} from './sdk';
export { denoServeIntegration } from './integrations/deno-serve';
export type { DenoServeIntegrationOptions } from './integrations/deno-serve';
export { fetchIntegration } from './integrations/fetch';
export type { FetchIntegrationOptions } from '@sentry/core';
export { denoHttpIntegration } from './integrations/http';
export { modulesIntegration } from './integrations/modules';
export type { DenoHttpIntegrationOptions } from './integrations/http';

// The orchestrion channel integrations, re-exported from `@sentry/server-utils`.
// Most are in the default set; `dataloader` and `knex` are opt-in (add them to
// `integrations` to enable), matching Node. Re-export every one that `sdk.ts`
// adds to the defaults, so users who customize `defaultIntegrations` can re-add it.
export {
  amqplibIntegration,
  anthropicAIIntegration,
  awsIntegration,
  BullMQTelemetry,
  createSentryWinstonTransport,
  cron,
  dataloaderIntegration,
  redisIntegration,
  expressIntegration,
  firebaseIntegration,
  genericPoolIntegration,
  googleGenAIIntegration,
  graphqlIntegration,
  fastifyIntegration,
  hapiIntegration,
  honoIntegration,
  honoMiddleware,
  kafkaIntegration,
  knexIntegration,
  koaIntegration,
  langChainIntegration,
  langGraphIntegration,
  mastraIntegration,
  piAiIntegration,
  piDurableIntegration,
  mcpServerIntegration,
  SentryMastraExporter,
  createFlueInstrumentation,
  lruMemoizerIntegration,
  mongoIntegration,
  mongooseIntegration,
  mysqlIntegration,
  mysql2Integration,
  nitroIntegration,
  mistralAIIntegration,
  orpcIntegration,
  openAIIntegration,
  pinoIntegration,
  groqIntegration,
  tanstackAIIntegration,
  togetherAIIntegration,
  typesafeIntegration,
  postgresIntegration,
  postgresJsIntegration,
  neonIntegration,
  clickhouseIntegration,
  cronJobIntegration,
  nodeCronIntegration,
  nodeScheduleIntegration,
  tediousIntegration,
  eveConversationHook,
  eveIntegration,
  getInstrumentedModuleNames,
} from '@sentry/server-utils';
export {
  // oxlint-disable-next-line typescript/no-deprecated
  expressErrorHandler,
  // oxlint-disable-next-line typescript/no-deprecated
  setupExpressErrorHandler,
  // oxlint-disable-next-line typescript/no-deprecated
  setupHapiErrorHandler,
} from '@sentry/server-utils';
export { openTelemetryIntegration, getOtlpTracesEndpoint } from '@sentry/server-utils/no-diagnostic-channels';
// Deprecated aliases kept for back-compat. Each forwards to the shared
// integration above, so its name is the shared name (e.g. `Mysql`), not the old
// `Deno*` name. See each alias's `@deprecated` note.
/* eslint-disable typescript/no-deprecated */
export { denoMysqlIntegration } from './integrations/mysql';
export { denoPostgresIntegration } from './integrations/postgres';
export { denoAmqplibIntegration } from './integrations/amqplib';
export { denoKoaIntegration } from './integrations/koa';
export { denoMongooseIntegration } from './integrations/mongoose';
export { denoDataloaderIntegration } from './integrations/dataloader';
export { denoKnexIntegration } from './integrations/knex';
export { denoRedisIntegration } from './integrations/redis';
/* eslint-enable typescript/no-deprecated */
export { denoContextIntegration } from './integrations/context';
export { globalHandlersIntegration } from './integrations/globalhandlers';
export { normalizePathsIntegration } from './integrations/normalizepaths';
export { contextLinesIntegration } from './integrations/contextlines';
export { denoCronIntegration } from './integrations/deno-cron';
export { breadcrumbsIntegration } from './integrations/breadcrumbs';
export { vercelAIIntegration } from './integrations/tracing/vercelai';
export { denoRuntimeMetricsIntegration, type DenoRuntimeMetricsOptions } from './integrations/denoRuntimeMetrics';
