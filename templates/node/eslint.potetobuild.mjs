import js from "@eslint/js";
import tseslint from "typescript-eslint";
import { createPotetoBuildConfig } from "potetobuild/eslint";

export default [
  {
    ignores: ["dist/**", "node_modules/**", "coverage/**", ".verify/artifacts/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...createPotetoBuildConfig({
    files: ["src/**/*.ts", "tests/**/*.ts"],
    banTimers: true,
    banUseEffect: false,
    allowTimersInFiles: ["src/verify/**"],
    strictComments: false,
  }),
];
