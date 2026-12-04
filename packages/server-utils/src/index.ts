export * from './exports';

// Exports using diagnostics channels
export { detectOrchestrionSetup } from './orchestrion/detect';
// oxlint-disable-next-line typescript/no-deprecated -- re-exported so the deprecated `setupKoaErrorHandler` can delegate
export { attachKoaErrorHandler } from './integrations/koa/koa-error-handler';
import { attachHapiErrorHandler as _attachHapiErrorHandler } from './integrations/hapi/hapi-error-handler';
export { bindTracingChannelToSpan } from './tracing-channel';
export type { TracingChannelPayloadWithSpan } from './tracing-channel';
export type { InstrumentationConfig } from './orchestrion/apmTypes';
export type { OrchestrionChannelContext } from './orchestrion/types';
// Runtime target of the bundler-injected module snippet. The snippet imports it
// from this entry alongside the module's subscriber factory (see
// `orchestrion/bundler/moduleInjectedTransform.ts`); it is a plain runtime
// helper with no orchestrion build-time dependency.
export { orchestrionModuleInjected } from './utils/moduleInjected';
export {
  subscribe as subscribeDiagnosticsChannel,
  tracingChannel as diagnosticsTracingChannel,
} from './utils/diagnosticsChannel';
export { eveConversationHook, eveIntegration, eveTracePolicy } from './eve';
export { getInstrumentedModuleNames } from './orchestrion/config';
export {
  fastifyIntegration,
  // oxlint-disable-next-line typescript/no-deprecated
  setupFastifyErrorHandler,
} from './integrations/fastify';

/**
 * @deprecated This is a temporary export to avoid breaking changes. It will be removed in the next major version.
 */
export const attachHapiErrorHandler = _attachHapiErrorHandler;

// Integrations
export { prismaIntegration } from './integrations/prisma';
export { amqplibIntegration } from './integrations/amqplib';
export { anthropicAIIntegration } from './integrations/anthropic';
export { awsIntegration } from './integrations/aws-sdk';
export { dataloaderIntegration } from './integrations/dataloader';
export { genericPoolIntegration } from './integrations/generic-pool';
export { cronJobIntegration } from './integrations/cron';
export type { CronJobIntegrationOptions } from './integrations/cron';
export { nodeCronIntegration } from './integrations/node-cron';
export type { NodeCronIntegrationOptions } from './integrations/node-cron';
export { nodeScheduleIntegration } from './integrations/node-schedule';
export type { NodeScheduleIntegrationOptions } from './integrations/node-schedule';
export { cronExpressionToMonitorConfig as _INTERNAL_cronExpressionToMonitorConfig } from './utils/cronMonitoring';
export { cron } from './cron';
export { BullMQTelemetry } from './integrations/bullmq';
export { googleGenAIIntegration } from './integrations/google-genai';
export { graphqlIntegration } from './integrations/graphql';
export {
  hapiIntegration,
  // oxlint-disable-next-line typescript/no-deprecated
  setupHapiErrorHandler,
} from './integrations/hapi';
export { honoIntegration, honoMiddleware } from './integrations/hono';
export type { HonoIntegrationOptions } from './integrations/hono';
export { koaIntegration } from './integrations/koa';
export { orpcIntegration } from './integrations/orpc';
export type { ORPCIntegrationOptions } from './integrations/orpc';
export { redisIntegration } from './integrations/redis';
export { kafkaIntegration } from './integrations/kafkajs';
export { knexIntegration } from './integrations/knex';
export { langChainIntegration } from './integrations/langchain';
export { langGraphIntegration } from './integrations/langgraph';
export { createFlueInstrumentation } from './ai/flue';
export { flueIntegration } from './integrations/flue';
export { piAiIntegration } from './integrations/pi-ai';
export { piDurableIntegration } from './integrations/pi-durable';
export { tanstackAIIntegration } from './integrations/tanstack-ai';
export type { TanstackAIOptions } from './ai/tanstack-ai';
export type { FlueOptions } from './ai/flue';
export { mastraIntegration } from './integrations/mastra';
export { mcpServerIntegration } from './integrations/mcp-server';
export { instrumentTunnelServers, makeServeTunnelIntegration } from './integrations/serveTunnel';
export { instrumentTunnelServer } from './utils/tunnelServer';
export { createGetModuleFromFilename } from './utils/module';
export { SentryMastraExporter } from './ai/mastra';
export { lruMemoizerIntegration } from './integrations/lru-memoizer';
export { mongoIntegration } from './integrations/mongodb';
export { mongooseIntegration } from './integrations/mongoose';
export { mistralAIIntegration } from './integrations/mistral';
export { groqIntegration } from './integrations/groq';
export { togetherAIIntegration } from './integrations/together-ai';
export { typesafeIntegration } from './integrations/typesafe';
export { mysqlIntegration } from './integrations/mysql';
export { mysql2Integration } from './integrations/mysql2';
export { pinoIntegration } from './integrations/pino';
export { createSentryWinstonTransport } from './integrations/winston';
export { openAIIntegration } from './integrations/openai';
export { postgresIntegration } from './integrations/pg';
export { postgresJsIntegration } from './integrations/postgresjs';
export { neonIntegration } from './integrations/neon';
export { clickhouseIntegration } from './integrations/clickhouse';
export { tediousIntegration } from './integrations/tedious';
export { vercelAIIntegration } from './integrations/vercel-ai';
export { expressIntegration } from './integrations/express';
export type { ExpressIntegrationOptions } from './integrations/express/types';
/* oxlint-disable typescript/no-deprecated -- deprecated Express error-handler exports, kept until the next major */
export { expressErrorHandler, setupExpressErrorHandler } from './integrations/express/error-handler';
/* oxlint-enable typescript/no-deprecated */
export { firebaseIntegration } from './integrations/firebase';
export { nitroIntegration } from './integrations/nitro';
export type { NitroIntegrationOptions } from './integrations/nitro';
export { captureNitroRequestError } from './integrations/nitro/captureErrors';
export { instrumentNitroTasks } from './integrations/nitro/instrumentTasks';

export { getTracingIntegrations, getErrorIntegrations } from './integrations';
