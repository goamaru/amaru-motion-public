import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Amaru Motion",
    short_name: "Amaru",
    description: "Calendar intelligence, tasks, email, and scheduling in one installable app.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#09090B",
    theme_color: "#09090B",
    orientation: "portrait",
    categories: ["productivity", "business"],
    icons: [
      {
        src: "/pwa-icons/192",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/pwa-icons/512",
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: "/pwa-icons/512",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
