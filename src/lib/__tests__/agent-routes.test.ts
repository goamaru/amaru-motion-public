import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { requireActingUserId } from "@/lib/acting-user";

const observed = vi.hoisted(() => ({ users: [] as string[], args: [] as unknown[] }));
async function observe() { observed.users.push(await requireActingUserId()); }
vi.mock("@/lib/ai-tools", () => ({
  TOOL_DEFINITIONS: [{ name: "list_tasks" }],
  executeTool: async (...args: unknown[]) => { await observe(); observed.args.push(args); return { success: true }; },
}));
vi.mock("@/lib/assistant-config", () => ({ getAssistantConfig: async () => {
  await observe(); return { memoryEnabled: true, voiceControlEnabled: true, backend: "openclaw" };
} }));
vi.mock("@/lib/assistant-context", () => ({
  buildLiveContext: async () => { await observe(); return "context"; },
  buildAssistantSystemPrompt: async () => { await observe(); return "prompt"; },
}));
vi.mock("@/lib/briefing", () => ({ buildBriefingData: async () => { await observe(); return {}; } }));
vi.mock("@/lib/chat-memory", () => ({
  listChatMessages: async () => { await observe(); return []; },
  appendChatMessage: observe,
  clearChatMessages: observe,
}));
vi.mock("@/lib/kitt-voice", () => ({
  checkKittVoiceHealth: async () => { await observe(); return { available: true }; },
  requestKittSpeech: async () => { await observe(); return new Response("audio"); },
}));

import * as context from "@/app/api/agent/context/route";
import * as tools from "@/app/api/agent/tools/route";
import * as memory from "@/app/api/agent/memory/route";
import * as voice from "@/app/api/agent/voice/route";

const routes = [
  { name: "context", method: "GET", handler: context.GET },
  { name: "tools", method: "GET", handler: tools.GET },
  { name: "tools", method: "POST", handler: tools.POST, body: { tool: "list_tasks", args: {}, user_id: "victim" } },
  { name: "memory", method: "GET", handler: memory.GET },
  { name: "memory", method: "POST", handler: memory.POST, body: { role: "user", content: "note", user_id: "victim" } },
  { name: "memory", method: "DELETE", handler: memory.DELETE },
  { name: "voice", method: "GET", handler: voice.GET },
  { name: "voice", method: "POST", handler: voice.POST, body: { text: "hello" } },
];

beforeEach(() => {
  observed.users.length = 0; observed.args.length = 0;
  vi.stubEnv("MOTION_AGENT_KEY", "agent-secret");
  vi.stubEnv("MOTION_AGENT_USER_ID", "configured-owner");
});
afterEach(() => vi.unstubAllEnvs());

describe.each(routes)("$method /api/agent/$name", ({ name, method, handler, body }) => {
  function request(key = "agent-secret") {
    return new NextRequest(`https://motion.example/api/agent/${name}`, {
      method,
      headers: { "x-motion-agent-key": key, "x-motion-user-id": "victim", "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  it("establishes the owner before invoking services", async () => {
    expect((await handler(request())).status).toBe(200);
    if (!(name === "tools" && method === "GET")) expect(observed.users.length).toBeGreaterThan(0);
    expect(observed.users.every((user) => user === "configured-owner")).toBe(true);
  });
  it("does no service work without an owner binding", async () => {
    vi.stubEnv("MOTION_AGENT_USER_ID", "");
    expect((await handler(request())).status).toBe(503);
    expect(observed.users).toEqual([]);
  });
  it("does no service work for an invalid key", async () => {
    expect((await handler(request("wrong"))).status).toBe(401);
    expect(observed.users).toEqual([]);
  });
});
