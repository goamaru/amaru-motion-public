import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const crmStyles = readFileSync(new URL("../../app/crm.css", import.meta.url), "utf8");
const hubStyles = readFileSync(new URL("../../app/motion-hub.css", import.meta.url), "utf8");

// The CRM's own dark tokens live under this scope, which crm.css writes as one selector per line.
const CRM_DARK = ".dark .crm-workspace,\n.dark .crm-overlay-scope";

/** The declarations inside the rule that opens with `selector` at the start of a line of `css`. */
function block(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`^${escaped} \\{([^}]*)\\}`, "m"))?.[1] ?? "";
}

/** A rule's colour tokens as #rrggbb: the `--name: #hex;` lines of the block that opens with `selector`. */
function tokens(css: string, selector: string): Record<string, string> {
  const colours = [...block(css, selector).matchAll(/(--[\w-]+): #([0-9a-f]{3}|[0-9a-f]{6});/gi)];
  return Object.fromEntries(
    colours.map(([, name, hex]) => [name, `#${(hex.length === 3 ? hex.replace(/./g, "$&$&") : hex).toLowerCase()}`])
  );
}

/** The bodies of every rule whose selector names `name` (`.crm-btn-primary:hover` included). */
function rulesNaming(css: string, name: string): string[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [...css.matchAll(new RegExp(`[^{}]*${escaped}(?![\\w-])[^{}]*\\{([^}]*)\\}`, "g"))].map(([, body]) => body);
}

/** The inside of every `@media (max-width: 640px)` block, its braces balanced. */
function phoneBlocks(css: string): string[] {
  return mediaBlocks(css, "@media (max-width: 640px) {");
}

/** The inside of every block that opens with `opener`, its braces balanced. */
function mediaBlocks(css: string, opener: string): string[] {
  const blocks: string[] = [];
  for (let at = css.indexOf(opener); at !== -1; at = css.indexOf(opener, at + 1)) {
    let depth = 1;
    let end = at + opener.length;
    for (; end < css.length && depth > 0; end++) {
      if (css[end] === "{") depth++;
      else if (css[end] === "}") depth--;
    }
    blocks.push(css.slice(at + opener.length, end - 1));
  }
  return blocks;
}

/** Every rule of `css` as [selectors, body], comments left out. Rules inside an @media block come out as their own. */
function rules(css: string): Array<[string[], string]> {
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => [
    selectors.split(",").map((selector) => selector.trim()),
    body,
  ]);
}

/** CSS specificity as [ids, classes, types], for the plain selectors these sheets use (no :is, :not or :where). */
function specificity(selector: string): [number, number, number] {
  const simple = /#[\w-]+|\.[\w-]+|\[[^\]]*\]|::?[\w-]+(?:\([^)]*\))?/g;
  const ids = (selector.match(/#[\w-]+/g) ?? []).length;
  const classes = (selector.match(/\.[\w-]+|\[[^\]]*\]|(?<!:):(?!:)[\w-]+(?:\([^)]*\))?/g) ?? []).length;
  const types = (selector.replace(simple, " ").match(/(?:^|[\s>+~])[a-z][\w-]*/gi) ?? []).length;
  return [ids, classes, types];
}

/** Whether specificity `a` beats `b`. */
function outranks(a: number[], b: number[]) {
  const at = a.findIndex((value, index) => value !== b[index]);
  return at !== -1 && a[at] > b[at];
}

/** A token as [r, g, b]. A token the block doesn't set fails by its name, not as a TypeError in the maths below. */
function colour(set: Record<string, string>, name: string) {
  expect(set[name], `${name} is set`).toBeDefined();
  return [1, 3, 5].map((i) => parseInt(set[name].slice(i, i + 2), 16));
}

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours. */
function contrast(a: number[], b: number[]) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

describe("CRM styles", () => {
  const lightTheme = tokens(hubStyles, ":root");
  const darkTheme = tokens(hubStyles, ".dark");
  const crmDark = tokens(crmStyles, CRM_DARK);
  // What the CRM reads in dark mode: the shared dark tokens with its own on top, as the cascade resolves them.
  const inCrm = { ...darkTheme, ...crmDark };

  it("adds the card tokens to both themes", () => {
    expect(lightTheme).toMatchObject({
      "--hub-bubble": "#f4f1ec",
      "--hub-bubble-hover": "#eee9e2",
      "--hub-strip": "#faf8f5",
      "--hub-primary-fill": "#262626",
      "--hub-primary-text": "#fffefc",
    });
    expect(darkTheme).toMatchObject({
      "--hub-bubble": "#161616",
      "--hub-bubble-hover": "#202020",
      "--hub-strip": "#000000",
      "--hub-primary-fill": "#f5f2ee",
      "--hub-primary-text": "#262626",
    });
  });

  // True black is Arturo's call for the whole app. The shared dark tokens went black with the Projects polish;
  // the CRM keeps the redesign spec's neutral values (#0d0d0d cards, grey lines) inside its own scope.
  it("makes the CRM the spec's true black in dark mode", () => {
    expect(crmDark).toMatchObject({
      "--hub-canvas": "#000000",
      "--hub-card": "#0d0d0d",
      "--hub-hover": "#1a1a1a",
      "--ink": "#000000",
      "--ink-2": "#0d0d0d",
      "--t2": "#c2bdb8",
      "--t3": "#9a958f",
      "--line": "#292929",
      "--line-strong": "#3d3d3d",
      "--fill-1": "#121212",
      "--fill-2": "#1a1a1a",
      "--fill-3": "#242424",
    });
    // The app around the CRM is black too, so there is no lighter frame around it.
    expect(darkTheme["--hub-canvas"]).toBe("#000000");

    // --card and the rest are computed from the shared tokens on <html> and inherited as plain colours,
    // so they follow the overrides only when the scope declares them again.
    const scope = block(crmStyles, CRM_DARK);
    for (const [name, source] of [
      ["--background", "--hub-canvas"],
      ["--card", "--hub-card"],
      ["--popover", "--hub-card"],
      ["--secondary", "--fill-2"],
      ["--muted", "--fill-2"],
      ["--accent", "--fill-2"],
      ["--border", "--line"],
      ["--input", "--line-strong"],
    ]) {
      expect(scope, name).toContain(`${name}: var(${source});`);
    }
  });

  // WCAG AA wants 4.5:1 for text this small, and names and their words (--t1) are held to 7:1. The CSS text can't show that, so work it out from the real tokens.
  it("keeps every text level readable on true-black cards and in the words box", () => {
    for (const surface of ["--hub-card", "--hub-bubble"]) {
      const behind = colour(inCrm, surface);
      expect(contrast(colour(inCrm, "--t1"), behind), `--t1 on ${surface}`).toBeGreaterThanOrEqual(7);
      expect(contrast(colour(inCrm, "--t2"), behind), `--t2 on ${surface}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colour(inCrm, "--t3"), behind), `--t3 on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  // "Faint" (placeholders, the search icon) is the quietest text. The shared dark --t4 is brighter than the CRM's own --t3, so faint read louder than muted.
  it("keeps faint text dimmer than muted text in the CRM's dark theme, and still readable on a card", () => {
    expect(crmDark["--t4"], "the CRM's dark block sets --t4 itself").toBeDefined();
    expect(crmDark["--hub-card"]).toBe("#0d0d0d");
    const faint = colour(inCrm, "--t4");
    expect(luminance(faint), "--t4 is darker than --t3").toBeLessThan(luminance(colour(inCrm, "--t3")));
    expect(contrast(faint, colour(inCrm, "--hub-card")), "--t4 on #0d0d0d").toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the light words box and strip readable", () => {
    for (const surface of ["--hub-bubble", "--hub-strip"]) {
      for (const text of ["--t1", "--t2", "--t3"]) {
        expect(contrast(colour(lightTheme, text), colour(lightTheme, surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  // The title was 38px (31px on phones); the redesign sets one size at every width.
  it("sets page headings at 26px", () => {
    // Every rule with .crm-page-heading h1 in its selector, in file order, so the base rule comes first.
    const rules = [...crmStyles.matchAll(/\.crm-page-heading h1[^{}]*\{([^}]*)\}/g)].map(([, body]) => body);
    expect(rules.length).toBeGreaterThan(0);
    expect(rules[0]).toContain("font-size: 26px;");
    expect(rules[0]).toContain("font-weight: 650;");
    expect(rules.join("\n")).not.toMatch(/font-size: (31|38)px/);
  });

  // One solid button per card, in ink on light and near-white on dark. Red is for Send and what is due.
  it("paints Reply in the primary colours, never red", () => {
    const primary = block(crmStyles, ".crm-btn-primary");
    expect(primary).toContain("background: var(--hub-primary-fill);");
    expect(primary).toContain("color: var(--hub-primary-text);");
    expect(primary).toContain("height: 36px;");
    expect(block(crmStyles, ".crm-btn-primary:hover")).toContain("opacity: 0.88;");
    const every = rulesNaming(crmStyles, ".crm-btn-primary");
    expect(every.length).toBeGreaterThan(1);
    expect(every.join("\n")).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);
  });

  it("puts the Gmail icons on their own line on phones, with only Spam before them", () => {
    const phone = phoneBlocks(crmStyles).find((inside) => inside.includes(".crm-card-mail"));
    expect(phone, "a 640px block for the card").toBeDefined();
    // The buttons above take a whole line, so nothing joins them there.
    expect(phone!.match(/(?:^|\n)\s*\.crm-card-resolve \{([^}]*)\}/)?.[1]).toContain(
      "flex: 1 1 100%;",
    );
    // The icons take the rest of the next line, after Spam, at its right end.
    // Sized from nothing, they never push Spam onto a line of its own: on a
    // phone too narrow for all three, the last goes under the others, and
    // Spam stays level with the first of them.
    const mail = phone!.match(/(?:^|\n)\s*\.crm-card-mail \{([^}]*)\}/)?.[1] ?? "";
    expect(mail).toContain("flex: 1 1 0;");
    expect(mail).toContain("justify-content: flex-end;");
    expect(mail).toContain("border-left: 0;");
    expect(phone!.match(/(?:^|\n)\s*\.crm-card-row2 \{([^}]*)\}/)?.[1]).toContain(
      "align-items: flex-start;",
    );
    // Their own padding spaces Move, Delete and Open in Email, with nothing
    // between them, so all three fit beside Spam on a 390px phone.
    expect(mail).toContain("gap: 0;");
    expect(phone!.match(/\.crm-card-mail \.crm-btn-label \{([^}]*)\}/)?.[1]).toContain("display: inline;");
    // Wider screens show the icons alone, named by their tooltips.
    expect(block(crmStyles, ".crm-btn-label")).toContain("display: none;");
    // The company drops under the name, without its dot.
    expect(phone).toMatch(/\.crm-card-company \{[^}]*display: block;/);
  });

  // Light --t3 on the hovered words box is 4.37:1, under AA, so "You:" takes the next level up.
  // A subject too long for one line wraps beside its icon. As a wrapping row
  // it dropped whole onto the next line and left the icon alone above it.
  it("keeps a long subject beside its icon", () => {
    const subject = block(crmStyles, ".crm-card-subject");
    expect(subject).toContain("display: flex;");
    expect(subject).toContain("align-items: flex-start;");
    expect(subject).not.toMatch(/flex-wrap:\s*wrap/);
    const keepsSize = rules(crmStyles).filter(([, body]) => body.includes("flex-shrink: 0;"));
    for (const part of [".crm-card-subject svg", ".crm-card-subject .crm-chip"])
      expect(keepsSize.some(([selectors]) => selectors.includes(part)), part).toBe(true);
    // The text may shrink below its own width, so it wraps inside itself.
    expect(block(crmStyles, ".crm-card-subject > span")).toContain("min-width: 0;");
  });

  // One line per meeting: its title reads like the names on other lines, in ink, and its time sits quietly under the date.
  it("sets an upcoming meeting's title like a name and its time under the date", () => {
    const title = block(crmStyles, ".crm-scheduled-title");
    for (const rule of ["display: block;", "color: var(--t1);", "font-weight: 550;"]) expect(title).toContain(rule);
    const time = block(crmStyles, ".crm-scheduled-date small");
    for (const rule of ["display: block;", "color: var(--t3);"]) expect(time).toContain(rule);
    expect(title + time).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);
  });

  it("sets their words in ink and You: a step quieter", () => {
    expect(block(crmStyles, ".crm-card-words")).toContain("color: var(--t1);");
    expect(block(crmStyles, ".crm-card-words")).toContain("background: var(--hub-bubble);");
    expect(block(crmStyles, ".crm-card-words:hover")).toContain("background: var(--hub-bubble-hover);");
    expect(block(crmStyles, ".crm-card-you")).toContain("color: var(--t2);");
  });

  // The CRM sits inside .motion-app, whose red ring on every button and link
  // is just as unlayered: only a selector that outranks it can make it ink.
  it("rings focus inside the card in ink, above the app's red ring", () => {
    const app = ".motion-app button:focus-visible";
    expect(hubStyles).toContain(app);
    expect(specificity(app)).toEqual([0, 2, 1]);
    const focus = rules(crmStyles).filter(([selectors]) =>
      selectors.some((selector) => selector.includes(".crm-card") && selector.includes(":focus-visible")),
    );
    expect(focus.length).toBeGreaterThan(0);
    const selectors = focus.flatMap(([list]) => list);
    // The names, the chips, their words, the waiting lines and both action rows.
    for (const part of [".crm-card-who", ".crm-card-subject", ".crm-card-words", ".crm-waiting-lines", ".crm-card-actions"])
      expect(selectors.some((selector) => selector.includes(part)), part).toBe(true);
    for (const selector of selectors)
      expect(outranks(specificity(selector), specificity(app)), selector).toBe(true);
    for (const [, body] of focus) {
      expect(body).toContain("outline: 2px solid var(--t2);");
      expect(body).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);
    }
  });

  it("keeps names and the company in ink on hover inside the card", () => {
    const hover = rules(crmStyles).filter(([selectors]) => selectors.includes(".crm-card .crm-record-link:hover"));
    expect(hover).toHaveLength(1);
    const [[selectors, body]] = hover;
    expect(outranks(specificity(selectors[0]), specificity(".crm-record-link:hover"))).toBe(true);
    expect(body).toContain("color: var(--t1);");
    expect(body).toContain("text-decoration: underline;");
    expect(body).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);
  });

  it("drops the old card's rules", () => {
    expect(crmStyles).not.toMatch(/\.crm-today-item|\.crm-followup-|\.crm-email-preview|\.crm-item-actions|\.crm-today-title/);
  });

  // One queue at a time beside a side column, not five lists in a grid.
  it("drops the old Today grid's rules", () => {
    expect(crmStyles).not.toMatch(
      /\.crm-today-grid|\.crm-today-card|\.crm-today-(your_move|follow_up|coming_up|needs_review|not_contacted)/,
    );
  });

  it("heads Today at the page size with a red period, smaller on phones", () => {
    const heading = block(crmStyles, ".crm-today-heading h1");
    expect(heading).toContain("font-size: 26px;");
    expect(heading).toContain("font-weight: 650;");
    expect(block(crmStyles, ".crm-period")).toContain("color: var(--wb-accent);");
    const phone = phoneBlocks(crmStyles).join("\n");
    expect(phone).toMatch(/\.crm-today-heading h1 \{[^}]*font-size: 24px;/);
  });

  it("lays Today out beside its side column from 1080px, and after the queue below that", () => {
    expect(block(crmStyles, ".crm-today")).toContain("max-width: 1180px;");
    const wide = mediaBlocks(crmStyles, "@media (min-width: 1080px) {").find((inside) =>
      inside.includes(".crm-today-layout"),
    );
    expect(wide, "a 1080px block for Today").toBeDefined();
    const layout = wide!.match(/\.crm-today-layout \{([^}]*)\}/)?.[1] ?? "";
    expect(layout).toContain("grid-template-columns: minmax(0, 1fr) 288px;");
    expect(layout).toContain("gap: 32px;");
    expect(layout).toContain("align-items: start;");
    // Narrower, the side column follows the queue under a hairline.
    const side = block(crmStyles, ".crm-today-side");
    expect(side).toContain("border-top: 1px solid var(--line);");
    expect(side).toContain("padding-top: 20px;");
    expect(wide!.match(/\.crm-today-side \{([^}]*)\}/)?.[1]).toContain("border-top: 0;");
  });

  it("paints the selected queue in the primary colours, and only a waiting count red", () => {
    const tab = block(crmStyles, ".crm-queue");
    for (const rule of ["height: 40px;", "border-radius: 8px;", "font-size: 13px;", "color: var(--t2);"])
      expect(tab).toContain(rule);
    const pressed = block(crmStyles, '.crm-queue[aria-pressed="true"]');
    expect(pressed).toContain("background: var(--hub-primary-fill);");
    expect(pressed).toContain("color: var(--hub-primary-text);");
    expect(pressed).toContain("font-weight: 550;");
    const count = block(crmStyles, ".crm-queue-count");
    expect(count).toContain("font-size: 11px;");
    expect(count).toContain("background: var(--fill-2);");
    const due = block(crmStyles, ".crm-queue-count.is-due");
    expect(due).toContain("color: var(--wb-accent-82);");
    expect(due).toContain("background: var(--wb-accent-12);");
    // A tab itself is never red.
    expect(rulesNaming(crmStyles, ".crm-queue").join("\n")).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);
    // The tabs keep to one line under a hairline, and scroll sideways before
    // they wrap. A scroll box clips what passes its padding edge, so the
    // strip's padding (taken back by an equal negative margin) must hold the
    // whole focus ring: its width plus its offset.
    expect(block(crmStyles, ".crm-queues")).toContain("border-bottom: 1px solid var(--line);");
    const strip = block(crmStyles, ".crm-queue-tabs");
    expect(strip).toContain("overflow-x: auto;");
    const pad = Number(strip.match(/\bpadding: (\d+)px;/)?.[1]);
    expect(strip).toContain(`margin: -${pad}px;`);
    const ring = rules(crmStyles).find(([selectors]) =>
      selectors.includes(".crm-today .crm-queue:focus-visible"),
    )?.[1] ?? "";
    const reach =
      Number(ring.match(/outline: (\d+)px/)?.[1]) + Number(ring.match(/outline-offset: (-?\d+)px/)?.[1]);
    expect(reach).toBeGreaterThan(0);
    expect(pad).toBeGreaterThanOrEqual(reach);
    const phone = phoneBlocks(crmStyles).find((inside) => /\.crm-queue \{/.test(inside));
    expect(phone, "a 640px block for the tabs").toBeDefined();
    const small = phone!.match(/\.crm-queue \{([^}]*)\}/)?.[1] ?? "";
    expect(small).toContain("font-size: 12px;");
    expect(small).toContain("height: 38px;");
  });

  it("sets Upcoming's scheduled rows as one quiet list", () => {
    const list = block(crmStyles, ".crm-scheduled");
    expect(list).toContain("background: var(--hub-card);");
    expect(list).toContain("border: 1px solid var(--line);");
    expect(list).toContain("border-radius: 12px;");
    const row = block(crmStyles, ".crm-scheduled-row");
    expect(row).toContain("padding: 11px 14px;");
    expect(row).toContain("border-top: 1px solid var(--line);");
    expect(block(crmStyles, ".crm-scheduled-row[data-opens]:hover")).toContain("background: var(--hub-hover);");
    const date = block(crmStyles, ".crm-scheduled-date");
    for (const rule of ["width: 78px;", "font-size: 12px;", "color: var(--t3);"]) expect(date).toContain(rule);
    // The list clips at its edges, so its full-width buttons ring inside themselves.
    expect(list).toContain("overflow: hidden;");
    const inset = rules(crmStyles).find(([selectors]) =>
      selectors.some((selector) => selector.endsWith(".crm-scheduled-more:focus-visible")),
    )?.[1] ?? "";
    const width = Number(inset.match(/outline: (\d+)px/)?.[1]);
    expect(width).toBeGreaterThan(0);
    expect(Number(inset.match(/outline-offset: (-?\d+)px/)?.[1]) + width).toBeLessThanOrEqual(0);
  });

  // Red is for what is due: Today's paging and its list buttons read quietly.
  it("keeps Today's paging links and list buttons quiet, never red", () => {
    expect(block(crmStyles, ".crm-page-link")).toContain("color: var(--t3);");
    expect(block(crmStyles, ".crm-page-link:hover")).toContain("color: var(--t1);");
    for (const name of [".crm-page-link", ".crm-scheduled-more"]) {
      const every = rulesNaming(crmStyles, name);
      expect(every.length, name).toBeGreaterThan(0);
      expect(every.join("\n"), name).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);
    }
  });

  it("folds the side groups behind a chevron that turns, and holds it still when asked", () => {
    const group = block(crmStyles, ".crm-side-group");
    expect(group).toContain("border-top: 1px solid var(--line);");
    expect(group).toContain("padding: 16px 0;");
    const summary = block(crmStyles, ".crm-side-group > summary");
    expect(summary).toContain("font-size: 13px;");
    expect(summary).toContain("font-weight: 550;");
    expect(block(crmStyles, ".crm-side-group[open] > summary > svg")).toContain("transform: rotate(90deg);");
    const still = mediaBlocks(crmStyles, "@media (prefers-reduced-motion: reduce) {").join("\n");
    expect(still).toMatch(/\.crm-side-group > summary > svg \{[^}]*transition: none;/);
  });

  // The page's own controls sit outside the card, so they need their own ink ring above the app's red one.
  it("rings focus on the queue tabs, side groups and rows in ink", () => {
    const app = ".motion-app button:focus-visible";
    const focus = rules(crmStyles).filter(([selectors]) =>
      selectors.some((selector) => selector.startsWith(".crm-today ") && selector.includes(":focus-visible")),
    );
    const selectors = focus.flatMap(([list]) => list);
    for (const part of [".crm-queue", "summary", ".crm-pagination", ".crm-scheduled", ".crm-side-row"])
      expect(selectors.some((selector) => selector.includes(part)), part).toBe(true);
    for (const selector of selectors)
      expect(outranks(specificity(selector), specificity(app)), selector).toBe(true);
    for (const [, body] of focus) {
      expect(body).toContain("outline: 2px solid var(--t2);");
      expect(body).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);
    }
  });

  // Red is for what is due and for Send. The waiting card's Undo and the recap's calendar link read as links in ink instead.
  it("sets Undo and the calendar link as underlined ink text, never red", () => {
    const link = block(crmStyles, ".crm-ink-link");
    for (const rule of ["color: var(--t1);", "text-decoration: underline;", "background: transparent;", "cursor: pointer;"])
      expect(link).toContain(rule);
    expect(block(crmStyles, ".crm-ink-link:disabled")).toContain("opacity: 0.6;");
    const every = rulesNaming(crmStyles, ".crm-ink-link");
    expect(every.length).toBeGreaterThan(2);
    expect(every.join("\n")).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);

    // Its ring is the card's ink one, above the app's red ring wherever it sits: on the card, in Today's side column (the review questions sit outside any card), and in a dialog (which is outside the card).
    const app = ".motion-app button:focus-visible";
    const focus = rules(crmStyles).filter(([selectors]) =>
      selectors.some((selector) => selector.includes(".crm-ink-link") && selector.includes(":focus-visible")),
    );
    expect(focus.length).toBeGreaterThan(0);
    const selectors = focus.flatMap(([list]) => list);
    for (const scope of [".crm-card", ".crm-today", ".crm-overlay-scope"])
      expect(selectors.some((selector) => selector.startsWith(`${scope} `)), scope).toBe(true);
    for (const selector of selectors) expect(outranks(specificity(selector), specificity(app)), selector).toBe(true);
    for (const [, body] of focus) {
      expect(body).toContain("outline: 2px solid var(--t2);");
      expect(body).not.toMatch(/--wb-accent|\bred\b|#dc2626/i);
    }
  });

  // The queues, Upcoming and a folded side group stay mounted, hidden. A queue's or a side group's own display beats the browser's [hidden], so the sheet says it outright instead of leaning on Tailwind's reset.
  it("hides what is hidden, whatever display its own rule gives it", () => {
    const hide = rules(crmStyles).find(([selectors]) => selectors.includes(".crm-queue-list[hidden]"));
    expect(hide, "a [hidden] rule for what stays mounted").toBeDefined();
    expect(hide![0]).toEqual([".crm-queue-list[hidden]", ".crm-upcoming[hidden]", ".crm-side-body[hidden]"]);
    expect(hide![1]).toContain("display: none !important;");
  });

  // A deal's page shows three facts side by side: Stage, Value and Next step (workspace.test.tsx). A column each, so none sits empty, and one column on a phone.
  it("gives a deal's facts a column each, and one column on a phone", () => {
    expect(block(crmStyles, ".crm-record-facts")).toContain("grid-template-columns: repeat(3, minmax(0, 1fr));");
    const phone = mediaBlocks(crmStyles, "@media (max-width: 900px) {").join("\n");
    expect(phone).toMatch(/\.crm-record-facts \{[^}]*grid-template-columns: 1fr;/);
  });

  // The Map tab's drawing scrolls inside its own box, both ways: sideways so the page never does, and down past a cap so the selected person's panel under a tall map isn't pushed off the screen.
  it("caps the map's height and scrolls it inside its own box", () => {
    const scroll = block(crmStyles, ".crm-map-scroll");
    expect(scroll).toContain("overflow: auto;");
    expect(scroll).toContain("max-height: min(70vh, 640px);");
  });
});
