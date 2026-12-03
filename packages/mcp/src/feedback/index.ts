// oxlint-disable-next-line typescript/no-deprecated
export { addFeedbackTool } from './addFeedbackTool';
// oxlint-disable-next-line typescript/no-deprecated
export type { AddFeedbackToolOptions } from './addFeedbackTool';
export { createFeedbackTool } from './createFeedbackTool';
export type { CreateFeedbackToolOptions, FeedbackToolDefinition, FeedbackToolResult } from './createFeedbackTool';
export { shouldHintFeedback } from './errorHints';
export type { ErrorHintFilter, ToolErrorResult } from './errorHints';
export { captureAgentFeedback, feedbackHint, withFeedbackHint } from './captureFeedback';
export type { AgentFeedback, CaptureAgentFeedbackOptions, CaptureAgentFeedbackResult } from './captureFeedback';
export { mcpFeedbackIntegration } from './integration';
export type { McpFeedbackIntegrationOptions } from './integration';
