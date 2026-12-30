import js from "@eslint/js";
import tsParser from "@typescript-eslint/parser";
import globals from "globals";

export default [
  { ignores: ["dist/"] },
  js.configs.recommended,
  { languageOptions: { globals: globals.node } },
  // The compiler reports an undefined or unused name, and reads types these two rules cannot.
  { files: ["**/*.ts"], languageOptions: { parser: tsParser }, rules: { "no-undef": "off", "no-unused-vars": "off" } },
  // The framework's tests drop a key with a rest pattern: `const { [key]: _, ...rest } = obj`.
  { files: ["framework/**/*.mjs"], rules: { "no-unused-vars": ["error", { ignoreRestSiblings: true }] } },
];
