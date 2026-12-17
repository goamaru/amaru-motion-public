"use client";

import { useSession, signOut } from "next-auth/react";
import { useTheme } from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Sun, Moon, LogOut, Settings } from "lucide-react";
import Link from "next/link";
import Image from "next/image";

export function DashboardHeader() {
  const { data: session } = useSession();
  const { theme, toggle } = useTheme();
  const user = session?.user;

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-card">
      <div className="mx-auto flex h-[72px] max-w-[1320px] items-center justify-between px-4 md:px-7">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="flex items-center gap-2 whitespace-nowrap transition-opacity hover:opacity-100"
          >
            <Image src="/amaru-logo.svg" width={28} height={28} alt="" />
            <span className="text-lg font-semibold tracking-tight text-foreground">Amaru <span className="font-normal text-muted-foreground">Motion</span></span>
          </Link>
          <Link href="/" className="hidden text-xs text-muted-foreground hover:text-foreground sm:block">Back to workspace</Link>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={toggle}
            className="h-8 w-8 rounded-full border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.03)] text-[rgba(var(--wb-neutral-rgb),0.68)] hover:bg-[rgba(var(--wb-neutral-rgb),0.06)] hover:text-[rgba(var(--wb-neutral-rgb),0.86)]"
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" />
            ) : (
              <Moon className="h-4 w-4" />
            )}
            <span className="sr-only">Toggle theme</span>
          </Button>

          {user && (
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="Account menu" className="relative flex h-8 w-8 items-center justify-center rounded-full border border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[rgba(var(--wb-neutral-rgb),0.03)] outline-none transition-colors hover:bg-[rgba(var(--wb-neutral-rgb),0.06)] focus-visible:ring-2 focus-visible:ring-ring">
                <Avatar className="h-7 w-7">
                  <AvatarImage
                    src={user.image ?? undefined}
                    alt={user.name ?? "User"}
                  />
                  <AvatarFallback className="bg-primary text-xs text-primary-foreground">
                    {user.name
                      ?.split(" ")
                      .map((n) => n[0])
                      .join("")
                      .toUpperCase() ?? "U"}
                  </AvatarFallback>
                </Avatar>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-48 rounded-xl border-[rgba(var(--wb-neutral-rgb),0.08)] bg-[var(--hub-card)] text-[rgba(var(--wb-neutral-rgb),0.84)] backdrop-blur-xl"
              >
                <div className="px-2 py-1.5">
                  <p className="text-sm font-medium">{user.name}</p>
                  <p className="text-xs text-[rgba(var(--wb-neutral-rgb),0.45)]">{user.email}</p>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="rounded-lg"
                  onClick={() => window.location.href = "/settings"}
                >
                  <Settings className="mr-2 h-4 w-4" />
                  Settings
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="rounded-lg text-destructive focus:text-destructive"
                  onClick={() => signOut({ callbackUrl: "/login" })}
                >
                  <LogOut className="mr-2 h-4 w-4" />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
    </header>
  );
}
