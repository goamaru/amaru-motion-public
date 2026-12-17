import { beforeEach, describe, expect, it, vi } from "vitest";

const { auth, query, getProfile, messagesSend, draftsCreate, settings } = vi.hoisted(() => ({
  auth: vi.fn(),
  query: vi.fn(),
  getProfile: vi.fn(),
  messagesSend: vi.fn(),
  draftsCreate: vi.fn(),
  settings: new Map<string, string>(),
}));

vi.mock("googleapis", () => {
  class OAuth2 {
    setCredentials() {}
    on() {}
  }

  return {
    google: {
      auth: { OAuth2 },
      gmail: () => ({
        users: { getProfile, messages: { send: messagesSend }, drafts: { create: draftsCreate } },
      }),
    },
  };
});

vi.mock("@/lib/auth-guard", () => ({ requireAuth: auth }));
vi.mock("../db", () => ({ query, queryOne: vi.fn() }));
vi.mock("../settings", () => ({
  getSetting: async (key: string, defaultValue = "") => settings.get(key) ?? defaultValue,
}));
vi.mock("../acting-user", () => ({
  requireActingUserId: vi.fn().mockResolvedValue("user-test"),
  runAsUser: <T,>(_userId: string, work: () => Promise<T>) => work(),
}));
vi.mock("../email-contacts", () => ({ rememberEmailRecipients: vi.fn() }));
vi.mock("../email-crm", () => ({ recordSentInCrm: vi.fn() }));

import { POST as sendNow } from "@/app/api/email/route";
import { createDraft, invalidateGmailTokenCache, sendEmail } from "../google-gmail";

const ME = "arturo@example.test";

/* Gmail read the header bytes of Motion's replies one byte per character
   (Latin-1): "Alexis García", sent as raw UTF-8, came back as
   "Alexis GarcÃ­a", and worse with every round trip (Gmail thread
   1a1831cd0f00e589, Oct 30 and Nov 4, 2026). So these tests read the
   headers the way Gmail did. A header that is plain ASCII reads the same
   either way; anything else has to travel as RFC 2047 encoded-words. */

/** The raw message last handed to Gmail through `mock`. */
function lastRaw(mock: typeof messagesSend): Buffer {
  const [request] = mock.mock.calls.at(-1) as [
    { requestBody: { raw?: string; message?: { raw?: string } } },
  ];
  const raw = request.requestBody.raw ?? request.requestBody.message?.raw ?? "";
  return Buffer.from(raw, "base64url");
}

/** The header section's bytes: everything before the first blank line. */
function headerBytes(raw: Buffer): Buffer {
  return raw.subarray(0, raw.indexOf("\r\n\r\n"));
}

/** The header section's lines as Gmail read them, folds and all. */
function headerLines(raw: Buffer): string[] {
  return headerBytes(raw).toString("latin1").split("\r\n");
}

/** One header's value, unfolded (RFC 5322 §2.2.3), as Gmail read it. */
function field(raw: Buffer, name: string, encoding: BufferEncoding = "latin1"): string {
  const unfolded = headerBytes(raw).toString(encoding).replace(/\r\n(?=[ \t])/g, "");
  const line = unfolded
    .split("\r\n")
    .find((candidate) => candidate.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  if (line === undefined) throw new Error(`The message has no ${name} header.`);
  return line.slice(name.length + 1).replace(/^[ \t]+/, "");
}

function strictBase64(text: string): Buffer {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) {
    throw new Error(`Not base64: ${text}`);
  }
  return Buffer.from(text, "base64");
}

/** RFC 2047 §6: the text a mail program shows for an encoded header.
 * Whitespace between two encoded-words is dropped, and each word must hold
 * whole characters, so a character split across two words fails here. */
function decodeText(value: string): string {
  return value
    .replace(/(\?=)[ \t]+(?==\?)/g, "$1")
    .replace(
      /=\?([^?\s]+)\?([BQ])\?([^?\s]*)\?=/gi,
      (_word, charset: string, encoding: string, text: string) => {
        const bytes =
          encoding.toUpperCase() === "B"
            ? strictBase64(text)
            : Buffer.from(
                text
                  .replace(/_/g, " ")
                  .replace(/=([0-9A-F]{2})/gi, (_escape, hex: string) =>
                    String.fromCharCode(parseInt(hex, 16))
                  ),
                "latin1"
              );
        return new TextDecoder(charset, { fatal: true }).decode(bytes);
      }
    );
}

/** The people on an address header: each one's name as a mail program
 * shows it, and their address. A quoted name is never decoded (RFC 2047 §5). */
function people(value: string): Array<{ name: string; address: string }> {
  const entries: string[] = [];
  let current = "";
  let quoted = false;
  let inAngle = false;
  for (let i = 0; i < value.length; i += 1) {
    const character = value[i];
    if (quoted && character === "\\") {
      current += character + (value[i + 1] ?? "");
      i += 1;
      continue;
    }
    if (character === '"' && !inAngle) quoted = !quoted;
    else if (character === "<" && !quoted) inAngle = true;
    else if (character === ">" && !quoted) inAngle = false;
    if (character === "," && !quoted && !inAngle) {
      entries.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  entries.push(current);

  return entries.map((entry) => {
    // The header is unfolded, so it holds no line breaks.
    const match = /^(.*)<([^<>]*)>$/.exec(entry.trim());
    if (!match) return { name: "", address: entry.trim() };
    const phrase = match[1].trim();
    const name = /^".*"$/.test(phrase)
      ? phrase.slice(1, -1).replace(/\\(.)/g, "$1")
      : decodeText(phrase);
    return { name, address: match[2] };
  });
}

/** Gmail can only read a header right when every byte of it is ASCII. */
function expectAsciiHeaders(raw: Buffer): void {
  const stray = [...headerBytes(raw)].filter((byte) => byte > 0x7f);
  expect(stray).toEqual([]);
}

beforeEach(() => {
  vi.clearAllMocks();
  settings.clear();
  auth.mockResolvedValue(null);
  query.mockResolvedValue([
    {
      access_token: "access-token",
      refresh_token: "refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    },
  ]);
  getProfile.mockResolvedValue({ data: { emailAddress: ME } });
  messagesSend.mockResolvedValue({ data: { id: "sent-1", threadId: "thread-1" } });
  draftsCreate.mockResolvedValue({ data: { id: "draft-1", message: { id: "draft-message-1" } } });
  invalidateGmailTokenCache();
});

describe("sendEmail: names and subjects with accents", () => {
  it("shows Alexis García her own name", async () => {
    await sendEmail({
      to: "Alexis García <alexis@example.test>",
      subject: "Re: Connecting Alexis and Arturo for career coaching sessions",
      body: "Hi Alexis,",
    });

    expect(people(field(lastRaw(messagesSend), "To"))).toEqual([
      { name: "Alexis García", address: "alexis@example.test" },
    ]);
  });

  it("keeps every name on To, Cc and Bcc", async () => {
    await sendEmail({
      to: "José Peña <jose@example.test>, Zoë <zoe@example.test>, Sam Lee <sam@example.test>",
      cc: "Ana Núñez <ana@example.test>",
      bcc: "Łukasz Żółw <lukasz@example.test>",
      subject: "Intro",
      body: "Hello all,",
    });

    const raw = lastRaw(messagesSend);
    expectAsciiHeaders(raw);
    expect(people(field(raw, "To"))).toEqual([
      { name: "José Peña", address: "jose@example.test" },
      { name: "Zoë", address: "zoe@example.test" },
      { name: "Sam Lee", address: "sam@example.test" },
    ]);
    expect(people(field(raw, "Cc"))).toEqual([{ name: "Ana Núñez", address: "ana@example.test" }]);
    expect(people(field(raw, "Bcc"))).toEqual([
      { name: "Łukasz Żółw", address: "lukasz@example.test" },
    ]);
  });

  it("keeps quotes and commas inside an accented name", async () => {
    await sendEmail({
      to: '"Peña, José \\"Pepe\\"" <jose@example.test>',
      subject: "Intro",
      body: "Hello,",
    });

    expect(people(field(lastRaw(messagesSend), "To"))).toEqual([
      { name: 'Peña, José "Pepe"', address: "jose@example.test" },
    ]);
  });

  it("names one person when an accented name keeps a bare comma", async () => {
    // How Gmail can hand back a "Last, First" name it decoded: the comma
    // unquoted. It is still one person, not a piece that addresses no one.
    await sendEmail({ to: "García, Alexis <alexis@example.test>", subject: "Hi", body: "Hi," });

    expect(people(field(lastRaw(messagesSend), "To"))).toEqual([
      { name: "García, Alexis", address: "alexis@example.test" },
    ]);
  });

  it("sends an accented subject as written", async () => {
    const subject = "Re: Sesión de coaching — mañana a las 3 🙂";
    await sendEmail({ to: "alexis@example.test", subject, body: "Hi," });

    const raw = lastRaw(messagesSend);
    expectAsciiHeaders(raw);
    expect(decodeText(field(raw, "Subject"))).toBe(subject);
  });

  it("gives the sender's own accented name in From", async () => {
    settings.set("email_from_name", "Arturo Natellá");
    await sendEmail({ to: "sam@example.test", subject: "Hi", body: "Hi," });

    expect(people(field(lastRaw(messagesSend), "From"))).toEqual([
      { name: "Arturo Natellá", address: ME },
    ]);
  });

  it("sends a name that is already garbled exactly as written, no worse", async () => {
    // How the Nov 4 reply wrote her name. Feeding it back in must not add a layer.
    await sendEmail({ to: "Alexis GarcÃƒÂ­a <alexis@example.test>", subject: "Hi", body: "Hi," });

    expect(people(field(lastRaw(messagesSend), "To"))).toEqual([
      { name: "Alexis GarcÃƒÂ­a", address: "alexis@example.test" },
    ]);
  });

  it("never encodes an address, even one with an accent", async () => {
    await sendEmail({ to: "Zoë <zoë@example.test>", subject: "Hi", body: "Hi," });

    // An address is the one part that may not be encoded (RFC 2047 §5), so
    // it goes out as written and the name around it is encoded.
    const to = field(lastRaw(messagesSend), "To", "utf8");
    expect(to.endsWith(" <zoë@example.test>")).toBe(true);
    const name = to.slice(0, to.lastIndexOf("<")).trim();
    expect(name).toMatch(/^[\x21-\x7e ]+$/);
    expect(decodeText(name)).toBe("Zoë");
  });

  it("folds long accented names and subjects within 76 characters", async () => {
    const name = "María José Fernández de la Peña y Rodríguez-Álvarez 東京都千代田区丸の内一丁目 😀";
    const subject =
      "Re: Sesión de orientación profesional — próximos pasos para la búsqueda de empleo en computación cuántica y ciberseguridad 🙂";
    await sendEmail({ to: `${name} <maria@example.test>`, subject, body: "Hola," });

    const raw = lastRaw(messagesSend);
    expectAsciiHeaders(raw);
    const encodedLines = headerLines(raw).filter((line) => line.includes("=?"));
    expect(encodedLines.length).toBeGreaterThan(2);
    for (const line of encodedLines) expect(line.length).toBeLessThanOrEqual(76);
    expect(people(field(raw, "To"))).toEqual([{ name, address: "maria@example.test" }]);
    expect(decodeText(field(raw, "Subject"))).toBe(subject);
  });

  it("splits a long name between its words", async () => {
    /* A reader should drop the space between two encoded-words (RFC 2047
       §6.2), but Python's address parser keeps it: split inside a word, the
       name reads "Rodríg uez"; split after a space, a doubled space nobody sees. */
    const name = "María Fernanda Gutiérrez de la Peña y Rodríguez-Álvarez";
    await sendEmail({ to: `${name} <maria@example.test>`, subject: "Hola", body: "Hola," });

    const to = field(lastRaw(messagesSend), "To");
    const words = to.match(/=\?[^?]+\?[BQ]\?[^?]*\?=/gi) ?? [];
    expect(words.length).toBeGreaterThan(1);
    const pieces = words.map((word) => decodeText(word));
    expect(pieces.join("")).toBe(name);
    for (const piece of pieces.slice(0, -1)) expect(piece.endsWith(" ")).toBe(true);
  });

  it("keeps the names in a forward's X-Forwarded-To", async () => {
    await sendEmail({
      to: "Zoë <zoe@example.test>",
      subject: "Fwd: Résumé",
      body: "See below.",
      mode: "forward",
    });

    const raw = lastRaw(messagesSend);
    expectAsciiHeaders(raw);
    expect(people(field(raw, "X-Forwarded-To"))).toEqual([{ name: "Zoë", address: "zoe@example.test" }]);
  });

  it("leaves plain-English headers exactly as they were", async () => {
    await sendEmail({
      to: '"Corbin, Sam" <sam@example.test>, Ana Ruiz <ana@example.test>',
      cc: "lee@example.test",
      bcc: "Ledger <ledger@example.test>",
      subject:
        "Re: Connecting Alexis and Arturo for career coaching sessions (and the first session's time)",
      body: "Hi Sam,",
    });

    expect(headerLines(lastRaw(messagesSend)).slice(0, 5)).toEqual([
      'From: "Arturo Natella" <arturo@example.test>',
      'To: "Corbin, Sam" <sam@example.test>, Ana Ruiz <ana@example.test>',
      "Subject: Re: Connecting Alexis and Arturo for career coaching sessions (and the first session's time)",
      "Cc: lee@example.test",
      "Bcc: Ledger <ledger@example.test>",
    ]);
  });
});

describe("createDraft", () => {
  /* The reply card saves into a Gmail draft and sends what Gmail reads back,
     so a name has to survive the draft too. */
  it("saves the accented name and subject for the draft to be read back", async () => {
    await createDraft({
      to: "Alexis García <alexis@example.test>",
      subject: "Re: Sesión",
      body: "Hi Alexis,",
    });

    const raw = lastRaw(draftsCreate);
    expectAsciiHeaders(raw);
    expect(people(field(raw, "To"))).toEqual([
      { name: "Alexis García", address: "alexis@example.test" },
    ]);
    expect(decodeText(field(raw, "Subject"))).toBe("Re: Sesión");
  });
});

describe("POST /api/email", () => {
  it("sends the composer's accented names as written", async () => {
    const form = new FormData();
    form.set("to", "Alexis García <alexis@example.test>");
    form.set("cc", "José Peña <jose@example.test>");
    form.set("subject", "Re: Sesión de coaching");
    form.set("body", "Hi Alexis,");
    form.set("mode", "new");

    const res = await sendNow(
      new Request("https://motion.example.test/api/email", { method: "POST", body: form }) as never
    );

    expect(res.status).toBe(201);
    const raw = lastRaw(messagesSend);
    expectAsciiHeaders(raw);
    expect(people(field(raw, "To"))).toEqual([
      { name: "Alexis García", address: "alexis@example.test" },
    ]);
    expect(people(field(raw, "Cc"))).toEqual([{ name: "José Peña", address: "jose@example.test" }]);
    expect(decodeText(field(raw, "Subject"))).toBe("Re: Sesión de coaching");
  });
});
