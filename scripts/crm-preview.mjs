// Build a static, synthetic CRM preview. No database, Google, model or credentials.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
const out = process.env.CRM_PREVIEW_DIR ?? "/tmp/motion-crm-preview";
await mkdir(out, { recursive: true });
const rendered = spawnSync(
  process.execPath,
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    "--config",
    "scripts/crm-render.config.ts",
  ],
  { stdio: "inherit", env: { ...process.env, CRM_PREVIEW_DIR: out } },
);
if (rendered.status) process.exit(rendered.status);
const css = await postcss([tailwind()]).process(
  await readFile("src/app/globals.css", "utf8"),
  { from: resolve("src/app/globals.css") },
);
await writeFile(
  join(out, "styles.css"),
  css.css + "\n" + (await readFile("src/app/motion-hub.css", "utf8")),
);
if (process.argv.includes("--serve")) {
  const server = createServer(async (req, res) => {
    const name = (req.url ?? "/").split("?")[0].slice(1) || "today.html";
    // The saved pages, light and "-dark": a name made of letters, digits and
    // dashes, and nothing that could leave the folder.
    if (!/^(?:styles\.css|[a-z][a-z0-9-]*\.html)$/.test(name)) {
      res.writeHead(404);
      res.end();
      return;
    }
    try {
      res.setHeader(
        "Content-Type",
        name.endsWith(".css") ? "text/css" : "text/html",
      );
      res.end(await readFile(join(out, name)));
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1", () =>
    console.log(
      `CRM preview: http://127.0.0.1:${server.address().port}/today.html · ${out}`,
    ),
  );
} else console.log(`CRM preview files: ${out}`);
