import type { NextConfig } from "next";
import path from "path";
import { fileURLToPath } from "url";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  // Every build's stamp, written into its pages and its server alike: an open window compares its own with the live
  // build's to learn it is out of date (update-notice.tsx, /api/version). Vercel names each deployment; a build made
  // anywhere else carries none, and the check stays off.
  env: {
    NEXT_PUBLIC_MOTION_BUILD: process.env.VERCEL_DEPLOYMENT_ID ?? "",
  },
  turbopack: {
    root: projectRoot,
  },
};

export default nextConfig;
