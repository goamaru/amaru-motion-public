import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const homeStyles = readFileSync(new URL("../../app/home.css", import.meta.url), "utf8");
const hubStyles = readFileSync(new URL("../../app/motion-hub.css", import.meta.url), "utf8");

/** A theme's colour tokens as [r, g, b]: the `--name: #hex;` lines of the block that opens with `selector`. */
function tokens(selector: string): Record<string, number[]> {
  const block = hubStyles.match(new RegExp(`^${selector} \\{([^}]*)\\}`, "m"))?.[1] ?? "";
  const colours = [...block.matchAll(/(--[\w-]+): #([0-9a-f]{3}|[0-9a-f]{6});/gi)];
  return Object.fromEntries(
    colours.map(([, name, hex]) => {
      const full = hex.length === 3 ? hex.replace(/./g, "$&$&") : hex;
      return [name, [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))];
    })
  );
}

/** `share` of `a` with the rest `b`: color-mix(in srgb, a share, b), and `a` at `share` opacity over `b`. */
const mix = (a: number[], b: number[], share: number) => a.map((c, i) => c * share + b[i] * (1 - share));

function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((c) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours. */
function contrast(a: number[], b: number[]) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** Which of two weights wins in the cascade: above 0 when `a` does, 0 on a tie (then the later rule wins). */
const outweighs = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/**
 * A selector's weight in the cascade, as [ids, classes, types], for the selectors these files use: classes, types,
 * attributes and pseudo-classes, with :is() and :not() weighing as the weightiest selector in their list.
 */
function weight(selector: string): number[] {
  const total = [0, 0, 0];
  const add = (w: number[]) => w.forEach((n, i) => (total[i] += n));
  const rest = selector.replace(/:(?:is|not)\(([^()]*)\)/g, (_, list: string) => {
    add(list.split(",").map((part) => weight(part.trim())).sort((a, b) => outweighs(b, a))[0]);
    return "";
  });
  add([
    (rest.match(/#[\w-]+/g) ?? []).length,
    (rest.match(/\.[\w-]+|\[[^\]]+\]|:[\w-]+/g) ?? []).length,
    (rest.match(/(?:^|[\s>+~])[a-z][\w-]*/gi) ?? []).length,
  ]);
  return total;
}

describe("Home styles", () => {
  // iOS Safari zooms the page into any text field under 16px, so phones overrule the mockup's 12px.
  it("keeps the KITT box at 16px on phones, so iPhone doesn't zoom into it", () => {
    const phone = homeStyles.lastIndexOf("@media (max-width: 599px)");
    expect(homeStyles.slice(phone)).toMatch(/\.motion-home \.kitt-input-row input \{[^}]*font-size: 16px/);
    // After the 760px rules, which set the mockup's 12px, so the phone rule wins.
    expect(phone).toBeGreaterThan(homeStyles.lastIndexOf("@media (max-width: 760px)"));
  });

  // A card's reply box is a field too. Its editor's 14px is a Tailwind utility, in a layer, so Home's unlayered rule wins.
  it("keeps the reply box's editor at 16px on phones, so iPhone doesn't zoom into it", () => {
    const phone = homeStyles.slice(homeStyles.lastIndexOf("@media (max-width: 599px)"));
    expect(phone).toMatch(/\.motion-home \.crm-today-reply \.read-reply-editor-body \{[^}]*font-size: 16px/);
  });

  // Home sets no text size, so the box's notices (a draft already in Email, Try again) would take the page's 16px, over a
  // 14 to 15px card title. Today's box sits in the CRM's 14px, and Home's takes the same.
  it("sets the reply box in the CRM's 14px, for the notices that take its size", () => {
    expect(homeStyles).toMatch(/^\.motion-home \.crm-today-reply \{[^}]*font-size: 14px/m);
  });

  // On phones the card's buttons are 40px tap targets, and the box's own controls are no smaller.
  it("makes the reply box's controls 40px tap targets on phones, as the card's buttons are", () => {
    const narrow = homeStyles.slice(homeStyles.lastIndexOf("@media (max-width: 760px)"));
    expect(narrow).toMatch(
      /\.motion-home \.crm-today-reply :is\(\.read-reply-label button, \.crm-ink-link, \.read-reply-holds-undo\) \{[^}]*min-height: 40px/
    );
  });

  // Red is only punctuation on Home, so how soon something is due is a tone of amber: overdue is the stronger one.
  it("colours the attention chips amber and grey, never red", () => {
    const rule = (selector: string) => homeStyles.match(new RegExp(`${selector} \\{([^}]*)\\}`))?.[1] ?? "";
    const due = rule("\\.motion-home \\.home-due");
    const urgent = rule('\\.motion-home \\.home-due\\[data-tone="urgent"\\]');
    const neutral = rule('\\.motion-home \\.home-due\\[data-tone="neutral"\\]');

    // The text is amber mixed toward the ink: plain --amber on its wash is under 4.5:1 in light mode.
    expect(due).toContain("color: color-mix(in srgb, var(--amber) 80%, var(--t1))");
    expect(due).toContain("background: color-mix(in srgb, var(--amber) 12%, transparent)");
    expect(urgent).toContain("background: color-mix(in srgb, var(--amber) 20%, transparent)");
    expect(urgent).toContain("font-weight: 600");
    // Urgent keeps the due tone's text; only its wash and weight are stronger.
    expect(urgent).not.toMatch(/(?<![\w-])color:/);
    expect(neutral).toContain("color: var(--t3)");
    expect(neutral).toContain("background: var(--fill-2)");
    expect(due + urgent + neutral).not.toMatch(/red|--wb-accent/);
  });

  // Waiting and later folds with a <summary>, which `button, a` doesn't reach: it needs its own entry to show keyboard focus.
  it("shows keyboard focus on the Waiting and later toggle", () => {
    expect(homeStyles).toMatch(/\.motion-home :is\([^)]*\bsummary\b[^)]*\):focus-visible \{[^}]*outline: 2px solid/);
  });

  // Red is only punctuation on Home, and red rings read as errors: the rings are the quiet ink, as the mockup's last
  // :focus-visible rule has them, not the app's --wb-accent. Each rule is one line: the generic ring, the schedule card's, the notes title's.
  const focusRings = [...homeStyles.matchAll(/^(\.motion-home .*):focus-visible \{([^}]*)\}/gm)].map(([, selector, body]) => ({ selector, body }));

  it("draws every focus ring in --t2, never the accent red", () => {
    expect(focusRings.length).toBeGreaterThanOrEqual(3);
    for (const { selector, body } of focusRings) {
      expect(body, selector).toMatch(/outline: 2px solid var\(--t2\);/);
      expect(body, selector).not.toContain("--wb-accent");
    }
  });

  // WCAG 1.4.11 wants 3:1 for a focus ring against what it is drawn on: the page, a card, a hovered card. Worked out from the real tokens.
  it("keeps the focus ring at 3:1 or better on the page, a card and a hovered card, in light and dark", () => {
    for (const [theme, selector] of [["light", ":root"], ["dark", "\\.dark"]]) {
      const colours = tokens(selector);
      for (const { selector: rule, body } of focusRings) {
        const ring = colours[body.match(/outline: 2px solid var\((--[\w-]+)\)/)![1]];
        for (const surface of ["--hub-canvas", "--hub-card", "--hub-hover"]) {
          expect(contrast(ring, colours[surface]), `${theme} ${rule} on ${surface}`).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  // The app rings every button and link red (motion-hub.css), and motion-hub.css loads after home.css, so it wins a tie.
  // Home's quiet ring has to outweigh it on Home's own buttons and links, and still give way to Home's other rings, such
  // as the schedule card's, which sits inside the card.
  it("outweighs the app's red ring on Home's buttons and links, and gives way to Home's other rings", () => {
    const red = hubStyles.match(/^(\.motion-app button:focus-visible[^{]*)\{[^}]*--wb-accent/m)?.[1].split(",").map((part) => part.trim());
    expect(red).toEqual([".motion-app button:focus-visible", ".motion-app a:focus-visible"]);
    const quiet = focusRings.find(({ selector }) => /^\.motion-home :is\([^)]*\bbutton\b/.test(selector));
    expect(quiet).toBeDefined();
    const quietWeight = weight(`${quiet!.selector}:focus-visible`);
    for (const selector of red!) expect(outweighs(quietWeight, weight(selector)), selector).toBeGreaterThan(0);
    for (const { selector } of focusRings.filter((ring) => ring !== quiet)) {
      expect(outweighs(weight(`${selector}:focus-visible`), quietWeight), selector).toBeGreaterThan(0);
    }
  });

  // A card's why line is the detail's quiet 12px, set 4px off what is above it. A group's Show more is a .home-link in the list,
  // and a tap target of 40px on phones.
  it("styles the why line as the detail's quiet text and Show more as a link, 40px tall on phones", () => {
    expect(homeStyles).toMatch(/\.motion-home :is\(\.home-reason, \.home-why\) \{[^}]*font-size: 12px;[^}]*color: var\(--t3\)/);
    expect(homeStyles).toMatch(/\.motion-home \.home-why \{[^}]*margin-top: 4px/);
    expect(homeStyles).toMatch(/\.motion-home :is\(\.home-link, \.home-more\) \{/);
    expect(homeStyles.slice(homeStyles.lastIndexOf("@media (max-width: 599px)"))).toMatch(/\.motion-home \.home-more \{[^}]*min-height: 40px/);
  });

  // Mark done is the quiet button beside Open task: no border or fill, and a tap target of 40px on phones like the buttons
  // around it. Its text is the quiet grey on the card and the ink on the hovered card, and the failure line's is the darker grey:
  // all three are small text, so worked out from the real tokens.
  it("styles Mark done as a quiet button, 40px tall on phones, with text that reads in light and dark", () => {
    const quiet = homeStyles.match(/\.motion-home \.home-btn-quiet \{([^}]*)\}/)?.[1] ?? "";
    expect(quiet).toContain("color: var(--t3)");
    expect(quiet).not.toMatch(/(?<![\w-])(border|background):/);
    expect(homeStyles.slice(homeStyles.lastIndexOf("@media (max-width: 760px)"))).toMatch(
      /\.motion-home \.attention-bottom :is\(\.home-btn, \.home-btn-quiet\) \{[^}]*height: 40px/
    );
    expect(homeStyles).toMatch(/\.motion-home \.home-fail \{[^}]*color: var\(--t2\)/);
    // While it saves it is `aria-disabled`, not `disabled`, which would take it out of the tab order: the styles read that.
    expect(homeStyles).toMatch(/\.motion-home \.home-btn-quiet\[aria-disabled="true"\] \{[^}]*cursor: default/);
    expect(homeStyles).toMatch(/\.motion-home \.home-btn-quiet:hover:not\(\[aria-disabled="true"\]\) \{/);

    for (const [theme, selector] of [["light", ":root"], ["dark", "\\.dark"]]) {
      const { "--t1": ink, "--t2": darker, "--t3": grey, "--hub-card": card, "--hub-hover": hover } = tokens(selector);
      expect(contrast(grey, card), `${theme} Mark done`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink, hover), `${theme} Mark done hovered`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(darker, card), `${theme} failure line`).toBeGreaterThanOrEqual(4.5);
    }
  });

  // Focus goes to the Needs your attention heading when its last card has been marked done, and a heading isn't a button, link or summary.
  it("shows keyboard focus on the Needs your attention heading", () => {
    expect(homeStyles).toMatch(/\.motion-home \.home-section-title:focus-visible \{[^}]*outline: 2px solid var\(--t2\)/);
  });

  // The notes come with their own line breaks and bullets; without pre-wrap a list would run together into one line.
  it("keeps the line breaks in a meeting's notes", () => {
    expect(homeStyles).toMatch(/\.motion-home \.prep-summary \{[^}]*white-space: pre-wrap/);
  });

  // Focus lands on the notes' title when Prepare opens them, and a heading isn't a button, link or summary.
  it("shows keyboard focus on the meeting notes title", () => {
    expect(homeStyles).toMatch(/\.motion-home \.prep-head h2:focus-visible \{[^}]*outline: 2px solid/);
  });

  // The attendee line sits in the strip's button, whose 16px text and 1.5 line height set a 24px line. Inline, a line
  // that wrapped on a phone took that 24px; inline-block spaces it at its own 1.7 and keeps one line as tall as before.
  it("spaces a wrapped attendee line at its own line height", () => {
    expect(homeStyles).toMatch(/\.motion-home \.day-next-info small \{[^}]*display: inline-block/);
  });

  // A phone wraps the attendee line; without this "30" can end one line and "minutes" start the next.
  it("keeps a meeting's length on one line", () => {
    expect(homeStyles).toMatch(/\.motion-home \.day-duration \{[^}]*white-space: nowrap/);
  });

  // WCAG AA wants 4.5:1 for text this small (10 to 10.5px). The CSS text can't show that, so work it out from the real tokens.
  it("keeps the chip text at 4.5:1 or better on its background, in light and dark", () => {
    for (const [theme, selector] of [["light", ":root"], ["dark", "\\.dark"]]) {
      const { "--amber": amber, "--t1": ink, "--t3": quiet, "--hub-card": card, "--fill-2": fill } = tokens(selector);
      const text = mix(amber, ink, 0.8);
      // A wash is amber at that opacity over the card the chip sits on.
      expect(contrast(text, mix(amber, card, 0.12)), `${theme} due`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(text, mix(amber, card, 0.2)), `${theme} urgent`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(quiet, fill), `${theme} neutral`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
