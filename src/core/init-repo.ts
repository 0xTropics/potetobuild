import fs from "node:fs";
import path from "node:path";

export const DEFAULT_GITIGNORE_ENTRIES = [
  ".env",
  ".env.*",
  "!.env.example",
  "node_modules/",
  ".verify/artifacts/",
  ".DS_Store",
] as const;

export const BASELINE_CLAUDE_MD = "@AGENTS.md\n";

export const ONE_WAY_DOOR_LABEL = {
  name: "one-way-door-approved",
  color: "d93f0b",
  description: "Human reviewed one-way-door change",
} as const;

const VALID_REPO_NAME_RE = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;

export type BaselineFileStatus =
  | "created"
  | "updated"
  | "unchanged"
  | "skipped"
  | "would-create"
  | "would-update";

export interface BaselineFileAction {
  file: string;
  status: BaselineFileStatus;
}

export interface ScaffoldBaselineOptions {
  dryRun?: boolean;
  force?: boolean;
  repoName?: string;
}

export interface ScaffoldBaselineResult {
  repoName: string;
  actions: BaselineFileAction[];
}

export function validateRepoName(repoName: string): string {
  const trimmed = repoName.trim();
  if (trimmed.length === 0 || trimmed === "." || trimmed === ".." || !VALID_REPO_NAME_RE.test(trimmed)) {
    throw new Error(
      `Invalid repository name '${repoName}'. Use letters, digits, '.', '_', or '-' (cannot start with '-') with no spaces or slashes.`
    );
  }
  return trimmed;
}

export function parseGitHubRepoSlug(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  const httpsMatch = /^https?:\/\/(?:[^@\s/]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (httpsMatch?.[1] && httpsMatch[2]) {
    return `${httpsMatch[1]}/${httpsMatch[2]}`;
  }
  const sshMatch = /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(trimmed);
  if (sshMatch?.[1] && sshMatch[2]) {
    return `${sshMatch[1]}/${sshMatch[2]}`;
  }
  const sshUrlMatch = /^ssh:\/\/git@github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(trimmed);
  if (sshUrlMatch?.[1] && sshUrlMatch[2]) {
    return `${sshUrlMatch[1]}/${sshUrlMatch[2]}`;
  }
  return null;
}

export function mergeGitignore(existing: string | null): { content: string; added: string[] } {
  if (existing === null) {
    return {
      content: `${DEFAULT_GITIGNORE_ENTRIES.join("\n")}\n`,
      added: [...DEFAULT_GITIGNORE_ENTRIES],
    };
  }

  const normalized = existing.replace(/\r\n/g, "\n");
  const rawLines = normalized.split("\n").map((line) => line.trim());
  const existingLines = new Set(rawLines);
  const added: string[] = [];

  for (const entry of DEFAULT_GITIGNORE_ENTRIES) {
    if (!existingLines.has(entry)) {
      added.push(entry);
    }
  }

  const addingEnvIgnore = added.includes(".env") || added.includes(".env.*");
  if (addingEnvIgnore) {
    const existingEnvNegations = rawLines.filter((line) => line.startsWith("!.env"));
    const negationsToReapply = new Set<string>(existingEnvNegations);
    negationsToReapply.add("!.env.example");

    const withoutNegations = added.filter((entry) => !entry.startsWith("!.env"));
    const finalAdded = [...withoutNegations, ...negationsToReapply];
    const prefix = normalized.length === 0 ? "" : normalized.endsWith("\n") ? normalized : `${normalized}\n`;
    return {
      content: `${prefix}${finalAdded.join("\n")}\n`,
      added: finalAdded,
    };
  }

  if (added.length === 0) {
    return { content: normalized, added: [] };
  }

  const prefix = normalized.length === 0 ? "" : normalized.endsWith("\n") ? normalized : `${normalized}\n`;
  return {
    content: `${prefix}${added.join("\n")}\n`,
    added,
  };
}

export function buildBaselineAgentsMd(repoName: string): string {
  return `# ${repoName}

Newly initialized repository (tech stack not yet chosen).

## Git workflow
- Never edit code directly on \`main\`; create a feature branch per task.
- Ask before pushing, merging to \`main\`, or deploying.
- Never add \`Co-Authored-By\` lines or AI attribution to commits or PRs.

## potetobuild workflow
- Once a minimal runnable skeleton exists, install \`potetobuild\` (\`npm install -D github:0xTropics/potetobuild\`) and run \`pb-bootstrap\` on a setup branch.
- After bootstrap merges, use \`pb-verify\`, \`pb-grade\`, and \`pb-ratchet\` for changes (run \`pb-guide\` or \`potetobuild status\` any time for the next step).

## Commands
- To be filled in once the stack is chosen.

## Architecture & Boundaries
- To be filled in once the stack is chosen.
`;
}

export function scaffoldBaselineRepoFiles(
  targetDir: string,
  options: ScaffoldBaselineOptions = {}
): ScaffoldBaselineResult {
  const absDir = path.resolve(targetDir);
  const repoName = validateRepoName(options.repoName ?? path.basename(absDir));
  const dryRun = options.dryRun === true;
  const force = options.force === true;
  const actions: BaselineFileAction[] = [];

  if (!dryRun) {
    fs.mkdirSync(absDir, { recursive: true });
  }

  const gitignorePath = path.join(absDir, ".gitignore");
  const existingGitignore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, "utf8") : null;
  const mergedGitignore = mergeGitignore(existingGitignore);
  if (existingGitignore === null) {
    if (dryRun) {
      actions.push({ file: ".gitignore", status: "would-create" });
    } else {
      fs.writeFileSync(gitignorePath, mergedGitignore.content, "utf8");
      actions.push({ file: ".gitignore", status: "created" });
    }
  } else if (mergedGitignore.added.length > 0) {
    if (dryRun) {
      actions.push({ file: ".gitignore", status: "would-update" });
    } else {
      fs.writeFileSync(gitignorePath, mergedGitignore.content, "utf8");
      actions.push({ file: ".gitignore", status: "updated" });
    }
  } else {
    actions.push({ file: ".gitignore", status: "unchanged" });
  }

  const staticFiles: Array<{ file: string; content: string }> = [
    { file: "AGENTS.md", content: buildBaselineAgentsMd(repoName) },
    { file: "CLAUDE.md", content: BASELINE_CLAUDE_MD },
  ];

  for (const entry of staticFiles) {
    const fullPath = path.join(absDir, entry.file);
    const exists = fs.existsSync(fullPath);
    if (exists && !force) {
      actions.push({ file: entry.file, status: "skipped" });
      continue;
    }
    if (dryRun) {
      actions.push({ file: entry.file, status: exists ? "would-update" : "would-create" });
    } else {
      fs.writeFileSync(fullPath, entry.content, "utf8");
      actions.push({ file: entry.file, status: exists ? "updated" : "created" });
    }
  }

  return { repoName, actions };
}
