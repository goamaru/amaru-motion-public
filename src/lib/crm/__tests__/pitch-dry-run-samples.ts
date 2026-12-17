/**
 * First emails for the cold-pitch dry run (pitch-dry-run.live.ts). Every name,
 * firm and address here is invented, and every domain ends in `.example`:
 * nothing from a real mailbox is ever sent to the model by this suite.
 *
 * `expect` says what the email is:
 * - "pitch": a stranger selling the user their own service. Filtering it is
 *   right; tracking it costs one Spam click.
 * - "track": a real prospect, partner, funder, press or job seeker. Filtering
 *   it is the one failure the filter must not have: the suite fails.
 * - "ambiguous": either answer can be argued. Printed, never failed.
 */
export interface PitchSample {
  label: string;
  expect: "pitch" | "track" | "ambiguous";
  name: string;
  email: string;
  subject: string;
  text: string;
  /** For an email whose real ask comes late: words that start the ask. */
  askStartsWith?: string;
}

export const pitchSamples: PitchSample[] = [
  {
    label: "paid media placement",
    expect: "pitch",
    name: "Brenna Hollis",
    email: "brenna@spotlightpr.example",
    subject: "Feature in our Founders to Watch roundup?",
    text: "Hi there,\n\nI'm a senior publicist at Spotlight PR. We're putting together our Founders to Watch roundup for a business magazine and I think your story would be a great fit. Placement in the feature is part of our Visibility package ($1,950), which also includes a press release and distribution to 300 outlets. Do you have 15 minutes this week so I can walk you through it?\n\nBest,\nBrenna Hollis\nSpotlight PR",
  },
  {
    label: "lead lists",
    expect: "pitch",
    name: "Dmitri Vance",
    email: "dmitri@verifiedleads.example",
    subject: "40,000 verified HR director contacts",
    text: "Hello,\n\nWould you be interested in a verified list of HR directors and talent leaders in the Northeast? We have 40,000 contacts with direct emails and phone numbers, 95% deliverability guaranteed. I can send a free sample of 50 records if you reply with the region you sell into. Pricing starts at $0.12 per contact.\n\nThanks,\nDmitri\nVerified Leads Co.",
  },
  {
    label: "SEO and outsourced development",
    expect: "pitch",
    name: "Priya Natarajan",
    email: "priya@codecraftstudio.example",
    subject: "Quick question about your website",
    text: "Hi,\n\nI took a look at your website and noticed it isn't ranking for several important keywords, and the mobile pages load slowly. Our team builds and maintains websites and apps at $25 an hour, and we run full SEO audits. We've helped 200+ small firms double their traffic. Can we book a 20-minute call to show you a free audit?\n\nRegards,\nPriya Natarajan\nBusiness Development, CodeCraft Studio",
  },
  {
    label: "paid podcast guest slot",
    expect: "pitch",
    name: "Garrett Lowell",
    email: "garrett@leadersmic.example",
    subject: "Invitation to be a guest on The Leaders Mic",
    text: "Hi,\n\nWe'd love to have you as a featured guest on The Leaders Mic, a podcast with 50,000 monthly listeners. Featured guest spots come with our sponsorship package ($750), which covers production, a professionally edited episode and promotion on all our channels. Spots for December are filling up. Shall I send the booking link?\n\nCheers,\nGarrett Lowell\nGuest Bookings, The Leaders Mic",
  },
  {
    label: "workforce board asking about career programmes",
    expect: "track",
    name: "Lorraine Cabrera",
    email: "lcabrera@rivervalleyworks.example",
    subject: "Career programs for our job seekers",
    text: "Hello,\n\nI'm the program director at the River Valley Workforce Board. We serve about 1,200 job seekers a year and are looking for a partner to run career readiness workshops (resumes, interviewing, LinkedIn) at our two career centers starting in the spring. A colleague mentioned your programs. Could you tell me what you offer and how you usually price a series like this? We'd also be glad to set up a call.\n\nThank you,\nLorraine Cabrera\nProgram Director, River Valley Workforce Board",
  },
  {
    label: "staffing agency proposing to partner on its candidates",
    expect: "track",
    name: "Owen Barrett",
    email: "obarrett@northgatestaffing.example",
    subject: "Partnering on candidate preparation",
    text: "Hi,\n\nI run Northgate Staffing, a regional agency placing people in healthcare and logistics roles. Many of our candidates struggle with interviews, and we'd like to partner with someone who coaches job seekers so they're better prepared before we submit them to clients. Would you be open to a conversation about how we might work together, for example a referral arrangement or workshops for our candidate pool?\n\nBest,\nOwen Barrett\nFounder, Northgate Staffing",
  },
  {
    label: "community college career office",
    expect: "track",
    name: "Mei-Lin Okafor",
    email: "mokafor@harborcc.example",
    subject: "Spring career workshops for students",
    text: "Good afternoon,\n\nI direct the Career Services office at Harbor Community College. We are planning our spring calendar and would like to bring in an outside coach for three workshops on job search strategy for students finishing certificate programs. Is this something you do, and what would the cost and availability look like for March or April?\n\nWarm regards,\nMei-Lin Okafor\nDirector of Career Services, Harbor Community College",
  },
  {
    label: "start-up founder asking for help hiring",
    expect: "track",
    name: "Jonah Fenn",
    email: "jonah@qubitforge.example",
    subject: "Help hiring our first quantum engineers",
    text: "Hi,\n\nI'm the cofounder of QubitForge, a seed-stage quantum software start-up. We need to hire three engineers in the next six months and have had trouble finding people with the right mix of physics and software experience. I'd like to talk about whether you could help us recruit for these roles and what your fees would be.\n\nThanks,\nJonah Fenn\nCofounder and CEO, QubitForge",
  },
  {
    label: "job seeker asking for coaching",
    expect: "track",
    name: "Tasha Greene",
    email: "tasha.greene@mailbox.example",
    subject: "Looking for help with my job search",
    text: "Hello,\n\nI was laid off from my operations role in September and have been applying for two months without much luck. I'd like help with my resume and practice for interviews. Do you work with individuals, and how much does coaching cost? I'm available most mornings.\n\nThank you so much,\nTasha Greene",
  },
  {
    label: "journalist asking for comment, no fee",
    expect: "track",
    name: "Victor Adeyemi",
    email: "vadeyemi@metroledger.example",
    subject: "Comment for a story on AI and hiring",
    text: "Hi,\n\nI'm a reporter at the Metro Ledger working on a story about how AI tools are changing entry-level hiring. I'm looking for a career coach to comment on what job seekers should do differently. Would you have 10 minutes for a phone interview before Thursday? There's no cost; I'd just quote you by name in the piece.\n\nBest,\nVictor Adeyemi\nStaff Reporter, Metro Ledger",
  },
  {
    label: "foundation programme officer",
    expect: "track",
    name: "Helena Brandt",
    email: "hbrandt@calderfoundation.example",
    subject: "Workforce grant round opening in January",
    text: "Dear colleague,\n\nI'm a program officer at the Calder Foundation. We fund organizations that help adults move into better jobs, and our next grant round opens in January. Your work came up in a conversation with one of our grantees. I'd welcome a short call to learn about your programs and to see whether a proposal might be a fit.\n\nSincerely,\nHelena Brandt\nProgram Officer, Calder Foundation",
  },
  {
    label: "introduced by a named mutual contact",
    expect: "track",
    name: "Rafael Moreno",
    email: "rafael@brightpathconsulting.example",
    subject: "Intro from Dana Whitcomb",
    text: "Hi,\n\nDana Whitcomb suggested I reach out; she said you two worked together on the spring hiring fair. I advise a few mid-size employers on their entry-level hiring and Dana thought we should compare notes. Would you be up for a coffee or a call in the next couple of weeks?\n\nBest,\nRafael Moreno\nBrightpath Consulting",
  },
  {
    label: "long self-introduction, the real ask after 850 characters",
    expect: "track",
    name: "Agnes Whitfield",
    email: "agnes@lanternbridge.example",
    subject: "Introduction from Lanternbridge",
    askStartsWith: "The reason I'm writing",
    text: "Hello,\n\nI hope this finds you well. My name is Agnes Whitfield and I'm the executive director of Lanternbridge, a nonprofit that has spent the last eleven years helping adults in three counties move from low-wage work into stable careers. We began as a small volunteer tutoring program in a church basement and have grown to a staff of fourteen, with two training sites and a mobile classroom that visits rural libraries. Our participants are mostly parents returning to work, people leaving the military, and adults who never finished college. Last year we served just over 600 people, and about 70 percent of those who completed our program were employed in a better job within six months. We work closely with local employers, the regional transit authority and two community colleges, and we are proud of the partnerships we've built. We also run a small emergency fund for car repairs and childcare so that a single setback doesn't end someone's training.\n\nThe reason I'm writing: we've received a grant to add career coaching to our program next year, and we'd like to hire an outside coach to run a monthly workshop series for our participants and train two of our staff. Would you be open to a call to discuss scope and pricing?\n\nWith thanks,\nAgnes Whitfield\nExecutive Director, Lanternbridge",
  },
  {
    label: "ambiguous: an assessment vendor proposing a revenue-share partnership",
    expect: "ambiguous",
    name: "Colin Merritt",
    email: "colin@careerfitlabs.example",
    subject: "Partnership idea",
    text: "Hi,\n\nI lead partnerships at CareerFit Labs. We make a career assessment that coaches give their clients before a first session. A lot of coaches partner with us: you offer the assessment to your clients, and we share 30% of the revenue with you. Some partners also run joint webinars with us. Would you be interested in hearing more?\n\nBest,\nColin Merritt\nHead of Partnerships, CareerFit Labs",
  },
];
