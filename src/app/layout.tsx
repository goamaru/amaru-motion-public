import type { Metadata, Viewport } from "next";
import { Inter, DM_Sans, Geist_Mono, Newsreader } from "next/font/google";
import Script from "next/script";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/theme-provider";
import { SessionProvider } from "@/components/session-provider";
import { PwaRegister } from "@/components/pwa-register";
import "./globals.css";
import "./motion-hub.css";
import "./email-phone.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const dmSans = DM_Sans({
  variable: "--font-dm-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
});

const newsreader = Newsreader({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600"],
  style: ["normal", "italic"],
  variable: "--font-newsreader",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Amaru Motion",
  description: "Calendar intelligence, powered by AI",
  applicationName: "Amaru Motion",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Amaru Motion",
  },
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/pwa-icons/192", sizes: "192x192", type: "image/png" },
      { url: "/pwa-icons/512", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-icon", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [{ media: "(prefers-color-scheme: light)", color: "#fbfaf8" }, { media: "(prefers-color-scheme: dark)", color: "#000000" }],
};

const DEV_PWA_RESET_SCRIPT = `
(() => {
  const host = window.location.hostname;
  if (host !== "localhost" && host !== "127.0.0.1") return;
  if (!("serviceWorker" in navigator)) return;

  const cachePrefix = "amaru-motion-";
  const reloadKey = "amaru-motion-dev-pwa-reset";

  const clearDevPwa = async () => {
    const [registrations, cacheKeys] = await Promise.all([
      navigator.serviceWorker.getRegistrations(),
      "caches" in window ? caches.keys() : Promise.resolve([]),
    ]);

    const hadArtifacts =
      registrations.length > 0 ||
      cacheKeys.some((cacheKey) => cacheKey.startsWith(cachePrefix));

    await Promise.all([
      ...registrations.map((registration) => registration.unregister()),
      ...cacheKeys
        .filter((cacheKey) => cacheKey.startsWith(cachePrefix))
        .map((cacheKey) => caches.delete(cacheKey)),
    ]);

    if (hadArtifacts && !sessionStorage.getItem(reloadKey)) {
      sessionStorage.setItem(reloadKey, "1");
      window.location.reload();
      return;
    }

    sessionStorage.removeItem(reloadKey);
  };

  void clearDevPwa();
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${dmSans.variable} ${geistMono.variable} ${newsreader.variable} light`}
      suppressHydrationWarning
    >
      <body className="min-h-screen bg-background font-sans text-foreground antialiased">
        {process.env.NODE_ENV !== "production" && (
          <Script
            id="dev-pwa-reset"
            strategy="beforeInteractive"
            dangerouslySetInnerHTML={{ __html: DEV_PWA_RESET_SCRIPT }}
          />
        )}
        <SessionProvider bypassAuth={process.env.DEV_BYPASS_AUTH === "true"}>
          <ThemeProvider>
            <TooltipProvider delay={300}>
              <PwaRegister />
              {children}
            </TooltipProvider>
          </ThemeProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
