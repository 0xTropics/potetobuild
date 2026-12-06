import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installSkills, validateSkillMarkdown } from "../src/core/skills.js";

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
});
