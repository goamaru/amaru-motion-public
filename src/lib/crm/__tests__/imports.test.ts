import { describe, it, expect } from "vitest";
import { parseCsv, normalizeImportRows } from "../imports/browser";
describe("CRM source imports", () => {
  it("retains literal inch marks and quoted commas without swallowing later rows", () => {
    expect(
      parseCsv('Name,Company\nSam,Vance 6" Ducts\n"Lee, Jr.","Hello, Inc."'),
    ).toEqual([
      ["Name", "Company"],
      ["Sam", 'Vance 6" Ducts'],
      ["Lee, Jr.", "Hello, Inc."],
    ]);
  });
  it("preserves multiline messages, BOMs and escaped quotes", () =>
    expect(parseCsv('\ufeffName,Content\r\nSam,"One\nTwo ""quoted"""')).toEqual(
      [
        ["Name", "Content"],
        ["Sam", 'One\nTwo "quoted"'],
      ],
    ));
  it("rejects an unfinished quoted field", () =>
    expect(() => parseCsv('Name,Note\nSam,"missing')).toThrow("quotation"));
  const rows = [
    [
      "CONVERSATION ID",
      "FROM",
      "SENDER PROFILE URL",
      "TO",
      "RECIPIENT PROFILE URL",
      "DATE",
      "CONTENT",
    ],
    [
      "thread",
      "Arturo",
      "https://www.linkedin.com/in/arturo",
      "Sam",
      "https://www.linkedin.com/in/sam",
      "2026-10-01T12:00:00Z",
      "Hello",
    ],
    [
      "thread",
      "Sam",
      "https://www.linkedin.com/in/sam",
      "Arturo",
      "https://www.linkedin.com/in/arturo",
      "2026-10-02T12:00:00Z",
      "Thanks",
    ],
  ];
  it("requires the export owner's name when there is no direction column", () =>
    expect(() => normalizeImportRows("linkedin_messages", rows)).toThrow(
      "display name",
    ));
  it("maps both directions to the external person, not the owner", () => {
    const out = normalizeImportRows("linkedin_messages", rows, "Arturo");
    expect(out.map((r) => [r.name, r.linkedin, r.direction])).toEqual([
      ["Sam", "https://www.linkedin.com/in/sam", "out"],
      ["Sam", "https://www.linkedin.com/in/sam", "in"],
    ]);
    expect(new Set(out.map((r) => r.key)).size).toBe(2);
  });
  it("rejects an incorrect owner name instead of silently reversing messages", () =>
    expect(() =>
      normalizeImportRows("linkedin_messages", rows, "Someone Else"),
    ).toThrow("From or To"));
  it("keeps row identities stable after reordering and combines numbered tracker sheets", () => {
    const tracker = [
      ["#", "Name", "Company", "Why them"],
      ["4", "Sam", "Acme", "Fit"],
    ];
    expect(normalizeImportRows("tracker", tracker)[0]).toMatchObject({
      key: "4",
      name: "Sam",
      notes: "Fit",
    });
    const a = normalizeImportRows("linkedin_messages", rows, "Arturo"),
      b = normalizeImportRows(
        "linkedin_messages",
        [rows[0], rows[2], rows[1]],
        "Arturo",
      );
    expect(a.map((r) => r.key).sort()).toEqual(b.map((r) => r.key).sort());
  });
});
