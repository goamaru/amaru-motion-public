import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const hubStyles = readFileSync(
  new URL("../../app/motion-hub.css", import.meta.url),
  "utf8"
);
const navigationSource = readFileSync(
  new URL("../../components/workbench/workspace-nav.tsx", import.meta.url),
  "utf8"
);
const dialogSource = readFileSync(
  new URL("../../components/ui/dialog.tsx", import.meta.url),
  "utf8"
);
const createProjectSource = readFileSync(
  new URL("../../components/create-project-dialog.tsx", import.meta.url),
  "utf8"
);
const commandViewSource = readFileSync(
  new URL("../../components/workbench/command-view.tsx", import.meta.url),
  "utf8"
);
const transitionSource = readFileSync(
  new URL("../../components/motion/view-transition.tsx", import.meta.url),
  "utf8"
);

describe("responsive usability foundation", () => {
  it("keeps compact navigation labeled and available from the top bar", () => {
    expect(navigationSource).toContain('aria-label="Motion navigation"');
    expect(navigationSource).toContain("aria-current=");
    expect(navigationSource).toContain("DropdownMenuTrigger");
    expect(hubStyles).toContain('"top" 64px "workspace" minmax(0, 1fr)');
  });

  it("keeps dialog content and primary actions inside short viewports", () => {
    expect(dialogSource).toContain("max-h-[calc(100dvh-2rem)]");
    expect(dialogSource).toContain("overflow-y-auto overscroll-contain");
    expect(createProjectSource).toContain(
      'className="flex min-h-0 flex-col overflow-hidden"'
    );
    expect(createProjectSource).toContain(
      "flex shrink-0 justify-end gap-2 border-t"
    );
    expect(commandViewSource).toContain(
      "grid-rows-[auto_minmax(0,1fr)_auto]"
    );
  });

  it("uses an opaque incoming surface so prior screens cannot ghost through", () => {
    expect(transitionSource).toContain('className="h-full w-full bg-[var(--ink)]"');
    expect(transitionSource).toContain("initial={{ opacity: 1");
  });
});
