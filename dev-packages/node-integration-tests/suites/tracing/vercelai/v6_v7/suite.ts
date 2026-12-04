import type { SerializedStreamedSpanContainer } from '@sentry/core';
import type { Event } from '@sentry/node';
import { afterAll, expect } from 'vitest';
import {
  GEN_AI_CONVERSATION_ID,
  GEN_AI_COST_TOTAL_TOKENS,
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_CALL_ARGUMENTS,
  GEN_AI_TOOL_CALL_RESULT,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_TOOL_DESCRIPTION,
  GEN_AI_TOOL_NAME,
  GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS,
  GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL, GEN_AI_GENERATE_CONTENT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';
import { GEN_AI_TOOL_CALL_ID_ATTRIBUTE } from '../../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { SUPPORTS_REQUIRE_OF_ESM } from '../../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests, createEsmTests } from '../../../../utils/runner';

export function registerVercelAiGenerationTests(version: '6' | '7', vercelAiVersion: string): void {
  afterAll(() => {
    cleanupChildProcesses();
  });
  const expectedOrigin = 'auto.ai.vercelai';
  createEsmAndCjsTests(
    __dirname,
    'scenario.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('creates ai spans for dataCollection defaults', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              expect(spans).toHaveLength(7);
              const firstInvokeAgentSpan = spans.find(
                span =>
                  span.name === 'invoke_agent' &&
                  span.attributes[GEN_AI_INPUT_MESSAGES]?.value ===
                    '[{"role":"user","content":"Where is the first span?"}]',
              )!;
              expect(firstInvokeAgentSpan!.attributes[SENTRY_ORIGIN]).toEqual({
                type: 'string',
                value: expectedOrigin,
              });
              expect(firstInvokeAgentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'invoke_agent',
              });
              expect(firstInvokeAgentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 30,
              });
              expect(firstInvokeAgentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 20,
              });
              expect(firstInvokeAgentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 10,
              });
              expect(firstInvokeAgentSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(firstInvokeAgentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(firstInvokeAgentSpan.status).toBe('ok');
              expect(firstInvokeAgentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.invoke_agent');
              expect(firstInvokeAgentSpan.attributes['vercel.ai.operationId']?.value).toBe('ai.generateText');
              expect(firstInvokeAgentSpan.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(
                '[{"role":"assistant","parts":[{"type":"text","content":"First span here!"}],"finish_reason":"stop"}]',
              );

              const firstGenerateContentSpan = spans.find(
                span =>
                  span.name === 'generate_content mock-model-id' &&
                  (span.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string | undefined)?.includes('First span here!'),
              )!;
              expect(firstGenerateContentSpan!.attributes[SENTRY_ORIGIN]).toEqual({
                type: 'string',
                value: expectedOrigin,
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'generate_content',
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 30,
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 20,
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 10,
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(firstGenerateContentSpan.status).toBe('ok');
              expect(firstGenerateContentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');
              expect(firstGenerateContentSpan.attributes['vercel.ai.operationId']?.value).toBe(
                'ai.generateText.doGenerate',
              );
              expect(firstGenerateContentSpan.attributes[GEN_AI_INPUT_MESSAGES]?.value).toEqual(expect.any(String));
              expect(firstGenerateContentSpan!.attributes[GEN_AI_OUTPUT_MESSAGES]).toEqual({
                type: 'string',
                value:
                  '[{"role":"assistant","parts":[{"type":"text","content":"First span here!"}],"finish_reason":"stop"}]',
              });

              const secondInvokeAgentSpan = spans.find(
                span =>
                  span.name === 'invoke_agent' &&
                  span.attributes[GEN_AI_INPUT_MESSAGES]?.value ===
                    '[{"role":"user","content":"Where is the second span?"}]',
              )!;
              expect(secondInvokeAgentSpan!.attributes[SENTRY_ORIGIN]).toEqual({
                type: 'string',
                value: expectedOrigin,
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'invoke_agent',
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 183,
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 92,
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 91,
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_OUTPUT_MESSAGES]).toEqual({
                type: 'string',
                value:
                  '[{"role":"assistant","parts":[{"type":"text","content":"Second span here!"}],"finish_reason":"stop"}]',
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toEqual({
                type: 'string',
                value: '[{"role":"user","content":"Where is the second span?"}]',
              });
              expect(secondInvokeAgentSpan.status).toBe('ok');
              expect(secondInvokeAgentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.invoke_agent');

              const secondGenerateContentSpan = spans.find(
                span =>
                  span.name === 'generate_content mock-model-id' &&
                  (span.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string | undefined)?.includes('Second span here!'),
              )!;
              expect(secondGenerateContentSpan.status).toBe('ok');
              expect(secondGenerateContentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');

              const toolInvokeAgentSpan = spans.find(
                span =>
                  span.name === 'invoke_agent' &&
                  span.attributes[GEN_AI_INPUT_MESSAGES]?.value ===
                    '[{"role":"user","content":"What is the weather in San Francisco?"}]',
              )!;
              expect(toolInvokeAgentSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
              expect(toolInvokeAgentSpan!.attributes[SENTRY_OP]).toEqual({
                type: 'string',
                value: 'gen_ai.invoke_agent',
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'invoke_agent',
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 40,
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 25,
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 15,
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_OUTPUT_MESSAGES]).toEqual({
                type: 'string',
                value:
                  '[{"role":"assistant","parts":[{"type":"tool_call","id":"call-1","name":"getWeather","arguments":"{\\"location\\":\\"San Francisco\\"}"}],"finish_reason":"tool_call"}]',
              });
              expect(toolInvokeAgentSpan.status).toBe('ok');

              const toolGenerateContentSpan = spans.find(
                span =>
                  span.name === 'generate_content mock-model-id' &&
                  span.attributes[GEN_AI_TOOL_DEFINITIONS] !== undefined,
              )!;
              expect(toolGenerateContentSpan!.attributes[SENTRY_ORIGIN]).toEqual({
                type: 'string',
                value: expectedOrigin,
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'generate_content',
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 40,
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 25,
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(toolGenerateContentSpan.status).toBe('ok');
              expect(toolGenerateContentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');
              expect(toolGenerateContentSpan!.attributes[GEN_AI_TOOL_DEFINITIONS]).toEqual({
                type: 'string',
                value: expect.stringContaining('getWeather'),
              });
              expect(toolGenerateContentSpan.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(15);

              const toolExecutionSpan = spans.find(span => span.name === 'execute_tool getWeather')!;
              expect(toolExecutionSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
              expect(toolExecutionSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'execute_tool',
              });
              expect(toolExecutionSpan!.attributes[GEN_AI_TOOL_CALL_ID_ATTRIBUTE]).toEqual({
                type: 'string',
                value: 'call-1',
              });
              expect(toolExecutionSpan.status).toBe('ok');
              expect(toolExecutionSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.execute_tool');
              expect(toolExecutionSpan.attributes[GEN_AI_TOOL_NAME]?.value).toBe('getWeather');
              expect(toolExecutionSpan.attributes[GEN_AI_TOOL_DESCRIPTION]?.value).toBe(
                'Get the current weather for a location',
              );
              expect(toolExecutionSpan.attributes[GEN_AI_TOOL_CALL_ARGUMENTS]?.value).toEqual(expect.any(String));
              expect(toolExecutionSpan.attributes[GEN_AI_TOOL_CALL_RESULT]?.value).toEqual(expect.any(String));
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
      failsOnCjs: version === '7' && !SUPPORTS_REQUIRE_OF_ESM,
    },
  );
  createEsmTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates ai spans when dataCollection.genAi has inputs and outputs disabled', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              expect(spans).toHaveLength(7);
              const firstInvokeAgentSpan = spans.find(
                span =>
                  span.name === 'invoke_agent' &&
                  span.attributes['vercel.ai.operationId']?.value === 'ai.generateText' &&
                  span.attributes[GEN_AI_INPUT_MESSAGES] === undefined &&
                  span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value === 10,
              )!;
              expect(firstInvokeAgentSpan!.attributes[SENTRY_ORIGIN]).toEqual({
                type: 'string',
                value: expectedOrigin,
              });
              expect(firstInvokeAgentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'invoke_agent',
              });
              expect(firstInvokeAgentSpan.status).toBe('ok');
              expect(firstInvokeAgentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.invoke_agent');
              expect(firstInvokeAgentSpan.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('mock-model-id');
              expect(firstInvokeAgentSpan.attributes[GEN_AI_RESPONSE_MODEL]?.value).toBe('mock-model-id');
              expect(firstInvokeAgentSpan.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
              expect(firstInvokeAgentSpan.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(30);

              const firstGenerateContentSpan = spans.find(
                span =>
                  span.name === 'generate_content mock-model-id' &&
                  span.attributes['vercel.ai.operationId']?.value === 'ai.generateText.doGenerate' &&
                  span.attributes[GEN_AI_INPUT_MESSAGES] === undefined &&
                  span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value === 10,
              )!;
              expect(firstGenerateContentSpan!.attributes[SENTRY_ORIGIN]).toEqual({
                type: 'string',
                value: expectedOrigin,
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'generate_content',
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 30,
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 20,
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_RESPONSE_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(firstGenerateContentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(firstGenerateContentSpan.status).toBe('ok');
              expect(firstGenerateContentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');
              expect(firstGenerateContentSpan.attributes[GEN_AI_PROVIDER_NAME]?.value).toBe('mock-provider');

              const secondInvokeAgentSpan = spans.find(
                span =>
                  span.name === 'invoke_agent' &&
                  span.attributes['vercel.ai.operationId']?.value === 'ai.generateText' &&
                  span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value === 91,
              )!;

              expect(secondInvokeAgentSpan!.attributes[SENTRY_ORIGIN]).toEqual({
                type: 'string',
                value: expectedOrigin,
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'invoke_agent',
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 183,
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 92,
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 91,
              });
              expect(secondInvokeAgentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(secondInvokeAgentSpan.status).toBe('ok');
              expect(secondInvokeAgentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.invoke_agent');
              expect(secondInvokeAgentSpan.attributes[GEN_AI_INPUT_MESSAGES]?.value).toBe(
                '[{"role":"user","content":"Where is the second span?"}]',
              );
              expect(secondInvokeAgentSpan.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(
                '[{"role":"assistant","parts":[{"type":"text","content":"Second span here!"}],"finish_reason":"stop"}]',
              );

              const secondGenerateContentSpan = spans.find(
                span =>
                  span.name === 'generate_content mock-model-id' &&
                  span.attributes['vercel.ai.operationId']?.value === 'ai.generateText.doGenerate' &&
                  span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value === 91,
              )!;
              expect(secondGenerateContentSpan.status).toBe('ok');
              expect(secondGenerateContentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');
              expect(secondGenerateContentSpan.attributes[GEN_AI_INPUT_MESSAGES]).toBeDefined();
              expect(secondGenerateContentSpan.attributes[GEN_AI_INPUT_MESSAGES]?.value as string).toContain(
                'Where is the second span?',
              );
              expect(secondGenerateContentSpan.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string).toContain(
                'Second span here!',
              );

              const toolInvokeAgentSpan = spans.find(
                span => span.name === 'invoke_agent' && span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value === 15,
              )!;
              expect(toolInvokeAgentSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
              expect(toolInvokeAgentSpan!.attributes[SENTRY_OP]).toEqual({
                type: 'string',
                value: 'gen_ai.invoke_agent',
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'invoke_agent',
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 40,
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 25,
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 15,
              });
              expect(toolInvokeAgentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(toolInvokeAgentSpan.status).toBe('ok');

              const toolGenerateContentSpan = spans.find(
                span =>
                  span.name === 'generate_content mock-model-id' &&
                  span.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value === 15,
              )!;
              expect(toolGenerateContentSpan!.attributes[SENTRY_ORIGIN]).toEqual({
                type: 'string',
                value: expectedOrigin,
              });
              expect(toolGenerateContentSpan!.attributes[SENTRY_OP]).toEqual({
                type: 'string',
                value: 'gen_ai.generate_content',
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'generate_content',
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
                type: 'integer',
                value: 40,
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 25,
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
                type: 'integer',
                value: 15,
              });
              expect(toolGenerateContentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
                type: 'string',
                value: 'mock-model-id',
              });
              expect(toolGenerateContentSpan.status).toBe('ok');

              const toolExecutionSpan = spans.find(span => span.name === 'execute_tool getWeather')!;
              expect(toolExecutionSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
              expect(toolExecutionSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
                type: 'string',
                value: 'execute_tool',
              });
              expect(toolExecutionSpan.status).toBe('ok');
              expect(toolExecutionSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.execute_tool');
              expect(toolExecutionSpan.attributes[GEN_AI_TOOL_NAME]?.value).toBe('getWeather');
              expect(toolExecutionSpan.attributes[GEN_AI_TOOL_CALL_ID_ATTRIBUTE]?.value).toBe('call-1');
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-error-in-tool.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('captures error in tool', async () => {
        let receivedSpans: SerializedStreamedSpanContainer['items'] = [];
        let errorEvent: Event | undefined;

        await createRunner()
          .unordered()
          .expect({
            span: container => {
              expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
              receivedSpans = container.items;
            },
          })
          .expect({
            event: event => {
              errorEvent = event;
            },
          })
          .start()
          .completed();

        const segment = receivedSpans.find(span => span.is_segment && span.name === 'main');
        const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai');
        expect(spans).toHaveLength(3);
        const invokeAgentSpan = spans.find(span => span.name === 'invoke_agent')!;
        expect(invokeAgentSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
        expect(invokeAgentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'invoke_agent',
        });
        expect(invokeAgentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.invoke_agent');

        const generateContentSpan = spans.find(span => span.name === 'generate_content mock-model-id')!;
        expect(generateContentSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
        expect(generateContentSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({
          type: 'string',
          value: 'generate_content',
        });
        expect(generateContentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toEqual({
          type: 'integer',
          value: 40,
        });
        expect(generateContentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 25,
        });
        expect(generateContentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({
          type: 'integer',
          value: 15,
        });
        expect(generateContentSpan!.attributes[GEN_AI_REQUEST_MODEL]).toEqual({
          type: 'string',
          value: 'mock-model-id',
        });
        expect(generateContentSpan.status).toBe('ok');
        expect(generateContentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');

        const toolSpan = spans.find(span => span.name === 'execute_tool getWeather')!;
        expect(toolSpan!.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: expectedOrigin });
        expect(toolSpan!.attributes[GEN_AI_OPERATION_NAME]).toEqual({ type: 'string', value: 'execute_tool' });
        expect(toolSpan!.attributes[GEN_AI_TOOL_CALL_ID_ATTRIBUTE]).toEqual({ type: 'string', value: 'call-1' });
        expect(toolSpan.status).toBe('error');
        expect(toolSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.execute_tool');
        expect(toolSpan.attributes[GEN_AI_TOOL_NAME]?.value).toBe('getWeather');

        expect(errorEvent!.level).toBe('error');
        expect(errorEvent!.tags).toEqual({
          'vercel.ai.tool.name': 'getWeather',
          'vercel.ai.tool.callId': 'call-1',
        });

        // Trace id should be the same for the segment and error event
        expect(segment!.trace_id).toBe(errorEvent!.contexts!.trace!.trace_id);
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates ai related spans', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              expect(spans).toHaveLength(7);
              const invokeAgentSpans = spans.filter(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent',
              );
              expect(invokeAgentSpans).toHaveLength(3);

              const generateContentSpans = spans.filter(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              );
              expect(generateContentSpans).toHaveLength(3);

              const toolSpan = spans.find(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.execute_tool');
              expect(toolSpan).toBeDefined();
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-tool-loop-agent.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates spans for ToolLoopAgent with tool calls', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              expect(spans).toHaveLength(4);
              const invokeAgentSpan = spans.find(span => span.name === 'invoke_agent weather_agent')!;
              expect(invokeAgentSpan.status).toBe('ok');
              expect(invokeAgentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.invoke_agent');
              expect(invokeAgentSpan.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('mock-model-id');

              const toolCallsGenerateContentSpan = spans.find(
                span => span.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["tool-calls"]',
              )!;
              expect(toolCallsGenerateContentSpan.name).toBe('generate_content mock-model-id');
              expect(toolCallsGenerateContentSpan.status).toBe('ok');
              expect(toolCallsGenerateContentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');
              expect(toolCallsGenerateContentSpan.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
              expect(toolCallsGenerateContentSpan.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);

              const toolSpan = spans.find(span => span.name === 'execute_tool getWeather')!;
              expect(toolSpan.status).toBe('ok');
              expect(toolSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.execute_tool');
              expect(toolSpan.attributes[GEN_AI_TOOL_NAME]?.value).toBe('getWeather');
              expect(toolSpan.attributes[GEN_AI_TOOL_CALL_ID_ATTRIBUTE]?.value).toBe('call-1');

              const finalGenerateContentSpan = spans.find(
                span => span.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["stop"]',
              )!;
              expect(finalGenerateContentSpan.name).toBe('generate_content mock-model-id');
              expect(finalGenerateContentSpan.status).toBe('ok');
              expect(finalGenerateContentSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');
              expect(finalGenerateContentSpan.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(15);
              expect(finalGenerateContentSpan.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(25);
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-concurrent.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('parents concurrent calls that share one model instance correctly', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const invokeAgents = spans.filter(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent');
              const generateContents = spans.filter(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              );

              // Two concurrent operations -> two invoke_agent + two generate_content spans.
              expect(invokeAgents).toHaveLength(2);
              expect(generateContents).toHaveLength(2);

              const agentSpanIds = new Set(invokeAgents.map(span => span.span_id));

              // Each model call lands under an invoke_agent span...
              for (const span of generateContents) {
                expect(agentSpanIds.has(span.parent_span_id!)).toBe(true);
              }
              // ...a distinct one each (no cross-attribution despite the shared model instance)...
              expect(new Set(generateContents.map(span => span.parent_span_id)).size).toBe(2);
              // ...and both operations sit under the same `main` parent.
              expect(new Set(invokeAgents.map(span => span.parent_span_id)).size).toBe(1);
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-rejected-model.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('finishes spans with an error status when the operation rejects', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              // The model throws, so the operation rejects. The spans must still be *finished* (and
              // therefore present in the transaction) with an error status — not left open.
              const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent')!;
              expect(invokeAgent.status).toBe('error');

              const generateContent = spans.find(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              )!;
              expect(generateContent.status).toBe('error');
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-v2-model.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      // ai 7 has no `resolveLanguageModel` hook.
      test.skipIf(version === '7')('spans model calls on a spec-v2 model without mutating it', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main')!;
              expect(segment.attributes['test.model_mutated']).toEqual({ type: 'boolean', value: false });

              const modelCalls = container.items.filter(
                span =>
                  span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai' &&
                  span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT,
              );
              expect(modelCalls).toHaveLength(2);
              for (const span of modelCalls) {
                expect(span.name).toBe('generate_content mock-model-v2');
                expect(span.status).toBe('ok');
                expect(span.attributes[GEN_AI_USAGE_INPUT_TOKENS]).toEqual({ type: 'integer', value: 10 });
                expect(span.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]).toEqual({ type: 'integer', value: 20 });
              }
            },
          })
          .unordered()
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-v2-model-tools.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test.skipIf(version === '7')('does not wrap a spec-v2 model twice across tool-call steps', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main')!;
              expect(segment.attributes['test.model_mutated']).toEqual({ type: 'boolean', value: false });

              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_INVOKE_AGENT)!;
              const modelCalls = spans.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT);
              expect(modelCalls).toHaveLength(2);
              for (const span of modelCalls) {
                expect(span.name).toBe('generate_content mock-model-v2');
                expect(span.parent_span_id).toBe(invokeAgent.span_id);
              }
              expect(spans.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_EXECUTE_TOOL)).toHaveLength(1);
            },
          })
          .unordered()
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-provider-metadata.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('derives provider-metadata token breakdown and system instructions', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const generateContent = spans.find(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              )!;

              // Cache/reasoning token breakdown is derived from the model's `providerMetadata` by the
              // channel subscriber, which v6 reaches through the orchestrion adapter, so the shape is the
              // same on both versions.
              expect(generateContent.attributes[GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]?.value).toBe(5);
              expect(generateContent.attributes[GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]?.value).toBe(7);
              // The per-response `responseId` is not a conversation id and must not be recorded as one.
              expect(generateContent.attributes[GEN_AI_CONVERSATION_ID]).toBeUndefined();
              expect(generateContent.attributes[GEN_AI_COST_TOTAL_TOKENS]?.value).toBe(0.0000074);

              const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent')!;
              expect(invokeAgent).toBeDefined();
              // `providerMetadata` holds only the last step's cost, which the model-call span already carries.
              expect(invokeAgent.attributes[GEN_AI_COST_TOTAL_TOKENS]).toBeUndefined();

              // The system prompt is supplied via the v7-only `instructions` option. Only the channel
              // instrumentation surfaces it (as `gen_ai.system_instructions`); v6 has no such option.
              if (version === '7') {
                const expected = '[{"type":"text","content":"You are a helpful assistant."}]';
                expect(invokeAgent.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]?.value).toBe(expected);
                expect(generateContent.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]?.value).toBe(expected);
              }
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-system-message.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('records system instructions from system message objects', async () => {
        await createRunner()
          .expect({
            span: container => {
              const systemInstructions = container.items
                .filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_INVOKE_AGENT)
                .map(span => span.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]?.value);

              expect(systemInstructions).toEqual([
                '[{"type":"text","content":"Be brief."}]',
                '[{"type":"text","content":"Be brief."},{"type":"text","content":"Be kind."}]',
              ]);
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-openai-conversation.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('derives gen_ai.conversation.id from the OpenAI `conversation` provider option', async () => {
        await createRunner()
          .expect({
            span: container => {
              expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
              const genAiSpans = container.items.filter(s =>
                String(s.attributes[SENTRY_OP]?.value ?? '').startsWith('gen_ai.'),
              );
              const conversationIdOf = (span: (typeof genAiSpans)[number]) =>
                span.attributes[GEN_AI_CONVERSATION_ID]?.value;
              const invokeAgentSpans = genAiSpans.filter(s => s.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent');
              expect(invokeAgentSpans).toHaveLength(4);
              const [firstTurn, secondTurn, chainedTurn, apiTurn] = invokeAgentSpans.sort(
                (a, b) => a.start_timestamp - b.start_timestamp,
              );

              // `providerOptions.openai.conversation` is the Conversations API id: the same on every turn.
              expect(conversationIdOf(firstTurn!)).toBe('conv_abc123');
              // The Azure Responses API uses the `azure` key for the same option.
              expect(conversationIdOf(secondTurn!)).toBe('conv_azure');
              // `previousResponseId` names a response rather than a thread, and the response's own
              // `responseId` is recorded as `gen_ai.response.id` only.
              expect(conversationIdOf(chainedTurn!)).toBeUndefined();
              // `Sentry.setConversationId()` beats the provider option.
              expect(conversationIdOf(apiTurn!)).toBe('conv-from-api');

              // Model-call and tool spans carry their operation's id, even though their start events
              // do not carry `providerOptions`.
              const modelCallSpans = genAiSpans.filter(
                s => s.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              );
              expect(modelCallSpans.map(conversationIdOf).sort()).toEqual([
                'conv-from-api',
                'conv_abc123',
                'conv_azure',
                undefined,
              ]);
              const toolSpan = genAiSpans.find(s => s.attributes[SENTRY_OP]?.value === 'gen_ai.execute_tool')!;
              expect(toolSpan).toBeDefined();
              expect(conversationIdOf(toolSpan)).toBe('conv_azure');
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-cache-tokens.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('reads cache token counts from the SDK usage object', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const generateContent = spans.find(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              )!;
              expect(generateContent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(120);
              expect(generateContent.attributes[GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]?.value).toBe(80);
              expect(generateContent.attributes[GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS]?.value).toBe(20);

              const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent')!;
              expect(invokeAgent.attributes[GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]?.value).toBe(80);
              expect(invokeAgent.attributes[GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS]?.value).toBe(20);
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-reasoning-tokens.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('sums reasoning tokens across steps onto invoke_agent spans', async () => {
        await createRunner()
          .unordered()
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const generateContent = spans.filter(
                span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT,
              );
              const stepReasoning = generateContent.map(
                span => span.attributes[GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]?.value as number,
              );
              expect(stepReasoning.sort((a, b) => a - b)).toEqual([80, 80, 100, 100]);

              // One generateText and one streamText operation, each over the same two steps.
              const invokeAgents = spans.filter(span => span.attributes[SENTRY_OP]?.value === GEN_AI_INVOKE_AGENT);
              expect(invokeAgents).toHaveLength(2);
              for (const invokeAgent of invokeAgents) {
                expect(invokeAgent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(220);
                expect(invokeAgent.attributes[GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]?.value).toBe(180);
              }
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-embeddings.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      // `ai` v7 only routes `embed` through its telemetry tracing channel — `embedMany` is dispatched
      // via the callback-only path and never published — so the channel-based integration (v7 and v6
      // orchestrion) cannot see it there. On v6 both the OTel processor and the orchestrion channels
      // instrument `embedMany`, so its span is expected only on v6.
      const embedManyInstrumented = version === '6';

      test('creates embeddings spans for embed and embedMany', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );

              const embedSpan = spans.find(
                span => span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value === 'Embedding test!',
              )!;
              expect(embedSpan.name).toBe('embeddings mock-model-id');
              expect(embedSpan.status).toBe('ok');
              expect(embedSpan.attributes[SENTRY_OP]?.value).toBe('gen_ai.embeddings');
              expect(embedSpan.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('mock-model-id');
              expect(embedSpan.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);

              const embedManySpan = spans.find(
                span => span.attributes[GEN_AI_EMBEDDINGS_INPUT]?.value === '["First input","Second input"]',
              );
              if (embedManyInstrumented) {
                expect(embedManySpan!.name).toBe('embeddings mock-model-id');
                expect(embedManySpan!.status).toBe('ok');
                expect(embedManySpan!.attributes[SENTRY_OP]?.value).toBe('gen_ai.embeddings');
                expect(embedManySpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(20);
              } else {
                expect(embedManySpan).toBeUndefined();
              }
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-generate-object.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      // ai v7's native `ai:telemetry` channel does not publish a top-level `generateObject` operation
      // (like `embedMany`, it's dispatched via a path the channel never sees), so the channel-based
      // integration can't surface it on v7. v4/v5/v6 use orchestrion, which injects the `generateObject`
      // channel directly — v6 is exercised here, v4 in the base suite.
      test.skipIf(version === '7')('creates spans for generateObject', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );

              const invokeAgentSpan = spans.find(span => span.name === 'invoke_agent');
              expect(invokeAgentSpan!.status).toBe('ok');
              expect(invokeAgentSpan!.attributes[SENTRY_OP]?.value).toBe('gen_ai.invoke_agent');
              expect(invokeAgentSpan!.attributes['vercel.ai.operationId']?.value).toBe('ai.generateObject');
              expect(invokeAgentSpan!.attributes[GEN_AI_RESPONSE_MODEL]?.value).toBe('mock-model-id');
              expect(invokeAgentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(15);
              expect(invokeAgentSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(25);
              expect(invokeAgentSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(40);

              const generateContentSpan = spans.find(span => span.name === 'generate_content mock-model-id');
              expect(generateContentSpan!.status).toBe('ok');
              expect(generateContentSpan!.attributes[SENTRY_OP]?.value).toBe('gen_ai.generate_content');
              expect(generateContentSpan!.attributes['vercel.ai.operationId']?.value).toBe(
                'ai.generateObject.doGenerate',
              );
              expect(generateContentSpan!.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('mock-model-id');
              expect(generateContentSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(15);
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
}

export function registerVercelAiStreamingTests(version: '6' | '7', vercelAiVersion: string): void {
  afterAll(() => {
    cleanupChildProcesses();
  });
  createEsmTests(
    __dirname,
    'scenario-concurrent-stream.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      // A single model instance shared by two concurrent `streamText` calls carries only one
      // captured-parent slot, so both model calls must still land under their own `invoke_agent` — not
      // collapse onto whichever operation resolved the shared model last.
      test('parents concurrent streamText calls that share one model instance correctly', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const invokeAgents = spans.filter(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent');
              const generateContents = spans.filter(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              );

              // Two concurrent operations -> two invoke_agent + two generate_content spans.
              expect(invokeAgents).toHaveLength(2);
              expect(generateContents).toHaveLength(2);

              const agentSpanIds = new Set(invokeAgents.map(span => span.span_id));

              // Each model call lands under an invoke_agent span...
              for (const span of generateContents) {
                expect(agentSpanIds.has(span.parent_span_id!)).toBe(true);
              }
              // ...a distinct one each (no cross-attribution despite the shared model instance)...
              expect(new Set(generateContents.map(span => span.parent_span_id)).size).toBe(2);
              // ...and both operations sit under the same `main` parent.
              expect(new Set(invokeAgents.map(span => span.parent_span_id)).size).toBe(1);
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-stream-text.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('creates streamText spans with the model call parented to invoke_agent', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent')!;
              expect(invokeAgent.attributes['vercel.ai.operationId']?.value).toBe('ai.streamText');

              const generateContent = spans.find(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              )!;
              expect(generateContent.parent_span_id).toBe(invokeAgent.span_id);
              expect(generateContent.attributes['vercel.ai.operationId']?.value).toBe('ai.streamText.doStream');

              // The stream's final usage/finish/output arrive only as the stream drains, after the
              // channel already resolved the model call. Tapping the stream recovers them onto the
              // model-call span on every path (v7 channel, v6 OTel, v6 orchestrion).
              expect(generateContent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
              expect(generateContent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
              expect(generateContent.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(30);
              expect(generateContent.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value).toBe('["stop"]');
              expect(generateContent.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(
                '[{"role":"assistant","parts":[{"type":"text","content":"Stream response!"}],"finish_reason":"stop"}]',
              );
              expect(generateContent.attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]?.value).toEqual(
                expect.any(Number),
              );

              // The summed usage and output also land on the parent invoke_agent span, whose own
              // channel result is otherwise undefined for a stream.
              expect(invokeAgent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
              expect(invokeAgent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
              expect(invokeAgent.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(30);
              expect(invokeAgent.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(
                '[{"role":"assistant","parts":[{"type":"text","content":"Stream response!"}],"finish_reason":"stop"}]',
              );
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-stream-object.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      // v7's native `ai:telemetry` channel does not publish `streamObject`, same as `generateObject`.
      test.skipIf(version === '7')(
        'creates streamObject spans with the model call parented to invoke_agent',
        async () => {
          await createRunner()
            .expect({
              span: container => {
                const segment = container.items.find(span => span.is_segment && span.name === 'main');
                expect(segment).toBeDefined();
                const spans = container.items.filter(
                  span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
                );
                const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_INVOKE_AGENT)!;
                expect(invokeAgent.attributes['vercel.ai.operationId']?.value).toBe('ai.streamObject');
                expect(invokeAgent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(15);
                expect(invokeAgent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(25);
                expect(invokeAgent.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(40);

                const generateContent = spans.find(
                  span => span.attributes[SENTRY_OP]?.value === GEN_AI_GENERATE_CONTENT,
                )!;
                expect(generateContent.parent_span_id).toBe(invokeAgent.span_id);
                expect(generateContent.attributes['vercel.ai.operationId']?.value).toBe('ai.streamObject.doStream');
                expect(generateContent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(15);
                expect(generateContent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(25);
                expect(generateContent.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(40);
              },
            })
            .unordered()
            .start()
            .completed();
        },
      );
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-stream-tools.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('captures usage, tool calls and output across a multi-step streamText', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent')!;
              expect(invokeAgent.status).toBe('ok');
              expect(invokeAgent.attributes['vercel.ai.operationId']?.value).toBe('ai.streamText');
              // Usage is summed across the two streamed model calls (10+15, 20+25, 30+40).
              expect(invokeAgent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(25);
              expect(invokeAgent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(45);
              expect(invokeAgent.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(70);

              const generateContents = spans.filter(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              );
              expect(generateContents).toHaveLength(2);
              generateContents.forEach(span => expect(span.parent_span_id).toBe(invokeAgent.span_id));

              // The step that streamed a tool call: tool-call output part + tool-calls finish reason.
              const toolStep = generateContents.find(
                span => span.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["tool-calls"]',
              )!;
              expect(toolStep.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
              expect(toolStep.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(20);
              const toolStepOutput = toolStep.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string;
              expect(toolStepOutput).toContain('"type":"tool_call"');
              expect(toolStepOutput).toContain('getWeather');

              // The step that streamed the final answer text.
              const textStep = generateContents.find(
                span => span.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["stop"]',
              )!;
              expect(textStep.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(15);
              expect(textStep.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toContain('Sunny, 72°F.');

              // A tool span is emitted for the streamed tool call. Its parent and recorded input/output
              // vary by path during stream consumption (tool i/o is covered by the non-stream scenario
              // and the v7 path), so here we just assert the span exists with the right name/status.
              const executeTool = spans.find(span => span.name === 'execute_tool getWeather')!;
              expect(executeTool.status).toBe('ok');
              expect(executeTool.attributes[GEN_AI_TOOL_NAME]?.value).toBe('getWeather');
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-stream-structured-output.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      test('captures streamed structured output (streamText with experimental_output)', async () => {
        await createRunner()
          .expect({
            span: container => {
              const segment = container.items.find(span => span.is_segment && span.name === 'main');
              expect(segment).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent')!;
              expect(invokeAgent.status).toBe('ok');
              expect(invokeAgent.attributes['vercel.ai.operationId']?.value).toBe('ai.streamText');
              expect(invokeAgent.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(30);

              const generateContent = spans.find(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              )!;
              expect(generateContent.parent_span_id).toBe(invokeAgent.span_id);
              expect(generateContent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(12);
              expect(generateContent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(18);
              expect(generateContent.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value).toBe('["stop"]');
              // The streamed JSON object is accumulated from the text deltas and captured as the
              // model's output text (embedded as an escaped JSON string in the output message).
              const output = generateContent.attributes[GEN_AI_OUTPUT_MESSAGES]?.value as string;
              expect(output).toContain('San Francisco');
              expect(output).toContain('sunny');
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-stream-object-invalid.mjs',
    'instrument.mjs',
    (createRunner, test) => {
      // v7's native `ai:telemetry` channel does not publish `streamObject`, same as `generateObject`.
      test.skipIf(version === '7')('keeps streamObject usage when the object fails schema validation', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.vercelai',
              );
              const invokeAgent = spans.find(span => span.attributes[SENTRY_OP]?.value === GEN_AI_INVOKE_AGENT)!;
              expect(invokeAgent.attributes['vercel.ai.operationId']?.value).toBe('ai.streamObject');
              expect(invokeAgent.status).toBe('error');
              expect(invokeAgent.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(15);
              expect(invokeAgent.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(25);
              expect(invokeAgent.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(40);
            },
          })
          .unordered()
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
  createEsmTests(
    __dirname,
    'scenario-aborted-stream-text.mjs',
    'instrument-abort.mjs',
    (createRunner, test) => {
      test('aborting a stream with a non-AbortError reason leaves no unhandled rejection', async () => {
        await createRunner().ensureNoErrorOutput().start().completed();
      });

      test('an aborted stream finishes its spans with an error status and no result attributes', async () => {
        await createRunner()
          .expect({
            span: container => {
              const invokeAgent = container.items.find(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.invoke_agent',
              )!;
              expect(invokeAgent.status).toBe('error');
              expect(invokeAgent.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('mock-model-id');
              expect(invokeAgent.attributes[GEN_AI_RESPONSE_MODEL]).toBeUndefined();
              expect(invokeAgent.attributes[GEN_AI_USAGE_TOTAL_TOKENS]).toBeUndefined();
              expect(invokeAgent.attributes[GEN_AI_OUTPUT_MESSAGES]).toBeUndefined();

              const generateContent = container.items.find(
                span => span.attributes[SENTRY_OP]?.value === 'gen_ai.generate_content',
              )!;
              expect(generateContent.status).toBe('error');
            },
          })
          .start()
          .completed();
      });
    },
    {
      additionalDependencies: {
        ai: vercelAiVersion,
      },
    },
  );
}
