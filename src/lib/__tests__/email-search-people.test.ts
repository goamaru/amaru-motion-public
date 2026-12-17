import { describe, expect, it } from "vitest";
import {
  choosePeople,
  contactCandidates,
  mergeCandidates,
  searchWithPeople,
  splitSearch,
  type SearchCandidate,
  type SearchReading,
} from "@/lib/email-search-people";

const robert = { name: "Robert O'Hale", emails: ["rob@rkf.com"] };
const rae = { name: "Rae O'Hale", emails: ["rae@ohale.org"] };
const robertGroup =
  "{from:rob@rkf.com to:rob@rkf.com cc:rob@rkf.com bcc:rob@rkf.com}";
const candidate = (
  name: string,
  emails: string[],
  matched: string[],
): SearchCandidate => ({ name, emails, matched });
/** The folded words of a plain search. */
const wordsOf = (search: string) => splitSearch(search)?.[0].terms.map((term) => term.word);
/** How a plain search, which is one part, is read. */
const readingsOf = (search: string, candidates: SearchCandidate[]) =>
  choosePeople(splitSearch(search)!, candidates)[0];
/** What Gmail is asked, given the readings of each part of the search in turn. */
const widen = (search: string, ...readings: SearchReading[][]) =>
  searchWithPeople(splitSearch(search)!, readings);

describe("splitSearch", () => {
  it("keeps what was typed and folds each word the way names are compared", () => {
    expect(splitSearch("  O'Hale   resume ")).toEqual([
      {
        typed: "O'Hale resume",
        terms: [
          { typed: "O'Hale", word: "ohale" },
          { typed: "resume", word: "resume" },
        ],
      },
    ]);
  });

  it("ignores accents, curly apostrophes and hyphens inside a word", () => {
    expect(wordsOf("José Núñez O’Brien Linden-Allen")).toEqual(["jose", "nunez", "obrien", "lindenallen"]);
  });

  it("treats the modifier-letter apostrophe as punctuation too", () => {
    expect(wordsOf("Oʼneil")).toEqual(["oneil"]);
  });

  it("keeps the marks other scripts are written with, as the database does", () => {
    expect(wordsOf("प्रिया")).toEqual(["प्रिया"]);
  });

  it("drops typed pieces with no letters or digits", () => {
    expect(wordsOf("Smith & Jones")).toEqual(["smith", "jones"]);
  });

  it("puts the plain words first and keeps filters as typed after them", () => {
    expect(splitSearch("has:attachment ohal in:sent resume")).toEqual([
      {
        typed: "ohal resume",
        terms: [
          { typed: "ohal", word: "ohal" },
          { typed: "resume", word: "resume" },
        ],
      },
      { typed: "has:attachment", terms: [] },
      { typed: "in:sent", terms: [] },
    ]);
  });

  it.each(["from", "to", "cc", "bcc"])("reads a name after %s: as someone to find in that field", (field) => {
    expect(splitSearch(`${field}:ohal`)).toEqual([
      { typed: `${field}:ohal`, field, terms: [{ typed: "ohal", word: "ohal" }] },
    ]);
  });

  it("reads the field however it is capitalized and folds the name like any word", () => {
    expect(splitSearch("From:O'Hale")).toEqual([
      { typed: "From:O'Hale", field: "from", terms: [{ typed: "O'Hale", word: "ohale" }] },
    ]);
  });

  it("keeps addresses, other fields and names too short to look up as typed filters", () => {
    expect(splitSearch("ohal from:rob@rkf.com subject:resume from:me rob@rkf.com")).toEqual([
      { typed: "ohal", terms: [{ typed: "ohal", word: "ohal" }] },
      { typed: "from:rob@rkf.com", terms: [] },
      { typed: "subject:resume", terms: [] },
      { typed: "from:me", terms: [] },
      { typed: "rob@rkf.com", terms: [] },
    ]);
  });

  it.each([
    '"exact words"',
    '"ohal" has:attachment',
    "{from:a@b.com to:a@b.com}",
    "(ohal resume)",
    "subject:(ohal resume)",
    "ohal OR hale",
    "ohal AND resume",
    "ohal AROUND 3 resume",
    "ohal -newsletter",
    "ohal -in:sent",
    "-from:ohal",
    "+ohal",
    "from: ohal",
    "ohal from:",
  ])("sends quotes, groups, OR, AND, AROUND, negation and open operators as typed: %s", (search) => {
    expect(splitSearch(search)).toBeNull();
  });

  it.each(["has:attachment", "from:rob@rkf.com", "rob@rkf.com", "from:me is:unread", "   ", "&"])(
    "has nothing to widen when no word could name someone: %s",
    (search) => {
      expect(splitSearch(search)).toBeNull();
    },
  );
});

describe("choosePeople", () => {
  it("treats the words someone's name accounts for as that person and keeps the rest as words", () => {
    expect(
      readingsOf("ohal resume", [candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"])]),
    ).toEqual([{ people: [robert], rest: ["resume"] }]);
  });

  it("does not let a two-letter match crowd out the person meant", () => {
    expect(
      readingsOf("ohal hr", [
        candidate("Acme HR", ["hr@acme.com"], ["hr"]),
        candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"]),
      ]),
    ).toEqual([{ people: [robert], rest: ["hr"] }]);
  });

  it("keeps every reading of the words, not just whoever wrote last", () => {
    expect(
      readingsOf("ohal jobs", [
        candidate("Acme Jobs", ["jobs@acme.com"], ["jobs"]),
        candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"]),
      ]),
    ).toEqual([
      { people: [{ name: "Acme Jobs", emails: ["jobs@acme.com"] }], rest: ["ohal"] },
      { people: [robert], rest: ["jobs"] },
    ]);
  });

  it("puts whoever accounts for every word in one reading", () => {
    expect(
      readingsOf("rob ohal", [candidate("Robert O'Hale", ["rob@rkf.com"], ["rob", "ohal"])]),
    ).toEqual([{ people: [robert], rest: [] }]);
  });

  it("takes at most five people, one reading at a time in turn", () => {
    const chris = Array.from({ length: 4 }, (_, i) => candidate(`Chris ${i}`, [`c${i}@a.com`], ["chris"]));
    const park = Array.from({ length: 3 }, (_, i) => candidate(`Pat Park ${i}`, [`p${i}@a.com`], ["park"]));
    const readings = readingsOf("chris park", [
      candidate("Chris Park", ["cp@a.com"], ["chris", "park"]),
      ...chris,
      ...park,
    ]);
    expect(readings.map((r) => r.people.map((p) => p.name))).toEqual([
      ["Chris Park"],
      ["Chris 0", "Chris 1"],
      ["Pat Park 0", "Pat Park 1"],
    ]);
  });

  it("uses at most two addresses per person", () => {
    const [reading] = readingsOf("chris", [
      candidate("Chris Lee", ["c@a.com", "c@b.com", "c@c.com"], ["chris"]),
    ]);
    expect(reading.people[0].emails).toEqual(["c@a.com", "c@b.com"]);
  });

  it("needs a matched word of at least three letters", () => {
    expect(readingsOf("jo", [candidate("Jo Park", ["jo@park.com"], ["jo"])])).toEqual([]);
    expect(readingsOf("jo park", [candidate("Jo Park", ["jo@park.com"], ["jo", "park"])])).toEqual([
      { people: [{ name: "Jo Park", emails: ["jo@park.com"] }], rest: [] },
    ]);
  });

  it("does not keep single letters as words someone's mail must contain", () => {
    expect(readingsOf("o hale", [candidate("Robert O'Hale", ["rob@rkf.com"], ["hale"])])).toEqual([
      { people: [robert], rest: [] },
    ]);
  });

  it("skips addresses Gmail's search could misread, and people left with none", () => {
    expect(
      readingsOf("ohal", [
        candidate("Robert O'Hale", ['"rob"@rkf.com', "rob@rkf.com"], ["ohal"]),
        candidate("Rae O'Hale", ["rae ohale@rkf.com"], ["ohal"]),
      ]),
    ).toEqual([{ people: [robert], rest: [] }]);
  });

  it("finds nobody when nobody matched", () => {
    expect(readingsOf("ohal", [])).toEqual([]);
  });

  it("counts only the words typed in each part", () => {
    expect(
      choosePeople(splitSearch("resume from:ohal")!, [
        candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"]),
      ]),
    ).toEqual([[], [{ people: [robert], rest: [] }]]);
  });

  it("shares the five people among all the parts, a reading at a time", () => {
    const chris = Array.from({ length: 4 }, (_, i) => candidate(`Chris ${i}`, [`c${i}@a.com`], ["chris"]));
    const park = Array.from({ length: 3 }, (_, i) => candidate(`Pat Park ${i}`, [`p${i}@a.com`], ["park"]));
    const parts = choosePeople(splitSearch("chris from:park")!, [...chris, ...park]);
    expect(parts.map((readings) => readings.map((r) => r.people.map((p) => p.name)))).toEqual([
      [["Chris 0", "Chris 1", "Chris 2"]],
      [["Pat Park 0", "Pat Park 1"]],
    ]);
  });

  it("gives a name typed after from: a turn however many readings the plain words have", () => {
    const parts = choosePeople(splitSearch("ann bob cat from:ohal")!, [
      candidate("Ann Bob", ["ab@a.com"], ["ann", "bob"]),
      candidate("Bob Cat", ["bc@a.com"], ["bob", "cat"]),
      candidate("Ann Cat", ["ac@a.com"], ["ann", "cat"]),
      candidate("Ann X", ["ax@a.com"], ["ann"]),
      candidate("Bob X", ["bx@a.com"], ["bob"]),
      candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"]),
    ]);
    expect(parts.map((readings) => readings.map((r) => r.people.map((p) => p.name)))).toEqual([
      [["Ann Bob"], ["Bob Cat"], ["Ann Cat"], ["Ann X"]],
      [["Robert O'Hale"]],
    ]);
  });

  it("counts someone named in two parts in each, so the search stays as short as five people make it", () => {
    const ohales = Array.from({ length: 5 }, (_, i) => candidate(`O'Hale ${i}`, [`k${i}@a.com`], ["ohal"]));
    const parts = choosePeople(splitSearch("ohal from:ohal")!, ohales);
    expect(parts.map((readings) => readings.map((r) => r.people.map((p) => p.name)))).toEqual([
      [["O'Hale 0", "O'Hale 1", "O'Hale 2"]],
      [["O'Hale 0", "O'Hale 1"]],
    ]);
  });
});

describe("contactCandidates", () => {
  const contact = (name: string, emails: string[], names = [name]) => ({ name, names, emails });

  it("counts the typed words a contact's name starts with, whatever the case, accents or apostrophes", () => {
    expect(
      contactCandidates(["nicole", "ohal", "resume"], [
        contact("Nicole O’Hale", ["nicole@harbor.org"]),
        contact("José Núñez", ["jn@harbor.org"]),
      ]),
    ).toEqual([{ name: "Nicole O’Hale", emails: ["nicole@harbor.org"], matched: ["nicole", "ohal"] }]);
    expect(contactCandidates(["jose", "nun"], [contact("José Núñez", ["jn@harbor.org"])])).toEqual([
      { name: "José Núñez", emails: ["jn@harbor.org"], matched: ["jose", "nun"] },
    ]);
  });

  it("also matches the part of a name after an apostrophe or hyphen", () => {
    expect(
      contactCandidates(["hale", "allen"], [
        contact("Kathryn O'Hale", ["kok@harbor.org"]),
        contact("Ana Linden-Allen", ["ana@harbor.org"]),
      ]).map((candidate) => candidate.matched),
    ).toEqual([["hale"], ["allen"]]);
  });

  it("matches the address before the @, whole or from a dot, as the CRM lookup does", () => {
    const nameless = contact("robert.ohale@bayview.edu", ["robert.ohale@bayview.edu"], []);
    expect(contactCandidates(["ohal"], [nameless])[0]?.matched).toEqual(["ohal"]);
    expect(contactCandidates(["robertoh"], [nameless])[0]?.matched).toEqual(["robertoh"]);
    expect(contactCandidates(["umb"], [nameless])).toEqual([]);
  });

  it("matches every name Google has for someone", () => {
    expect(
      contactCandidates(["kate"], [contact("Kathryn O'Hale", ["kok@harbor.org"], ["Kathryn O'Hale", "Kate"])])[0]
        ?.matched,
    ).toEqual(["kate"]);
  });

  it("leaves out a contact whose names and addresses don't start with any typed word", () => {
    // Google also matches phone numbers, and its idea of a prefix isn't the CRM's.
    expect(
      contactCandidates(["ohal", "eefe"], [
        contact("Bob Smith", ["bob@harbor.org"]),
        contact("Joe Haler", ["joe@harbor.org"]),
      ]),
    ).toEqual([]);
  });
});

describe("mergeCandidates", () => {
  const nicole = candidate("Nicole O'Hale", ["nicole@harbor.org"], ["ohal"]);

  it("puts CRM people ahead of Google contacts who account for as many words", () => {
    const robert2 = candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"]);
    expect(mergeCandidates([robert2], [nicole]).map((c) => c.name)).toEqual(["Robert O'Hale", "Nicole O'Hale"]);
  });

  it("puts whoever accounts for more of the words first, wherever they came from", () => {
    const nicoleBoth = candidate("Nicole O'Hale", ["nicole@harbor.org"], ["nicole", "ohal"]);
    const neil = candidate("Neil Ohale", ["neil@harbor.org"], ["ohal"]);
    expect(mergeCandidates([neil], [nicoleBoth]).map((c) => c.name)).toEqual(["Nicole O'Hale", "Neil Ohale"]);
  });

  it("doesn't search an address twice, so a contact the CRM already has drops out", () => {
    const crmRobert = candidate("Robert O'Hale", ["Rob@rkf.com"], ["ohal"]);
    expect(
      mergeCandidates([crmRobert], [candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"]), nicole, nicole]),
    ).toEqual([crmRobert, nicole]);
  });

  it("searches an address once even when one contact lists it twice", () => {
    expect(
      mergeCandidates([], [
        candidate("Nicole O'Hale", ["N.OHale@harbor.org", "n.ohale@harbor.org", "nicole@home.net"], ["ohal"]),
      ]),
    ).toEqual([candidate("Nicole O'Hale", ["N.OHale@harbor.org", "nicole@home.net"], ["ohal"])]);
  });

  it("keeps a contact's addresses the CRM doesn't have", () => {
    expect(
      mergeCandidates(
        [candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"])],
        [candidate("Robert O'Hale", ["rob@rkf.com", "rohale@gmail.com"], ["ohal"])],
      ),
    ).toEqual([
      candidate("Robert O'Hale", ["rob@rkf.com"], ["ohal"]),
      candidate("Robert O'Hale", ["rohale@gmail.com"], ["ohal"]),
    ]);
  });
});

describe("searchWithPeople", () => {
  it("keeps the typed search and adds everything to or from the people", () => {
    expect(widen("ohal", [{ people: [robert], rest: [] }])).toBe(`(ohal) OR ${robertGroup}`);
  });

  it("still asks the people's mail for the words their names did not account for", () => {
    expect(widen("  ohal   resume ", [{ people: [robert], rest: ["resume"] }])).toBe(
      `(ohal resume) OR (${robertGroup} resume)`,
    );
  });

  it("asks for each reading", () => {
    const jobs = { name: "Acme Jobs", emails: ["jobs@acme.com"] };
    expect(
      widen("ohal jobs", [
        { people: [jobs], rest: ["ohal"] },
        { people: [robert], rest: ["jobs"] },
      ]),
    ).toBe(
      "(ohal jobs) OR ({from:jobs@acme.com to:jobs@acme.com cc:jobs@acme.com bcc:jobs@acme.com} ohal) " +
        `OR (${robertGroup} jobs)`,
    );
  });

  it("asks Gmail the same thing however the people arrive", () => {
    const jobs = { name: "Acme Jobs", emails: ["jobs@acme.com"] };
    expect(widen("ohal", [{ people: [robert, rae], rest: [] }])).toBe(
      "(ohal) OR {from:rae@ohale.org to:rae@ohale.org cc:rae@ohale.org bcc:rae@ohale.org " +
        "from:rob@rkf.com to:rob@rkf.com cc:rob@rkf.com bcc:rob@rkf.com}",
    );
    expect(widen("ohal", [{ people: [rae, robert], rest: [] }])).toBe(
      widen("ohal", [{ people: [robert, rae], rest: [] }]),
    );
    expect(
      widen("ohal jobs", [
        { people: [robert], rest: ["jobs"] },
        { people: [jobs], rest: ["ohal"] },
      ]),
    ).toBe(
      widen("ohal jobs", [
        { people: [jobs], rest: ["ohal"] },
        { people: [robert], rest: ["jobs"] },
      ]),
    );
  });

  it("keeps filters outside the widened words, so they apply to everyone found", () => {
    expect(widen("ohal has:attachment", [{ people: [robert], rest: [] }], [])).toBe(
      `((ohal) OR ${robertGroup}) has:attachment`,
    );
  });

  it("adds the people's addresses to the field the name was typed in, keeping the name", () => {
    expect(widen("from:ohal", [{ people: [robert, rae], rest: [] }])).toBe(
      "{from:ohal from:rae@ohale.org from:rob@rkf.com}",
    );
  });

  it("leaves plain words nobody matched as typed beside a widened name", () => {
    expect(widen("resume from:ohal", [], [{ people: [robert], rest: [] }])).toBe(
      "resume {from:ohal from:rob@rkf.com}",
    );
  });

  it("widens each part it can and leaves the others as typed", () => {
    const chris = { name: "Chris Lee", emails: ["Chris@Lee.com"] };
    expect(
      widen(
        "has:attachment to:chris ohal resume from:dana",
        [{ people: [robert], rest: ["resume"] }],
        [],
        [{ people: [chris], rest: [] }],
        [],
      ),
    ).toBe(`((ohal resume) OR (${robertGroup} resume)) has:attachment {to:chris to:chris@lee.com} from:dana`);
  });
});
