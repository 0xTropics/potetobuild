#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkBoundariesWithReport, parseBoundariesConfig } from "../core/boundaries.js";
import { type DiffInput, type DoorEvaluationResult, evaluateOneWayDoors, parseOneWayDoorsConfig } from "../core/doors.js";
import { ONE_WAY_DOOR_LABEL, parseGitHubRepoSlug, scaffoldBaselineRepoFiles, validateRepoName } from "../core/init-repo.js";
import { type ProofBundle, renderProofMarkdown, validateProofBundle } from "../core/proof.js";
import { checkRepoStructure } from "../core/repo-check.js";
import { installSkills, type SkillTargetName } from "../core/skills.js";
import {
  type RepoGitFacts,
  classifyRepoStatus,
  isProofArtifactPath,
  readProofFacts,
  readRepoFileFacts,
  renderRepoStatusText,
} from "../core/status.js";
import { readUpgradeFacts } from "../core/upgrade.js";
import { computeWorkTreeFingerprint } from "../verify/index.js";

type StackKind = "nextjs" | "node" | "generic";

interface CommandSchema {
  name: string;
  usage: string;
  valueFlags: string[];
  boolFlags: string[];
  maxPositional: number;
}

interface ParsedCommandArgs {
  help: boolean;
  positional: string[];
  values: Record<string, string>;
  booleans: Set<string>;
}

const SCHEMAS: Record<string, CommandSchema> = {
  init: {
    name: "init",
    usage: "potetobuild init [dir] [--stack nextjs|node|generic] [--dry-run] [--force] [--json]",
    valueFlags: ["stack"],
    boolFlags: ["dry-run", "force", "json"],
    maxPositional: 1,
  },
  "init-repo": {
    name: "init-repo",
    usage: "potetobuild init-repo [dir] [--name <repo-name>] [--owner <github-owner>] [--no-github] [--dry-run] [--force] [--json]",
    valueFlags: ["name", "owner"],
    boolFlags: ["no-github", "dry-run", "force", "json"],
    maxPositional: 1,
  },
  "check-doors": {
    name: "check-doors",
    usage: "potetobuild check-doors [--base <ref>] [--files <csv>] [--config <path>] [--cwd <dir>] [--json]",
    valueFlags: ["base", "files", "config", "cwd"],
    boolFlags: ["json"],
    maxPositional: 0,
  },
  "check-boundaries": {
    name: "check-boundaries",
    usage: "potetobuild check-boundaries [dir] [--config <path>] [--strict-unused] [--json]",
    valueFlags: ["config"],
    boolFlags: ["strict-unused", "json"],
    maxPositional: 1,
  },
  "check-repo": {
    name: "check-repo",
    usage: "potetobuild check-repo [dir] [--json]",
    valueFlags: [],
    boolFlags: ["json"],
    maxPositional: 1,
  },
  "proof-summary": {
    name: "proof-summary",
    usage: "potetobuild proof-summary --run-dir <dir> [--json]",
    valueFlags: ["run-dir"],
    boolFlags: ["json"],
    maxPositional: 1,
  },
  status: {
    name: "status",
    usage: "potetobuild status [dir] [--base <ref>] [--json]",
    valueFlags: ["base"],
    boolFlags: ["json"],
    maxPositional: 1,
  },
  "install-skills": {
    name: "install-skills",
    usage: "potetobuild install-skills [--target claude|antigravity|cursor|all] [--home <dir>] [--dry-run] [--uninstall] [--json]",
    valueFlags: ["target", "home"],
    boolFlags: ["dry-run", "uninstall", "json"],
    maxPositional: 0,
  },
};

function getPackageRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../..");
}

function readCliVersion(): string | null {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(getPackageRoot(), "package.json"), "utf8")) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

function parseCommandArgs(args: string[], schema: CommandSchema): ParsedCommandArgs {
  if (args.includes("--help") || args.includes("-h")) {
    return { help: true, positional: [], values: {}, booleans: new Set() };
  }

  const valueSet = new Set(schema.valueFlags);
  const boolSet = new Set(schema.boolFlags);
  const positional: string[] = [];
  const values: Record<string, string> = {};
  const booleans = new Set<string>();

  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (!token.startsWith("-")) {
      positional.push(token);
      continue;
    }

    if (!token.startsWith("--")) {
      throw new Error(`Unknown flag '${token}' for '${schema.name}'. Usage: ${schema.usage}`);
    }

    const raw = token.slice(2);
    const eq = raw.indexOf("=");
    if (eq !== -1) {
      const key = raw.slice(0, eq);
      const val = raw.slice(eq + 1);
      if (!valueSet.has(key)) {
        throw new Error(`Unknown or non-value flag '--${key}' for '${schema.name}'. Usage: ${schema.usage}`);
      }
      if (val.length === 0) {
        throw new Error(`Flag '--${key}' requires a non-empty value.`);
      }
      values[key] = val;
      continue;
    }

    if (boolSet.has(raw)) {
      booleans.add(raw);
      continue;
    }

    if (valueSet.has(raw)) {
      const next = args[i + 1];
      if (next === undefined || next.startsWith("-")) {
        throw new Error(`Flag '--${raw}' requires a value. Usage: ${schema.usage}`);
      }
      values[raw] = next;
      i++;
      continue;
    }

    throw new Error(`Unknown flag '--${raw}' for '${schema.name}'. Usage: ${schema.usage}`);
  }

  if (positional.length > schema.maxPositional) {
    throw new Error(`Unexpected argument '${positional[schema.maxPositional]}' for '${schema.name}'. Usage: ${schema.usage}`);
  }

  return { help: false, positional, values, booleans };
}

function detectStack(targetDir: string, explicit?: string): StackKind {
  if (explicit === "nextjs" || explicit === "node" || explicit === "generic") {
    return explicit;
  }
  if (explicit) {
    throw new Error(`Unsupported --stack '${explicit}'. Use nextjs, node, or generic.`);
  }
  const hasNextConfig = ["next.config.ts", "next.config.mjs", "next.config.js"].some((f) =>
    fs.existsSync(path.join(targetDir, f))
  );
  if (hasNextConfig) return "nextjs";
  if (fs.existsSync(path.join(targetDir, "package.json"))) return "node";
  return "generic";
}

function buildStarterBoundaries(stack: StackKind): string {
  if (stack === "nextjs") {
    return JSON.stringify(
      {
        version: 1,
        include: ["src/**/*.{ts,tsx,js,jsx,mjs}"],
        ignore: ["**/node_modules/**", "**/.next/**", "**/dist/**"],
        rules: [
          {
            id: "client-no-server",
            from: "src/{client,components}/**",
            disallow: ["src/{server,db}/**"],
            allowTypeOnly: false,
            message: "Client and UI components must not import server/db code (not even types). Move shared types to src/shared/.",
          },
        ],
      },
      null,
      2
    );
  }
  return JSON.stringify(
    {
      version: 1,
      include: ["src/**/*.{ts,tsx,js,mjs}"],
      ignore: ["**/node_modules/**", "**/dist/**"],
      rules: [
        {
          id: "core-isolation",
          from: "src/core/**",
          disallow: ["src/{cli,verify}/**"],
          allowTypeOnly: false,
          message: "src/core must remain pure and must not import src/cli or src/verify.",
        },
      ],
    },
    null,
    2
  );
}

function buildStarterDoors(): string {
  return `version: 1
rules:
  - id: database-migrations
    description: Database schema migrations cannot be cleanly reversed after deploy
    paths:
      - "supabase/migrations/**"
      - "prisma/migrations/**"
      - "drizzle/**"
    action: require_human_review
  - id: destructive-sql
    description: Destructive SQL statements in SQL files require human approval
    paths:
      - "**/*.sql"
    contentPatterns:
      - '(?<![\\w-])DROP\\s+TABLE(?![\\w-])'
      - '(?<![\\w-])TRUNCATE\\s+TABLE(?![\\w-])'
    action: require_human_review
  - id: destructive-sql-in-code
    description: Destructive SQL queries in source code require human approval
    paths:
      - "{src,app,lib,server,pages,db}/**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts}"
    caseSensitive: true
    contentPatterns:
      - '(?<![\\w-])[Dd][Rr][Oo][Pp]\\s+[Tt][Aa][Bb][Ll][Ee](?:\\s+[Ii][Ff]\\s+[Ee][Xx][Ii][Ss][Tt][Ss])?\\s+["''\`\\[]?[A-Za-z_$][\\w$.{}-]*'
      - '(?<![\\w-])TRUNCATE(?:\\s+[Tt][Aa][Bb][Ll][Ee])?\\s+["''\`\\[]?[A-Za-z_$][\\w$.{}-]*'
    action: require_human_review
  - id: billing-auth-deploy
    description: Auth, billing, verification rules, dependencies, and CI/deploy config are one-way doors
    paths:
      - "**/*stripe*"
      - "**/*stripe*/**"
      - "**/*billing*"
      - "**/*billing*/**"
      - ".verify/one-way-doors.yml"
      - ".verify/boundaries.json"
      - ".verify/feature-map.md"
      - ".verify/runtime.mjs"
      - "eslint.potetobuild.mjs"
      - "eslint.config.*"
      - "knip.json"
      - "knip.config.*"
      - "next.config.*"
      - ".github/workflows/**"
      - ".npmrc"
      - "package.json"
      - "package-lock.json"
      - "pnpm-lock.yaml"
      - "yarn.lock"
      - "vercel.json"
    action: require_human_review
`;
}

function buildStarterFeatureMap(stack: StackKind): string {
  if (stack === "nextjs") {
    return `# Feature Map

## Feature: <fill primary user-facing feature>
- **Reach:** <fill route, controls, and user steps>
- **Proof:** <fill expected DOM state, HTTP status, and proof artifact>
`;
  }
  return `# Feature Map

## Feature: <fill core user/CLI workflow>
- **Reach:** <fill command or entry point and inputs>
- **Proof:** <fill observable output and proof artifact>
`;
}

function buildStarterRuntimeScript(): string {
  return `import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { assertSafeRuntimeEnv, createProofRun, parseRuntimeArgs, selectRuntimeFlows } from "potetobuild/verify";

function resolveRepoName() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf8"));
    if (pkg && typeof pkg.name === "string" && pkg.name.trim().length > 0) {
      return pkg.name.trim();
    }
  } catch {
    // Fall back to directory basename below.
  }
  return path.basename(process.cwd());
}

function resolveDoorsInfo() {
  const cliPath = path.resolve("node_modules/potetobuild/dist/cli/index.js");
  if (!fs.existsSync(cliPath)) return { doorsStatus: undefined, doorsReasons: [] };
  const res = spawnSync(process.execPath, [cliPath, "check-doors", "--cwd", ".", "--json"], {
    encoding: "utf8",
  });
  if (res.status === 0 || res.status === 2) {
    try {
      const parsed = JSON.parse(res.stdout);
      const doorsStatus =
        parsed.classification === "TWO_WAY_DOOR" || parsed.classification === "HUMAN_REVIEW_REQUIRED"
          ? parsed.classification
          : undefined;
      const doorsReasons = Array.isArray(parsed.matches)
        ? [
            ...new Set(
              parsed.matches
                .filter((m) => m && typeof m.file === "string" && typeof m.description === "string")
                .map((m) => m.file + " — " + m.description)
            ),
          ]
        : [];
      return { doorsStatus, doorsReasons };
    } catch {
      return { doorsStatus: undefined, doorsReasons: [] };
    }
  }
  return { doorsStatus: undefined, doorsReasons: [] };
}

// One entry per .verify/feature-map.md flow, e.g.
// { id: "checkout", name: "Checkout discount", run: async (proofRun) => proofRun.addCheck({ ... }) }
// Select flows with --flow <id>[,<id>] and list them with --list-flows.
const flows = [];

let selection;
let listOnly = false;
try {
  assertSafeRuntimeEnv();
  const args = parseRuntimeArgs();
  listOnly = args.listFlows;
  selection = selectRuntimeFlows(flows, listOnly ? [] : args.flows);
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

if (listOnly) {
  if (flows.length === 0) console.log("No runtime flows are configured yet in .verify/runtime.mjs.");
  for (const flow of flows) console.log(flow.name ? flow.id + " — " + flow.name : flow.id);
  process.exit(0);
}

const proofRun = createProofRun(path.resolve(".verify/artifacts"), resolveRepoName());
if (flows.length === 0) {
  proofRun.saveArtifact(
    "runtime.log",
    "Starter runtime harness unconfigured. Implement .verify/feature-map.md flows in .verify/runtime.mjs.\\n",
    "Runtime log",
    "log"
  );
  proofRun.addCheck({
    id: "starter-unconfigured",
    name: "Replace starter runtime harness with real behavioral proofs",
    kind: "runtime",
    status: "FAIL",
    details: "Untouched starter .verify/runtime.mjs; implement .verify/feature-map.md checks and set status PASS when verified.",
  });
} else {
  for (const flow of selection.selected) {
    await flow.run(proofRun);
  }
}
const { doorsStatus, doorsReasons } = resolveDoorsInfo();
const { bundle, proofMdPath } = proofRun.finalize({
  ...(doorsStatus ? { doorsStatus } : {}),
  ...(doorsReasons.length > 0 ? { doorsReasons } : {}),
  ...(selection.filtered ? { filteredFlows: selection.selected.map((flow) => flow.id) } : {}),
  ...(flows.length === 0
    ? { summary: "Starter harness is not configured yet; implement .verify/feature-map.md checks in .verify/runtime.mjs." }
    : {}),
});
if (flows.length === 0) {
  console.error("Starter runtime harness is unconfigured (bundle status:", bundle.overallStatus, "):", proofMdPath);
} else {
  console.log("Runtime proof", bundle.overallStatus + (selection.filtered ? " (partial run)" : "") + ":", proofMdPath);
}
process.exitCode = bundle.overallStatus === "PASS" ? 0 : 1;
`;
}

function writeFileWithPolicy(
  absPath: string,
  content: string,
  options: { dryRun: boolean; force: boolean }
): "created" | "overwritten" | "would-create" | "would-overwrite" | "skipped" {
  const exists = fs.existsSync(absPath);
  if (exists && !options.force) {
    return "skipped";
  }
  if (!options.dryRun) {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
    return exists ? "overwritten" : "created";
  }
  return exists ? "would-overwrite" : "would-create";
}

function isDefaultNpmDummyTest(cmd: string): boolean {
  return /no test specified/i.test(cmd);
}

function hasNonEmptyScript(scripts: Record<string, string>, key: string): boolean {
  return typeof scripts[key] === "string" && scripts[key]!.trim().length > 0;
}

function composeVerifyStaticScript(
  existingScripts: Record<string, string>,
  options: { addDeadcodeScript?: boolean } = {}
): string {
  const parts: string[] = [];
  if (hasNonEmptyScript(existingScripts, "typecheck")) parts.push("npm run typecheck");
  else if (hasNonEmptyScript(existingScripts, "type-check")) parts.push("npm run type-check");
  if (hasNonEmptyScript(existingScripts, "build")) parts.push("npm run build");
  if (hasNonEmptyScript(existingScripts, "lint")) parts.push("npm run lint");
  if (hasNonEmptyScript(existingScripts, "check:deadcode")) parts.push("npm run check:deadcode");
  else if (hasNonEmptyScript(existingScripts, "knip")) parts.push("npm run knip");
  else if (options.addDeadcodeScript) parts.push("npm run check:deadcode");
  parts.push("npm run check:repo", "npm run check:boundaries");
  if (existingScripts.test && !isDefaultNpmDummyTest(existingScripts.test)) {
    parts.push("npm test");
  }
  return parts.join(" && ");
}

function findExistingCaseInsensitivePrTemplate(targetDir: string): string | null {
  const ghDir = path.join(targetDir, ".github");
  if (fs.existsSync(ghDir) && fs.statSync(ghDir).isDirectory()) {
    for (const entry of fs.readdirSync(ghDir)) {
      const lower = entry.toLowerCase();
      if (lower === "pull_request_template.md" && entry !== "pull_request_template.md") {
        return `.github/${entry}`;
      }
      if (lower === "pull_request_template") {
        return `.github/${entry}`;
      }
    }
  }
  for (const rootCand of ["PULL_REQUEST_TEMPLATE.md", "pull_request_template.md"]) {
    if (fs.existsSync(path.join(targetDir, rootCand))) {
      return rootCand;
    }
  }
  return null;
}

function findLegacyEslintConfig(targetDir: string): string | null {
  const candidates = [
    ".eslintrc",
    ".eslintrc.js",
    ".eslintrc.cjs",
    ".eslintrc.json",
    ".eslintrc.yml",
    ".eslintrc.yaml",
  ];
  return candidates.find((file) => fs.existsSync(path.join(targetDir, file))) ?? null;
}

const NEXT_TYPECHECK_SCRIPT = "next typegen && tsc --noEmit";

function detectNextVersion(
  deps: Record<string, string>,
  devDeps: Record<string, string>
): { major: number; minor: number | null } | null {
  const spec = deps.next ?? devDeps.next;
  if (typeof spec !== "string") return null;
  const match = /(\d+)(?:\.(\d+))?/.exec(spec);
  if (!match) return null;
  return { major: Number.parseInt(match[1]!, 10), minor: match[2] === undefined ? null : Number.parseInt(match[2], 10) };
}

/**
 * Decide how `init` should treat the Next.js typecheck script: wire `next typegen` in front of a missing or
 * plain `tsc --noEmit` script, and leave any other script untouched with a note. `nextVersion` is the first
 * version named in the `next` dependency range; anything below 15.5 lacks `next typegen` and is left alone.
 */
function planNextTypecheckScript(
  scripts: Record<string, string>,
  options: { hasTsconfig: boolean; nextVersion: { major: number; minor: number | null } | null }
): { key: string; value: string | null; note: string | null } | null {
  const key = hasNonEmptyScript(scripts, "typecheck")
    ? "typecheck"
    : hasNonEmptyScript(scripts, "type-check")
      ? "type-check"
      : null;
  if (key === null && !options.hasTsconfig) return null;
  const current = key === null ? null : scripts[key]!.trim().replace(/\s+/g, " ");
  if (current !== null && /\bnext\s+typegen\b/.test(current)) return null;

  const scriptKey = key ?? "typecheck";
  const version = options.nextVersion;
  if (version !== null && (version.major < 15 || (version.major === 15 && version.minor !== null && version.minor < 5))) {
    if (key === null) return null;
    return {
      key: scriptKey,
      value: null,
      note: `Detected next@${version.major}${version.minor === null ? "" : `.${version.minor}`}; \`next typegen\` needs Next.js 15.5+, so the '${scriptKey}' script was left as is. After upgrading, use '${NEXT_TYPECHECK_SCRIPT}' so fresh checkouts regenerate the gitignored next-env.d.ts before tsc runs.`,
    };
  }
  if (current !== null && current !== "tsc --noEmit") {
    return {
      key: scriptKey,
      value: null,
      note: `Kept custom '${scriptKey}' script unchanged; prefix it with \`next typegen &&\` so fresh checkouts regenerate the gitignored next-env.d.ts (static asset import types) before tsc runs.`,
    };
  }
  return {
    key: scriptKey,
    value: NEXT_TYPECHECK_SCRIPT,
    note: `Set '${scriptKey}' to '${NEXT_TYPECHECK_SCRIPT}' (needs Next.js 15.5+) so fresh checkouts regenerate the gitignored next-env.d.ts before tsc runs.`,
  };
}

function detectEslintMajor(deps: Record<string, string>, devDeps: Record<string, string>): number | null {
  const spec = devDeps.eslint ?? deps.eslint;
  if (typeof spec !== "string") return null;
  const match = /(\d+)(?:\.\d+|$)/.exec(spec);
  return match ? Number.parseInt(match[1]!, 10) : null;
}

function isValidBranch(name: string): boolean {
  return /^[A-Za-z0-9._/-]+$/.test(name) && name !== "HEAD";
}

function detectKnownDefaultBranch(targetDir: string): string | null {
  const originHead = runGitText(targetDir, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (originHead.ok) {
    const stripped = originHead.stdout.trim().replace(/^origin\//, "");
    if (isValidBranch(stripped)) return stripped;
  }
  for (const cand of ["origin/main", "main", "origin/master", "master"]) {
    if (runGitText(targetDir, ["rev-parse", "--verify", "--quiet", `${cand}^{commit}`]).ok) {
      return cand.replace(/^origin\//, "");
    }
  }
  return null;
}

function detectDefaultBranchName(targetDir: string): string {
  const known = detectKnownDefaultBranch(targetDir);
  if (known !== null) return known;
  const headSym = runGitText(targetDir, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (headSym.ok) {
    const trimmed = headSym.stdout.trim();
    if (isValidBranch(trimmed)) return trimmed;
  }
  const headBranch = runGitText(targetDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (headBranch.ok) {
    const trimmed = headBranch.stdout.trim();
    if (isValidBranch(trimmed)) return trimmed;
  }
  return "main";
}

function cmdInit(args: string[]): number {
  const schema = SCHEMAS.init!;
  const flags = parseCommandArgs(args, schema);
  if (flags.help) {
    console.log(schema.usage);
    return 0;
  }

  const targetDir = path.resolve(flags.positional[0] ?? ".");
  const dryRun = flags.booleans.has("dry-run");
  const force = flags.booleans.has("force");
  const jsonOut = flags.booleans.has("json");
  const stack = detectStack(targetDir, flags.values.stack);
  const pkgRoot = getPackageRoot();

  const agentsTemplate = fs.readFileSync(path.join(pkgRoot, "templates", "AGENTS.md"), "utf8");
  const prTemplate = fs.readFileSync(
    path.join(pkgRoot, "templates", "github", "pull_request_template.md"),
    "utf8"
  );
  const rawCiTemplate = fs.readFileSync(
    path.join(pkgRoot, "templates", "github", "potetobuild-ci.yml"),
    "utf8"
  );
  const defaultBranch = detectDefaultBranchName(targetDir);
  const ciTemplate = rawCiTemplate.replace(/branches:\s*\[main\]/, `branches: [${defaultBranch}]`);

  const notes: string[] = [];
  const planned: Array<{ relPath: string; content: string }> = [
    { relPath: ".verify/boundaries.json", content: `${buildStarterBoundaries(stack)}\n` },
    { relPath: ".verify/one-way-doors.yml", content: buildStarterDoors() },
    { relPath: ".verify/feature-map.md", content: buildStarterFeatureMap(stack) },
    { relPath: ".verify/runtime.mjs", content: buildStarterRuntimeScript() },
    { relPath: ".github/workflows/potetobuild-ci.yml", content: ciTemplate },
    { relPath: "AGENTS.md", content: agentsTemplate },
    { relPath: "CLAUDE.md", content: "@AGENTS.md\n" },
  ];

  const collidingPrTemplate = findExistingCaseInsensitivePrTemplate(targetDir);
  if (collidingPrTemplate) {
    notes.push(
      `Found existing PR template (${collidingPrTemplate}); skipped .github/pull_request_template.md to avoid case-insensitive conflicts.`
    );
  } else {
    planned.push({ relPath: ".github/pull_request_template.md", content: prTemplate });
  }

  const existingEslintConfig = [
    "eslint.config.mjs",
    "eslint.config.js",
    "eslint.config.cjs",
    "eslint.config.ts",
    "eslint.config.mts",
    "eslint.config.cts",
  ].find((file) => fs.existsSync(path.join(targetDir, file)));
  const legacyEslintFile = findLegacyEslintConfig(targetDir);

  const pkgPath = path.join(targetDir, "package.json");
  let parsedPkg:
    | (Record<string, unknown> & {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        eslintConfig?: unknown;
      })
    | null = null;
  let nextScripts: Record<string, string> | null = null;
  let pkgChanged = false;
  let deps: Record<string, string> = {};
  let devDeps: Record<string, string> = {};
  if ((stack === "nextjs" || stack === "node") && fs.existsSync(pkgPath)) {
    const rawPkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as unknown;
    if (!rawPkg || typeof rawPkg !== "object" || Array.isArray(rawPkg)) {
      throw new Error(`Invalid package.json at ${pkgPath}: expected a JSON object.`);
    }
    parsedPkg = rawPkg as Record<string, unknown> & {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      eslintConfig?: unknown;
    };
    if (parsedPkg.scripts !== undefined && (typeof parsedPkg.scripts !== "object" || parsedPkg.scripts === null || Array.isArray(parsedPkg.scripts))) {
      throw new Error(`Invalid package.json at ${pkgPath}: 'scripts' must be an object.`);
    }
    deps = parsedPkg.dependencies && typeof parsedPkg.dependencies === "object" ? parsedPkg.dependencies : {};
    devDeps = parsedPkg.devDependencies && typeof parsedPkg.devDependencies === "object" ? parsedPkg.devDependencies : {};
    if (
      !Object.prototype.hasOwnProperty.call(deps, "potetobuild") &&
      !Object.prototype.hasOwnProperty.call(devDeps, "potetobuild")
    ) {
      notes.push(
        "potetobuild is not listed in package.json dependencies or devDependencies; install it as a git or local devDependency (e.g. `npm install -D github:0xTropics/potetobuild`) so scripts and CI resolve."
      );
    }

    const hasTsconfig = fs.existsSync(path.join(targetDir, "tsconfig.json"));
    const nextTypecheck =
      stack === "nextjs"
        ? planNextTypecheckScript(parsedPkg.scripts ?? {}, { hasTsconfig, nextVersion: detectNextVersion(deps, devDeps) })
        : null;
    if (nextTypecheck?.note) notes.push(nextTypecheck.note);
    const existingScripts =
      nextTypecheck?.value != null
        ? { ...(parsedPkg.scripts ?? {}), [nextTypecheck.key]: nextTypecheck.value }
        : (parsedPkg.scripts ?? {});
    if (!nextTypecheck && !existingScripts.typecheck && !existingScripts["type-check"] && hasTsconfig) {
      notes.push(
        "Found tsconfig.json without a 'typecheck' or 'type-check' script; add `'typecheck': 'tsc --noEmit'` so verify:static typechecks the repo."
      );
    }
    if (
      stack === "nextjs" &&
      !Object.prototype.hasOwnProperty.call(deps, "playwright") &&
      !Object.prototype.hasOwnProperty.call(devDeps, "playwright") &&
      !Object.prototype.hasOwnProperty.call(deps, "@playwright/test") &&
      !Object.prototype.hasOwnProperty.call(devDeps, "@playwright/test")
    ) {
      notes.push(
        "Neither 'playwright' nor '@playwright/test' is listed in package.json; install one before adding Chromium checks to .verify/runtime.mjs."
      );
    }

    const hasKnipDep =
      Object.prototype.hasOwnProperty.call(deps, "knip") ||
      Object.prototype.hasOwnProperty.call(devDeps, "knip");
    const hasDeadcodeScript =
      hasNonEmptyScript(existingScripts, "check:deadcode") ||
      hasNonEmptyScript(existingScripts, "knip");
    const willAddDeadcodeScript =
      hasKnipDep && !hasDeadcodeScript && (existingScripts["check:deadcode"] === undefined || force);
    if (!hasKnipDep && !hasDeadcodeScript) {
      notes.push(
        "Optional: install 'knip' (`npm install -D knip`) and wire `'check:deadcode': 'knip'` into verify:static to catch unused files and exports automatically."
      );
    }

    const desiredScripts: Record<string, string> = {
      "check:doors": "potetobuild check-doors",
      "check:boundaries": "potetobuild check-boundaries . --strict-unused",
      "check:repo": "potetobuild check-repo .",
      ...(willAddDeadcodeScript ? { "check:deadcode": "knip" } : {}),
      "verify:runtime": "node .verify/runtime.mjs",
      "verify:static": composeVerifyStaticScript(existingScripts, { addDeadcodeScript: willAddDeadcodeScript }),
    };

    nextScripts = { ...existingScripts };
    pkgChanged = nextTypecheck?.value != null;
    for (const [key, cmd] of Object.entries(desiredScripts)) {
      if (nextScripts[key] === undefined || (force && nextScripts[key] !== cmd)) {
        nextScripts[key] = cmd;
        pkgChanged = true;
      }
    }
  }

  if (stack === "nextjs" || stack === "node") {
    const eslintMajor = detectEslintMajor(deps, devDeps);
    const hasLegacyEslint = legacyEslintFile !== null || parsedPkg?.eslintConfig !== undefined || (eslintMajor !== null && eslintMajor < 9);
    if (existingEslintConfig) {
      notes.push(
        `Found existing ${existingEslintConfig}; wire createPotetoBuildConfig from 'potetobuild/eslint' directly (note: createPotetoBuildConfig reuses your existing ESLint parser for TypeScript files; skipped eslint.potetobuild.mjs).`
      );
    } else if (hasLegacyEslint) {
      const reason = legacyEslintFile
        ? legacyEslintFile
        : parsedPkg?.eslintConfig !== undefined
          ? "package.json#eslintConfig"
          : `eslint@${String(devDeps.eslint ?? deps.eslint)}`;
      notes.push(
        `Detected legacy ESLint setup (${reason}); skipped ESLint 9 flat template (eslint.potetobuild.mjs). Upgrade to ESLint >= 9 flat config to enable potetobuild/eslint.`
      );
    } else {
      const eslintTemplate = fs.readFileSync(
        path.join(pkgRoot, "templates", stack, "eslint.potetobuild.mjs"),
        "utf8"
      );
      planned.push({ relPath: "eslint.potetobuild.mjs", content: eslintTemplate });
      notes.push(
        "Generated eslint.potetobuild.mjs; rename or import it in eslint.config.mjs, ensure @eslint/js and typescript-eslint (or @babel/eslint-parser on TS 7+) are installed, and wire a 'lint' script."
      );
    }
  }

  const existingAgentsPath = path.join(targetDir, "AGENTS.md");
  if (fs.existsSync(existingAgentsPath)) {
    const rawAgents = fs.readFileSync(existingAgentsPath, "utf8").replace(/\r?\n$/, "");
    const lineCount = rawAgents.length === 0 ? 0 : rawAgents.split(/\r?\n/).length;
    if (lineCount > 120) {
      notes.push(
        `Existing AGENTS.md has ${lineCount} lines (> 120 max); trim or move reference docs under docs/ so check-repo passes.`
      );
    }
  }

  const results: Array<{
    file: string;
    status: "created" | "overwritten" | "updated" | "would-create" | "would-overwrite" | "would-update" | "skipped";
  }> = planned.map((entry) => ({
    file: entry.relPath,
    status: writeFileWithPolicy(path.join(targetDir, entry.relPath), entry.content, { dryRun, force }),
  }));

  const gitignorePath = path.join(targetDir, ".gitignore");
  const artifactIgnoreEntry = ".verify/artifacts/";
  if (!fs.existsSync(gitignorePath)) {
    if (!dryRun) {
      fs.writeFileSync(gitignorePath, `${artifactIgnoreEntry}\n`, "utf8");
    }
    results.push({ file: ".gitignore", status: dryRun ? "would-create" : "created" });
  } else {
    const existingGitignore = fs.readFileSync(gitignorePath, "utf8");
    const lines = existingGitignore.split(/\r?\n/).map((line) => line.trim());
    const alreadyIgnored = lines.some(
      (line) =>
        line === ".verify/artifacts/" ||
        line === ".verify/artifacts" ||
        line === ".verify/artifacts/**" ||
        line === ".verify/artifacts/*" ||
        line === "/.verify/artifacts/" ||
        line === "/.verify/artifacts" ||
        line === "/.verify/artifacts/**" ||
        line === "/.verify/artifacts/*" ||
        line === ".verify/" ||
        line === ".verify" ||
        line === "/.verify/" ||
        line === "/.verify"
    );
    if (alreadyIgnored) {
      results.push({ file: ".gitignore", status: "skipped" });
    } else {
      if (!dryRun) {
        const suffix = existingGitignore.length === 0 || existingGitignore.endsWith("\n") ? "" : "\n";
        fs.writeFileSync(gitignorePath, `${existingGitignore}${suffix}${artifactIgnoreEntry}\n`, "utf8");
      }
      results.push({ file: ".gitignore", status: dryRun ? "would-update" : "updated" });
    }
  }

  if (parsedPkg && nextScripts) {
    if (pkgChanged) {
      if (!dryRun) {
        parsedPkg.scripts = nextScripts;
        fs.writeFileSync(pkgPath, `${JSON.stringify(parsedPkg, null, 2)}\n`, "utf8");
      }
      results.push({ file: "package.json", status: dryRun ? "would-update" : "updated" });
    } else {
      results.push({ file: "package.json", status: "skipped" });
    }
  }

  const createdStarterFiles = results
    .filter(
      (r) =>
        (r.file === ".verify/feature-map.md" ||
          r.file === ".verify/boundaries.json" ||
          r.file === ".verify/runtime.mjs") &&
        (r.status === "created" || r.status === "would-create")
    )
    .map((r) => r.file);
  if (createdStarterFiles.length > 0) {
    notes.push(
      `Starter files (${createdStarterFiles.join(", ")}) are intentionally strict templates; configure them for your repo before running check-boundaries --strict-unused, check-repo, or verify:runtime.`
    );
  }

  if (jsonOut) {
    console.log(
      JSON.stringify({ targetDir, stack, dryRun, files: results, ...(notes.length > 0 ? { notes } : {}) }, null, 2)
    );
  } else {
    console.log(`potetobuild init (${stack})${dryRun ? " [dry-run]" : ""} in ${targetDir}`);
    for (const r of results) {
      console.log(`  ${r.status.padEnd(16)} ${r.file}`);
    }
    for (const note of notes) {
      console.log(`  note: ${note}`);
    }
  }
  return 0;
}

function runGitText(cwd: string, gitArgs: string[]): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync("git", gitArgs, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout, stderr: "" };
  } catch (err) {
    const e = err as { stderr?: Buffer | string };
    return {
      ok: false,
      stdout: "",
      stderr: typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") ?? "",
    };
  }
}

const GIT_LIST_MAX_BUFFER = 512 * 1024 * 1024;

function gitListOutput(cwd: string, gitArgs: string[]): Buffer {
  return execFileSync("git", gitArgs, { cwd, maxBuffer: GIT_LIST_MAX_BUFFER, stdio: ["ignore", "pipe", "pipe"] });
}

function gitPathList(cwd: string, gitArgs: string[]): string[] {
  return gitListOutput(cwd, gitArgs)
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0);
}

function parsePorcelainZ(buf: Buffer): string[] {
  const parts = buf
    .toString("utf8")
    .split("\0")
    .filter((entry) => entry.length > 0);
  const paths: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    const status = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (filePath) paths.push(filePath);
    if (status.includes("R") || status.includes("C")) {
      const origPath = parts[i + 1];
      if (origPath) paths.push(origPath);
      i++;
    }
  }
  return paths;
}

function resolveDefaultBaseRef(cwd: string): string | undefined {
  const headCheck = runGitText(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (!headCheck.ok) return undefined;

  const branchRes = runGitText(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const currentBranch = branchRes.ok ? branchRes.stdout.trim() : "";

  const candidates: string[] = [];
  const originHead = runGitText(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (originHead.ok && originHead.stdout.trim()) {
    candidates.push(originHead.stdout.trim());
  }
  candidates.push("origin/main", "origin/master", "main", "master");

  const seen = new Set<string>();
  for (const cand of candidates) {
    if (seen.has(cand)) continue;
    seen.add(cand);
    if (cand === currentBranch) continue;
    const valid = runGitText(cwd, ["rev-parse", "--verify", "--quiet", `${cand}^{commit}`]);
    if (!valid.ok) continue;
    const mb = runGitText(cwd, ["merge-base", cand, "HEAD"]);
    if (mb.ok && mb.stdout.trim().length > 0) {
      return cand;
    }
  }
  return undefined;
}

function resolveChangedFilesAndDiffs(
  cwd: string,
  baseRef: string | undefined,
  explicitFilesCsv: string | undefined,
  withDiffs = true
): { files: string[]; uncommitted: string[]; diffByFile: Record<string, DiffInput>; baseRefUsed?: string } {
  const diffByFile: Record<string, DiffInput> = {};
  let files: string[];
  let uncommitted: string[] = [];

  const insideGit = runGitText(cwd, ["rev-parse", "--is-inside-work-tree"]);
  const inGitRepo = insideGit.ok && insideGit.stdout.trim() === "true";

  const resolvedBaseRef =
    explicitFilesCsv === undefined && inGitRepo ? (baseRef ?? resolveDefaultBaseRef(cwd)) : baseRef;

  if (explicitFilesCsv !== undefined) {
    files = explicitFilesCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (resolvedBaseRef && !inGitRepo) {
      throw new Error(`--base '${resolvedBaseRef}' requires a git working tree.`);
    }
  } else {
    if (!inGitRepo) {
      throw new Error(`'${cwd}' is not a git working tree. Pass --files explicitly or run inside a git repository.`);
    }
    const collected = new Set<string>();
    if (resolvedBaseRef) {
      const verifyBase = runGitText(cwd, ["rev-parse", "--verify", "--quiet", `${resolvedBaseRef}^{commit}`]);
      if (!verifyBase.ok) {
        throw new Error(`Invalid or unavailable git base ref '${resolvedBaseRef}'.`);
      }
      for (const f of gitPathList(cwd, ["diff", "--no-renames", "--name-only", "-z", `${resolvedBaseRef}...HEAD`])) {
        collected.add(f);
      }
    }
    uncommitted = parsePorcelainZ(gitListOutput(cwd, ["status", "--porcelain", "-uall", "-z"]));
    for (const f of uncommitted) {
      collected.add(f);
    }
    files = [...collected].sort();
  }

  const hasHead = inGitRepo && runGitText(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).ok;
  if (explicitFilesCsv !== undefined && resolvedBaseRef) {
    const verifyBase = runGitText(cwd, ["rev-parse", "--verify", "--quiet", `${resolvedBaseRef}^{commit}`]);
    if (!verifyBase.ok) {
      throw new Error(`Invalid or unavailable git base ref '${resolvedBaseRef}'.`);
    }
  }

  let diffAnchor: string | undefined;
  if (inGitRepo && resolvedBaseRef) {
    const mb = hasHead ? runGitText(cwd, ["merge-base", resolvedBaseRef, "HEAD"]) : { ok: false, stdout: "" };
    diffAnchor = mb.ok && mb.stdout.trim() ? mb.stdout.trim() : resolvedBaseRef;
  } else if (inGitRepo && hasHead) {
    diffAnchor = "HEAD";
  }

  for (const file of withDiffs ? files : []) {
    if (diffAnchor) {
      const diffRes = runGitText(cwd, ["diff", "--no-renames", "--unified=3", diffAnchor, "--", file]);
      if (diffRes.ok && diffRes.stdout.trim().length > 0) {
        diffByFile[file] = { kind: "diff", content: diffRes.stdout };
        continue;
      }
    }
    if (inGitRepo) {
      const cachedRes = runGitText(cwd, ["diff", "--no-renames", "--cached", "--unified=3", "--", file]);
      if (cachedRes.ok && cachedRes.stdout.trim().length > 0) {
        diffByFile[file] = { kind: "diff", content: cachedRes.stdout };
        continue;
      }
    }
    const abs = path.resolve(cwd, file);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      diffByFile[file] = { kind: "raw", content: fs.readFileSync(abs, "utf8") };
    }
  }

  return {
    files,
    uncommitted,
    diffByFile,
    ...(resolvedBaseRef ? { baseRefUsed: resolvedBaseRef } : {}),
  };
}

function cmdCheckDoors(args: string[]): number {
  const schema = SCHEMAS["check-doors"]!;
  const flags = parseCommandArgs(args, schema);
  if (flags.help) {
    console.log(schema.usage);
    return 0;
  }

  const cwd = path.resolve(flags.values.cwd ?? ".");
  const configPath = path.resolve(cwd, flags.values.config ?? ".verify/one-way-doors.yml");
  const jsonOut = flags.booleans.has("json");

  if (!fs.existsSync(configPath)) {
    console.error(`Missing one-way-doors config at ${configPath}`);
    return 1;
  }

  const config = parseOneWayDoorsConfig(fs.readFileSync(configPath, "utf8"));
  const { files, diffByFile, baseRefUsed } = resolveChangedFilesAndDiffs(
    cwd,
    flags.values.base,
    flags.values.files
  );
  const result = evaluateOneWayDoors(config, files, diffByFile);

  if (jsonOut) {
    console.log(JSON.stringify({ ...result, ...(baseRefUsed ? { baseRef: baseRefUsed } : {}) }, null, 2));
  } else {
    const baseNote = baseRefUsed ? `, base: ${baseRefUsed}` : "";
    console.log(`Door classification: ${result.classification} (checked ${result.checkedFiles} files${baseNote})`);
    for (const m of result.matches) {
      console.log(`  [${m.ruleId}] ${m.file} (${m.matchedBy}): ${m.description}`);
    }
  }

  return result.classification === "HUMAN_REVIEW_REQUIRED" ? 2 : 0;
}

function countRevisions(cwd: string, range: string): number {
  const res = runGitText(cwd, ["rev-list", "--count", range]);
  const count = res.ok ? Number.parseInt(res.stdout.trim(), 10) : 0;
  return Number.isNaN(count) ? 0 : count;
}

function isTipOnBaseMainline(cwd: string, baseRef: string, commitsBehind: number): boolean {
  const head = runGitText(cwd, ["rev-parse", "HEAD"]).stdout.trim();
  const mainline = gitListOutput(cwd, ["rev-list", "--first-parent", `--max-count=${commitsBehind + 1}`, baseRef]);
  return mainline.toString("utf8").split("\n").includes(head);
}

function branchNamedBy(cwd: string, ref: string | undefined): string | null {
  if (ref === undefined || !isValidBranch(ref)) return null;
  if (runGitText(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${ref}`]).ok) return ref;
  if (ref.includes("/") && runGitText(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/${ref}`]).ok) {
    return ref.slice(ref.indexOf("/") + 1);
  }
  return null;
}

/**
 * Gather the git facts `status` classifies from `root` (a work tree's top level, or any non-git directory).
 * `withDiffs` adds the per-file diffs the one-way-door check needs, which only a bootstrapped repo uses.
 * The default branch is the branch `--base` names, else `origin/HEAD`, `main`, or `master`; it stays null
 * when none of those exist rather than assuming the current branch.
 */
function collectGitStatusFacts(
  root: string,
  baseArg: string | undefined,
  withDiffs: boolean
): { git: RepoGitFacts; workFiles: string[]; diffByFile: Record<string, DiffInput> } {
  const insideGit = runGitText(root, ["rev-parse", "--is-inside-work-tree"]);
  if (!insideGit.ok || insideGit.stdout.trim() !== "true") {
    if (baseArg !== undefined) {
      throw new Error(`--base '${baseArg}' requires a git working tree.`);
    }
    return {
      git: {
        isGitRepo: false,
        hasCommits: false,
        branch: null,
        defaultBranch: null,
        baseRef: null,
        linkedWorktree: false,
        upstreamGone: false,
        uncommittedFiles: 0,
        commitsAhead: 0,
        commitsBehind: 0,
        workInBase: false,
        tipOnBaseMainline: false,
      },
      workFiles: [],
      diffByFile: {},
    };
  }

  const hasCommits = runGitText(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).ok;
  const branchRes = runGitText(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = branchRes.ok && branchRes.stdout.trim() ? branchRes.stdout.trim() : null;

  const gitDir = runGitText(root, ["rev-parse", "--git-dir"]);
  const commonDir = runGitText(root, ["rev-parse", "--git-common-dir"]);
  const linkedWorktree =
    gitDir.ok && commonDir.ok && path.resolve(root, gitDir.stdout.trim()) !== path.resolve(root, commonDir.stdout.trim());

  const upstreamTrack =
    branch === null ? "" : runGitText(root, ["for-each-ref", "--format=%(upstream:track)", `refs/heads/${branch}`]).stdout;

  const { files, uncommitted, diffByFile, baseRefUsed } = resolveChangedFilesAndDiffs(root, baseArg, undefined, withDiffs);
  const baseRef = baseRefUsed ?? null;
  const comparable = baseRef !== null && hasCommits;
  const commitsAhead = comparable ? countRevisions(root, `${baseRef}..HEAD`) : 0;
  const commitsBehind = comparable ? countRevisions(root, `HEAD..${baseRef}`) : 0;

  let workInBase = false;
  if (comparable && commitsAhead > 0) {
    const branchChanges = gitPathList(root, ["diff", "--no-renames", "--name-only", "-z", `${baseRef}...HEAD`]);
    const differsFromBase = new Set(gitPathList(root, ["diff", "--no-renames", "--name-only", "-z", baseRef, "HEAD"]));
    workInBase = branchChanges.length > 0 && branchChanges.every((file) => !differsFromBase.has(file));
  }

  return {
    git: {
      isGitRepo: true,
      hasCommits,
      branch,
      defaultBranch: branchNamedBy(root, baseArg) ?? detectKnownDefaultBranch(root),
      baseRef,
      linkedWorktree,
      upstreamGone: upstreamTrack.includes("[gone]"),
      uncommittedFiles: new Set(uncommitted.filter((file) => !isProofArtifactPath(file))).size,
      commitsAhead,
      commitsBehind,
      workInBase,
      tipOnBaseMainline: comparable && isTipOnBaseMainline(root, baseRef, commitsBehind),
    },
    workFiles: files.filter((file) => !isProofArtifactPath(file)),
    diffByFile,
  };
}

function cmdStatus(args: string[]): number {
  const schema = SCHEMAS.status!;
  const flags = parseCommandArgs(args, schema);
  if (flags.help) {
    console.log(schema.usage);
    return 0;
  }

  const dir = path.resolve(flags.positional[0] ?? ".");
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    console.error(`'${dir}' is not a directory.`);
    return 1;
  }

  const toplevel = runGitText(dir, ["rev-parse", "--show-toplevel"]);
  const root = toplevel.ok && toplevel.stdout.trim() ? path.resolve(toplevel.stdout.trim()) : dir;
  const files = readRepoFileFacts(root);
  const { git, workFiles, diffByFile } = collectGitStatusFacts(root, flags.values.base, files.hasVerifyDir);
  const hasWork = git.isGitRepo && (git.uncommittedFiles > 0 || git.commitsAhead > 0);

  const doorsConfigPath = path.join(root, ".verify", "one-way-doors.yml");
  let doors: DoorEvaluationResult | null = null;
  let doorsError: string | null = null;
  if (files.hasVerifyDir && git.isGitRepo && workFiles.length > 0) {
    if (!fs.existsSync(doorsConfigPath)) {
      doorsError = "`.verify/one-way-doors.yml` is missing";
    } else {
      try {
        doors = evaluateOneWayDoors(parseOneWayDoorsConfig(fs.readFileSync(doorsConfigPath, "utf8")), workFiles, diffByFile);
      } catch (err) {
        doorsError = `\`.verify/one-way-doors.yml\` could not be read (${err instanceof Error ? err.message : String(err)})`;
      }
    }
  }

  const status = classifyRepoStatus({
    files,
    git,
    proof: readProofFacts(root, files.hasVerifyDir && hasWork ? computeWorkTreeFingerprint(root) : null),
    doors,
    doorsError,
    upgrade: readUpgradeFacts(root, readCliVersion()),
  });

  if (flags.booleans.has("json")) {
    console.log(JSON.stringify({ dir: root, ...status }, null, 2));
  } else {
    console.log(`potetobuild status for ${root}\n\n${renderRepoStatusText(status)}`);
  }
  return 0;
}

function cmdCheckBoundaries(args: string[]): number {
  const schema = SCHEMAS["check-boundaries"]!;
  const flags = parseCommandArgs(args, schema);
  if (flags.help) {
    console.log(schema.usage);
    return 0;
  }

  const dir = path.resolve(flags.positional[0] ?? ".");
  const configPath = path.resolve(dir, flags.values.config ?? ".verify/boundaries.json");
  const jsonOut = flags.booleans.has("json");
  const strictUnused = flags.booleans.has("strict-unused");

  if (!fs.existsSync(configPath)) {
    console.error(`Missing boundaries config at ${configPath}`);
    return 1;
  }

  const config = parseBoundariesConfig(fs.readFileSync(configPath, "utf8"));
  const report = checkBoundariesWithReport(dir, config);
  const failed = report.violations.length > 0 || (strictUnused && report.warnings.length > 0);

  if (jsonOut) {
    console.log(JSON.stringify({ valid: !failed, ...report }, null, 2));
  } else {
    for (const w of report.warnings) {
      console.warn(`Warning: ${w}`);
    }
    if (report.violations.length === 0 && !(strictUnused && report.warnings.length > 0)) {
      console.log(`Boundaries check passed (${config.rules.length} rules, ${report.checkedFiles} files).`);
    } else {
      if (report.violations.length > 0) {
        console.error(`Found ${report.violations.length} boundary violation(s):`);
        for (const v of report.violations) {
          console.error(`  ${v.file}:${v.line} [${v.ruleId}] ${v.message} ('${v.specifier}' -> '${v.resolvedTarget}')`);
        }
      }
      if (strictUnused && report.warnings.length > 0) {
        console.error(
          "Boundaries check failed (--strict-unused): one or more boundary rules or disallow patterns matched 0 files."
        );
      }
    }
  }

  return failed ? 1 : 0;
}

function cmdCheckRepo(args: string[]): number {
  const schema = SCHEMAS["check-repo"]!;
  const flags = parseCommandArgs(args, schema);
  if (flags.help) {
    console.log(schema.usage);
    return 0;
  }

  const dir = path.resolve(flags.positional[0] ?? ".");
  const jsonOut = flags.booleans.has("json");
  const result = checkRepoStructure(dir);

  if (jsonOut) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.valid) {
    console.log(`Repo structure valid (${result.checked.join(", ")}).`);
  } else {
    console.error("Repo structure check failed:");
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
  }

  return result.valid ? 0 : 1;
}

function cmdProofSummary(args: string[]): number {
  const schema = SCHEMAS["proof-summary"]!;
  const flags = parseCommandArgs(args, schema);
  if (flags.help) {
    console.log(schema.usage);
    return 0;
  }

  const runDirArg = flags.values["run-dir"] ?? flags.positional[0];
  const jsonOut = flags.booleans.has("json");

  if (!runDirArg) {
    console.error(`Usage: ${schema.usage}`);
    return 1;
  }

  const runDir = path.resolve(runDirArg);
  const proofJsonPath = path.join(runDir, "proof.json");
  if (!fs.existsSync(proofJsonPath)) {
    console.error(`Missing proof.json at ${proofJsonPath}`);
    return 1;
  }

  const bundle = JSON.parse(fs.readFileSync(proofJsonPath, "utf8")) as ProofBundle;
  const errors = validateProofBundle(bundle, runDir);
  if (errors.length > 0) {
    console.error("Proof bundle validation failed:");
    for (const e of errors) console.error(`  - ${e}`);
    return 1;
  }

  const md = renderProofMarkdown(bundle);
  const proofMdPath = path.join(runDir, "proof.md");
  fs.writeFileSync(proofMdPath, md, "utf8");

  if (jsonOut) {
    console.log(JSON.stringify({ valid: true, proofMdPath, bundle }, null, 2));
  } else {
    console.log(md);
  }

  return bundle.overallStatus === "PASS" ? 0 : 1;
}

function cmdInstallSkills(args: string[]): number {
  const schema = SCHEMAS["install-skills"]!;
  const flags = parseCommandArgs(args, schema);
  if (flags.help) {
    console.log(schema.usage);
    return 0;
  }

  const targetRaw = flags.values.target ?? "all";
  if (targetRaw !== "claude" && targetRaw !== "antigravity" && targetRaw !== "cursor" && targetRaw !== "all") {
    console.error(`Invalid --target '${targetRaw}'. Use claude, antigravity, cursor, or all.`);
    return 1;
  }

  const homeDir = path.resolve(flags.values.home ?? os.homedir());
  const dryRun = flags.booleans.has("dry-run");
  const uninstall = flags.booleans.has("uninstall");
  const jsonOut = flags.booleans.has("json");
  const sourceSkillsDir = path.join(getPackageRoot(), "skills");

  const result = installSkills({
    sourceSkillsDir,
    homeDir,
    target: targetRaw as SkillTargetName,
    dryRun,
    uninstall,
  });

  if (jsonOut) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Skills (${result.skills.join(", ")}) -> target=${targetRaw}${dryRun ? " [dry-run]" : ""}`);
    for (const a of result.actions) {
      console.log(`  ${a.status.padEnd(13)} [${a.target}] ${a.destPath}`);
    }
  }
  return 0;
}

function runCmd(cmd: string, args: string[], cwd: string): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout: stdout.trim(), stderr: "" };
  } catch (err) {
    const e = err as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
    const stdout = typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? "";
    const stderr = typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") ?? e.message ?? "";
    return { ok: false, stdout: stdout.trim(), stderr: stderr.trim() };
  }
}

function findExistingAncestor(targetDir: string): string {
  let current = path.resolve(targetDir);
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function cmdInitRepo(args: string[]): number {
  const schema = SCHEMAS["init-repo"]!;
  const flags = parseCommandArgs(args, schema);
  if (flags.help) {
    console.log(schema.usage);
    return 0;
  }

  const targetDir = path.resolve(flags.positional[0] ?? process.cwd());
  const repoName = validateRepoName(flags.values.name ?? path.basename(targetDir));
  const owner = flags.values.owner?.trim();
  const noGithub = flags.booleans.has("no-github");
  const dryRun = flags.booleans.has("dry-run");
  const force = flags.booleans.has("force");
  const jsonOut = flags.booleans.has("json");

  const dirExists = fs.existsSync(targetDir);
  const probeDir = dirExists ? targetDir : findExistingAncestor(targetDir);
  const topLevelCheck = fs.existsSync(probeDir)
    ? runCmd("git", ["rev-parse", "--show-toplevel"], probeDir)
    : { ok: false, stdout: "", stderr: "" };
  const isGitRepoHere =
    topLevelCheck.ok &&
    dirExists &&
    fs.realpathSync(topLevelCheck.stdout) === fs.realpathSync(targetDir);

  if (topLevelCheck.ok && !isGitRepoHere) {
    throw new Error(
      `Refusing to initialize a nested git repository inside existing repository '${topLevelCheck.stdout}'.`
    );
  }

  const BASELINE_FILES = [".gitignore", "AGENTS.md", "CLAUDE.md"] as const;
  const baselineSet = new Set<string>(BASELINE_FILES);

  let preExistingHasHead = false;
  let preExistingBranch = "main";
  let preExistingClean = true;
  let preExistingBaselineDirty = false;

  if (isGitRepoHere) {
    preExistingHasHead = runCmd("git", ["rev-parse", "--verify", "HEAD"], targetDir).ok;
    const symBranch = runCmd("git", ["symbolic-ref", "--short", "HEAD"], targetDir);
    if (symBranch.ok && symBranch.stdout.length > 0) {
      preExistingBranch = symBranch.stdout;
    } else if (preExistingHasHead) {
      const revBranch = runCmd("git", ["rev-parse", "--abbrev-ref", "HEAD"], targetDir);
      if (revBranch.ok && revBranch.stdout.length > 0) {
        preExistingBranch = revBranch.stdout;
      }
    }

    if (preExistingHasHead && preExistingBranch !== "main") {
      throw new Error(
        `Refusing to run init-repo on branch '${preExistingBranch}'. Switch to 'main' first.`
      );
    }

    const preStaged = runCmd("git", ["diff", "--cached", "--name-only"], targetDir);
    if (preStaged.ok && preStaged.stdout.length > 0) {
      const stagedFiles = preStaged.stdout.split("\n").map((f) => f.trim()).filter(Boolean);
      const unrelated = stagedFiles.filter((f) => !baselineSet.has(f));
      if (unrelated.length > 0) {
        throw new Error(
          `Refusing to run init-repo: unrelated files are already staged (${unrelated.join(", ")}). Unstage or commit them first.`
        );
      }
    }

    const preStatus = runCmd("git", ["status", "--porcelain"], targetDir);
    preExistingClean = preStatus.ok && preStatus.stdout.length === 0;
    const preBaselineStatus = runCmd("git", ["status", "--porcelain", "--", ...BASELINE_FILES], targetDir);
    preExistingBaselineDirty = preBaselineStatus.ok && preBaselineStatus.stdout.length > 0;
  }

  if (!noGithub && !dryRun) {
    const ghAuth = runCmd("gh", ["auth", "status"], probeDir);
    if (!ghAuth.ok) {
      throw new Error(
        `gh CLI is not authenticated (${ghAuth.stderr || "gh auth status failed"}). Run 'gh auth login' or re-run with '--no-github'.`
      );
    }
  }

  const filesResult = scaffoldBaselineRepoFiles(targetDir, { dryRun, force, repoName });

  let gitInitialized: "initialized" | "already-initialized" | "would-init" = isGitRepoHere
    ? "already-initialized"
    : dryRun
      ? "would-init"
      : "initialized";
  let gitBranch = isGitRepoHere ? (preExistingHasHead ? preExistingBranch : "main") : "main";
  let gitCommitted: "committed" | "nothing-to-commit" | "would-commit" = "nothing-to-commit";
  let gitClean = isGitRepoHere ? preExistingClean : true;

  if (!dryRun) {
    if (!isGitRepoHere) {
      const initRes = runCmd("git", ["init", "-b", "main"], targetDir);
      if (!initRes.ok) {
        throw new Error(`git init failed: ${initRes.stderr}`);
      }
      gitInitialized = "initialized";
    } else if (!preExistingHasHead && preExistingBranch !== "main") {
      const renameRes = runCmd("git", ["symbolic-ref", "HEAD", "refs/heads/main"], targetDir);
      if (!renameRes.ok) {
        throw new Error(`Failed to set unborn branch to main: ${renameRes.stderr}`);
      }
    }

    const symAfter = runCmd("git", ["symbolic-ref", "--short", "HEAD"], targetDir);
    if (symAfter.ok && symAfter.stdout.length > 0) {
      gitBranch = symAfter.stdout;
    }

    const baselineFiles = BASELINE_FILES.filter((f) => fs.existsSync(path.join(targetDir, f)));
    if (baselineFiles.length > 0) {
      const addRes = runCmd("git", ["add", "--", ...baselineFiles], targetDir);
      if (!addRes.ok) {
        throw new Error(`git add failed: ${addRes.stderr}`);
      }
    }

    const stagedRes =
      baselineFiles.length > 0
        ? runCmd("git", ["diff", "--cached", "--name-only", "--", ...baselineFiles], targetDir)
        : { ok: true, stdout: "", stderr: "" };
    const hasStaged = stagedRes.ok && stagedRes.stdout.length > 0;
    const hasHead = runCmd("git", ["rev-parse", "--verify", "HEAD"], targetDir).ok;

    if (hasStaged) {
      const commitRes = runCmd(
        "git",
        ["commit", "-m", "chore: initialize repository baseline", "--only", "--", ...baselineFiles],
        targetDir
      );
      if (!commitRes.ok) {
        throw new Error(`git commit failed: ${commitRes.stderr}`);
      }
      gitCommitted = "committed";
    } else if (!hasHead) {
      const commitRes = runCmd("git", ["commit", "--allow-empty", "-m", "chore: initialize repository baseline"], targetDir);
      if (!commitRes.ok) {
        throw new Error(`git commit failed: ${commitRes.stderr}`);
      }
      gitCommitted = "committed";
    } else {
      gitCommitted = "nothing-to-commit";
    }

    const statusRes = runCmd("git", ["status", "--porcelain"], targetDir);
    gitClean = statusRes.ok && statusRes.stdout.length === 0;
  } else {
    const wouldWriteBaseline = filesResult.actions.some(
      (a) => a.status === "would-create" || a.status === "would-update"
    );
    gitCommitted =
      wouldWriteBaseline || preExistingBaselineDirty || !preExistingHasHead
        ? "would-commit"
        : "nothing-to-commit";
  }

  let githubStatus: "skipped" | "created-private" | "pushed-origin" | "would-create-private" | "would-push-origin" = "skipped";
  let githubUrl: string | null = null;
  let labelStatus: "skipped" | "ensured" | "would-ensure" = "skipped";

  if (!noGithub) {
    const originCheck = isGitRepoHere || !dryRun
      ? runCmd("git", ["remote", "get-url", "origin"], targetDir)
      : { ok: false, stdout: "", stderr: "" };
    const hasOrigin = originCheck.ok && originCheck.stdout.length > 0;

    if (dryRun) {
      githubStatus = hasOrigin ? "would-push-origin" : "would-create-private";
      githubUrl = hasOrigin ? originCheck.stdout : null;
      labelStatus = "would-ensure";
    } else {
      if (!hasOrigin) {
        const repoSlug = owner ? `${owner}/${repoName}` : repoName;
        const createRes = runCmd(
          "gh",
          ["repo", "create", repoSlug, "--private", "--source=.", "--remote=origin", "--push"],
          targetDir
        );
        if (!createRes.ok) {
          throw new Error(`gh repo create failed: ${createRes.stderr}`);
        }
        githubStatus = "created-private";
      } else {
        const pushRes = runCmd("git", ["push", "-u", "origin", gitBranch], targetDir);
        if (!pushRes.ok) {
          throw new Error(`git push failed: ${pushRes.stderr}`);
        }
        githubStatus = "pushed-origin";
      }

      const urlRes = runCmd("git", ["remote", "get-url", "origin"], targetDir);
      githubUrl = urlRes.ok && urlRes.stdout.length > 0 ? urlRes.stdout : null;

      const labelArgs = [
        "label",
        "create",
        ONE_WAY_DOOR_LABEL.name,
        "--color",
        ONE_WAY_DOOR_LABEL.color,
        "--description",
        ONE_WAY_DOOR_LABEL.description,
        "--force",
      ];
      const ghSlug = githubUrl ? parseGitHubRepoSlug(githubUrl) : null;
      if (ghSlug) {
        labelArgs.push("--repo", ghSlug);
      } else if (owner) {
        labelArgs.push("--repo", `${owner}/${repoName}`);
      }

      const labelRes = runCmd("gh", labelArgs, targetDir);
      if (!labelRes.ok) {
        throw new Error(`gh label create failed: ${labelRes.stderr}`);
      }
      labelStatus = "ensured";
    }
  }

  const payload = {
    targetDir,
    repoName,
    dryRun,
    files: filesResult.actions,
    git: {
      initialized: gitInitialized,
      branch: gitBranch,
      committed: gitCommitted,
      clean: gitClean,
    },
    github: {
      status: githubStatus,
      url: githubUrl,
      label: ONE_WAY_DOOR_LABEL.name,
      labelStatus,
    },
  };

  if (jsonOut) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(`Initialized repo '${repoName}' at ${targetDir}${dryRun ? " [dry-run]" : ""}`);
    for (const a of filesResult.actions) {
      console.log(`  ${a.status.padEnd(13)} ${a.file}`);
    }
    console.log(`  git: ${gitInitialized}, branch=${gitBranch}, ${gitCommitted}, clean=${gitClean}`);
    if (noGithub) {
      console.log("  github: skipped (--no-github)");
    } else {
      console.log(`  github: ${githubStatus}${githubUrl ? ` (${githubUrl})` : ""}, label=${ONE_WAY_DOOR_LABEL.name} (${labelStatus})`);
    }
  }

  return 0;
}

function printHelp(): void {
  console.log(`potetobuild <command>

Commands:
  init [dir]             Scaffold .verify/ configs, CI gate, PR template, and lean AGENTS.md
  init-repo [dir]        Initialize a fresh repo baseline (.gitignore, AGENTS.md, CLAUDE.md, git, private GitHub repo)
  check-doors            Classify changed files as TWO_WAY_DOOR (0) or HUMAN_REVIEW_REQUIRED (2)
  check-boundaries [dir] Enforce directional import boundaries from .verify/boundaries.json
  check-repo [dir]       Verify repo structure, feature map, one-way doors, and opt-in skills
  proof-summary          Validate proof.json artifacts and render proof.md
  status [dir]           Report the repo's workflow stage and the single recommended next step
  install-skills         Symlink opt-in skills to claude, antigravity, cursor, or all
`);
}

/**
 * Execute the potetobuild CLI with the provided arguments and return the process exit code.
 */
export function runCli(argv: string[]): number {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return 0;
  }

  try {
    switch (command) {
      case "init":
        return cmdInit(rest);
      case "init-repo":
        return cmdInitRepo(rest);
      case "check-doors":
        return cmdCheckDoors(rest);
      case "check-boundaries":
        return cmdCheckBoundaries(rest);
      case "check-repo":
        return cmdCheckRepo(rest);
      case "proof-summary":
        return cmdProofSummary(rest);
      case "status":
        return cmdStatus(rest);
      case "install-skills":
        return cmdInstallSkills(rest);
      default:
        console.error(`Unknown command '${command}'.`);
        printHelp();
        return 1;
    }
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

function isDirectEntrypoint(): boolean {
  if (typeof process.argv[1] !== "string") {
    return false;
  }
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntrypoint()) {
  process.exitCode = runCli(process.argv.slice(2));
}
