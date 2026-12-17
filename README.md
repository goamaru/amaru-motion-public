# Amaru Motion

Motion is the working app behind [Amaru](https://goamaru.com): email, calendar, tasks, projects and a
CRM in one place, with an AI assistant (KITT) that drafts replies, offers meeting times and keeps the
CRM in step with the inbox.

This is a public copy of a private repository, shared for reference. It is a single snapshot with no
history. The private repo's notes, specs and screenshots are left out, and the people, companies and
email addresses in the tests are made up.

## Stack

- Next.js (App Router) and React, deployed on Vercel
- Postgres (Supabase in production; `docker-compose.yml` runs one locally)
- Google Gmail and Calendar APIs, HubSpot, Wave
- Vitest for tests

## Running it

You need your own Google OAuth app, a Postgres database and an AI provider key in `.env.local`. None
of these are included.

```bash
npm ci
docker compose up -d   # local Postgres
npm run dev
```

```bash
npm test
```

## License

No license is granted. You're welcome to read the code; copying or reusing it needs permission.
