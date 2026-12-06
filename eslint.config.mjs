import js from "@eslint/js";
import tseslint from "typescript-eslint";
import { createPotetoBuildConfig } from "./dist/eslint/index.js";

export default [
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "coverage/**",
      ".verify/artifacts/**",
      "templates/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["scripts/**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        Buffer: "readonly",
      },
    },
  },
  ...createPotetoBuildConfig({
    files: ["src/**/*.ts", "tests/**/*.ts", "scripts/**/*.mjs"],
    banTimers: true,
    allowTimersInFiles: ["src/verify/**", "tests/**"],
    strictComments: false,
  }),
];
