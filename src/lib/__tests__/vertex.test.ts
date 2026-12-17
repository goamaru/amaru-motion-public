import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settingValues: Record<string, string> = {};
const getAccessToken = vi.fn(async () => "test-token-123");
const googleAuthConstructor = vi.fn();

vi.mock("@/lib/settings", () => ({
  getSetting: vi.fn(async (key: string, defaultValue = "") =>
    key in settingValues ? settingValues[key] : defaultValue
  ),
}));

vi.mock("googleapis", () => ({
  google: {
    auth: {
      GoogleAuth: class {
        constructor(options: unknown) {
          googleAuthConstructor(options);
        }
        getAccessToken = getAccessToken;
      },
    },
  },
}));

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return { ok: true, status: 200, body } as unknown as Response;
}

async function readAll(stream: ReadableStream<string>): Promise<string> {
  const reader = stream.getReader();
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    out += value;
  }
  return out;
}

async function freshVertex() {
  vi.resetModules();
  return import("@/lib/vertex");
}

beforeEach(() => {
  for (const key of Object.keys(settingValues)) delete settingValues[key];
  settingValues.vertex_project_id = "amaru-motion";
  getAccessToken.mockClear();
  googleAuthConstructor.mockClear();
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("streamVertexChat", () => {
  it("calls the region-scoped openapi endpoint with the bearer token and streams text", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Arturo"}}]}\n\ndata: [DONE]\n\n',
      ])
    );
    vi.stubGlobal("fetch", fetchMock);

    const { streamVertexChat } = await freshVertex();
    const text = await readAll(
      await streamVertexChat([{ role: "user", content: "hi" }], { temperature: 0.6 })
    );

    expect(text).toBe("Hello Arturo");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      "https://us-central1-aiplatform.googleapis.com/v1/projects/amaru-motion/locations/us-central1/endpoints/openapi/chat/completions"
    );
    expect((init.headers as Record<string, string>).Authorization).toBe(
      "Bearer test-token-123"
    );
    const payload = JSON.parse(String(init.body));
    expect(payload.model).toBe("google/gemma-4-26b-a4b-it-maas");
    expect(payload.stream).toBe(true);
    expect(payload.temperature).toBe(0.6);
  });

  it("mints the access token once across consecutive streams", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(["data: [DONE]\n\n"])));

    const { streamVertexChat } = await freshVertex();
    await streamVertexChat([{ role: "user", content: "one" }]);
    await streamVertexChat([{ role: "user", content: "two" }]);

    expect(getAccessToken).toHaveBeenCalledTimes(1);
  });

  it("fails with a settings hint when no project is configured", async () => {
    delete settingValues.vertex_project_id;
    vi.stubGlobal("fetch", vi.fn());

    const { streamVertexChat } = await freshVertex();
    await expect(
      streamVertexChat([{ role: "user", content: "hi" }])
    ).rejects.toThrow(/vertex_project_id/);
  });

  it("surfaces the Vertex error body on a failed request", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        ({
          ok: false,
          status: 403,
          body: null,
          text: async () => "PERMISSION_DENIED on aiplatform",
        }) as unknown as Response
      )
    );

    const { streamVertexChat } = await freshVertex();
    await expect(
      streamVertexChat([{ role: "user", content: "hi" }])
    ).rejects.toThrow(/403[\s\S]*PERMISSION_DENIED/);
  });
});

describe("checkVertexHealth", () => {
  it("reports unavailable without a project id", async () => {
    delete settingValues.vertex_project_id;
    const { checkVertexHealth } = await freshVertex();
    const health = await checkVertexHealth();
    expect(health.available).toBe(false);
    expect(health.detail).toMatch(/vertex_project_id/);
  });

  it("reports the model and region once auth works", async () => {
    const { checkVertexHealth } = await freshVertex();
    const health = await checkVertexHealth();
    expect(health.available).toBe(true);
    expect(health.detail).toContain("gemma-4-26b-a4b-it-maas");
    expect(health.detail).toContain("us-central1");
  });
});
