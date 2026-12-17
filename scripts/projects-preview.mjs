// Interactive review of the actual Home and Projects components with fixture data only.
// Run: node scripts/projects-preview.mjs
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
const path = (name) => fileURLToPath(new URL(name, import.meta.url));
const server = await createServer({
  root: path(".."),
  configFile: false,
  define: { "process.env": "{}" },
  resolve: { alias: [
    { find: "@/components/crm/CrmProvider", replacement: path("projects-preview/shims.ts") },
    { find: "next/navigation", replacement: path("projects-preview/shims.ts") },
    { find: "@", replacement: path("../src") },
  ] },
  server: { host: "127.0.0.1", port: 8742, strictPort: true },
});
await server.listen();
console.log("Motion implementation preview: http://127.0.0.1:8742/scripts/projects-preview/index.html");
