/**
 * Your Google contacts, for finding mail by part of someone's name. The CRM
 * only holds people from the last twelve months; the contacts you saved, and
 * the people Gmail remembers from mail you've sent (Google's "other
 * contacts"), go back further. Google matches the start of names and
 * addresses itself.
 *
 * Reading them takes permissions added after people had signed in. Until
 * someone reconnects Google, their searches simply go without.
 */
import { google, type people_v1 } from "googleapis";
import { requireActingUserId } from "./acting-user";
import type { ContactPerson } from "./email-search-people";
import {
  readGoogleAccountTokens,
  writeGoogleAccessToken,
  type GoogleAccountTokens,
} from "./google-account-tokens";
import { errorForLog } from "./log-error";

/** Read-only access to the contacts you saved. */
export const SAVED_CONTACTS_SCOPE = "https://www.googleapis.com/auth/contacts.readonly";
/** Read-only access to the people Gmail remembers from mail you've sent. */
export const OTHER_CONTACTS_SCOPE = "https://www.googleapis.com/auth/contacts.other.readonly";

const READ_MASK = "names,emailAddresses";
/** Google's contact search "uses a lazy cache that is updated after a
 * request", so an empty search first readies it. Once readied, the searches
 * that follow keep it current. */
const WARM_FOR_MS = 5 * 60_000;

interface ContactList {
  scope: string;
  search(people: people_v1.People, query: string): Promise<people_v1.Schema$SearchResponse>;
}

/** Saved contacts first: someone you saved is likelier meant than someone Gmail remembered. */
const CONTACT_LISTS: ContactList[] = [
  {
    scope: SAVED_CONTACTS_SCOPE,
    search: async (people, query) => (await people.people.searchContacts({ query, readMask: READ_MASK })).data,
  },
  {
    scope: OTHER_CONTACTS_SCOPE,
    search: async (people, query) => (await people.otherContacts.search({ query, readMask: READ_MASK })).data,
  },
];

/** When this instance last readied each user's lists. */
const warmedAt = new Map<string, number>();

/** As getGmailClient: the user's own sign-in, with a refreshed token kept. */
function peopleClient(userId: string, tokens: GoogleAccountTokens): people_v1.People {
  const auth = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
  auth.setCredentials({
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
    expiry_date: tokens.expires_at * 1000,
  });
  auth.on("tokens", async (newTokens) => {
    if (!newTokens.access_token || !newTokens.expiry_date) return;
    try {
      await writeGoogleAccessToken(userId, newTokens.access_token, Math.floor(newTokens.expiry_date / 1000));
    } catch (error) {
      // Nothing waits on this listener, so a rejection would go unhandled;
      // the next request just refreshes again.
      console.warn("[google-contacts] couldn't keep a refreshed access token:", errorForLog(error));
    }
  });
  return google.people({ version: "v1", auth, retry: false });
}

/** The contact lists the user's Google sign-in lets Motion read, if any. */
async function allowedLists(): Promise<{ userId: string; people: people_v1.People; lists: ContactList[] } | null> {
  const userId = await requireActingUserId();
  const tokens = await readGoogleAccountTokens(userId);
  const granted = new Set(tokens?.scope?.split(/\s+/) ?? []);
  const lists = CONTACT_LISTS.filter((list) => granted.has(list.scope));
  if (!tokens || lists.length === 0) return null;
  return { userId, people: peopleClient(userId, tokens), lists };
}

async function warm(userId: string, people: people_v1.People, list: ContactList): Promise<void> {
  const key = `${userId}\u0000${list.scope}`;
  if (Date.now() - (warmedAt.get(key) ?? -Infinity) < WARM_FOR_MS) return;
  await list.search(people, "");
  warmedAt.set(key, Date.now());
}

/** Someone found, by their main name. Without an address there's no mail to find. */
function contactPerson(person: people_v1.Schema$Person): ContactPerson[] {
  const emails = (person.emailAddresses ?? []).flatMap((address) => address.value?.trim() || []);
  if (emails.length === 0) return [];
  const names = (person.names ?? []).flatMap((name) => name.displayName?.trim() || []);
  const main = person.names?.find((name) => name.metadata?.primary)?.displayName?.trim();
  return [{ name: main || names[0] || emails[0], names, emails }];
}

/**
 * People in the user's Google contacts whose names or addresses start with
 * any of the queries. Nobody until contacts are allowed; any trouble from
 * Google fails the lookup, for the search to go on without it.
 */
export async function searchGoogleContacts(queries: string[]): Promise<ContactPerson[]> {
  if (queries.length === 0) return [];
  const allowed = await allowedLists();
  if (!allowed) return [];
  const { userId, people, lists } = allowed;

  const startedAt = Date.now();
  const responses = await Promise.all(
    lists.map(async (list) => {
      await warm(userId, people, list);
      return Promise.all(queries.map((query) => list.search(people, query)));
    }),
  );
  const contacts = responses
    .flat()
    .flatMap((response) => (response.results ?? []).flatMap((result) => (result.person ? contactPerson(result.person) : [])));
  console.info(`[google-contacts] search ${Date.now() - startedAt}ms`, {
    lists: lists.length,
    queries: queries.length,
    found: contacts.length,
  });
  return contacts;
}

/** Ready the user's contact lists before a search is typed. */
export async function warmGoogleContactSearch(): Promise<void> {
  const allowed = await allowedLists();
  if (!allowed) return;
  const { userId, people, lists } = allowed;
  await Promise.all(lists.map((list) => warm(userId, people, list)));
}
