import { amqplibChannels } from './config/amqplib';
import { anthropicAiChannels } from './config/anthropic-ai';
import { awsSdkChannels } from './config/aws-sdk';
import { clickhouseChannels } from './config/clickhouse';
import { cronChannels } from './config/cron';
import { dataloaderChannels } from './config/dataloader';
import { expressChannels } from './config/express';
import { firebaseChannels } from './config/firebase';
import { genericPoolChannels } from './config/generic-pool';
import { googleGenAiChannels } from './config/google-genai';
import { graphqlChannels } from './config/graphql';
import { groqChannels } from './config/groq';
import { hapiChannels } from './config/hapi';
import { honoChannels } from './config/hono';
import { ioredisChannels } from './config/ioredis';
import { kafkajsChannels } from './config/kafkajs';
import { knexChannels } from './config/knex';
import { koaChannels } from './config/koa';
import { langchainChannels } from './config/langchain';
import { langgraphChannels } from './config/langgraph';
import { lruMemoizerChannels } from './config/lru-memoizer';
import { mastraChannels } from './config/mastra';
import { mcpServerChannels } from './config/mcp-server';
import { mistralChannels } from './config/mistral';
import { mongodbChannels } from './config/mongodb';
import { mongooseChannels } from './config/mongoose';
import { mysql2Channels } from './config/mysql2';
import { mysqlChannels } from './config/mysql';
import { neonChannels } from './config/neon';
import { nestjsChannels } from './config/nestjs';
import { nodeCronChannels } from './config/node-cron';
import { nodeScheduleChannels } from './config/node-schedule';
import { openaiChannels } from './config/openai';
import { orpcChannels } from './config/orpc';
import { pgChannels } from './config/pg';
import { piAiChannels } from './config/pi-ai';
import { piDurableChannels } from './config/pi-durable';
import { postgresJsChannels } from './config/postgres';
import { prismaChannels } from './config/prisma';
import { redisChannels } from './config/redis';
import { remixChannels } from './config/remix';
import { tanstackAiChannels } from './config/tanstack-ai';
import { tediousChannels } from './config/tedious';
import { togetherAiChannels } from './config/together-ai';
import { typesafeChannels } from './config/typesafe';
import { vercelAiChannels } from './config/vercel-ai';

/**
 * Fully-qualified `diagnostics_channel` names that orchestrion publishes to.
 *
 * Orchestrion's transform always prefixes the configured `channelName` with
 * `orchestrion:${module.name}:`. So a config of
 *   `{ channelName: 'query', module: { name: 'mysql' } }`
 * publishes to `orchestrion:mysql:query`.
 *
 * Subscribers (`integrations/<lib>/tracing-channel.ts`) consume the full
 * prefixed string from this map; the config files set only the unprefixed
 * suffix in `channelName`. Keeping both pieces in one file is what guarantees
 * they don't drift apart and silently stop firing.
 *
 * Kept sorted alphabetically by module so concurrent additions insert at different
 * points rather than all appending to the end (fewer merge conflicts).
 */
export const CHANNELS = {
  ...amqplibChannels,
  ...anthropicAiChannels,
  ...awsSdkChannels,
  ...clickhouseChannels,
  ...cronChannels,
  ...dataloaderChannels,
  ...expressChannels,
  ...firebaseChannels,
  ...genericPoolChannels,
  ...googleGenAiChannels,
  ...graphqlChannels,
  ...groqChannels,
  ...hapiChannels,
  ...honoChannels,
  ...ioredisChannels,
  ...kafkajsChannels,
  ...knexChannels,
  ...koaChannels,
  ...langchainChannels,
  ...langgraphChannels,
  ...lruMemoizerChannels,
  ...mastraChannels,
  ...mcpServerChannels,
  ...mistralChannels,
  ...mongodbChannels,
  ...mongooseChannels,
  ...mysql2Channels,
  ...mysqlChannels,
  ...neonChannels,
  ...nestjsChannels,
  ...nodeCronChannels,
  ...nodeScheduleChannels,
  ...openaiChannels,
  ...orpcChannels,
  ...pgChannels,
  ...piAiChannels,
  ...piDurableChannels,
  ...postgresJsChannels,
  ...prismaChannels,
  ...redisChannels,
  ...remixChannels,
  ...tanstackAiChannels,
  ...tediousChannels,
  ...togetherAiChannels,
  ...typesafeChannels,
  ...vercelAiChannels,
} as const;

export type ChannelName = (typeof CHANNELS)[keyof typeof CHANNELS];
