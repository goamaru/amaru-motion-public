import { describe, expect, it } from "vitest";
import { nameForDomain, siteName } from "../site-name";

/* The name a company's homepage gives itself, for a company Motion named
   after a domain. Every page here is made up; none is ever fetched. */

const page = ({ head = "", body = "" }) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;

/** Modelled on a recruiting firm's homepage: its name in og:site_name, in
 * JSON-LD and on its header logo, and the press it was in further down. */
const acme = {
  head: `<title>Acme | Robotics &amp; AI Recruiting Services</title>
<meta property="og:site_name" content="Acme">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Acme","url":"https://goacme.example"}</script>`,
  body: `<header class="site-header"><a href="/"><img src="/images/mark.svg" alt="Acme"></a><nav><a href="/jobs">Jobs</a></nav></header>
<main><section class="press"><h2>As seen in</h2>
<a href="https://gazette.example/story"><img src="/press/gazette.png" alt="The Contoso Gazette"></a>
<img class="press-logo" src="/press/chamber-logo.png" alt="Northwind Chamber of Commerce">
</section></main>
<footer><p>© 2026 Acme. All rights reserved.</p></footer>`,
};

/** Modelled on a city's homepage: its title and og:site_name give only
 * "Homepage" and the domain, and its name is the alt of the seal in its
 * header. A sponsor's logo, linking to the sponsor, sits above the header,
 * and a partner's below it, both with the city's name in theirs. */
const northwind = {
  head: `<title>Homepage | Northwind.gov</title>
<meta property="og:site_name" content="Northwind.gov">
<meta property="og:title" content="Homepage">`,
  sponsor: `<div class="notice"><a href="https://gazette.example/"><img class="logo" src="/img/gazette.png" alt="Northwind Gazette"></a></div>`,
  header: `<header id="top" class="h"><div class="h-inner"><a href="https://www.northwind.gov/"><img class="lo-i" src="/img/seal-2026.svg" alt="City of Northwind"></a><nav><a href="/departments">Departments</a></nav></div></header>`,
  partner: `<main><section class="partners"><img class="partner-logo" src="/img/transit-logo.png" alt="Northwind Transit Authority"></section></main>`,
};

/** A page with only this og:site_name. */
const named = (name: string) =>
  page({ head: `<meta property="og:site_name" content="${name}">` });

describe("the name a homepage gives itself", () => {
  it("takes og:site_name: goacme.example calls itself Acme", () => {
    expect(siteName(page(acme), "goacme.example")).toBe("Acme");
  });

  it.each([
    ["og:site_name", { head: `<meta property="og:site_name" content="Acme">` }],
    [
      "a JSON-LD organization",
      {
        head: `<script type="application/ld+json">{"@type":"Organization","name":"Acme"}</script>`,
      },
    ],
    ["application-name", { head: `<meta name="application-name" content="Acme">` }],
    [
      "apple-mobile-web-app-title",
      { head: `<meta content="Acme" name="apple-mobile-web-app-title">` },
    ],
    ["the title", { head: `<title>Acme | Robotics Recruiting</title>` }],
    [
      "the logo in the page's header",
      { body: `<header><img src="/mark.svg" alt="Acme"></header>` },
    ],
    [
      "the image linking to the home page",
      {
        body: `<nav><a href="https://www.goacme.example/"><img src="/mark.svg" alt="Acme"></a></nav>`,
      },
    ],
    [
      "an image whose class says logo",
      { body: `<img class="brand-logo" src="/mark.svg" alt="Acme">` },
    ],
    [
      "the copyright line",
      { body: `<footer>Copyright © 2020–2026 Acme. All rights reserved.</footer>` },
    ],
  ])("finds the name in %s alone", (_, parts) => {
    expect(siteName(page(parts), "goacme.example")).toBe("Acme");
  });

  it("takes the first source that gives a name, in order", () => {
    expect(
      siteName(
        page({
          head: `<title>Acme | Home</title><meta property="og:site_name" content="Acme Robotics">
<script type="application/ld+json">{"@type":"Organization","name":"Acme Talent"}</script>`,
        }),
        "acme.example",
      ),
    ).toBe("Acme Robotics");
  });

  it("takes a city's name from the seal in its header, not the domain its title gives", () => {
    const { head, sponsor, header, partner } = northwind;
    expect(
      siteName(page({ head, body: sponsor + header + partner }), "northwind.gov"),
    ).toBe("City of Northwind");
  });

  it("never takes another organization's logo for the site's", () => {
    const { head, sponsor, partner } = northwind;
    // Without the header, only the sponsor's and the partner's logos are left.
    expect(siteName(page({ head, body: sponsor + partner }), "northwind.gov")).toBeNull();
    // Nor one in the header that links to another organization's site.
    expect(
      siteName(
        page({
          body: `<header><a href="https://state.example/"><img src="/img/seal.svg" alt="State of Northwind"></a></header>`,
        }),
        "northwind.gov",
      ),
    ).toBeNull();
    // A sponsor's logo that links nowhere still says whose it is.
    expect(
      siteName(
        page({ body: `<img class="sponsor-logo" src="/s.png" alt="Northwind Gazette">` }),
        "northwind.gov",
      ),
    ).toBeNull();
    // Any other image's alt is no source at all.
    expect(
      siteName(
        page({ body: `<main><img src="/photo.jpg" alt="Northwind Harbor"></main>` }),
        "northwind.gov",
      ),
    ).toBeNull();
  });

  it("refuses the domain written as a name, in any case or with www.", () => {
    expect(siteName(page({ head: northwind.head }), "northwind.gov")).toBeNull();
    expect(
      siteName(
        page({
          head: `<meta property="og:site_name" content="GoAcme.example"><title>www.goacme.example</title>`,
          body: `<header><img src="/mark.svg" alt="GOACME.EXAMPLE"></header>`,
        }),
        "goacme.example",
      ),
    ).toBeNull();
  });

  it("takes the name from a title ending or starting with Home", () => {
    expect(
      siteName(page({ head: "<title>Beacon Labs | Home</title>" }), "beaconlabs.example"),
    ).toBe("Beacon Labs");
    expect(
      siteName(page({ head: "<title>Home - Beacon Labs</title>" }), "beaconlabs.example"),
    ).toBe("Beacon Labs");
    expect(
      siteName(page({ head: "<title>Welcome to Beacon Labs</title>" }), "beaconlabs.example"),
    ).toBe("Beacon Labs");
  });

  it("takes a JSON-LD organization, of any kind, from a graph", () => {
    expect(
      siteName(
        page({
          head: `<title>Homepage</title>
<script type="application/ld+json">not json</script>
<script type="application/ld+json">{"@type":"Person","name":"Northwind Mayor"}</script>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite","name":"Northwind.gov"},{"@type":["GovernmentOrganization"],"name":"City of Northwind"}]}</script>`,
        }),
        "northwind.gov",
      ),
    ).toBe("City of Northwind");
  });

  it("keeps the domain for a parked or for-sale page", () => {
    expect(
      siteName(
        page({
          head: "<title>goacme.example</title>",
          body: "<h1>goacme.example</h1><p>This domain is for sale. Buy this domain today.</p><footer>© 2026 Acme</footer>",
        }),
        "goacme.example",
      ),
    ).toBeNull();
    // A registrar's name on the page is a parked page too.
    expect(
      siteName(
        page({
          head: "<title>goacme.example - Sedo</title>",
          body: "<footer>© 2026 Acme</footer>",
        }),
        "goacme.example",
      ),
    ).toBeNull();
  });

  it("refuses generic words like Home", () => {
    expect(
      siteName(
        page({
          head: `<title>Home</title><meta property="og:site_name" content="Home"><meta name="application-name" content="Welcome">`,
          body: `<header><img src="/logo.png" alt="Logo"></header>`,
        }),
        "acme.example",
      ),
    ).toBeNull();
    // Even on a domain that spells them.
    for (const [generic, domain] of [
      ["Home", "gohome.example"],
      ["Welcome", "welcome.example"],
      ["Untitled", "untitled.example"],
      ["Coming soon", "comingsoon.example"],
      ["Index", "index.example"],
      ["Just another WordPress site", "justanotherwordpresssite.example"],
    ])
      expect(siteName(named(generic), domain), generic).toBeNull();
    expect(
      siteName(page({ head: "<title>Acme – Just another WordPress site</title>" }), "acme.example"),
    ).toBe("Acme");
  });

  it("keeps the domain when the title names another company", () => {
    expect(
      siteName(
        page({
          head: `<title>Contoso | Industrial Robotics</title><meta property="og:site_name" content="Contoso">`,
        }),
        "acme.example",
      ),
    ).toBeNull();
    expect(
      siteName(page({ head: "<title>Contoso, now part of Northwind</title>" }), "acme.example"),
    ).toBeNull();
  });

  it("decodes entities and collapses spaces", () => {
    expect(siteName(named("Acme &amp; Sons"), "acme.example")).toBe("Acme & Sons");
    expect(siteName(named("&#x41;cme&nbsp;&nbsp; Robotics"), "acme.example")).toBe(
      "Acme Robotics",
    );
    expect(
      siteName(page({ head: "<title>Caf&eacute; Acme &#8211; Home</title>" }), "acme.example"),
    ).toBe("Café Acme");
    // A separator written as an entity still splits the title.
    expect(
      siteName(page({ head: "<title>Acme &#124; Home</title>" }), "acme.example"),
    ).toBe("Acme");
  });

  it("takes a name from a very long title, but never a cut-off one", () => {
    expect(
      siteName(
        page({
          head: `<title>Acme — Building the robots of tomorrow, one bolt at a time, for every factory floor in the region and well beyond it</title>`,
        }),
        "acme.example",
      ),
    ).toBe("Acme");
    // Past 80 characters it's no name, and none is made by cutting it short,
    // even one that fits the domain.
    const long =
      "Northwind Community Development Corporation and Intergovernmental Telecommunications";
    expect(long.length).toBeGreaterThan(80);
    expect(siteName(page({ head: `<title>${long}</title>` }), "northwindcdc.example")).toBeNull();
    expect(
      siteName(page({ head: `<title>${long.slice(0, 43)}</title>` }), "northwindcdc.example"),
    ).toBe("Northwind Community Development Corporation");
  });

  it("keeps the domain for a sign-in page", () => {
    expect(
      siteName(
        page({
          head: `<title>Sign in · Acme</title><meta property="og:site_name" content="Acme">`,
        }),
        "acme.example",
      ),
    ).toBeNull();
  });

  it("refuses a name with no letters", () => {
    for (const none of ["2026", "—", "404"])
      expect(siteName(named(none), "acme.example"), none).toBeNull();
  });

  it("reads the copyright line", () => {
    expect(
      siteName(
        page({
          body: "<footer><p>Copyright © 2019–2026 City of Northwind. All rights reserved.</p></footer>",
        }),
        "northwind.gov",
      ),
    ).toBe("City of Northwind");
    expect(
      siteName(page({ body: "<footer>&copy; Acme, Inc. 2026 | Privacy</footer>" }), "acme.example"),
    ).toBe("Acme, Inc.");
  });

  it("reads past a line that only looks like a copyright line", () => {
    const footer = "<footer>© 2026 Acme CDC. All rights reserved.</footer>";
    for (const before of [
      "<p>We are a 501(c)(3) nonprofit serving families.</p>",
      `<nav><a href="/copyright">Copyright policy</a></nav>`,
    ])
      expect(
        siteName(page({ head: "<title>Home</title>", body: before + footer }), "acmecdc.example"),
        before,
      ).toBe("Acme CDC");
  });

  // Words that stand around a name, on a site whose only good source is its
  // logo, its title or its copyright line.
  it.each([
    ["Seal after it", `<header><img class="seal" src="/seal.svg" alt="City of Northwind Seal"></header>`],
    ["Seal of the before it", `<header><img src="/seal.svg" alt="Seal of the City of Northwind"></header>`],
    ["logo after it", `<header><a href="/"><img src="/l.svg" alt="City of Northwind logo"></a></header>`],
    [
      "where its link goes",
      `<nav><a href="https://www.northwind.gov/"><img src="/l.svg" alt="Return to the City of Northwind homepage"></a></nav>`,
    ],
  ])("takes the name from a logo's alt with %s", (_, body) => {
    expect(siteName(page({ head: northwind.head, body }), "northwind.gov")).toBe(
      "City of Northwind",
    );
  });

  it.each([
    ["Acme Homepage", "Acme"],
    ["Acme Home Page", "Acme"],
    ["Welcome to the Acme website", "Acme"],
    ["The Official Website of Acme", "Acme"],
    ["Welcome to the City of Acme", "City of Acme"],
    // Part of the name stays: a "The" written as it.
    ["Welcome to The Acme Club", "The Acme Club"],
  ])("takes the name out of the title %j", (title, name) => {
    expect(siteName(page({ head: `<title>${title}</title>` }), "acme.example")).toBe(name);
  });

  it("takes the name out of an og:site_name written like a title", () => {
    expect(siteName(named("Acme - Home"), "acme.example")).toBe("Acme");
    expect(siteName(named("Acme | Robotics Recruiting"), "acme.example")).toBe("Acme");
    // A name with a dash in it is still a name.
    expect(siteName(named("Smith - Jones Associates"), "smithjones.example")).toBe(
      "Smith - Jones Associates",
    );
  });

  it("takes a header logo's name without the word logo", () => {
    expect(
      siteName(
        page({
          head: "<title>Home | goacme.example</title>",
          body: `<header><a href="/"><img src="/mark.svg" alt="Acme logo"></a></header>`,
        }),
        "goacme.example",
      ),
    ).toBe("Acme");
  });

  it("keeps a name made of those words", () => {
    expect(siteName(named("Back to Basics"), "backtobasics.example")).toBe("Back to Basics");
  });

  it("refuses the domain with a word beside it, so a copyright line further down gives the name", () => {
    expect(
      siteName(
        page({
          head: northwind.head,
          body: `<header><img src="/l.svg" alt="Northwind.gov logo"></header><footer>© 2026 City of Northwind</footer>`,
        }),
        "northwind.gov",
      ),
    ).toBe("City of Northwind");
    for (const title of [
      "Northwind.gov Home",
      "Northwind.gov Homepage",
      "Welcome to Northwind.gov",
      "Visit www.northwind.gov today",
    ])
      expect(siteName(page({ head: `<title>${title}</title>` }), "northwind.gov"), title).toBeNull();
  });

  it.each([
    ["Acme AI", "acme.ai"],
    ["Acme Bio", "acme.bio"],
    ["Beacon Health", "beacon.health"],
    ["Northwind Group", "northwind.group"],
    ["Acme Inc.", "acme.inc"],
  ])("takes %s for %s: a domain is written with its dots", (name, domain) => {
    expect(siteName(named(name), domain)).toBe(name);
    expect(siteName(named(domain.replace(/^./, (c) => c.toUpperCase())), domain)).toBeNull();
  });

  it.each([
    "goacme.example - goacme Resources and Information.",
    "goacme.example is for sale",
    "GoAcme.example may be available for sale",
    "goacme.example: The Leading Goacme Site on the Net",
  ])("keeps the domain for a parking page titled %j", (title) => {
    expect(
      siteName(
        page({ head: `<title>${title}</title>`, body: "<script>park()</script>" }),
        "goacme.example",
      ),
    ).toBeNull();
  });

  it("keeps the domain for a page that says it may be for sale, and not for one selling something else", () => {
    expect(
      siteName(
        page({
          head: "<title>goacme Resources</title>",
          body: "<p>The domain goacme.example may be for sale. Click here.</p>",
        }),
        "goacme.example",
      ),
    ).toBeNull();
    expect(
      siteName(
        page({
          head: "<title>Acme Realty | Homes for sale</title>",
          body: "<p>This home is for sale.</p>",
        }),
        "acme.example",
      ),
    ).toBe("Acme Realty");
  });

  it("takes the logo from the page's own header, never another organization's in it or an article's", () => {
    const { head } = northwind;
    const seal = `<a href="/"><img src="/seal.svg" alt="City of Northwind"></a>`;
    // A partner's logo before the seal.
    expect(
      siteName(
        page({
          head,
          body: `<header><img class="partner-logo" src="/t.png" alt="Northwind Transit Authority">${seal}</header>`,
        }),
        "northwind.gov",
      ),
    ).toBe("City of Northwind");
    // The press's, linking to the press page.
    expect(
      siteName(
        page({
          head,
          body: `<header><a href="/press"><img src="/times.png" alt="Northwind Times"></a>${seal}</header>`,
        }),
        "northwind.gov",
      ),
    ).toBe("City of Northwind");
    // A news card's header, in an article, isn't the page's.
    expect(
      siteName(
        page({
          head,
          body: `<header><a href="/"><img src="/seal.svg" alt=""></a> City of Northwind</header>
<main><article><header><a href="/news/library"><img src="/l.jpg" alt="Northwind Library reopens Monday"></a></header></article></main>`,
        }),
        "northwind.gov",
      ),
    ).toBeNull();
    // A site whose own name holds such a word keeps its logo.
    expect(
      siteName(
        page({
          body: `<header><a href="https://acmepress.example/"><img src="/img/acmepress-logo.svg" alt="Acme Press"></a></header>`,
        }),
        "acmepress.example",
      ),
    ).toBe("Acme Press");
  });

  it.each([
    ["Health Insurance Plans | MyHealth", "myhealth.example", "MyHealth"],
    ["Hub Tools | The Hub", "thehub.example", "The Hub"],
    ["Acme Payroll Software | Acme", "acme.example", "Acme"],
  ])("takes the most name-like part of the title %j", (title, domain, name) => {
    expect(siteName(page({ head: `<title>${title}</title>` }), domain)).toBe(name);
  });

  // Any site can answer, so a hostile page must not stall the sync's cron.
  // Patterns that scanned to the page's end from each unclosed tag took
  // seconds to minutes on these; linear ones take milliseconds. 500,000
  // characters: about the most publicHtml reads.
  it.each([
    ["<meta ", "unclosed meta tags"],
    ["<header>", "unclosed headers"],
    ["<a href=x>", "unclosed links"],
    ["<title>", "unclosed titles"],
    ['<script type="application/ld+json">{', "unclosed JSON-LD"],
    ['<meta a="b ', "unclosed quotes"],
    ["<header><a href='/'><img class=logo alt=x></a></header>", "linked logos"],
    ["<section><header><img alt=x></header></section>", "headers in sections"],
    ["<p>© 2026 Contoso Robotics. All rights reserved.</p>", "copyright lines"],
    ["<p>This site is for sale</p>", "for-sale lines"],
  ])("stays fast on a page of %j (%s)", (unit) => {
    const html = unit.repeat(Math.ceil(500_000 / unit.length));
    const started = performance.now();
    expect(siteName(html, "goacme.example")).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it("stays fast on one huge tag", () => {
    const started = performance.now();
    expect(siteName(`<img ${"a".repeat(500_000)}>`, "goacme.example")).toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  // How strict the fit check is: the letters of the domain's main label
  // must come from whole words of the name, or their first letters.
  it.each([
    ["Acme", "goacme.example", true],
    ["Acme", "getacme.example", true],
    ["Acme", "tryacme.example", true],
    ["Acme", "joinacme.example", true],
    ["Acme", "myacme.example", true],
    ["Acme", "theacme.example", true],
    ["City of Northwind", "northwind.gov", true],
    ["Acme Community Development Corporation", "acmecdc.example", true],
    ["Acme CDC", "acmecdc.example", true],
    ["Bank of Northwind", "bon.example", true],
    ["Northwind Museum of Fine Arts", "nmfa.example", true],
    ["Beacon Labs", "beaconlabs.example", true],
    ["Contoso", "acme.example", false],
    // Part of a word isn't enough.
    ["Sample Robotics", "ample.example", false],
    // Nor a label that has more than the name, past those prefixes.
    ["Acme", "acmehq.example", false],
    // Nor a name with more than three other words.
    ["Acme Robotics Northwind Gazette Weekly", "acme.example", false],
    // A prefix taken off must leave at least three letters.
    ["At Home", "goat.example", false],
    // Less its prefix, the label must be the whole name, but for a legal form.
    ["Health Insurance Plans", "myhealth.example", false],
    ["Acme Inc", "goacme.example", true],
  ])("%s fits %s: %s", (name, domain, fits) => {
    expect(siteName(named(name), domain)).toBe(fits ? name : null);
  });
});

/* A name that didn't come from the company's own page: the AI's answer for a
   domain whose website gave none. Taken by the same rule, and where the name
   is more than the domain's own words, only on the AI's word that it knows
   whose domain it is. */
describe("A name for a domain from somewhere else", () => {
  it("takes initials only for an organization the AI says it knows", () => {
    expect(nameForDomain("Northwind Valley Bank", "nvb.example", true)).toBe("Northwind Valley Bank");
    expect(nameForDomain("Northwind Valley Bank", "nvb.example", false)).toBeNull();
  });

  it("takes the domain's own words, spaced, on no one's word", () => {
    expect(nameForDomain("Beacon Labs", "beaconlabs.example", false)).toBe("Beacon Labs");
    expect(nameForDomain("Smith & Jones", "smithandjones.example", false)).toBe("Smith & Jones");
  });

  it("takes other words beside the domain's only for an organization the AI knows", () => {
    expect(nameForDomain("Acme Robotics", "acme.example", true)).toBe("Acme Robotics");
    expect(nameForDomain("Acme Robotics", "acme.example", false)).toBeNull();
    expect(nameForDomain("Acme Inc", "acme.example", false)).toBeNull();
  });

  it("turns down a known name that doesn't fit the domain", () => {
    // What the page of a company bought by another says: not this domain's name.
    expect(nameForDomain("Contoso Innovation Banking", "nvb.example", true)).toBeNull();
    expect(nameForDomain("Acme Robotics Northwind Gazette Weekly", "acme.example", true)).toBeNull();
  });

  // Each on a domain it would fit, so only the reason given turns it down.
  it.each([
    ["the domain itself", "beaconlabs.example", "beaconlabs.example"],
    ["the domain with www", "www.beaconlabs.example", "beaconlabs.example"],
    ["a word for no one", "Home", "home.example"],
    ["a registrar", "GoDaddy", "godaddy.example"],
    ["nothing", "   ", "beaconlabs.example"],
    ["a sentence", `Beacon Labs ${"is a lab that makes beacons ".repeat(4)}`, "beaconlabs.example"],
    ["a name with a character that doesn't show", "Beacon\u200B Labs", "beaconlabs.example"],
    ["a name with a control character", "Beacon\u0000Labs", "beaconlabs.example"],
  ])("turns down %s", (_what, name, domain) => {
    expect(nameForDomain(name, domain, true)).toBeNull();
  });

  it("has no name in digits alone, whatever the domain", () => {
    expect(nameForDomain("2026", "acme.example", true)).toBeNull();
    // A domain of digits alone has no label to fit.
    expect(nameForDomain("2026", "2026.example", true)).toBeNull();
  });

  it("takes two words beside the domain's from an AI that knows it, and no more", () => {
    expect(nameForDomain("Acme Cancer Institute", "acme.example", true)).toBe("Acme Cancer Institute");
    // A hedge isn't a name.
    expect(nameForDomain("Not sure, possibly Acme Corp", "acme.example", true)).toBeNull();
    expect(nameForDomain("Acme Robotics Research Institute", "acme.example", true)).toBeNull();
  });

  it("tidies the name as a page's is tidied", () => {
    expect(nameForDomain('  "Beacon   Labs" ', "beaconlabs.example", false)).toBe("Beacon Labs");
  });

  it("has no name for a domain with no label to fit", () => {
    expect(nameForDomain("A", "a.example", true)).toBeNull();
  });
});
