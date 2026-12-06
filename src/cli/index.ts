#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkBoundariesInDir, parseBoundariesConfig } from "../core/boundaries.js";
import { type DiffInput, evaluateOneWayDoors, parseOneWayDoorsConfig } from "../core/doors.js";
import { type ProofBundle, renderProofMarkdown, validateProofBundle } from "../core/proof.js";
import { checkRepoStructure } from "../core/repo-check.js";
import { installSkills, type SkillTargetName } from "../core/skills.js";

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
  "check-doors": {
    name: "check-doors",
    usage: "potetobuild check-doors [--base <ref>] [--files <csv>] [--config <path>] [--cwd <dir>] [--json]",
    valueFlags: ["base", "files", "config", "cwd"],
    boolFlags: ["json"],
    maxPositional: 0,
  },
  "check-boundaries": {
    name: "check-boundaries",
    usage: "potetobuild check-boundaries [dir] [--config <path>] [--json]",
    valueFlags: ["config"],
    boolFlags: ["json"],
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
    description: Destructive SQL statements require human approval
    paths:
      - "**/*.sql"
      - "src/**/*.{ts,tsx,js,mjs}"
    contentPatterns:
      - "DROP\\\\s+TABLE"
      - "TRUNCATE\\\\s+TABLE"
    action: require_human_review
  - id: billing-auth-deploy
    description: Auth, billing, outbound sends, and CI/deploy config are one-way doors
    paths:
      - "**/*stripe*"
      - "**/*billing*"
      - ".github/workflows/**"
      - "vercel.json"
    action: require_human_review
`;
}

function buildStarterFeatureMap(stack: StackKind): string {
  if (stack === "nextjs") {
    return `# Feature Map

## Feature: Primary App Route
- **Reach:** Start the dev/preview server and navigate to \`/\` in headless Chromium.
- **Proof:** Page responds HTTP 200 with zero uncaught console errors and primary interactive controls respond as specified.
`;
  }
  return `# Feature Map

## Feature: Core Execution Smoke Check
- **Reach:** Run \`npm run verify:runtime\` from the repository root.
- **Proof:** Exercised end-to-end execution produces non-empty verification artifacts in \`.verify/artifacts/latest/\`.
`;
}

function buildStarterRuntimeScript(): string {
  return `import fs from "node:fs";
import path from "node:path";

const runId = new Date().toISOString().replace(/[:.]/g, "-");
const runDir = path.resolve(".verify/artifacts", runId);
fs.mkdirSync(runDir, { recursive: true });

const logPath = path.join(runDir, "runtime.log");
fs.writeFileSync(logPath, "Replace this starter runtime script with real Playwright/HTTP/CLI checks from .verify/feature-map.md.\\n", "utf8");

const bundle = {
  version: 1,
  runId,
  timestamp: new Date().toISOString(),
  repoName: path.basename(process.cwd()),
  overallStatus: "PASS",
  checks: [
    {
      id: "starter-smoke",
      name: "Starter runtime harness initialized",
      kind: "runtime",
      status: "PASS",
      details: "Artifact log written; extend .verify/runtime.mjs to drive .verify/feature-map.md flows.",
    },
  ],
  artifacts: [{ label: "Runtime log", path: "runtime.log", kind: "log" }],
};

fs.writeFileSync(path.join(runDir, "proof.json"), JSON.stringify(bundle, null, 2) + "\\n", "utf8");
console.log("Starter proof bundle written to", runDir);
`;
}

function writeFileWithPolicy(
  absPath: string,
  content: string,
  options: { dryRun: boolean; force: boolean }
): "created" | "overwritten" | "skipped" {
  const exists = fs.existsSync(absPath);
  if (exists && !options.force) {
    return "skipped";
  }
  if (!options.dryRun) {
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  return exists ? "overwritten" : "created";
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
  const ciTemplate = fs.readFileSync(
    path.join(pkgRoot, "templates", "github", "potetobuild-ci.yml"),
    "utf8"
  );

  const planned: Array<{ relPath: string; content: string }> = [
    { relPath: ".verify/boundaries.json", content: `${buildStarterBoundaries(stack)}\n` },
    { relPath: ".verify/one-way-doors.yml", content: buildStarterDoors() },
    { relPath: ".verify/feature-map.md", content: buildStarterFeatureMap(stack) },
    { relPath: ".verify/runtime.mjs", content: buildStarterRuntimeScript() },
    { relPath: ".github/pull_request_template.md", content: prTemplate },
    { relPath: ".github/workflows/potetobuild-ci.yml", content: ciTemplate },
    { relPath: "AGENTS.md", content: agentsTemplate },
    { relPath: "CLAUDE.md", content: "@AGENTS.md\n" },
  ];

  if (stack === "nextjs") {
    const eslintTemplate = fs.readFileSync(
      path.join(pkgRoot, "templates", "nextjs", "eslint.potetobuild.mjs"),
      "utf8"
    );
    planned.push({ relPath: "eslint.potetobuild.mjs", content: eslintTemplate });
  } else if (stack === "node") {
    const eslintTemplate = fs.readFileSync(
      path.join(pkgRoot, "templates", "node", "eslint.potetobuild.mjs"),
      "utf8"
    );
    planned.push({ relPath: "eslint.potetobuild.mjs", content: eslintTemplate });
  }

  const pkgPath = path.join(targetDir, "package.json");
  let parsedPkg: (Record<string, unknown> & { scripts?: Record<string, string> }) | null = null;
  let nextScripts: Record<string, string> | null = null;
  let pkgChanged = false;
  if ((stack === "nextjs" || stack === "node") && fs.existsSync(pkgPath)) {
    const rawPkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as unknown;
    if (!rawPkg || typeof rawPkg !== "object" || Array.isArray(rawPkg)) {
      throw new Error(`Invalid package.json at ${pkgPath}: expected a JSON object.`);
    }
    parsedPkg = rawPkg as Record<string, unknown> & { scripts?: Record<string, string> };
    if (parsedPkg.scripts !== undefined && (typeof parsedPkg.scripts !== "object" || parsedPkg.scripts === null || Array.isArray(parsedPkg.scripts))) {
      throw new Error(`Invalid package.json at ${pkgPath}: 'scripts' must be an object.`);
    }
    const existingScripts = parsedPkg.scripts ?? {};
    const desiredScripts: Record<string, string> = {
      "check:doors": "potetobuild check-doors",
      "check:boundaries": "potetobuild check-boundaries .",
      "check:repo": "potetobuild check-repo .",
      "verify:runtime": "node .verify/runtime.mjs",
      "verify:static": "npm run check:repo && npm run check:boundaries",
    };

    nextScripts = { ...existingScripts };
    for (const [key, cmd] of Object.entries(desiredScripts)) {
      if (nextScripts[key] === undefined || (force && nextScripts[key] !== cmd)) {
        nextScripts[key] = cmd;
        pkgChanged = true;
      }
    }
  }

  const results: Array<{ file: string; status: "created" | "overwritten" | "updated" | "would-update" | "skipped" }> =
    planned.map((entry) => ({
      file: entry.relPath,
      status: writeFileWithPolicy(path.join(targetDir, entry.relPath), entry.content, { dryRun, force }),
    }));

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

  if (jsonOut) {
    console.log(JSON.stringify({ targetDir, stack, dryRun, files: results }, null, 2));
  } else {
    console.log(`potetobuild init (${stack})${dryRun ? " [dry-run]" : ""} in ${targetDir}`);
    for (const r of results) {
      console.log(`  ${r.status.padEnd(11)} ${r.file}`);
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

function resolveChangedFilesAndDiffs(
  cwd: string,
  baseRef: string | undefined,
  explicitFilesCsv: string | undefined
): { files: string[]; diffByFile: Record<string, DiffInput> } {
  const diffByFile: Record<string, DiffInput> = {};
  let files: string[];

  const insideGit = runGitText(cwd, ["rev-parse", "--is-inside-work-tree"]);
  const inGitRepo = insideGit.ok && insideGit.stdout.trim() === "true";

  if (explicitFilesCsv !== undefined) {
    files = explicitFilesCsv
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (baseRef && !inGitRepo) {
      throw new Error(`--base '${baseRef}' requires a git working tree.`);
    }
  } else {
    if (!inGitRepo) {
      throw new Error(`'${cwd}' is not a git working tree. Pass --files explicitly or run inside a git repository.`);
    }
    const collected = new Set<string>();
    if (baseRef) {
      const verifyBase = runGitText(cwd, ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]);
      if (!verifyBase.ok) {
        throw new Error(`Invalid or unavailable git base ref '${baseRef}'.`);
      }
      const committedBuf = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", `${baseRef}...HEAD`], {
        cwd,
      });
      for (const f of committedBuf.toString("utf8").split("\0")) {
        if (f) collected.add(f);
      }
    }
    const porcelainBuf = execFileSync("git", ["status", "--porcelain", "-uall", "-z"], {
      cwd,
    });
    for (const f of parsePorcelainZ(porcelainBuf)) {
      collected.add(f);
    }
    files = [...collected].sort();
  }

  const hasHead = inGitRepo && runGitText(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).ok;
  if (explicitFilesCsv !== undefined && baseRef) {
    const verifyBase = runGitText(cwd, ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]);
    if (!verifyBase.ok) {
      throw new Error(`Invalid or unavailable git base ref '${baseRef}'.`);
    }
  }

  for (const file of files) {
    if (inGitRepo && (baseRef || hasHead)) {
      const targetRef = baseRef ?? "HEAD";
      const diffRes = runGitText(cwd, ["diff", "--no-renames", "--unified=0", targetRef, "--", file]);
      if (diffRes.ok && diffRes.stdout.trim().length > 0) {
        diffByFile[file] = { kind: "diff", content: diffRes.stdout };
        continue;
      }
    }
    if (inGitRepo) {
      const cachedRes = runGitText(cwd, ["diff", "--no-renames", "--cached", "--unified=0", "--", file]);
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

  return { files, diffByFile };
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
  const { files, diffByFile } = resolveChangedFilesAndDiffs(cwd, flags.values.base, flags.values.files);
  const result = evaluateOneWayDoors(config, files, diffByFile);

  if (jsonOut) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`Door classification: ${result.classification} (checked ${result.checkedFiles} files)`);
    for (const m of result.matches) {
      console.log(`  [${m.ruleId}] ${m.file} (${m.matchedBy}): ${m.description}`);
    }
  }

  return result.classification === "HUMAN_REVIEW_REQUIRED" ? 2 : 0;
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

  if (!fs.existsSync(configPath)) {
    console.error(`Missing boundaries config at ${configPath}`);
    return 1;
  }

  const config = parseBoundariesConfig(fs.readFileSync(configPath, "utf8"));
  const violations = checkBoundariesInDir(dir, config);

  if (jsonOut) {
    console.log(JSON.stringify({ valid: violations.length === 0, violations }, null, 2));
  } else if (violations.length === 0) {
    console.log(`Boundaries check passed (${config.rules.length} rules).`);
  } else {
    console.error(`Found ${violations.length} boundary violation(s):`);
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.ruleId}] ${v.message} ('${v.specifier}' -> '${v.resolvedTarget}')`);
    }
  }

  return violations.length === 0 ? 0 : 1;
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

function printHelp(): void {
  console.log(`potetobuild <command>

Commands:
  init [dir]             Scaffold .verify/ configs, CI gate, PR template, and lean AGENTS.md
  check-doors            Classify changed files as TWO_WAY_DOOR (0) or HUMAN_REVIEW_REQUIRED (2)
  check-boundaries [dir] Enforce directional import boundaries from .verify/boundaries.json
  check-repo [dir]       Verify repo structure, feature map, one-way doors, and opt-in skills
  proof-summary          Validate proof.json artifacts and render proof.md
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
      case "check-doors":
        return cmdCheckDoors(rest);
      case "check-boundaries":
        return cmdCheckBoundaries(rest);
      case "check-repo":
        return cmdCheckRepo(rest);
      case "proof-summary":
        return cmdProofSummary(rest);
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
