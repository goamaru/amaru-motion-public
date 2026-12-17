import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));
vi.mock("@/lib/settings", () => ({ getSetting }));

import { chatCompletionStream, checkMlxHealth } from "@/lib/mlx";

beforeEach(() => {
  vi.stubEnv("VERCEL", "");
  getSetting.mockReset();
  getSetting.mockImplementation(async (key: string, dflt?: string) => {
    if (key === "mlx_base_url") return "http://localhost:8080/v1";
    if (key === "mlx_model") return "mlx-community/Qwen2.5-7B-Instruct-4bit";
    return dflt ?? "";
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("never calls an MLX-configured endpoint from hosted Motion", async () => {
  vi.stubEnv("VERCEL", "1");
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  await expect(chatCompletionStream([{ role: "user", content: "hello" }])).rejects.toThrow("MLX is local-only");
  expect(fetchMock).not.toHaveBeenCalled();
  expect(getSetting).not.toHaveBeenCalled();
});

describe("checkMlxHealth", () => {
  it("queries the OpenAI-compatible /v1/models endpoint and reports ready", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          object: "list",
          data: [{ id: "mlx-community/Qwen2.5-7B-Instruct-4bit" }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await checkMlxHealth();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = (fetchMock.mock.calls[0] as unknown[])[0];
    expect(String(requestedUrl)).toBe("http://localhost:8080/v1/models");
    expect(result.available).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it("reports a non-fatal error when the configured model is not loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ object: "list", data: [{ id: "some-other-model" }] }), {
          status: 200,
        })
      )
    );

    const result = await checkMlxHealth();

    expect(result.available).toBe(true);
    expect(result.error).toMatch(/not loaded/i);
  });

  it("marks unavailable when the server cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      })
    );

    const result = await checkMlxHealth();

    expect(result.available).toBe(false);
    expect(result.error).toMatch(/cannot connect/i);
  });

  it("discovers the running OMLX server when the saved legacy port is down", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ id: "Qwen3.5-9B" }] }), { status: 200 })
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await checkMlxHealth();

    expect(result).toEqual({ available: true, model: "Qwen3.5-9B" });
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("http://127.0.0.1:8000/v1/models");
  });
});

describe("chatCompletionStream sampling temperature", () => {
  function stubStreamingFetch() {
    const fetchMock = vi.fn(
      async (_url: string | URL | Request, _init?: RequestInit) =>
        new Response("data: [DONE]\n\n", { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  // The legacy-localhost base URL makes getMlxConfig probe /models first, so the
  // completion POST is not necessarily the first call. Find it by URL.
  function sentBody(fetchMock: ReturnType<typeof stubStreamingFetch>) {
    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith("/chat/completions")
    );
    if (!call) throw new Error("chatCompletionStream never posted a completion request");
    return JSON.parse(String(call[1]?.body)) as { temperature: number };
  }

  it("uses the caller's temperature so email drafting can sample tighter than chat", async () => {
    const fetchMock = stubStreamingFetch();

    await chatCompletionStream([{ role: "user", content: "hi" }], {
      temperature: 0.4,
    });

    expect(sentBody(fetchMock).temperature).toBe(0.4);
  });

  it("leaves open-ended chat at the 0.7 default when no temperature is given", async () => {
    const fetchMock = stubStreamingFetch();

    await chatCompletionStream([{ role: "user", content: "hi" }]);

    expect(sentBody(fetchMock).temperature).toBe(0.7);
  });
});
