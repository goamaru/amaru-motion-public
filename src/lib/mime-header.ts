/**
 * Header lines for the raw messages Motion hands to Gmail.
 *
 * Gmail reads the header bytes of a raw message one byte per character
 * (Latin-1), so a name or subject written as raw UTF-8 arrives garbled:
 * "Alexis García" came back as "Alexis GarcÃ­a", and worse with every round
 * trip through a draft or a reply (Gmail thread 1a1831cd0f00e589, Oct 30
 * and Nov 4, 2026). So a header holding anything but ASCII travels as RFC
 * 2047 encoded-words, which mail programs decode back to the text. A
 * plain-ASCII header goes out exactly as given, and an address is never
 * encoded (RFC 2047 §5).
 */
import { splitAddressHeader } from "./email-addresses";

/** RFC 2047 §2: an encoded-word is at most 75 characters, and a line
 * holding one at most 76. */
const MAX_WORD = 75;
const MAX_LINE = 76;
const WORD_START = "=?UTF-8?B?";
const WORD_END = "?=";

const NON_ASCII = /[^\x00-\x7f]/;

/** UTF-8 bytes that fit in an encoded-word `width` characters long: base64
 * writes every 3 bytes as 4 characters. */
function wordCapacity(width: number): number {
  return Math.floor((Math.min(width, MAX_WORD) - WORD_START.length - WORD_END.length) / 4) * 3;
}

/** What fits in a word on the header's first line, after "Name: ". */
function firstLineCapacity(name: string): number {
  return wordCapacity(MAX_LINE - name.length - 2);
}

/** No line breaks, so a value can't start a header of its own. */
function oneLine(value: string): string {
  return value.replace(/[\r\n]/g, "");
}

/** Text as encoded-words, the first within `firstCapacity` bytes. Each word
 * holds whole characters (RFC 2047 §5), and a reader drops the space between
 * two words, so together they read back as the text. A word ends after a
 * space when it can: Python's address parser keeps the space between words,
 * which then doubles a space instead of cutting a name in two. */
function encodeWords(text: string, firstCapacity: number): string[] {
  const words: string[] = [];
  let pending: string[] = [];
  let size = 0;
  const capacity = () => (words.length === 0 ? firstCapacity : wordCapacity(MAX_WORD));
  // A string iterates by code point, so no character is cut in two.
  for (const character of text) {
    const bytes = Buffer.byteLength(character, "utf8");
    while (pending.length > 0 && size + bytes > capacity()) {
      const space = pending.lastIndexOf(" ");
      const cut = space > 0 ? space + 1 : pending.length;
      words.push(encodeWord(pending.slice(0, cut).join("")));
      pending = pending.slice(cut);
      size = Buffer.byteLength(pending.join(""), "utf8");
    }
    pending.push(character);
    size += bytes;
  }
  if (pending.length > 0) words.push(encodeWord(pending.join("")));
  return words;
}

function encodeWord(text: string): string {
  return `${WORD_START}${Buffer.from(text, "utf8").toString("base64")}${WORD_END}`;
}

/** "Name <address>": the name as written, and the bracketed address. */
function splitMailbox(entry: string): { phrase: string; address: string } | null {
  const open = entry.lastIndexOf("<");
  if (open === -1 || !entry.endsWith(">")) return null;
  return { phrase: entry.slice(0, open).trim(), address: entry.slice(open) };
}

/** A name as its reader sees it: a quoted one without its quotes. */
function unquote(phrase: string): string {
  if (phrase.length < 2 || !phrase.startsWith('"') || !phrase.endsWith('"')) return phrase;
  return phrase.slice(1, -1).replace(/\\(.)/g, "$1");
}

function quote(name: string): string {
  return `"${name.replace(/[\\"]/g, "\\$&")}"`;
}

/** A name with no address of its own: the first part of a "Last, First"
 * name whose comma came back from Gmail unquoted. A group (`team: ...;`) is
 * not one. */
function isStrayName(piece: string): boolean {
  return !splitMailbox(piece) && !/[@:;]/.test(piece);
}

/** One person's part of an address header, as the chunks it folds at. */
function mailboxChunks(name: string, address: string, firstCapacity: number): string[] {
  return NON_ASCII.test(name)
    ? [...encodeWords(name, firstCapacity), address]
    : [quote(name), address];
}

/** An address header's people, as chunks with their commas. A person whose
 * header text is plain ASCII keeps it exactly. */
function addressChunks(value: string, firstCapacity: number): string[] {
  const people: string[][] = [];
  // Only the first person starts on the header name's line.
  const capacity = () => (people.length === 0 ? firstCapacity : wordCapacity(MAX_WORD));
  let strays: string[] = [];
  for (const piece of splitAddressHeader(value)) {
    if (isStrayName(piece)) {
      strays.push(piece);
      continue;
    }
    const mailbox = splitMailbox(piece);
    if (strays.length > 0 && mailbox?.phrase) {
      // The stray pieces start this person's name.
      const name = [...strays, mailbox.phrase].map(unquote).join(", ");
      people.push(mailboxChunks(name, mailbox.address, capacity()));
    } else {
      people.push(...strays.map((stray) => [stray]));
      if (mailbox && mailbox.phrase && NON_ASCII.test(mailbox.phrase)) {
        people.push(mailboxChunks(unquote(mailbox.phrase), mailbox.address, capacity()));
      } else {
        // ASCII, a bare address, or an accent only in the address itself.
        people.push([piece]);
      }
    }
    strays = [];
  }
  people.push(...strays.map((stray) => [stray]));

  return people.flatMap((chunks, index) =>
    index < people.length - 1 ? [...chunks.slice(0, -1), `${chunks.at(-1)},`] : chunks
  );
}

/** `Name: chunk chunk ...`, folded before a chunk that would carry the line
 * past MAX_LINE. A fold is a line break before a space, which a reader
 * takes back out. The first chunk always shares the name's line. */
function fold(name: string, chunks: string[]): string {
  const lines: string[] = [];
  let line = `${name}:`;
  for (const chunk of chunks) {
    if (line.length > name.length + 1 && line.length + 1 + chunk.length > MAX_LINE) {
      lines.push(line);
      line = "";
    }
    line += ` ${chunk}`;
  }
  lines.push(line);
  return lines.join("\r\n");
}

/** A header of people: From, To, Cc, Bcc. */
export function addressHeaderLine(name: string, value: string): string {
  const text = oneLine(value);
  if (!NON_ASCII.test(text)) return `${name}: ${text}`;
  return fold(name, addressChunks(text, firstLineCapacity(name)));
}

/** A header of plain text, such as Subject. */
export function textHeaderLine(name: string, value: string): string {
  const text = oneLine(value);
  if (!NON_ASCII.test(text)) return `${name}: ${text}`;
  return fold(name, encodeWords(text, firstLineCapacity(name)));
}
