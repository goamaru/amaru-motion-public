// Ported from Career Hub commit 1fdbc1b: literal inch marks, quoted commas,
// escaped quotes and multiline fields. Added malformed-file and BOM checks.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    atFieldStart = true;
  const endField = () => {
    row.push(field);
    field = "";
    atFieldStart = true;
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') {
        field += c;
        continue;
      }
      if (text[i + 1] === '"') {
        field += '"';
        i++;
        continue;
      } // "" is an escaped quote
      quoted = false;
      continue;
    }
    // A quote opens a quoted field ONLY where a field begins. Anywhere else it
    // is an ordinary character: companies and titles really do carry inch marks
    // and quoted nicknames (`Vance Refrigeration 6" Ducts`), and LinkedIn does
    // not escape them. Treating one as an opening quote swallowed every comma
    // and newline after it, merging the whole rest of the file into one cell --
    // 380 of 500 connections vanishing with no error, no skipped count, and a
    // 31,587-character company that then failed the route's own length cap.
    if (c === '"' && atFieldStart) {
      quoted = true;
      atFieldStart = false;
      continue;
    }
    if (c === ",") {
      endField();
      continue;
    }
    if (c === "\r") continue; // CRLF and LF read alike
    if (c === "\n") {
      endRow();
      continue;
    }
    field += c;
    atFieldStart = false;
  }
  // The real export ends WITHOUT a trailing newline, so this is what keeps its
  // last row; the guard is what stops a file that does end with one from
  // emitting a spurious empty row.
  if (field !== "" || row.length) endRow();
  if (quoted) throw new Error("A CSV quotation is not closed.");
  if (rows[0]?.[0]) rows[0][0] = rows[0][0].replace(/^\uFEFF/, "");
  return rows.filter((row) => row.some((value) => value.trim()));
}
