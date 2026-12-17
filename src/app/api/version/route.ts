// Which build is answering, by the stamp next.config.ts writes into every build. An open window keeps the code it
// loaded, whatever is deployed after, so it asks here to learn that a newer build is live (update-notice.tsx). Vercel
// sends a request like this one, which names no deployment, to the latest. The stamp is no secret: every page
// carries the same id on its script links.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    { id: process.env.NEXT_PUBLIC_MOTION_BUILD || null },
    { headers: { "Cache-Control": "no-store" } }
  );
}
