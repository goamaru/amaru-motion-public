import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Reference/vendor bundles are retained for visual parity, not compiled as
    // application source. Their self-contained JSX intentionally relies on
    // globals supplied by the handoff renderer.
    "docs/design-handoff/**",
    // Nested build artifacts inside agent worktrees: the root ".next/**"
    // pattern does not match nested output, so without these ESLint can walk
    // hundreds of compiled chunks and OOM-crash.
    ".claude/**",
    "**/.next/**",
    // Standalone visual reference bundles use host-provided globals and are not
    // imported by the application. Keep lint focused on executable source.
    "docs/design-handoff/**",
  ]),
]);

export default eslintConfig;
