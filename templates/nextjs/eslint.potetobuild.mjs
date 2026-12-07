import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { createPotetoBuildConfig } from "potetobuild/eslint";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  ...createPotetoBuildConfig({
    banTimers: true,
    banUseEffect: false,
    allowTimersInFiles: [".verify/**"],
    strictComments: false,
  }),
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "dist/**",
    "coverage/**",
    "next-env.d.ts",
    "playwright-report/**",
    "test-results/**",
    ".verify/artifacts/**",
  ]),
]);

export default eslintConfig;
