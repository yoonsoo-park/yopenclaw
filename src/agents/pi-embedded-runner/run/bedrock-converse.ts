import { randomUUID } from "node:crypto";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import type {
  AssistantMessage,
  StopReason,
  TextContent,
  ToolCall,
  Tool,
  Usage,
} from "@mariozechner/pi-ai";
import { createAssistantMessageEventStream } from "@mariozechner/pi-ai";
import {
  BedrockRuntimeClient,
  ConverseStreamCommand,
  Message,
  SystemContentBlock,
  Tool as BedrockTool,
  ToolConfiguration,
  InferenceConfiguration,
} from "@aws-sdk/client-bedrock-runtime";

// ── Message conversion ──────────────────────────────────────────────────────

type InputContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType?: string }
  | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "toolResult"; id: string; name: string; result: string; isError?: boolean };

// Ensure image base64 data doesn't include the data: URL prefix if passed incorrectly
function stripDataUri(base64: string): string {
  const commaIndex = base64.indexOf(",");
  return commaIndex !== -1 ? base64.slice(commaIndex + 1) : base64;
}

export function convertToBedrockMessages(
  messages: Array<{ role: string; content: unknown }>,
): Message[] {
  const result: Message[] = [];

  for (const msg of messages) {
    const role = msg.role === "assistant" ? "assistant" : "user";
    const bedrockMsg: Message = {
      role,
      content: [],
    };

    if (typeof msg.content === "string") {
      bedrockMsg.content!.push({ text: msg.content });
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content as InputContentPart[]) {
        if (part.type === "text") {
          bedrockMsg.content!.push({ text: part.text });
        } else if (part.type === "image") {
          const mimeType = part.mimeType || "image/jpeg"; // Default fallback
          const format = mimeType.replace("image/", "") as any; // Bedrock expects format like 'jpeg', 'png'
          const bytes = Buffer.from(stripDataUri(part.data), "base64");
          bedrockMsg.content!.push({
            image: {
              format,
              source: { bytes },
            },
          });
        } else if (part.type === "toolCall") {
          // pi-ai formatting for tool calls (typically assistant)
          bedrockMsg.content!.push({
            toolUse: {
              toolUseId: part.id,
              name: part.name,
              input: part.arguments,
            },
          });
        } else if (part.type === "tool_use") {
          // Legacy/fallback format
          bedrockMsg.content!.push({
            toolUse: {
              toolUseId: part.id,
              name: part.name,
              input: part.input,
            },
          });
        } else if (part.type === "toolResult" || msg.role === "tool") {
          // pi-ai formatting for tool results (typically user)
          const toolResultId = (part as any).id || (msg as any).toolCallId || "unknown_id";
          const isError = (part as any).isError;
          const contentStr =
            part.type === "toolResult"
              ? (part as any).result
              : typeof msg.content === "string"
                ? msg.content
                : JSON.stringify(msg.content);

          bedrockMsg.content!.push({
            toolResult: {
              toolUseId: toolResultId,
              content: [{ text: contentStr }],
              status: isError ? "error" : "success",
            },
          });
        }
      }
    }

    if (bedrockMsg.content!.length > 0) {
      result.push(bedrockMsg);
    }
  }

  // AWS Bedrock requires alternating user/assistant roles, starting with user.
  // We may need to consolidate consecutive roles, but for now we map directly
  // assuming pi-agent-core maintains proper conversation flow.
  return result;
}

// ── Tool extraction ─────────────────────────────────────────────────────────

function extractBedrockTools(tools: Tool[] | undefined): ToolConfiguration | undefined {
  if (!tools || !Array.isArray(tools) || tools.length === 0) {
    return undefined;
  }
  const bedrockTools: BedrockTool[] = [];
  for (const tool of tools) {
    if (typeof tool.name !== "string" || !tool.name) {
      continue;
    }
    bedrockTools.push({
      toolSpec: {
        name: tool.name,
        description: typeof tool.description === "string" ? tool.description : "",
        inputSchema: {
          json: (tool.parameters ?? { type: "object", properties: {} }) as any,
        },
      },
    });
  }
  return { tools: bedrockTools };
}

// ── Main StreamFn factory ───────────────────────────────────────────────────

export function createBedrockConverseStreamFn(): StreamFn {
  return (model, context, options) => {
    const stream = createAssistantMessageEventStream();

    const run = async () => {
      try {
        const region = process.env.AWS_REGION || "us-east-1";
        // SDK credentials will be automatically resolved from the environment (e.g. IAM Roles)
        const client = new BedrockRuntimeClient({ region });

        const bedrockMessages = convertToBedrockMessages(context.messages ?? []);
        let systemConfig: SystemContentBlock[] | undefined;
        if (context.systemPrompt) {
          systemConfig = [{ text: context.systemPrompt }];
        }
        const toolConfig = extractBedrockTools(context.tools);

        const inferenceConfig: InferenceConfiguration = {};
        if (typeof options?.temperature === "number") {
          inferenceConfig.temperature = options.temperature;
        }
        if (typeof options?.maxTokens === "number") {
          inferenceConfig.maxTokens = options.maxTokens;
        }

        const command = new ConverseStreamCommand({
          modelId: model.id,
          messages: bedrockMessages,
          system: systemConfig,
          toolConfig,
          inferenceConfig,
        });

        const response = await client.send(command);

        let accumulatedContent = "";
        const accumulatedToolCalls: Record<string, any> = {};
        let stopReason: StopReason = "stop";
        const usage: Usage = {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        };

        if (response.stream) {
          for await (const chunk of response.stream) {
            if (chunk.contentBlockDelta?.delta?.text) {
              accumulatedContent += chunk.contentBlockDelta.delta.text;
            }

            if (chunk.contentBlockStart?.start?.toolUse) {
              const toolUseStart = chunk.contentBlockStart.start.toolUse;
              accumulatedToolCalls[chunk.contentBlockStart.contentBlockIndex!] = {
                id: toolUseStart.toolUseId!,
                name: toolUseStart.name!,
                inputStr: "",
              };
            }

            if (chunk.contentBlockDelta?.delta?.toolUse) {
              const toolUseDelta = chunk.contentBlockDelta.delta.toolUse;
              if (
                toolUseDelta.input &&
                accumulatedToolCalls[chunk.contentBlockDelta.contentBlockIndex!]
              ) {
                accumulatedToolCalls[chunk.contentBlockDelta.contentBlockIndex!].inputStr +=
                  toolUseDelta.input;
              }
            }

            if (chunk.messageStop?.stopReason) {
              const bedrockStopReason = chunk.messageStop.stopReason;
              if (bedrockStopReason === "tool_use") {
                stopReason = "toolUse";
              } else if (bedrockStopReason === "max_tokens") {
                stopReason = "length";
              } else {
                stopReason = "stop";
              }
            }

            if (chunk.metadata?.usage) {
              usage.input = chunk.metadata.usage.inputTokens ?? 0;
              usage.output = chunk.metadata.usage.outputTokens ?? 0;
              usage.totalTokens = chunk.metadata.usage.totalTokens ?? 0;
            }
          }
        }

        const content: (TextContent | ToolCall)[] = [];
        if (accumulatedContent.trim().length > 0) {
          content.push({ type: "text", text: accumulatedContent });
        }

        for (const idx in accumulatedToolCalls) {
          const tc = accumulatedToolCalls[idx];
          let args = {};
          try {
            args = JSON.parse(tc.inputStr || "{}");
          } catch (err) {
            console.error("Failed to parse tool use input:", tc.inputStr);
          }
          content.push({
            type: "toolCall",
            id: tc.id,
            name: tc.name,
            arguments: args,
          });
        }

        const assistantMessage: AssistantMessage = {
          role: "assistant",
          content,
          stopReason,
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage,
          timestamp: Date.now(),
        };

        stream.push({
          type: "done",
          reason: stopReason,
          message: assistantMessage,
        });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        stream.push({
          type: "error",
          reason: "error",
          error: {
            role: "assistant" as const,
            content: [],
            stopReason: "error" as StopReason,
            errorMessage,
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            timestamp: Date.now(),
          },
        });
      } finally {
        stream.end();
      }
    };

    queueMicrotask(() => void run());
    return stream;
  };
}
