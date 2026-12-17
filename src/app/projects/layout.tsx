import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { DashboardHeader } from "@/components/dashboard-header";

const DEV_BYPASS_AUTH = process.env.DEV_BYPASS_AUTH === "true";

export default async function ProjectsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!DEV_BYPASS_AUTH) {
    const session = await auth();
    if (!session?.user) {
      redirect("/login");
    }
  }

  return (
    <div className="motion-detail-page">
      <DashboardHeader />
      <main className="relative z-[2] flex-1">{children}</main>
    </div>
  );
}
