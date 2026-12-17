// Actual mobile email components, isolated from Gmail and every production API.
// Run: node scripts/email-preview.mjs
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
const path = (name) => fileURLToPath(new URL(name, import.meta.url));
const server = await createServer({
  root: path(".."), configFile: false, define: { "process.env": "{}" },
  resolve: { alias: [
    { find: "next-auth/react", replacement: path("email-preview/shims.ts") },
    { find: "next/navigation", replacement: path("email-preview/shims.ts") },
    { find: "@/components/crm/CrmProvider", replacement: path("email-preview/shims.ts") },
    { find: "@", replacement: path("../src") },
  ] },
  server: { host: "127.0.0.1", port: 8743, strictPort: true },
});
await server.listen();
console.log("Mobile email review: http://127.0.0.1:8743/scripts/email-preview/index.html");
