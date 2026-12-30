import type { ESLint, Linter } from "eslint";
import confineImportRule from "./confine-import.ts";
import type { Ban } from "./confine-import.ts";
import requireLiteralDynamicImport from "./require-literal-dynamic-import.ts";

const plugin: ESLint.Plugin = {
  meta: { name: "@grovehq/trellis" },
  rules: {
    "confine-import": confineImportRule,
    "require-literal-dynamic-import": requireLiteralDynamicImport,
  },
};

export default plugin;
export type { Ban };

/**
 * The flat-config object that fences `bans` over `files`, with computed
 * dynamic imports closed alongside so no fence can be routed around.
 * `root` is the absolute path allowlists are read from.
 */
export function confineImport(bans: Ban[], { files, root }: { files: string[]; root: string }): Linter.Config {
  return {
    files,
    plugins: { trellis: plugin },
    rules: {
      "trellis/confine-import": ["error", { root, bans }],
      "trellis/require-literal-dynamic-import": "error",
    },
  };
}
