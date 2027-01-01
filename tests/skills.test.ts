import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli/index.js";
import { installSkills, validateSkillMarkdown } from "../src/core/skills.js";

const REPO_SKILLS_DIR = path.resolve(import.meta.dirname, "../skills");
const ALL_SKILLS = [
  "pb-bootstrap",
  "pb-execute",
  "pb-fix",
  "pb-grade",
  "pb-guide",
  "pb-init",
  "pb-no-comments",
  "pb-ratchet",
  "pb-upgrade",
  "pb-verify",
];

function readSkill(skill: string): string {
  return fs.readFileSync(path.join(REPO_SKILLS_DIR, skill, "SKILL.md"), "utf8");
}

function whatsNextLines(content: string): string[] | undefined {
  const footer = content.split(/^## What's next$/m)[1];
  return footer?.split("\n").filter((line) => line.trim().length > 0);
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("skills validation and installation", () => {
  it("requires opt-in disable-model-invocation and rejects hooks", () => {
    const valid = `---
name: pb-verify
description: Run static and runtime verification checks.
disable-model-invocation: true
---

# Verify
Run static and runtime verification.
`;
    expect(validateSkillMarkdown("skills/pb-verify/SKILL.md", valid)).toEqual([]);

    const autoActivated = `---
name: pb-verify
description: Run verification.
---

# Verify
Body
`;
    expect(validateSkillMarkdown("SKILL.md", autoActivated).length).toBeGreaterThan(0);

    const withHooks = `---
name: pb-verify
description: Run verification.
disable-model-invocation: true
hooks:
  SessionStart:
    - command: echo hi
---

# Verify
Body
`;
    const errors = validateSkillMarkdown("SKILL.md", withHooks);
    expect(errors.some((e) => /hooks/i.test(e))).toBe(true);
  });

  it("symlinks skills across targets in isolated home and cleanly uninstalls only its own links", () => {
    const sourceSkillsDir = makeTempDir("pb-src-skills-");
    const homeDir = makeTempDir("pb-home-");

    const skillDir = path.join(sourceSkillsDir, "pb-verify");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---\nname: pb-verify\ndescription: Verify flow.\ndisable-model-invocation: true\n---\n\n# Verify\nRun checks.\n`,
      "utf8"
    );

    const unrelatedClaudeSkill = path.join(homeDir, ".claude", "skills", "custom-local");
    fs.mkdirSync(unrelatedClaudeSkill, { recursive: true });

    const installed = installSkills({
      sourceSkillsDir,
      homeDir,
      target: "all",
    });
    expect(installed.actions.filter((a) => a.status === "linked")).toHaveLength(3);

    const claudeLink = path.join(homeDir, ".claude", "skills", "pb-verify");
    const agyLink = path.join(homeDir, ".gemini", "config", "skills", "pb-verify");
    const cursorLink = path.join(homeDir, ".cursor", "skills", "pb-verify");
    expect(fs.lstatSync(claudeLink).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(agyLink).isSymbolicLink()).toBe(true);
    expect(fs.lstatSync(cursorLink).isSymbolicLink()).toBe(true);

    const uninstalled = installSkills({
      sourceSkillsDir,
      homeDir,
      target: "all",
      uninstall: true,
    });
    expect(uninstalled.actions.filter((a) => a.status === "removed")).toHaveLength(3);
    expect(fs.existsSync(claudeLink)).toBe(false);
    expect(fs.existsSync(unrelatedClaudeSkill)).toBe(true);
  });

  it("refuses to overwrite an existing real directory at the destination", () => {
    const sourceSkillsDir = makeTempDir("pb-src-skills-");
    const homeDir = makeTempDir("pb-home-");
    const skillDir = path.join(sourceSkillsDir, "pb-verify");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, "SKILL.md"),
      `---\nname: pb-verify\ndescription: Verify flow.\ndisable-model-invocation: true\n---\n\n# Verify\nRun checks.\n`,
      "utf8"
    );

    fs.mkdirSync(path.join(homeDir, ".claude", "skills", "pb-verify"), { recursive: true });

    expect(() =>
      installSkills({
        sourceSkillsDir,
        homeDir,
        target: "claude",
      })
    ).toThrow(/non-symlink|exists/i);
  });

  it("ships a valid opt-in pb-guide skill that drives potetobuild status and asks before git mutations", () => {
    const skillPath = path.join(REPO_SKILLS_DIR, "pb-guide", "SKILL.md");
    const content = fs.readFileSync(skillPath, "utf8");
    expect(validateSkillMarkdown("skills/pb-guide/SKILL.md", content)).toEqual([]);
    expect(content).toMatch(/^name: pb-guide$/m);
    expect(content).toContain("potetobuild status --json");
    expect(content).toContain("docs/PRD.md");
    expect(content).toMatch(/fresh thread/i);
    expect(content).toMatch(/ask before/i);
    expect(content).toMatch(/`pb-execute` \(autonomous PRD execution\)/);
    expect(content).toMatch(/`pb-fix` \(autonomous bug\/screenshot\/feature batches\)/);
  });

  it.each(["pb-execute", "pb-fix"])(
    "%s keeps run state gitignored and gates every merge on full proof, a capped grade, and owner approval",
    (skill) => {
      const content = readSkill(skill);
      expect(validateSkillMarkdown(`skills/${skill}/SKILL.md`, content)).toEqual([]);
      expect(content).toMatch(new RegExp(`^name: ${skill}$`, "m"));

      const footerLines = whatsNextLines(content);
      expect(footerLines, `${skill} is missing a "## What's next" footer`).toBeDefined();
      expect(footerLines?.length).toBeGreaterThanOrEqual(2);
      expect(footerLines?.length).toBeLessThanOrEqual(4);

      expect(content).toContain("potetobuild status --json");
      expect(content).toMatch(/gitignored `\.verify\/artifacts\/[a-z-]+\.json`/);
      expect(content).toContain("Never commit `.verify/artifacts/`");
      expect(content).toMatch(/origin\/<default>/);
      expect(content).toMatch(/never edit[^\n]*`main`\/`master`/i);
      expect(content).toContain("--flow <id>");
      expect(content).toContain("full unfiltered `pb-verify`");
      expect(content).toMatch(/cross-model `pb-grade` \(2-round cap\)/);
      expect(content).toContain("grade.json");
      expect(content).toContain("pull_request_create");
      expect(content).toMatch(/no `Co-Authored-By` or AI attribution/);
      expect(content).toMatch(/never merge without the owner's approval/i);
      expect(content).toMatch(/ALL clarifying questions in one/);
      expect(content).toMatch(/never infer scope changes/i);
    }
  );

  it("pb-execute resumes from a plan file, bootstraps first, and stops only for owner decisions", () => {
    const content = readSkill("pb-execute");
    expect(content).toContain("docs/PRD.md");
    expect(content).toContain("orchestrator_capabilities");
    expect(content).toContain(".verify/artifacts/orchestrator-plan.json");
    for (const stage of ["empty-repo", "spec-only", "needs-bootstrap"]) {
      expect(content, stage).toContain(`\`${stage}\``);
    }
    expect(content).toContain("`pb-bootstrap`");
    expect(content).toContain("watch_pull_request");
    expect(content).toMatch(/never use shell sleep loops/i);
    expect(content).toContain("HUMAN_REVIEW_REQUIRED");
    expect(content).toContain("one-way-door-approved");
    expect(content).toMatch(/after 2 fix rounds/);
  });

  it("pb-fix checks runtime isolation, reproduces RED before fixing, and ratchets every fix", () => {
    const content = readSkill("pb-fix");
    expect(content).toContain(".verify/artifacts/fix-batch.json");
    expect(content).toContain("`needs-bootstrap`");
    expect(content).toContain("`pb-bootstrap`");
    expect(content).toContain("assertSafeRuntimeEnv");
    expect(content).toMatch(/never test against production/i);
    expect(content).toMatch(/RED/);
    expect(content).toMatch(/failing test or Playwright repro/);
    expect(content).toMatch(/"before" screenshot/);
    expect(content).toContain("`pb-ratchet`");
    expect(content).toContain(".verify/feature-map.md");
    expect(content.indexOf("RED first")).toBeLessThan(content.indexOf("`pb-ratchet`"));
    expect(content).toMatch(/summary table/i);
  });

  it("pb-bootstrap and pb-verify document the production-isolation guard and --flow filtering", () => {
    const bootstrap = readSkill("pb-bootstrap");
    expect(bootstrap).toContain("assertSafeRuntimeEnv()");
    expect(bootstrap).toContain("parseRuntimeArgs");
    expect(bootstrap).toContain("selectRuntimeFlows");
    expect(bootstrap).toContain("--list-flows");

    const verify = readSkill("pb-verify");
    expect(verify).toContain("--flow <id>");
    expect(verify).toMatch(/full unfiltered `npm run verify:runtime`/);
    expect(verify).toContain("`needs-verify`");
  });

  it("pb-bootstrap and pb-upgrade keep guard, flow parsing, and --list-flows above createProofRun with repo-specific keys", () => {
    for (const skill of ["pb-bootstrap", "pb-upgrade"]) {
      const content = readSkill(skill);
      expect(content, skill).toMatch(/ABOVE `createProofRun\(\)`/);
      expect(content, skill).toMatch(/writes? 0 artifacts/);
      expect(content, skill).toContain("assertSafeRuntimeEnv(process.env, { dbUrlKeys, backendUrlKeys })");
      expect(content, skill).toMatch(/inspects `process\.env` only/);
      expect(content, skill).toContain(".env*");
    }
    expect(whatsNextLines(readSkill("pb-upgrade"))?.join("\n")).toContain("npm install --no-audit --no-fund");
  });

  it("pb-grade, pb-upgrade, and pb-fix say the calling builder agent writes grade.json after the read-only reviewer", () => {
    for (const skill of ["pb-grade", "pb-upgrade", "pb-fix"]) {
      const content = readSkill(skill);
      expect(content, skill).toMatch(/calling \(builder\) agent[^\n]*writes `\.verify\/artifacts\/latest\/grade\.json`/);
      expect(content, skill).toContain("`ready-for-pr`");
    }
  });

  it("pb-grade dispatches the reviewer at medium reasoning effort unless the user asks for high", () => {
    const content = fs.readFileSync(path.join(REPO_SKILLS_DIR, "pb-grade", "SKILL.md"), "utf8");
    expect(validateSkillMarkdown("skills/pb-grade/SKILL.md", content)).toEqual([]);
    expect(content).toContain("target.options");
    expect(content).toContain('thought_level: "medium"');
    expect(content).toContain('effort: "medium"');
    expect(content).toMatch(/unless the user explicitly asks for `high`/);
  });

  it("pb-upgrade ships as a standalone, non-destructive upgrade PR gated on full proof, a capped grade, and owner approval", () => {
    const content = readSkill("pb-upgrade");
    expect(validateSkillMarkdown("skills/pb-upgrade/SKILL.md", content)).toEqual([]);
    expect(content).toMatch(/^name: pb-upgrade$/m);

    const footerLines = whatsNextLines(content);
    expect(footerLines, 'pb-upgrade is missing a "## What\'s next" footer').toBeDefined();
    expect(footerLines?.length).toBeGreaterThanOrEqual(2);
    expect(footerLines?.length).toBeLessThanOrEqual(4);

    expect(content).toContain("potetobuild status --json");
    expect(content).toContain("Unknown command 'status'");
    expect(content).toContain("pre-`v0.3.0`");
    expect(content).toContain("0xTropics/potetobuild");
    expect(content).toMatch(/`\.verify\/` config is missing[^\n]*`pb-bootstrap` instead/);

    expect(content).toMatch(/origin\/<default>/);
    expect(content).toContain("chore/potetobuild-upgrade-v<version>");
    expect(content).toMatch(/never edit[^\n]*`main`\/`master`/i);
    expect(content).toMatch(/never mix a `potetobuild` upgrade into a client bug-fix or feature PR/i);

    expect(content).toContain("npm install -D github:0xTropics/potetobuild#<tag>");
    expect(content).toContain("potetobuild init --dry-run");
    expect(content).toContain("`facts.upgrade.gaps`");
    expect(content).toMatch(/no `facts\.upgrade`[^\n]*`potetobuild` version in `package\.json`/);
    expect(content).toMatch(/without overwriting/i);
    expect(content).toMatch(/never run `init --force`/i);

    expect(content).toMatch(/close ONLY the reported gaps/i);
    for (const piece of [
      "assertSafeRuntimeEnv()",
      "parseRuntimeArgs",
      "selectRuntimeFlows",
      "--flow",
      "--list-flows",
      "filteredFlows",
      "next typegen &&",
      ".github/workflows/potetobuild-ci.yml",
    ]) {
      expect(content, piece).toContain(piece);
    }
    expect(content).toMatch(
      /preserve every existing boundary rule, one-way-door rule, `\.verify\/feature-map\.md` flow, allowlisted timer, and runtime check/i
    );
    expect(content).toMatch(/never infer scope changes/i);

    expect(content).toContain("full unfiltered `pb-verify`");
    expect(content).toMatch(/cross-model `pb-grade` \(2-round cap\)/);
    expect(content).toContain("grade.json");
    expect(content).toContain("pull_request_create");
    expect(content).toMatch(/no `Co-Authored-By` or AI attribution/);
    expect(content).toMatch(/never merge without the owner's approval/i);
    expect(content).toContain("one-way-door-approved");
    expect(content.indexOf("full unfiltered `pb-verify`")).toBeLessThan(content.indexOf("pull_request_create"));
  });

  it("pb-fix, pb-execute, and pb-guide surface upgrade gaps and pre-v0.3.0 installs and point at pb-upgrade", () => {
    const fix = readSkill("pb-fix");
    expect(fix).toMatch(/unknown command \(pre-`v0\.3\.0`\)/);
    expect(fix).toContain("`upgradeWarning` / `facts.upgrade.needsUpgrade`");
    expect(fix).toMatch(/`pb-upgrade` in its own quick PR first \(recommended\)/);
    expect(fix).toMatch(/skip the upgrade and go straight to the fix/);
    expect(fix).toMatch(/never silently mix a `potetobuild` upgrade into a bug-fix or feature PR/i);
    expect(fix.indexOf("`pb-upgrade`")).toBeLessThan(fix.indexOf("**Triage and locate:**"));
    expect(fix).toMatch(/skips upgrading a pre-`v0\.4\.0` repo, inspect `\.verify\/runtime\.mjs` manually/);
    expect(fix).toMatch(/full unfiltered `npm run verify:runtime` \(no `--flow`/);

    const execute = readSkill("pb-execute");
    expect(execute).toMatch(/unknown command \(pre-`v0\.3\.0`\)/);
    expect(execute).toContain("`upgradeWarning` / `facts.upgrade.needsUpgrade`");
    expect(execute).toMatch(/Step 2's upfront question batch/);
    expect(execute).toMatch(/`pb-upgrade` as its own standalone PR first/);
    expect(execute.indexOf("`pb-upgrade`")).toBeLessThan(execute.indexOf("**Ask one upfront question batch:**"));

    const guide = readSkill("pb-guide");
    expect(guide).toContain("`upgradeWarning`");
    expect(guide).toMatch(/unknown command[^\n]*`\.verify\/`/);
    expect(guide).toContain("pre-`v0.3.0`");
    expect(guide).toMatch(/recommend running `pb-upgrade` as its own quick PR before starting the next task/);
    expect(guide).toMatch(/does not change the repo/i);
    expect(guide).toMatch(/ask before/i);
    expect(whatsNextLines(guide)).toBeUndefined();
  });

  it("ships an optional FIX-REQUEST template for multi-item pb-fix batches", () => {
    const template = fs.readFileSync(path.resolve(import.meta.dirname, "../templates/FIX-REQUEST.md"), "utf8");
    expect(template).toContain("Run pb-fix on this");
    expect(template).toMatch(/optional/i);
    expect(template).toMatch(/^## Item 1 \(Bug\)$/m);
    expect(template).toMatch(/^## Item 2 \(Small Feature\)$/m);
    for (const field of [
      "**Where / Flow:**",
      "**What's wrong / Goal:**",
      "**Expected behavior:**",
      "**Screenshot / Error log:**",
      "**Out of scope / Do not touch:**",
    ]) {
      expect(template.split(field).length - 1, field).toBe(2);
    }
    expect(template).toMatch(/^## Constraints & Decisions$/m);
    expect(template.indexOf("## Item 2 (Small Feature)")).toBeLessThan(template.indexOf("## Constraints & Decisions"));
  });

  it("pb-init initializes a fresh repo via potetobuild init-repo without picking a stack or running pb-bootstrap", () => {
    const content = readSkill("pb-init");
    expect(validateSkillMarkdown("skills/pb-init/SKILL.md", content)).toEqual([]);
    expect(content).toMatch(/^name: pb-init$/m);
    expect(content).toContain("potetobuild init-repo");
    expect(content).toContain("install-skills --target all");
    expect(content).toContain("one-way-door-approved");
    expect(content).toMatch(/do not pick a tech stack/i);
    expect(content).toMatch(/do not[^\n]*pb-bootstrap/i);
  });

  it("installs all 10 skills and every skill passes validation with a short What's next footer", () => {
    const homeDir = makeTempDir("pb-home-");
    const installed = installSkills({ sourceSkillsDir: REPO_SKILLS_DIR, homeDir, target: "all" });
    expect(installed.skills).toEqual(ALL_SKILLS);
    expect(installed.actions.filter((a) => a.status === "linked")).toHaveLength(30);
    for (const skill of ALL_SKILLS) {
      expect(fs.lstatSync(path.join(homeDir, ".claude", "skills", skill)).isSymbolicLink()).toBe(true);
    }

    for (const skill of ALL_SKILLS.filter((name) => name !== "pb-guide")) {
      const content = readSkill(skill);
      expect(validateSkillMarkdown(`skills/${skill}/SKILL.md`, content), skill).toEqual([]);
      const footerLines = whatsNextLines(content);
      expect(footerLines, `${skill} is missing a "## What's next" footer`).toBeDefined();
      expect(footerLines?.length, skill).toBeGreaterThanOrEqual(2);
      expect(footerLines?.length, skill).toBeLessThanOrEqual(4);
    }

    const cliHome = makeTempDir("pb-home-cli-");
    expect(runCli(["install-skills", "--target", "claude", "--home", cliHome])).toBe(0);
    expect(fs.readdirSync(path.join(cliHome, ".claude", "skills")).sort()).toEqual(ALL_SKILLS);
  });
});
