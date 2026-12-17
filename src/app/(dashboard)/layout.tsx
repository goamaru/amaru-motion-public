import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";

const DEV_BYPASS_AUTH =
  process.env.DEV_BYPASS_AUTH === "true" && process.env.NODE_ENV !== "production";

export default async function DashboardLayout({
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

  return <>{children}</>;
}
