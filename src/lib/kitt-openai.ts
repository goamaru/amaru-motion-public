import {CRM_TOOLS,executeCrmTool} from "./crm/kitt-tools";
import {reserveUsage,finishUsage} from "./crm/store/usage";
import {randomUUID} from "node:crypto";
import { z } from "zod";
import { TOOL_DEFINITIONS, executeTool } from "./ai-tools";
import { runAsUser } from "./acting-user";
import { streamOpenAIText } from "./openai-responses";
import type { AssistantChatMessage } from "./openai-sse";
import { EMAIL_TOOL_GUIDANCE } from "./kitt-email-tools";

// Reject unknown arguments, including attempts to introduce an owner ID.
function closedSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const result = { ...schema };
  if (schema.type === "object") {
    result.additionalProperties = false;
    result.properties = Object.fromEntries(Object.entries(schema.properties as Record<string, Record<string, unknown>>)
      .map(([key, child]) => [key, closedSchema(child)]));
  }
  if (schema.type === "array") result.items = closedSchema(schema.items as Record<string, unknown>);
  return result;
}

const tools = [...TOOL_DEFINITIONS.map(({ function: fn }) => ({
  type: "function" as const, name: fn.name, description: fn.description,
  parameters: closedSchema(fn.parameters), strict: false as const,
})),...CRM_TOOLS];
const validators = new Map(tools.map((tool) => [tool.name, z.fromJSONSchema(tool.parameters)]));

export function streamKittOpenAI(messages: AssistantChatMessage[], userId: string, signal: AbortSignal, context?:{sessionId:string;requestId:string}) {
  let ticket:string|undefined;
  const key=context??{sessionId:"interactive",requestId:randomUUID()};
  return streamOpenAIText([{ role: "system", content: EMAIL_TOOL_GUIDANCE }, ...messages], {
    signal, tools,
    beforeRequest:async(input,output)=>{ticket=await runAsUser(userId,()=>reserveUsage("kitt",input,output));},
    onUsage:async(usage)=>{if(ticket){const current=ticket;await runAsUser(userId,()=>finishUsage(current,usage));if(ticket===current)ticket=undefined;}},
    executeTool: async (name, argumentsJson) => {
      const validator = validators.get(name);
      if (!validator) throw new Error("Unknown KITT tool.");
      let args: unknown;
      try { args = JSON.parse(argumentsJson); } catch {
        return { success: false, error: "Tool arguments must be valid JSON. No action was taken." };
      }
      const parsed = validator.safeParse(args);
      if (!parsed.success) return { success: false, error: "Tool arguments did not match the required fields and types. No action was taken." };
      signal.throwIfAborted();
      return runAsUser(userId, () => name.startsWith("crm_")?executeCrmTool(name,parsed.data,key.sessionId,key.requestId):executeTool(name, parsed.data as Record<string, unknown>));
    },
  });
}
