import { beforeEach, describe, it, expect, vi } from "vitest";
const mock = vi.hoisted(() => ({
  complete: vi.fn(),
  reserve: vi.fn(),
  finish: vi.fn(),
  settings: vi.fn(),
  configured: vi.fn(),
}));
vi.mock("@/lib/openai-responses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/openai-responses")>()),
  completeOpenAIStructured: mock.complete,
  assertOpenAIConfigured: mock.configured,
}));
vi.mock("../store/settings", () => ({ settings: mock.settings }));
vi.mock("../store/usage", () => ({
  reserveUsage: mock.reserve,
  finishUsage: mock.finish,
}));
import { z } from "zod";
import {
  INTRO_RULE,
  introSchema,
  fitIntroReaderInput,
  introReaderInput,
  introReaderText,
  introRequestBytes,
  readIntroductions,
  type FoundIntro,
  type IntroReaderInput,
} from "../ai/intro-reader";
import { CrmError } from "../types";
import type { SourceMessage } from "../sync/contracts";

const user = { name: "Arturo", emails: ["a@goamaru.com"] };
function msg(over: {
  id?: string;
  to?: string;
  cc?: string;
  text?: string;
  sentAt?: string;
}): SourceMessage {
  return {
    id: over.id ?? "m",
    threadId: "t1",
    version: "1",
    labels: [],
    headers: {
      from: "Toni <toni@example.org>",
      to: over.to ?? "Arturo <a@goamaru.com>",
      cc: over.cc ?? "",
      subject: "Intro",
    },
    sentAt: over.sentAt ?? "2026-09-01T12:00:00.000Z",
    text: over.text ?? "hello",
  } as unknown as SourceMessage;
}
const found: FoundIntro = {
  introducer_email: "toni@example.org",
  introduced_name: "Cole",
  introduced_email: "cole@kla.org",
  introduced_company: "MWA",
  stage: "offered",
};
const input: IntroReaderInput = {
  user,
  subject: "Intro",
  messages: [
    { date: "2026-09-01T12:00:00.000Z", from: "Toni", to: "Arturo", cc: "", text: "hi" },
  ],
};
beforeEach(() => {
  vi.clearAllMocks();
  mock.configured.mockResolvedValue(undefined);
  mock.settings.mockResolvedValue({
    ai_max_input_tokens: 8192,
    ai_max_output_tokens: 2048,
  });
  mock.reserve.mockResolvedValue("ticket-1");
  mock.finish.mockResolvedValue(undefined);
});

describe("introReaderInput", () => {
  it("keeps who was on To and Cc, and forwarded text", () => {
    const out = introReaderInput(
      [
        msg({
          to: "Arturo <a@goamaru.com>, Cole <cole@kla.org>",
          cc: "",
          text: "Hi Cole,\n\n---------- Forwarded message ---------\nFrom: Toni\nArturo runs Amaru",
        }),
      ],
      user,
    );
    expect(out.messages[0].to).toContain("cole@kla.org");
    expect(out.messages[0].text).toContain("Arturo runs Amaru");
    expect(out.subject).toBe("Intro");
  });
  it("takes the first two and the last six messages, each once", () => {
    const out = introReaderInput(
      Array.from({ length: 12 }, (_, i) => msg({ id: `m${i}`, text: `t${i}` })),
      user,
    );
    expect(out.messages.map((m) => m.text)).toEqual(["t0", "t1", "t6", "t7", "t8", "t9", "t10", "t11"]);
    expect(introReaderInput([msg({}), msg({})], user).messages).toHaveLength(2);
  });
  it("cuts each text at 2,000 characters", () => {
    const out = introReaderInput([msg({ text: "x".repeat(5000) })], user);
    expect(out.messages[0].text).toHaveLength(2000);
  });
});

describe("introReaderText", () => {
  it("is everything the reader is given, in small letters and single spaces", () => {
    const text = introReaderText(
      introReaderInput(
        [
          msg({
            to: 'Arturo <A@goamaru.com>, "Ashby, Cole" <Cole@kla.org>',
            cc: "Wendy  Ortiz <wendy@example.org>",
            text: "Arturo,\n\nMeet   Cole\tAshby of Genvia.",
            sentAt: "2026-09-01T12:00:00.000Z",
          }),
          msg({ id: "m2", text: "Thanks, TONI!", sentAt: "2026-09-02T12:00:00.000Z" }),
        ],
        user,
      ),
    );
    expect(text).toBe(
      'intro toni <toni@example.org> arturo <a@goamaru.com>, "ashby, cole" <cole@kla.org> wendy ortiz <wendy@example.org> arturo, meet cole ashby of genvia. toni <toni@example.org> arturo <a@goamaru.com> thanks, toni!',
    );
  });
});

describe("fitIntroReaderInput", () => {
  const LIMIT = 8192;
  /** `count` messages, each marked m0, m1, … at the start of its text. */
  const thread = (count: number, each: Partial<IntroReaderInput["messages"][number]>, text = 2000): IntroReaderInput => ({
    ...input,
    messages: Array.from({ length: count }, (_, i) => ({
      date: "2026-09-01T12:00:00.000Z",
      from: "Toni <toni@example.org>",
      to: "Arturo <a@goamaru.com>",
      cc: "",
      ...each,
      text: `m${i} ${"y".repeat(text)}`.slice(0, text),
    })),
  });
  const everyone = Array.from({ length: 40 }, (_, i) => `Person ${i} <person${i}@example.org>`).join(", ");
  const marks = (fit: IntroReaderInput) => fit.messages.map((m) => m.text.split(" ")[0]);

  it("leaves an input that fits as it is", () => {
    expect(fitIntroReaderInput(input, LIMIT)).toEqual(input);
    const some = thread(3, { to: everyone.slice(0, 500) }, 300);
    expect(fitIntroReaderInput(some, LIMIT)).toEqual(some);
  });

  it("cuts long To and Cc lists once every text is at its floor, and keeps every message when that is enough", () => {
    const long = thread(4, { to: everyone.slice(0, 500), cc: everyone.slice(0, 500) });
    const fit = fitIntroReaderInput(long, LIMIT);
    expect(introRequestBytes(fit)).toBeLessThanOrEqual(LIMIT);
    expect(marks(fit)).toEqual(["m0", "m1", "m2", "m3"]);
    for (const m of fit.messages) {
      expect(m.text).toHaveLength(300);
      expect(m.to).toBe(everyone.slice(0, 120));
      expect(m.cc).toBe(everyone.slice(0, 120));
      expect(m.from).toBe("Toni <toni@example.org>");
    }
    // The lists are only cut when the texts alone don't do it.
    const short = thread(4, { to: everyone.slice(0, 500), cc: everyone.slice(0, 500) }, 300);
    short.messages.pop();
    expect(fitIntroReaderInput(short, LIMIT).messages[0].to).toHaveLength(500);
  });

  it("then drops middle messages one at a time, keeping the first and the last", () => {
    const fit = fitIntroReaderInput(thread(8, { to: everyone.slice(0, 500), cc: everyone.slice(0, 500) }), LIMIT);
    expect(introRequestBytes(fit)).toBeLessThanOrEqual(LIMIT);
    // One was enough: only one went, from the middle.
    expect(marks(fit)).toEqual(["m0", "m1", "m2", "m3", "m5", "m6", "m7"]);
    // A smaller setting: down to the first and the last, whole.
    const two = fitIntroReaderInput(thread(8, { to: everyone.slice(0, 500), cc: everyone.slice(0, 500) }), 4500);
    expect(marks(two)).toEqual(["m0", "m7"]);
    expect(two.messages.map((m) => m.text.length)).toEqual([300, 300]);
    expect(introRequestBytes(two)).toBeLessThanOrEqual(4500);
  });

  it("then cuts the two texts left to what fits", () => {
    const fit = fitIntroReaderInput(thread(8, { to: everyone.slice(0, 500), cc: everyone.slice(0, 500) }), 4200);
    expect(marks(fit)).toEqual(["m0", "m7"]);
    expect(introRequestBytes(fit)).toBeLessThanOrEqual(4200);
    // As much as fits, no less.
    const lengths = fit.messages.map((m) => m.text.length);
    expect(lengths[0]).toBe(lengths[1]);
    expect(lengths[0]).toBeGreaterThan(100);
    expect(lengths[0]).toBeLessThan(300);
    const more = { ...fit, messages: fit.messages.map((m) => ({ ...m, text: `${m.text}y` })) };
    expect(introRequestBytes(more)).toBeGreaterThan(4200);
    // Letters that take more than one byte are counted as they are sent.
    const accents = thread(2, { to: everyone.slice(0, 120), cc: everyone.slice(0, 120) }, 300);
    accents.messages = accents.messages.map((m) => ({ ...m, text: "é".repeat(300) }));
    expect(introRequestBytes(fitIntroReaderInput(accents, 4200))).toBeLessThanOrEqual(4200);
  });
});

describe("readIntroductions", () => {
  it("sends the rule and the input, and returns what was found", async () => {
    mock.complete.mockResolvedValue({ value: { introductions: [found] } });
    expect(await readIntroductions(input, "intro_reader")).toEqual([found]);
    const [messages, name, schema] = mock.complete.mock.calls[0];
    expect(messages[0]).toEqual({ role: "system", content: INTRO_RULE });
    expect(JSON.parse(messages[1].content).user.emails).toEqual(["a@goamaru.com"]);
    expect(name).toBe("crm_introductions");
    expect(schema).toBe(introSchema);
    expect(mock.complete.mock.calls[0][4].reasoningEffort).toBe("medium");
    expect(mock.reserve).toHaveBeenCalledWith("intro_reader", expect.any(Number), expect.any(Number));
  });
  it("shrinks the texts until the input fits", async () => {
    mock.settings.mockResolvedValue({ ai_max_input_tokens: 8192, ai_max_output_tokens: 2048 });
    mock.complete.mockResolvedValue({ value: { introductions: [] } });
    const big: IntroReaderInput = {
      ...input,
      messages: Array.from({ length: 8 }, () => ({
        date: "2026-09-01T12:00:00.000Z",
        from: "Toni",
        to: "Arturo",
        cc: "",
        text: "y".repeat(2000),
      })),
    };
    await readIntroductions(big, "intro_reader");
    const [messages] = mock.complete.mock.calls[0];
    const schemaBytes = Buffer.byteLength(JSON.stringify(z.toJSONSchema(introSchema)));
    expect(Buffer.byteLength(JSON.stringify(messages)) + schemaBytes + 1024).toBeLessThanOrEqual(8192);
    const sent = JSON.parse(messages[1].content).messages as Array<{ text: string }>;
    expect(sent).toHaveLength(8);
    for (const m of sent) {
      expect(m.text.length).toBeGreaterThanOrEqual(300);
      expect(m.text.length).toBeLessThan(2000);
    }
  });
  it("fits a thread with long recipient lists instead of asking for more than the setting allows", async () => {
    mock.complete.mockResolvedValue({ value: { introductions: [] } });
    const everyone = Array.from({ length: 40 }, (_, i) => `Person ${i} <person${i}@example.org>`).join(", ");
    const long: IntroReaderInput = {
      ...input,
      messages: Array.from({ length: 8 }, (_, i) => ({
        date: "2026-09-01T12:00:00.000Z",
        from: "Toni <toni@example.org>",
        to: everyone.slice(0, 500),
        cc: everyone.slice(0, 500),
        text: `m${i} ${"y".repeat(2000)}`,
      })),
    };
    await readIntroductions(long, "intro_lookback");
    // What usage is reserved for is within the setting, and is what is sent.
    const [purpose, bound, output] = mock.reserve.mock.calls[0];
    expect([purpose, output]).toEqual(["intro_lookback", 2048]);
    expect(bound).toBeLessThanOrEqual(8192);
    const [messages] = mock.complete.mock.calls[0];
    const sent = JSON.parse(messages[1].content) as IntroReaderInput;
    expect(bound).toBe(introRequestBytes(sent));
    expect(sent.messages[0].text.startsWith("m0 ")).toBe(true);
    expect(sent.messages.at(-1)!.text.startsWith("m7 ")).toBe(true);
    expect(sent.messages[0].to).toHaveLength(120);
  });
  it("settles the usage ticket when the call fails", async () => {
    mock.complete.mockRejectedValue(new Error("boom"));
    await expect(readIntroductions(input, "intro_reader")).rejects.toThrow("boom");
    expect(mock.finish).toHaveBeenCalledWith("ticket-1");
  });
  it("lets a spent budget through as it is", async () => {
    mock.reserve.mockRejectedValue(new CrmError("Budget spent", 429));
    await expect(readIntroductions(input, "intro_reader")).rejects.toMatchObject({ status: 429 });
    expect(mock.complete).not.toHaveBeenCalled();
  });
});
