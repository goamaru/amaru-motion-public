import { notFound } from "next/navigation";
import { DashboardHeader } from "@/components/dashboard-header";
import { DraftCompare } from "@/components/workbench/draft-compare";
import { auth } from "@/lib/auth";
import { isMotionOwner } from "@/lib/auth-guard";

const DEV_BYPASS_AUTH =
  process.env.DEV_BYPASS_AUTH === "true" && process.env.NODE_ENV !== "production";

export const dynamic = "force-dynamic";

/** The before-and-after draft comparison (S23): only Motion's owner sees it. */
export default async function DraftComparePage() {
  if (!DEV_BYPASS_AUTH) {
    const session = await auth();
    if (!isMotionOwner(session?.user?.email)) notFound();
  }

  return (
    <div className="motion-detail-page">
      <DashboardHeader />
      <div className="mx-auto max-w-[1200px] px-4 py-8 md:px-6">
        <DraftCompare />
      </div>
    </div>
  );
}
