import fs from "node:fs";
import path from "node:path";

export type UpgradeGapId =
  | "potetobuild-version"
  | "runtime-env-guard"
  | "runtime-flow-filter"
  | "nextjs-typegen"
  | "ci-pre-install-guard";

export interface UpgradeGap {
  id: UpgradeGapId;
  message: string;
}

export interface UpgradeFacts {
  currentCliVersion: string | null;
  repoDependencySpec: string | null;
  installedVersion: string | null;
  needsUpgrade: boolean;
  gaps: UpgradeGap[];
}

type SemverTuple = [number, number, number];

interface PackageJson {
  name?: unknown;
  version?: unknown;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  scripts?: Record<string, unknown>;
}

const SEMVER_RE = /^\s*(?:semver:)?\s*(?:[\^~]|[<>]=?|=)?\s*v?(\d+)\.(\d+)\.(\d+)/;
const NEXT_RANGE_RE = /^\s*(?:[\^~]|[<>]=?|=)?\s*v?(\d+)(?:\.(\d+))?/;
const CI_GUARD_STEP = "Guard dependency and CI one-way doors";
const CI_GUARD_DIFF_RE = /git diff --quiet[^\n]*potetobuild-ci\.yml/;

/**
 * Parse a semver version, tag, or range (`0.4.0`, `v0.4.0`, `^0.4.0`, `>=0.4.0`) into `[major, minor, patch]`.
 * For a git spec only the ref after `#` is parsed, so an untagged or branch ref returns null.
 */
export function parseSemverTuple(raw: string): SemverTuple | null {
  const hashIndex = raw.indexOf("#");
  const target = hashIndex === -1 ? raw : raw.slice(hashIndex + 1);
  const match = SEMVER_RE.exec(target);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * Compare two `[major, minor, patch]` tuples.
 */
export function compareSemver(a: SemverTuple, b: SemverTuple): -1 | 0 | 1 {
  for (let i = 0; i < 3; i++) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return 0;
}

function readText(target: string): string | null {
  try {
    return fs.readFileSync(target, "utf8");
  } catch {
    return null;
  }
}

function readPackageJson(target: string): PackageJson | null {
  const text = readText(target);
  if (text === null) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as PackageJson) : null;
  } catch {
    return null;
  }
}

function dependencySpec(pkg: PackageJson | null, name: string): string | null {
  const spec = pkg?.devDependencies?.[name] ?? pkg?.dependencies?.[name];
  return typeof spec === "string" ? spec : null;
}

function hasVerifyConfig(absRoot: string): boolean {
  try {
    return fs.readdirSync(path.join(absRoot, ".verify")).some((name) => name !== "artifacts");
  } catch {
    return false;
  }
}

function versionGap(cliVersion: string, installedVersion: string | null, spec: string | null): UpgradeGap | null {
  const cliTuple = parseSemverTuple(cliVersion);
  if (!cliTuple) return null;
  const installedTuple = installedVersion === null ? null : parseSemverTuple(installedVersion);
  const specTuple = spec === null ? null : parseSemverTuple(spec);
  const observed = installedTuple
    ? { tuple: installedTuple, label: `installed potetobuild ${installedVersion}` }
    : specTuple
      ? { tuple: specTuple, label: `package.json potetobuild spec \`${spec}\`` }
      : null;
  if (!observed || compareSemver(observed.tuple, cliTuple) >= 0) return null;
  return {
    id: "potetobuild-version",
    message: `The ${observed.label} (${observed.tuple.join(".")}) is older than this CLI (v${cliVersion}).`,
  };
}

function isNext155OrLater(range: string): boolean {
  const match = NEXT_RANGE_RE.exec(range);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = match[2] === undefined ? null : Number(match[2]);
  return major > 15 || (major === 15 && (minor === null || minor >= 5));
}

function nextTypegenGap(absRoot: string, pkg: PackageJson | null): UpgradeGap | null {
  const next = dependencySpec(pkg, "next");
  if (next === null || !isNext155OrLater(next)) return null;
  if (!fs.existsSync(path.join(absRoot, "tsconfig.json"))) return null;
  const scriptName = ["typecheck", "type-check"].find((name) => {
    const script = pkg?.scripts?.[name];
    return typeof script === "string" && script.trim() !== "";
  });
  if (scriptName === undefined) return null;
  if (/\bnext\s+typegen\b/.test(String(pkg?.scripts?.[scriptName]))) return null;
  return {
    id: "nextjs-typegen",
    message: `Next.js ${next} needs \`next typegen\` before \`tsc\` in the \`${scriptName}\` script so route types exist on a clean checkout.`,
  };
}

function runtimeGaps(absRoot: string): UpgradeGap[] {
  const runtime = readText(path.join(absRoot, ".verify", "runtime.mjs"));
  if (runtime === null) return [];
  const gaps: UpgradeGap[] = [];
  if (!/\bassertSafeRuntimeEnv\b/.test(runtime)) {
    gaps.push({
      id: "runtime-env-guard",
      message: "`.verify/runtime.mjs` does not call `assertSafeRuntimeEnv()`, so it can run against live keys or non-local backends.",
    });
  }
  if (!/\bparseRuntimeArgs\b/.test(runtime) && !/\bselectRuntimeFlows\b/.test(runtime)) {
    gaps.push({
      id: "runtime-flow-filter",
      message: "`.verify/runtime.mjs` does not support `--flow` (`parseRuntimeArgs`/`selectRuntimeFlows`).",
    });
  }
  return gaps;
}

function ciGap(absRoot: string): UpgradeGap | null {
  const workflow = readText(path.join(absRoot, ".github", "workflows", "potetobuild-ci.yml"));
  if (workflow === null) return null;
  if (workflow.includes(CI_GUARD_STEP) || CI_GUARD_DIFF_RE.test(workflow)) return null;
  return {
    id: "ci-pre-install-guard",
    message:
      "`.github/workflows/potetobuild-ci.yml` installs dependencies before guarding dependency and CI one-way doors.",
  };
}

/**
 * Compare a bootstrapped repository under `rootDir` with what the current potetobuild CLI scaffolds, and list
 * what an upgrade would change. Unbootstrapped repositories and the potetobuild repository itself report no gaps.
 */
export function readUpgradeFacts(rootDir: string, currentCliVersion?: string | null): UpgradeFacts {
  const absRoot = path.resolve(rootDir);
  const cliVersion = currentCliVersion ?? null;
  const pkg = readPackageJson(path.join(absRoot, "package.json"));
  if (!hasVerifyConfig(absRoot) || pkg?.name === "potetobuild") {
    return { currentCliVersion: cliVersion, repoDependencySpec: null, installedVersion: null, needsUpgrade: false, gaps: [] };
  }

  const repoDependencySpec = dependencySpec(pkg, "potetobuild");
  const installedRaw = readPackageJson(path.join(absRoot, "node_modules", "potetobuild", "package.json"))?.version;
  const installedVersion = typeof installedRaw === "string" ? installedRaw : null;

  const gaps: UpgradeGap[] = [];
  const version = cliVersion === null ? null : versionGap(cliVersion, installedVersion, repoDependencySpec);
  if (version) gaps.push(version);
  const typegen = nextTypegenGap(absRoot, pkg);
  if (typegen) gaps.push(typegen);
  gaps.push(...runtimeGaps(absRoot));
  const ci = ciGap(absRoot);
  if (ci) gaps.push(ci);

  return { currentCliVersion: cliVersion, repoDependencySpec, installedVersion, needsUpgrade: gaps.length > 0, gaps };
}
