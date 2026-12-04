export { httpIntegration } from './integrations/http';
export { awsLambdaWebIntegration } from './integrations/awsLambdaWeb';
export { nativeNodeFetchIntegration } from './integrations/node-fetch';
export { fsIntegration } from './integrations/fs';
// oxlint-disable-next-line typescript/no-deprecated
export { expressErrorHandler, setupExpressErrorHandler } from '@sentry/server-utils';
export {
  amqplibIntegration,
  anthropicAIIntegration,
  awsIntegration,
  BullMQTelemetry,
  createSentryWinstonTransport,
  cron,
  dataloaderIntegration,
  expressIntegration,
  type ExpressIntegrationOptions,
  firebaseIntegration,
  genericPoolIntegration,
  cronJobIntegration,
  type CronJobIntegrationOptions,
  nodeCronIntegration,
  type NodeCronIntegrationOptions,
  nodeScheduleIntegration,
  type NodeScheduleIntegrationOptions,
  googleGenAIIntegration,
  graphqlIntegration,
  groqIntegration,
  hapiIntegration,
  honoIntegration,
  honoMiddleware,
  kafkaIntegration,
  knexIntegration,
  koaIntegration,
  orpcIntegration,
  langChainIntegration,
  langGraphIntegration,
  lruMemoizerIntegration,
  createFlueInstrumentation,
  mastraIntegration,
  piAiIntegration,
  piDurableIntegration,
  mcpServerIntegration,
  SentryMastraExporter,
  mongoIntegration,
  mongooseIntegration,
  mysqlIntegration,
  mistralAIIntegration,
  mysql2Integration,
  nitroIntegration,
  openAIIntegration,
  pinoIntegration,
  tanstackAIIntegration,
  togetherAIIntegration,
  typesafeIntegration,
  postgresIntegration,
  postgresJsIntegration,
  neonIntegration,
  clickhouseIntegration,
  redisIntegration,
  tediousIntegration,
  vercelAIIntegration,
} from '@sentry/server-utils';
export {
  openTelemetryIntegration,
  getOtlpTracesEndpoint,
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
  instrumentPostgresJsSql,
  fastifyIntegration,
  // oxlint-disable-next-line typescript/no-deprecated
  setupFastifyErrorHandler,
  // oxlint-disable-next-line typescript/no-deprecated
  setupHapiErrorHandler,
} from '@sentry/server-utils';
// oxlint-disable-next-line typescript/no-deprecated -- deprecated but still re-exported for backwards compatibility
export { setupKoaErrorHandler } from './integrations/tracing/koa';
export {
  launchDarklyIntegration,
  buildLaunchDarklyFlagUsedHandler,
  openFeatureIntegration,
  OpenFeatureIntegrationHook,
  statsigIntegration,
  unleashIntegration,
  growthbookIntegration,
} from './integrations/featureFlagShims';

export {
  init,
  getDefaultIntegrations,
  getDefaultIntegrationsWithoutPerformance,
  initWithoutDefaultIntegrations,
} from './sdk';
export { initOpenTelemetry } from './sdk/initOtel';
export { getAutoPerformanceIntegrations } from './integrations/tracing';

export type { NodeOptions } from './types';

export { setOpenTelemetryContextAsyncContextStrategy } from '@sentry/opentelemetry';

export {
  addBreadcrumb,
  isInitialized,
  isEnabled,
  getGlobalScope,
  lastEventId,
  close,
  createTransport,
  flush,
  SDK_VERSION,
  getSpanStatusFromHttpCode,
  setHttpStatus,
  captureCheckIn,
  withMonitor,
  requestDataIntegration,
  functionToStringIntegration,
  eventFiltersIntegration,
  linkedErrorsIntegration,
  addEventProcessor,
  setContext,
  setExtra,
  setExtras,
  setTag,
  setTags,
  setAttribute,
  setAttributes,
  setUser,
  setConversationId,
  // oxlint-disable-next-line typescript/no-deprecated
  SEMANTIC_ATTRIBUTE_SENTRY_OP,
  // oxlint-disable-next-line typescript/no-deprecated
  SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN,
  SEMANTIC_ATTRIBUTE_SENTRY_SAMPLE_RATE,
  setCurrentClient,
  Scope,
  setMeasurement,
  getSpanDescendants,
  parameterize,
  getClient,
  getCurrentScope,
  getIsolationScope,
  getTraceData,
  getTraceMetaTags,
  httpHeadersToSpanAttributes,
  winterCGHeadersToDict,
  continueTrace,
  withScope,
  withIsolationScope,
  captureException,
  captureEvent,
  captureMessage,
  captureFeedback,
  captureConsoleIntegration,
  dedupeIntegration,
  extraErrorDataIntegration,
  experimentalReportSdkConfigIntegration,
  rewriteFramesIntegration,
  startSession,
  captureSession,
  endSession,
  addIntegration,
  moduleMetadataIntegration,
  startSpan,
  startSpanManual,
  startInactiveSpan,
  startNewTrace,
  bindScopeToEmitter,
  suppressTracing,
  getActiveSpan,
  withActiveSpan,
  getRootSpan,
  spanToStaticSpanJSON,
  spanToJSON,
  spanToTraceHeader,
  spanToBaggageHeader,
  updateSpanName,
  supabaseIntegration,
  instrumentSupabaseClient,
  zodErrorsIntegration,
  profiler,
  consoleLoggingIntegration,
  createConsolaReporter,
  featureFlagsIntegration,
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
export { addServerTimingTraceHeader } from './utils/serverTimingHeader';
export { getTunnelPath, handleTunnelRequest } from '@sentry/core';
export type { HandleTunnelRequestOptions, ServerTunnelOptions } from '@sentry/core';

export type {
  Breadcrumb,
  BreadcrumbHint,
  PolymorphicRequest,
  RequestEventData,
  SdkInfo,
  Event,
  EventHint,
  ErrorEvent,
  Exception,
  Session,
  SeverityLevel,
  StackFrame,
  Stacktrace,
  Thread,
  User,
  Span,
  Metric,
  Log,
  LogSeverityLevel,
  FeatureFlagsIntegration,
  ExclusiveEventHintOrCaptureContext,
  CaptureContext,
} from '@sentry/core';

export {
  metrics,
  withStaticSpan,
  // oxlint-disable-next-line typescript/no-deprecated
  withStreamedSpan,
} from '@sentry/core';
export { logger } from './logs/exports';

export { childProcessIntegration } from './integrations/childProcess';
export { consoleIntegration } from './integrations/console';
export { nodeContextIntegration } from './integrations/context';
export { contextLinesIntegration } from './integrations/contextlines';
export { localVariablesIntegration } from './integrations/local-variables';
export { modulesIntegration } from './integrations/modules';
export {
  _INTERNAL_normalizeCollectionInterval,
  nodeRuntimeMetricsIntegration,
  type NodeRuntimeMetricsOptions,
} from './integrations/nodeRuntimeMetrics';
export { onUncaughtExceptionIntegration } from './integrations/onuncaughtexception';
export { onUnhandledRejectionIntegration } from './integrations/onunhandledrejection';
export { spotlightIntegration } from './integrations/spotlight';
export { systemErrorIntegration } from './integrations/systemError';
export { workerThreadsIntegration } from './integrations/workerThreads';
export { NODE_VERSION } from './nodeVersion';
export { defaultStackParser, getSentryRelease } from './sdk/api';
export { getHttpAgent, makeNodeTransport } from './transports';
export { createGetModuleFromFilename } from '@sentry/server-utils';

export { eveConversationHook, eveIntegration, getInstrumentedModuleNames } from '@sentry/server-utils';
export { eveInstrumentation } from './eve';
export { httpServerIntegration } from './integrations/http/httpServerIntegration';
export { httpServerSpansIntegration } from './integrations/http/httpServerSpansIntegration';
export { processSessionIntegration } from './integrations/processSession';
export { NodeClient } from './sdk/client';
// eslint-disable-next-line typescript/no-deprecated
export { anrIntegration, disableAnrDetectionForCallback } from './integrations/anr';
