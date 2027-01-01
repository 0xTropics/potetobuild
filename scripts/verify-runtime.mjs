import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ESLint } from "eslint";
import { chromium } from "playwright";
import tseslint from "typescript-eslint";
import { createPotetoBuildConfig } from "../dist/eslint/index.js";
import {
  assertSafeRuntimeEnv,
  createProofRun,
  parseRuntimeArgs,
  selectRuntimeFlows,
  startManagedProcess,
  stopManagedProcess,
  waitForHttpReady,
  waitForLogPattern,
} from "../dist/verify/index.js";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const CLI_PATH = path.join(REPO_ROOT, "dist", "cli", "index.js");

function runCliSubprocess(args, cwd) {
  const res = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd,
    encoding: "utf8",
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function writeFixtureFiles(fixtureDir) {
  const files = {
    "package.json": JSON.stringify(
      {
        name: "ridgeline-checkout-fixture",
        type: "module",
        scripts: {
          "verify:static": "echo ok",
          "verify:runtime": "echo ok",
        },
      },
      null,
      2
    ),
    "src/shared/types.ts": `export interface CartItem {\n  id: string;\n  name: string;\n  price: number;\n  qty: number;\n}\n`,
    "src/server/db.ts": `export interface DbConn {\n  url: string;\n}\nexport function connectDb(): DbConn {\n  return { url: "postgres://local" };\n}\n`,
    "src/internal-sdk/raw.ts": `export const rawClient = { version: 1 };\n`,
    "src/client/pricing.mjs": `export function calculateCheckoutTotal(subtotal, discountCode, shipping) {
  const normalized = String(discountCode ?? "").trim().toUpperCase();
  const discountPct = normalized === "SAVE20" ? 20 : 0;
  const discount = Math.round(subtotal * discountPct) / 100;
  return {
    discount,
    total: Number((subtotal - discount + shipping).toFixed(2)),
  };
}
`,
    "src/client/checkout-ui.js": `import { calculateCheckoutTotal } from "/pricing.mjs";

const SUBTOTAL = 49.98;
const SHIPPING = 5.0;
const codeInput = document.getElementById("discount-code");
const badge = document.getElementById("discount-badge");
const totalEl = document.getElementById("total");
let activeCode = "";

function updateTotal() {
  const { total } = calculateCheckoutTotal(SUBTOTAL, activeCode, SHIPPING);
  totalEl.textContent = "$" + total.toFixed(2);
}

function render() {
  badge.hidden = activeCode.trim().toUpperCase() !== "SAVE20";
}

updateTotal();

document.getElementById("apply-discount").addEventListener("click", () => {
  activeCode = codeInput.value;
  render();
});

document.getElementById("clear-discount").addEventListener("click", () => {
  codeInput.value = "";
  activeCode = "";
  render();
});
`,
    "src/client/cart.tsx": `import type { CartItem } from "../shared/types.js";

export function CartLabel({ items }: { items: CartItem[] }) {
  const total = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  return <p>Don't lose your cart: {total}</p>;
}
`,
    "supabase/migrations/001_drop.sql": `DROP TABLE IF EXISTS stale_sessions;\n`,
    "server.mjs": `import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const rootDir = process.cwd();

const html = \`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Ridgeline Coffee Checkout</title></head>
<body style="font-family: sans-serif; max-width: 480px; margin: 2rem auto;">
  <h1>Ridgeline Coffee</h1>
  <div>House Blend Beans (1 lb) x 2: $49.98</div>
  <div style="margin: 1rem 0;">
    <input id="discount-code" placeholder="Discount code" />
    <button id="apply-discount" type="button">Apply</button>
    <button id="clear-discount" type="button">Clear</button>
  </div>
  <div id="discount-badge" hidden>Discount applied: SAVE20 (-$10.00)</div>
  <div>Subtotal: <span id="subtotal">$49.98</span></div>
  <div>Shipping: <span id="shipping">$5.00</span></div>
  <h2>Total: <span id="total">$54.98</span></h2>
  <script type="module" src="/checkout-ui.js"></script>
</body>
</html>\`;

const server = http.createServer((req, res) => {
  console.log("REQ " + req.method + " " + req.url);
  if (req.url === "/pricing.mjs") {
    res.writeHead(200, {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(fs.readFileSync(path.join(rootDir, "src/client/pricing.mjs"), "utf8"));
    return;
  }
  if (req.url === "/checkout-ui.js") {
    res.writeHead(200, {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
    });
    res.end(fs.readFileSync(path.join(rootDir, "src/client/checkout-ui.js"), "utf8"));
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(html);
});

server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  console.log("LISTENING:" + addr.port);
});
`,
  };

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(fixtureDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }
}

async function createFixtureEslint(fixtureDir) {
  return new ESLint({
    cwd: fixtureDir,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts", "**/*.tsx"],
        languageOptions: { parser: tseslint.parser },
      },
      ...createPotetoBuildConfig({
        rootDir: fixtureDir,
        banTimers: true,
        strictComments: false,
      }),
    ],
  });
}

async function driveCheckoutBrowser(browser, url, screenshotPath) {
  const page = await browser.newPage({ viewport: { width: 960, height: 720 } });
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));

  try {
    await page.goto(url, { waitUntil: "networkidle" });
    await page.fill("#discount-code", "SAVE20");
    await page.click("#apply-discount");
    await page.waitForSelector("#discount-badge:not([hidden])");

    const appliedTotal = (await page.textContent("#total"))?.trim() ?? "";
    if (appliedTotal !== "$44.98") {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return { ok: false, reason: `After SAVE20, expected $44.98 but rendered ${appliedTotal}` };
    }

    await page.click("#clear-discount");
    const clearedTotal = (await page.textContent("#total"))?.trim() ?? "";
    if (clearedTotal !== "$54.98") {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return { ok: false, reason: `After Clear, expected $54.98 but rendered ${clearedTotal}` };
    }

    await page.fill("#discount-code", "save20");
    await page.click("#apply-discount");
    const lowerTotal = (await page.textContent("#total"))?.trim() ?? "";
    if (lowerTotal !== "$44.98") {
      await page.screenshot({ path: screenshotPath, fullPage: true });
      return { ok: false, reason: `After lowercase save20, expected $44.98 but rendered ${lowerTotal}` };
    }

    assert.equal(errors.length, 0, `Unexpected browser pageerror: ${errors.join("; ")}`);
    await page.screenshot({ path: screenshotPath, fullPage: true });
    return { ok: true, reason: "SAVE20 -> $44.98, Clear -> $54.98, save20 -> $44.98" };
  } finally {
    await page.close();
  }
}

function getRepoDoorInfo() {
  const res = runCliSubprocess(["check-doors", "--cwd", REPO_ROOT, "--json"], REPO_ROOT);
  if (res.status !== 0 && res.status !== 2) {
    throw new Error(`check-doors failed on repo root (exit ${res.status}): ${res.stderr}`);
  }
  const parsed = JSON.parse(res.stdout);
  if (parsed.classification !== "TWO_WAY_DOOR" && parsed.classification !== "HUMAN_REVIEW_REQUIRED") {
    throw new Error(`Unexpected door classification: ${String(parsed.classification)}`);
  }
  const doorsReasons = Array.isArray(parsed.matches)
    ? [
        ...new Set(
          parsed.matches
            .filter((m) => m && typeof m.file === "string" && typeof m.description === "string")
            .map((m) => `${m.file} — ${m.description}`)
        ),
      ]
    : [];
  return { doorsStatus: parsed.classification, doorsReasons };
}

async function main() {
  const tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "pb-runtime-suite-"));
  const fixtureDir = path.join(tmpWorkspace, "fixture-app");
  const tmpHome = path.join(tmpWorkspace, "home");
  fs.mkdirSync(fixtureDir, { recursive: true });
  fs.mkdirSync(tmpHome, { recursive: true });

  const artifactsBase = path.join(REPO_ROOT, ".verify", "artifacts");
  const proofRun = createProofRun(artifactsBase, "potetobuild");
  const activeProcesses = [];
  let browser = null;
  let cleanupPromise = null;
  let shuttingDown = false;

  function cleanup() {
    if (!cleanupPromise) {
      cleanupPromise = (async () => {
        for (const proc of activeProcesses) {
          await stopManagedProcess(proc);
        }
        if (browser) {
          await browser.close().catch(() => undefined);
          browser = null;
        }
        fs.rmSync(tmpWorkspace, { recursive: true, force: true });
      })();
    }
    return cleanupPromise;
  }

  function handleSignal(signal) {
    shuttingDown = true;
    cleanup()
      .catch(() => undefined)
      .finally(() => {
        process.exit(signal === "SIGINT" ? 130 : 143);
      });
  }

  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  try {
    writeFixtureFiles(fixtureDir);

    const redRepoCheck = runCliSubprocess(["check-repo", fixtureDir], REPO_ROOT);
    assert.equal(redRepoCheck.status, 1, "check-repo must fail red before init");
    assert.match(redRepoCheck.stderr, /AGENTS\.md/);

    const initRes = runCliSubprocess(["init", fixtureDir, "--stack", "nextjs"], REPO_ROOT);
    assert.equal(initRes.status, 0, `init failed: ${initRes.stderr}`);

    const starterRepoCheck = runCliSubprocess(["check-repo", fixtureDir], REPO_ROOT);
    assert.equal(starterRepoCheck.status, 1, "check-repo must fail red before replacing starter <fill ...> feature map");

    const featureMap = `# Feature Map

## Feature: Ridgeline Checkout Discount
- **Reach:** Open \`/\`, enter \`SAVE20\`, click \`Apply\`, click \`Clear\`, enter \`save20\`, click \`Apply\`.
- **Proof:** Total updates from \`$54.98\` to \`$44.98\`, restores \`$54.98\` on clear, and handles lowercase \`save20\`.
`;
    fs.writeFileSync(path.join(fixtureDir, ".verify", "feature-map.md"), featureMap, "utf8");

    const greenRepoCheck = runCliSubprocess(["check-repo", fixtureDir], REPO_ROOT);
    assert.equal(greenRepoCheck.status, 0, `check-repo failed: ${greenRepoCheck.stderr}`);
    proofRun.addCheck({
      id: "proof-1-bootstrap",
      name: "Bootstrap and check-repo structural gate",
      kind: "static",
      status: "PASS",
      command: "potetobuild init <fixture> --stack nextjs && potetobuild check-repo <fixture>",
      redObserved: "check-repo exited 1 before init (missing AGENTS.md, .verify/feature-map.md, .verify/one-way-doors.yml)",
      greenObserved: "init created .verify/* and check-repo exited 0",
    });

    const cartPath = path.join(fixtureDir, "src", "client", "cart.tsx");
    const cleanCart = fs.readFileSync(cartPath, "utf8");

    fs.writeFileSync(
      cartPath,
      [
        `export function BrokenBanner() {`,
        `  const quote = /"/;`,
        `  return <p data-q={String(quote)}>Don't break boundaries</p>;`,
        `}`,
        `export async function loadServerDb() {`,
        `  return import("../server/db.js");`,
        `}`,
      ].join("\n"),
      "utf8"
    );
    const redBoundaryCli = runCliSubprocess(["check-boundaries", fixtureDir], REPO_ROOT);
    assert.equal(redBoundaryCli.status, 1, "check-boundaries must fail red after JSX apostrophe + regex literal");
    assert.match(redBoundaryCli.stderr, /\[client-no-server\]/);

    let eslint = await createFixtureEslint(fixtureDir);
    const [redBoundaryLint] = await eslint.lintFiles([cartPath]);
    assert.ok(
      (redBoundaryLint?.messages ?? []).some(
        (m) => m.ruleId === "potetobuild/no-cross-boundary-imports" && m.message.includes("[client-no-server]")
      ),
      "ESLint must flag [client-no-server]"
    );

    fs.writeFileSync(cartPath, cleanCart, "utf8");
    const greenBoundaryCli = runCliSubprocess(["check-boundaries", fixtureDir], REPO_ROOT);
    assert.equal(greenBoundaryCli.status, 0, `check-boundaries should pass green: ${greenBoundaryCli.stderr}`);
    const [greenBoundaryLint] = await eslint.lintFiles([cartPath]);
    assert.equal((greenBoundaryLint?.messages ?? []).length, 0, "ESLint must pass after root-cause fix");
    proofRun.addCheck({
      id: "proof-2-boundaries",
      name: "Cross-boundary import mutation (JSX apostrophe + regex + import)",
      kind: "mutation",
      status: "PASS",
      redObserved: "check-boundaries exited 1 [client-no-server] and ESLint reported potetobuild/no-cross-boundary-imports",
      greenObserved: "Both exited 0 with 0 errors after switching to src/shared/types.js",
    });

    fs.writeFileSync(
      cartPath,
      `${cleanCart}\n// quick fix for now\nexport function delayedReset(): void {\n  setTimeout(() => {}, 0);\n}\n`,
      "utf8"
    );
    const [redFootgunLint] = await eslint.lintFiles([cartPath]);
    const footgunIds = new Set((redFootgunLint?.messages ?? []).map((m) => m.ruleId));
    assert.ok(footgunIds.has("potetobuild/no-excuse-comments"), "Expected no-excuse-comments violation");
    assert.ok(footgunIds.has("potetobuild/no-footguns"), "Expected no-footguns violation");

    fs.writeFileSync(cartPath, cleanCart, "utf8");
    const [greenFootgunLint] = await eslint.lintFiles([cartPath]);
    assert.equal((greenFootgunLint?.messages ?? []).length, 0, "Expected clean lint after removing workaround");
    proofRun.addCheck({
      id: "proof-3-footguns-comments",
      name: "Footgun timer and excuse-comment mutation",
      kind: "mutation",
      status: "PASS",
      redObserved: "ESLint failed on both potetobuild/no-excuse-comments and potetobuild/no-footguns",
      greenObserved: "ESLint passed with 0 warnings/errors after removing timer workaround",
    });

    const { calculateCheckoutTotal } = await import(path.join(fixtureDir, "src", "client", "pricing.mjs"));
    const unitCalc = calculateCheckoutTotal(49.98, "SAVE20", 5.0);
    assert.equal(unitCalc.total, 44.98, "Pure pricing logic should return 44.98");

    browser = await chromium.launch({
      headless: true,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });

    if (shuttingDown) return;
    const buggyLog = proofRun.registerArtifact("server-buggy.log", "Buggy fixture server request log", "log");
    const buggyProc = startManagedProcess(process.execPath, ["server.mjs"], {
      cwd: fixtureDir,
      env: process.env,
      logFile: buggyLog,
    });
    activeProcesses.push(buggyProc);
    const buggyPortMatch = await waitForLogPattern(buggyLog, /LISTENING:(\d+)/, 10000);
    const buggyUrl = `http://127.0.0.1:${buggyPortMatch[1]}`;
    await waitForHttpReady(buggyUrl, {
      timeoutMs: 10000,
      process: buggyProc,
      validateBody: (body) => body.includes("Ridgeline Coffee"),
    });

    const failureShot = proofRun.registerArtifact(
      "failure-checkout-bug.png",
      "Browser failure screenshot (checkout-ui.js forgot updateTotal on Apply)",
      "screenshot"
    );
    const redBrowser = await driveCheckoutBrowser(browser, buggyUrl, failureShot);
    assert.equal(redBrowser.ok, false, "Browser verification must catch buggy checkout-ui.js");
    await stopManagedProcess(buggyProc);
    assert.equal(buggyProc.exited, true, "Buggy server process must exit cleanly after teardown");

    const fixedCheckoutUi = `import { calculateCheckoutTotal } from "/pricing.mjs";

const SUBTOTAL = 49.98;
const SHIPPING = 5.0;
const codeInput = document.getElementById("discount-code");
const badge = document.getElementById("discount-badge");
const totalEl = document.getElementById("total");
let activeCode = "";

function updateTotal() {
  const { total } = calculateCheckoutTotal(SUBTOTAL, activeCode, SHIPPING);
  totalEl.textContent = "$" + total.toFixed(2);
}

function render() {
  badge.hidden = activeCode.trim().toUpperCase() !== "SAVE20";
  updateTotal();
}

render();

document.getElementById("apply-discount").addEventListener("click", () => {
  activeCode = codeInput.value;
  render();
});

document.getElementById("clear-discount").addEventListener("click", () => {
  codeInput.value = "";
  activeCode = "";
  render();
});
`;
    fs.writeFileSync(path.join(fixtureDir, "src", "client", "checkout-ui.js"), fixedCheckoutUi, "utf8");

    if (shuttingDown) return;
    const fixedLog = proofRun.registerArtifact("server-fixed.log", "Fixed fixture server request log", "log");
    const fixedProc = startManagedProcess(process.execPath, ["server.mjs"], {
      cwd: fixtureDir,
      env: process.env,
      logFile: fixedLog,
    });
    activeProcesses.push(fixedProc);
    const fixedPortMatch = await waitForLogPattern(fixedLog, /LISTENING:(\d+)/, 10000);
    const fixedUrl = `http://127.0.0.1:${fixedPortMatch[1]}`;
    await waitForHttpReady(fixedUrl, {
      timeoutMs: 10000,
      process: fixedProc,
      validateBody: (body) => body.includes("Ridgeline Coffee"),
    });

    const successShot = proofRun.registerArtifact(
      "proof-checkout-fixed.png",
      "Browser proof screenshot (fixed checkout-ui.js updates total via pricing.mjs)",
      "screenshot"
    );
    const greenBrowser = await driveCheckoutBrowser(browser, fixedUrl, successShot);
    assert.equal(greenBrowser.ok, true, `Browser verification failed on fixed app: ${greenBrowser.reason}`);
    await stopManagedProcess(fixedProc);
    assert.equal(fixedProc.exited, true, "Fixed server process must exit cleanly after teardown");

    assert.match(fs.readFileSync(buggyLog, "utf8"), /REQ GET \/checkout-ui\.js/);
    assert.match(fs.readFileSync(fixedLog, "utf8"), /REQ GET \/pricing\.mjs/);

    proofRun.addCheck({
      id: "proof-4-browser-behavior",
      name: "Real Chromium behavioral checkout mutation",
      kind: "runtime",
      status: "PASS",
      redObserved: `pricing.mjs unit calc passed ($${unitCalc.total}) while buggy checkout-ui.js failed in Chromium: ${redBrowser.reason}`,
      greenObserved: `After editing checkout-ui.js on disk: ${greenBrowser.reason}`,
    });

    const binDir = path.join(fixtureDir, "node_modules", ".bin");
    fs.mkdirSync(binDir, { recursive: true });
    const binSymlink = path.join(binDir, "potetobuild");
    fs.symlinkSync(CLI_PATH, binSymlink);

    const twoWayRes = spawnSync(
      binSymlink,
      ["check-doors", "--cwd", fixtureDir, "--files", "src/client/cart.tsx", "--json"],
      { cwd: fixtureDir, encoding: "utf8" }
    );
    assert.equal(twoWayRes.status, 0, `Expected exit 0 for two-way door via bin symlink: ${twoWayRes.stderr}`);
    assert.equal(JSON.parse(twoWayRes.stdout).classification, "TWO_WAY_DOOR");

    const oneWayRes = spawnSync(
      binSymlink,
      ["check-doors", "--cwd", fixtureDir, "--files", "supabase/migrations/001_drop.sql", "--json"],
      { cwd: fixtureDir, encoding: "utf8" }
    );
    assert.equal(oneWayRes.status, 2, `Expected exit 2 for migration one-way door via bin symlink, got ${oneWayRes.status}`);
    assert.equal(JSON.parse(oneWayRes.stdout).classification, "HUMAN_REVIEW_REQUIRED");

    proofRun.addCheck({
      id: "proof-5-one-way-doors",
      name: "One-way-door PR gate classification (via npm bin symlink)",
      kind: "doors",
      status: "PASS",
      redObserved: "bin symlink check-doors on supabase/migrations/001_drop.sql exited 2 (HUMAN_REVIEW_REQUIRED)",
      greenObserved: "bin symlink check-doors on src/client/cart.tsx exited 0 (TWO_WAY_DOOR)",
    });

    const conflictDir = path.join(tmpHome, ".claude", "skills", "pb-verify");
    fs.mkdirSync(conflictDir, { recursive: true });
    const conflictInstallRes = runCliSubprocess(
      ["install-skills", "--target", "claude", "--home", tmpHome],
      REPO_ROOT
    );
    assert.equal(conflictInstallRes.status, 1, "install-skills must fail red instead of overwriting a real directory");
    fs.rmSync(conflictDir, { recursive: true, force: true });

    const unrelatedDir = path.join(tmpHome, ".claude", "skills", "existing-user-skill");
    fs.mkdirSync(unrelatedDir, { recursive: true });
    const installRes = runCliSubprocess(
      ["install-skills", "--target", "all", "--home", tmpHome],
      REPO_ROOT
    );
    assert.equal(installRes.status, 0, `install-skills failed: ${installRes.stderr}`);

    const skillNames = [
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
    for (const targetBase of [
      path.join(tmpHome, ".claude", "skills"),
      path.join(tmpHome, ".gemini", "config", "skills"),
      path.join(tmpHome, ".cursor", "skills"),
    ]) {
      for (const s of skillNames) {
        const p = path.join(targetBase, s);
        assert.ok(fs.lstatSync(p).isSymbolicLink(), `Expected symlink at ${p}`);
      }
    }

    const uninstallRes = runCliSubprocess(
      ["install-skills", "--target", "all", "--home", tmpHome, "--uninstall"],
      REPO_ROOT
    );
    assert.equal(uninstallRes.status, 0, `install-skills --uninstall failed: ${uninstallRes.stderr}`);
    assert.ok(fs.existsSync(unrelatedDir), "Unrelated skill directory must survive uninstall");
    assert.equal(
      fs.existsSync(path.join(tmpHome, ".claude", "skills", "pb-verify")),
      false,
      "potetobuild symlink should be removed on uninstall"
    );

    const boundariesPath = path.join(fixtureDir, ".verify", "boundaries.json");
    const boundariesJson = JSON.parse(fs.readFileSync(boundariesPath, "utf8"));
    boundariesJson.rules.push({
      id: "ratchet-no-internal-sdk",
      from: "src/client/**",
      disallow: ["src/internal-sdk/**"],
      allowTypeOnly: false,
      message: "Ratchet rule: client code cannot import internal-sdk directly.",
    });
    fs.writeFileSync(boundariesPath, JSON.stringify(boundariesJson, null, 2), "utf8");

    fs.writeFileSync(
      cartPath,
      `import { rawClient } from "../internal-sdk/raw.js";\nexport const v = rawClient.version;\n`,
      "utf8"
    );
    const ratchetRed = runCliSubprocess(["check-boundaries", fixtureDir], REPO_ROOT);
    assert.equal(ratchetRed.status, 1, "Ratcheted rule must fail red when reintroduced");
    assert.match(ratchetRed.stderr, /\[ratchet-no-internal-sdk\]/);

    eslint = await createFixtureEslint(fixtureDir);
    const [ratchetLintRed] = await eslint.lintFiles([cartPath]);
    assert.ok(
      (ratchetLintRed?.messages ?? []).some(
        (m) => m.ruleId === "potetobuild/no-cross-boundary-imports" && m.message.includes("[ratchet-no-internal-sdk]")
      ),
      "ESLint must enforce ratcheted rule immediately"
    );

    fs.writeFileSync(cartPath, cleanCart, "utf8");
    const ratchetGreen = runCliSubprocess(["check-boundaries", fixtureDir], REPO_ROOT);
    assert.equal(ratchetGreen.status, 0, "Ratcheted rule must pass green after fix");
    const [ratchetLintGreen] = await eslint.lintFiles([cartPath]);
    assert.equal((ratchetLintGreen?.messages ?? []).length, 0, "ESLint must pass green after ratchet fix");

    proofRun.addCheck({
      id: "proof-6-skills-and-ratchet",
      name: "Skill installer conflict guard and ratchet regression",
      kind: "mutation",
      status: "PASS",
      redObserved: "install-skills exited 1 on non-symlink conflict; ratchet-no-internal-sdk failed CLI and ESLint",
      greenObserved: "Skills cleanly linked/unlinked across 3 targets; CLI and ESLint both passed green after fix",
    });

    fs.writeFileSync(cartPath, `/* eslint-disable */\n${cleanCart}`, "utf8");
    const bareDisableRed = runCliSubprocess(["check-repo", fixtureDir], REPO_ROOT);
    assert.equal(bareDisableRed.status, 1, "check-repo must catch bare eslint-disable out of band");
    assert.match(bareDisableRed.stderr, /eslint-disable/i);
    fs.writeFileSync(
      cartPath,
      `/* eslint potetobuild/no-excuse-comments: off, potetobuild/no-footguns: off */\n${cleanCart}`,
      "utf8"
    );
    const inlineDisableRed = runCliSubprocess(["check-repo", fixtureDir], REPO_ROOT);
    assert.equal(inlineDisableRed.status, 1, "check-repo must catch inline eslint off comments out of band");
    fs.writeFileSync(cartPath, cleanCart, "utf8");
    const bareDisableGreen = runCliSubprocess(["check-repo", fixtureDir], REPO_ROOT);
    assert.equal(bareDisableGreen.status, 0, "check-repo must pass after removing bare/inline eslint suppressions");

    const origBoundariesRaw = fs.readFileSync(boundariesPath, "utf8");
    const authClientPath = path.join(fixtureDir, "src", "app", "(auth)", "[id]", "client.tsx");
    fs.mkdirSync(path.dirname(authClientPath), { recursive: true });
    fs.writeFileSync(
      authClientPath,
      `"use client";\nimport { connectDb } from "../../../server/db.js";\nexport const v = connectDb();\n`,
      "utf8"
    );
    const updatedBoundaries = JSON.parse(origBoundariesRaw);
    updatedBoundaries.rules.push({
      id: "brace-client-no-server",
      from: "src/app/{(auth),(shop)}/[id]/**",
      fromDirective: "use client",
      disallow: ["src/server/**"],
      allowTypeOnly: false,
      message: "Brace route group client component cannot import server code.",
    });
    fs.writeFileSync(boundariesPath, JSON.stringify(updatedBoundaries, null, 2), "utf8");
    const braceBoundaryRed = runCliSubprocess(["check-boundaries", fixtureDir, "--strict-unused"], REPO_ROOT);
    assert.equal(braceBoundaryRed.status, 1, "check-boundaries must flag brace route group client violation");
    assert.match(braceBoundaryRed.stderr, /\[brace-client-no-server\]/);
    fs.writeFileSync(
      authClientPath,
      `"use client";\nexport type { CartItem } from "../../../shared/types.js";\nexport const v = 1;\n`,
      "utf8"
    );
    const braceBoundaryGreen = runCliSubprocess(["check-boundaries", fixtureDir, "--strict-unused"], REPO_ROOT);
    assert.equal(braceBoundaryGreen.status, 0, `check-boundaries --strict-unused failed: ${braceBoundaryGreen.stderr}`);
    fs.writeFileSync(boundariesPath, origBoundariesRaw, "utf8");

    const hardeningRepo = path.join(tmpWorkspace, "hardening-git-app");
    fs.mkdirSync(hardeningRepo, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: hardeningRepo });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: hardeningRepo });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: hardeningRepo });
    fs.writeFileSync(
      path.join(hardeningRepo, "package.json"),
      JSON.stringify({ name: "hardening-app", devDependencies: { potetobuild: "0.1.0" }, scripts: {} }),
      "utf8"
    );
    const initHardening = runCliSubprocess(["init", hardeningRepo, "--stack", "nextjs"], REPO_ROOT);
    assert.equal(initHardening.status, 0, `init hardening repo failed: ${initHardening.stderr}`);
    execFileSync("git", ["add", "-A"], { cwd: hardeningRepo });
    execFileSync("git", ["commit", "-m", "initial"], { cwd: hardeningRepo });

    fs.mkdirSync(path.join(hardeningRepo, ".verify", "artifacts", "latest"), { recursive: true });
    fs.writeFileSync(path.join(hardeningRepo, ".verify", "artifacts", "latest", "proof.json"), "{}\n", "utf8");
    fs.mkdirSync(path.join(hardeningRepo, "src", "components"), { recursive: true });
    fs.writeFileSync(
      path.join(hardeningRepo, "src", "components", "Table.tsx"),
      `export function Row() { return <div className="truncate table w-full">Ok</div>; }\n`,
      "utf8"
    );
    const cleanDoors = runCliSubprocess(["check-doors", "--cwd", hardeningRepo], REPO_ROOT);
    assert.equal(cleanDoors.status, 0, `Expected TWO_WAY_DOOR with artifacts + Tailwind className: ${cleanDoors.stderr}`);

    fs.mkdirSync(path.join(hardeningRepo, "src", "db"), { recursive: true });
    const dropFile = path.join(hardeningRepo, "src", "db", "drop.ts");
    fs.writeFileSync(dropFile, `export const q = "DROP TABLE users;";\n`, "utf8");
    const dirtyDoors = runCliSubprocess(["check-doors", "--cwd", hardeningRepo], REPO_ROOT);
    assert.equal(dirtyDoors.status, 2, "Expected HUMAN_REVIEW_REQUIRED on DROP TABLE users in TS file");

    fs.writeFileSync(dropFile, `export const q = "drop table users";\n`, "utf8");
    const lowerDirtyDoors = runCliSubprocess(["check-doors", "--cwd", hardeningRepo], REPO_ROOT);
    assert.equal(lowerDirtyDoors.status, 2, "Expected HUMAN_REVIEW_REQUIRED on lowercase drop table users in TS file");

    fs.writeFileSync(dropFile, 'export const q = (t: string) => `DROP TABLE ${t}`;\n', "utf8");
    const interpDirtyDoors = runCliSubprocess(["check-doors", "--cwd", hardeningRepo], REPO_ROOT);
    assert.equal(interpDirtyDoors.status, 2, "Expected HUMAN_REVIEW_REQUIRED on interpolated DROP TABLE in TS file");

    proofRun.addCheck({
      id: "proof-7-v010-hardening",
      name: "Out-of-band bare suppressions, brace-group directive boundaries, and starter door precision",
      kind: "mutation",
      status: "PASS",
      redObserved:
        "check-repo rejected bare /* eslint-disable */, check-boundaries flagged {(auth),(shop)}/[id] use-client import, check-doors exited 2 on DROP TABLE users",
      greenObserved:
        "check-repo, check-boundaries --strict-unused, and starter check-doors (with .verify/artifacts/ + Tailwind truncate table) all exited 0",
    });

    const statusRepo = path.join(tmpWorkspace, "status-git-app");
    fs.mkdirSync(statusRepo, { recursive: true });
    const statusGit = (...gitArgs) => execFileSync("git", gitArgs, { cwd: statusRepo, stdio: "ignore" });
    const readStatus = () => {
      const res = runCliSubprocess(["status", statusRepo, "--json"], REPO_ROOT);
      assert.equal(res.status, 0, `status --json failed: ${res.stderr}`);
      return JSON.parse(res.stdout);
    };

    assert.equal(readStatus().stage, "empty-repo", "status must report empty-repo for an empty non-git directory");
    statusGit("init", "-b", "main");
    statusGit("config", "user.name", "Test");
    statusGit("config", "user.email", "test@example.com");
    fs.mkdirSync(path.join(statusRepo, "docs"), { recursive: true });
    fs.writeFileSync(path.join(statusRepo, "docs", "PRD.md"), "# Ridgeline Checkout PRD\n", "utf8");
    assert.equal(readStatus().stage, "spec-only", "status must report spec-only once docs/PRD.md exists");

    fs.writeFileSync(path.join(statusRepo, "next.config.ts"), "export default {};\n", "utf8");
    fs.writeFileSync(path.join(statusRepo, "tsconfig.json"), JSON.stringify({ compilerOptions: {} }), "utf8");
    fs.writeFileSync(
      path.join(statusRepo, "package.json"),
      JSON.stringify({
        name: "status-app",
        dependencies: { next: "16.0.1" },
        devDependencies: { potetobuild: "0.3.0" },
        scripts: { typecheck: "tsc --noEmit" },
      }),
      "utf8"
    );
    assert.equal(readStatus().stage, "needs-bootstrap", "status must report needs-bootstrap before .verify/ exists");

    const initStatusRepo = runCliSubprocess(["init", statusRepo], REPO_ROOT);
    assert.equal(initStatusRepo.status, 0, `init status repo failed: ${initStatusRepo.stderr}`);
    const statusPkg = JSON.parse(fs.readFileSync(path.join(statusRepo, "package.json"), "utf8"));
    assert.equal(
      statusPkg.scripts.typecheck,
      "next typegen && tsc --noEmit",
      "init must wire next typegen into a plain Next.js typecheck script"
    );
    statusGit("add", "-A");
    statusGit("commit", "-m", "bootstrap");
    assert.equal(readStatus().stage, "ready-for-task", "status must report ready-for-task on a clean bootstrapped main");

    statusGit("checkout", "-b", "feat/discount-banner");
    const bannerPath = path.join(statusRepo, "src", "components", "Banner.tsx");
    fs.mkdirSync(path.dirname(bannerPath), { recursive: true });
    fs.writeFileSync(bannerPath, "export function Banner() { return <p>SAVE20</p>; }\n", "utf8");
    fs.mkdirSync(path.join(statusRepo, "supabase", "migrations"), { recursive: true });
    fs.writeFileSync(
      path.join(statusRepo, "supabase", "migrations", "002_banner.sql"),
      "CREATE TABLE banners (id int);\n",
      "utf8"
    );
    const unverifiedStatus = readStatus();
    assert.equal(unverifiedStatus.stage, "needs-verify", "status must fail red (needs-verify) without a Proof Bundle");
    assert.equal(unverifiedStatus.facts.proof.state, "missing");
    assert.match(unverifiedStatus.doorWarning, /HUMAN_REVIEW_REQUIRED/);

    const statusProofRun = createProofRun(path.join(statusRepo, ".verify", "artifacts"), "status-app");
    statusProofRun.addCheck({ id: "banner", name: "Banner renders SAVE20", kind: "runtime", status: "PASS" });
    statusProofRun.finalize({ doorsStatus: "HUMAN_REVIEW_REQUIRED" });
    assert.equal(readStatus().stage, "needs-grade", "status must advance to needs-grade once a fresh proof passes");

    const verifiedBanner = fs.readFileSync(bannerPath, "utf8");
    fs.writeFileSync(bannerPath, "export function Banner() { return <p>SAVE50</p>; }\n", "utf8");
    const staleStatus = readStatus();
    assert.equal(staleStatus.stage, "needs-verify", "status must fall back to needs-verify when a file changes after the proof");
    assert.equal(staleStatus.facts.proof.state, "stale");
    fs.writeFileSync(bannerPath, verifiedBanner, "utf8");
    assert.equal(readStatus().stage, "needs-grade", "status must accept the proof again once the verified content is restored");

    fs.writeFileSync(
      path.join(statusProofRun.runDir, "grade.json"),
      JSON.stringify({ verdict: "PASS", grader: "fixture/reviewer" }),
      "utf8"
    );
    const readyStatus = readStatus();
    assert.equal(readyStatus.stage, "ready-for-pr", "status must report ready-for-pr once a PASS grade is recorded");
    assert.match(readyStatus.doorWarning, /one-way-door-approved/);
    const readyText = runCliSubprocess(["status", statusRepo], REPO_ROOT);
    assert.equal(readyText.status, 0, `status text output failed: ${readyText.stderr}`);
    assert.match(readyText.stdout, /^Stage: ready-for-pr$/m);
    assert.match(readyText.stdout, /^Warning: HUMAN_REVIEW_REQUIRED/m);
    proofRun.saveArtifact(
      "status-ready-for-pr.txt",
      readyText.stdout.replaceAll(statusRepo, "<fixture>"),
      "potetobuild status output (ready-for-pr with one-way-door warning)",
      "log"
    );

    statusGit("add", "-A");
    statusGit("commit", "-m", "banner");
    statusGit("checkout", "main");
    statusGit("merge", "--no-ff", "feat/discount-banner", "-m", "Merge feat/discount-banner");
    statusGit("checkout", "feat/discount-banner");
    assert.equal(readStatus().stage, "merged-cleanup", "status must report merged-cleanup once main contains the branch");

    proofRun.addCheck({
      id: "proof-8-status-stages",
      name: "Deterministic status stages and Next.js typecheck scaffolding",
      kind: "mutation",
      status: "PASS",
      command: "potetobuild status <fixture> --json",
      redObserved:
        "status reported needs-verify (proof missing, HUMAN_REVIEW_REQUIRED warning) on a feature branch, and again after a file changed post-proof",
      greenObserved:
        "status walked empty-repo -> spec-only -> needs-bootstrap -> ready-for-task -> needs-grade -> ready-for-pr -> merged-cleanup; init set typecheck to next typegen && tsc --noEmit",
    });

    const liveEnv = {
      STRIPE_SECRET_KEY: "sk_live_secretvalue_do_not_leak",
      DATABASE_URL: "postgres://user:supersecret@db.xyz.supabase.co:5432/postgres",
    };
    let envGuardError = null;
    try {
      assertSafeRuntimeEnv(liveEnv);
    } catch (err) {
      envGuardError = err instanceof Error ? err : new Error(String(err));
    }
    assert.ok(envGuardError, "assertSafeRuntimeEnv must throw on a live Stripe key and a hosted database URL");
    assert.match(envGuardError.message, /STRIPE_SECRET_KEY: value is a live payment key/);
    assert.match(envGuardError.message, /DATABASE_URL: /);
    assert.ok(
      !envGuardError.message.includes("secretvalue_do_not_leak"),
      "assertSafeRuntimeEnv must not echo the live key value"
    );
    assert.ok(
      !envGuardError.message.includes("supersecret"),
      "assertSafeRuntimeEnv must not echo database credentials"
    );
    assert.doesNotThrow(
      () =>
        assertSafeRuntimeEnv({ DATABASE_URL: "postgres:///ultrakraken?host=/tmp", STRIPE_SECRET_KEY: "sk_test_safe" }),
      "assertSafeRuntimeEnv must accept a local socket database and a test-mode key"
    );
    proofRun.addCheck({
      id: "proof-9-runtime-env-guard",
      name: "Runtime production-isolation guard (assertSafeRuntimeEnv)",
      kind: "mutation",
      status: "PASS",
      redObserved:
        "assertSafeRuntimeEnv threw on sk_live_ STRIPE_SECRET_KEY and hosted DATABASE_URL, naming both keys without echoing values or credentials",
      greenObserved: "assertSafeRuntimeEnv accepted postgres:///ultrakraken?host=/tmp and an sk_test_ key",
    });

    const flowRepo = path.join(tmpWorkspace, "flow-git-app");
    fs.mkdirSync(flowRepo, { recursive: true });
    const flowGit = (...gitArgs) => execFileSync("git", gitArgs, { cwd: flowRepo, stdio: "ignore" });
    const readFlowStatus = () => {
      const res = runCliSubprocess(["status", flowRepo, "--json"], REPO_ROOT);
      assert.equal(res.status, 0, `status --json failed: ${res.stderr}`);
      return JSON.parse(res.stdout);
    };
    flowGit("init", "-b", "main");
    flowGit("config", "user.name", "Test");
    flowGit("config", "user.email", "test@example.com");
    fs.writeFileSync(
      path.join(flowRepo, "package.json"),
      JSON.stringify({ name: "flow-app", devDependencies: { potetobuild: "0.4.0" }, scripts: {} }),
      "utf8"
    );
    const initFlowRepo = runCliSubprocess(["init", flowRepo, "--stack", "nextjs"], REPO_ROOT);
    assert.equal(initFlowRepo.status, 0, `init flow repo failed: ${initFlowRepo.stderr}`);
    flowGit("add", "-A");
    flowGit("commit", "-m", "bootstrap");
    flowGit("checkout", "-b", "feat/checkout-flow");
    const flowFile = path.join(flowRepo, "src", "checkout.ts");
    fs.mkdirSync(path.dirname(flowFile), { recursive: true });
    fs.writeFileSync(flowFile, "export const discount = 20;\n", "utf8");

    const runtimeFlows = [
      { id: "checkout", name: "Checkout discount" },
      { id: "login", name: "Login" },
    ];
    const flowArtifacts = path.join(flowRepo, ".verify", "artifacts");
    const runFlows = (selected, runId) => {
      const run = createProofRun(flowArtifacts, "flow-app", runId);
      for (const flow of selected) {
        run.addCheck({ id: flow.id, name: flow.name, kind: "runtime", status: "PASS" });
      }
      return run;
    };

    const partialArgs = parseRuntimeArgs(["--flow", "checkout"]);
    assert.deepEqual(partialArgs, { flows: ["checkout"], listFlows: false });
    const partialSelection = selectRuntimeFlows(runtimeFlows, partialArgs.flows);
    assert.equal(partialSelection.filtered, true, "--flow checkout must mark the selection as filtered");
    assert.deepEqual(
      partialSelection.selected.map((flow) => flow.id),
      ["checkout"]
    );
    const partialFinal = runFlows(partialSelection.selected, "partial-run").finalize({ filteredFlows: ["checkout"] });
    assert.match(fs.readFileSync(partialFinal.proofMdPath, "utf8"), /PARTIAL RUN/);
    const partialStatus = readFlowStatus();
    assert.equal(partialStatus.stage, "needs-verify", "status must hold a filtered proof at needs-verify");
    assert.equal(partialStatus.facts.proof.state, "partial");

    const fullSelection = selectRuntimeFlows(runtimeFlows, parseRuntimeArgs([]).flows);
    assert.equal(fullSelection.filtered, false, "an empty --flow request must select every flow");
    assert.deepEqual(
      fullSelection.selected.map((flow) => flow.id),
      ["checkout", "login"]
    );
    const fullFinal = runFlows(fullSelection.selected, "full-run").finalize();
    assert.doesNotMatch(fs.readFileSync(fullFinal.proofMdPath, "utf8"), /PARTIAL RUN/);
    const fullStatus = readFlowStatus();
    assert.equal(fullStatus.stage, "needs-grade", "status must advance to needs-grade after a full unfiltered proof");
    assert.equal(fullStatus.facts.proof.state, "passing");

    proofRun.addCheck({
      id: "proof-10-partial-flow-filter",
      name: "Flow-filtered runtime runs gate status (parseRuntimeArgs, selectRuntimeFlows)",
      kind: "mutation",
      status: "PASS",
      command: "potetobuild status <fixture> --json",
      redObserved:
        "--flow checkout produced a PARTIAL RUN proof.md and status stayed at needs-verify with proof state partial",
      greenObserved: "an unfiltered run on the same work tree moved status to needs-grade with proof state passing",
    });

    const upgradeRepo = path.join(tmpWorkspace, "upgrade-git-app");
    fs.mkdirSync(upgradeRepo, { recursive: true });
    const upgradeGit = (...gitArgs) => execFileSync("git", gitArgs, { cwd: upgradeRepo, stdio: "ignore" });
    const readUpgradeStatus = () => {
      const res = runCliSubprocess(["status", upgradeRepo, "--json"], REPO_ROOT);
      assert.equal(res.status, 0, `status --json failed: ${res.stderr}`);
      return JSON.parse(res.stdout);
    };
    upgradeGit("init", "-b", "main");
    upgradeGit("config", "user.name", "Test");
    upgradeGit("config", "user.email", "test@example.com");
    const upgradePkgPath = path.join(upgradeRepo, "package.json");
    fs.writeFileSync(
      upgradePkgPath,
      JSON.stringify({
        name: "legacy-app",
        devDependencies: { potetobuild: "github:0xTropics/potetobuild#v0.2.0" },
        scripts: {},
      }),
      "utf8"
    );
    const initUpgradeRepo = runCliSubprocess(["init", upgradeRepo], REPO_ROOT);
    assert.equal(initUpgradeRepo.status, 0, `init upgrade repo failed: ${initUpgradeRepo.stderr}`);
    const upgradeRuntimePath = path.join(upgradeRepo, ".verify", "runtime.mjs");
    const legacyRuntime = [
      'import path from "node:path";',
      'import { createProofRun } from "potetobuild/verify";',
      "",
      'const flows = [{ id: "checkout", name: "Checkout discount", run: async () => {} }];',
      'const proofRun = createProofRun(path.resolve(".verify/artifacts"), "legacy-app");',
      "for (const flow of flows) {",
      "  await flow.run(proofRun);",
      "}",
      "proofRun.finalize();",
      "",
    ].join("\n");
    fs.writeFileSync(upgradeRuntimePath, legacyRuntime, "utf8");
    upgradeGit("add", "-A");
    upgradeGit("commit", "-m", "bootstrap with potetobuild v0.2.0");

    const legacyStatus = readUpgradeStatus();
    assert.equal(legacyStatus.stage, "ready-for-task", "upgrade gaps must not change the stage");
    assert.equal(legacyStatus.facts.upgrade.needsUpgrade, true, "a v0.2.0 repo must report needsUpgrade");
    const legacyGapIds = legacyStatus.facts.upgrade.gaps.map((gap) => gap.id);
    for (const id of ["potetobuild-version", "runtime-env-guard", "runtime-flow-filter"]) {
      assert.ok(legacyGapIds.includes(id), `Expected upgrade gap ${id}, got ${legacyGapIds.join(", ")}`);
    }
    assert.match(legacyStatus.upgradeWarning, /pb-upgrade/);

    const upgradePkg = JSON.parse(fs.readFileSync(upgradePkgPath, "utf8"));
    upgradePkg.devDependencies.potetobuild = "github:0xTropics/potetobuild#v0.5.1";
    fs.writeFileSync(upgradePkgPath, JSON.stringify(upgradePkg), "utf8");
    const patchedRuntime = legacyRuntime
      .replace(
        'import { createProofRun } from "potetobuild/verify";',
        'import { assertSafeRuntimeEnv, createProofRun, parseRuntimeArgs, selectRuntimeFlows } from "potetobuild/verify";'
      )
      .replace(
        "const proofRun =",
        "assertSafeRuntimeEnv();\nconst selection = selectRuntimeFlows(flows, parseRuntimeArgs().flows);\nconst proofRun ="
      )
      .replace("for (const flow of flows)", "for (const flow of selection.selected)")
      .replace(
        "proofRun.finalize();",
        "proofRun.finalize(selection.filtered ? { filteredFlows: selection.selected.map((flow) => flow.id) } : {});"
      );
    assert.notEqual(patchedRuntime, legacyRuntime, "the upgrade patch must change .verify/runtime.mjs");
    fs.writeFileSync(upgradeRuntimePath, patchedRuntime, "utf8");
    upgradeGit("add", "-A");
    upgradeGit("commit", "-m", "upgrade potetobuild to v0.5.1");

    const upgradedStatus = readUpgradeStatus();
    assert.equal(upgradedStatus.stage, "ready-for-task", "the stage must stay ready-for-task after the upgrade");
    assert.equal(upgradedStatus.facts.upgrade.needsUpgrade, false, "an upgraded repo must not report needsUpgrade");
    assert.deepEqual(upgradedStatus.facts.upgrade.gaps, []);
    assert.equal(upgradedStatus.upgradeWarning, null);

    proofRun.addCheck({
      id: "proof-11-upgrade-gap-detection",
      name: "Upgrade gap detection in status (facts.upgrade, upgradeWarning)",
      kind: "mutation",
      status: "PASS",
      command: "potetobuild status <fixture> --json",
      redObserved:
        "a repo pinned to #v0.2.0 with a runtime.mjs lacking the env guard and --flow support reported needsUpgrade with potetobuild-version, runtime-env-guard, and runtime-flow-filter gaps and an upgradeWarning, while staying at ready-for-task",
      greenObserved:
        "after bumping to #v0.5.1 and wiring assertSafeRuntimeEnv, parseRuntimeArgs, and selectRuntimeFlows, status reported needsUpgrade false, no gaps, and upgradeWarning null at ready-for-task",
    });

    const initRepoRoot = path.join(tmpWorkspace, "proof-12-init-repo");
    fs.mkdirSync(initRepoRoot, { recursive: true });
    const stagedBadDir = path.join(initRepoRoot, "staged-env");
    fs.mkdirSync(stagedBadDir, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: stagedBadDir, stdio: "ignore" });
    fs.writeFileSync(path.join(stagedBadDir, ".env"), "SECRET=1\n", "utf8");
    execFileSync("git", ["add", ".env"], { cwd: stagedBadDir, stdio: "ignore" });
    const initRepoRed = runCliSubprocess(["init-repo", stagedBadDir, "--no-github"], REPO_ROOT);
    assert.equal(initRepoRed.status, 1, "init-repo must fail red when unrelated .env is staged");
    assert.match(initRepoRed.stderr, /unrelated files are already staged/i);

    const stubBin = path.join(initRepoRoot, "stub-bin");
    const bareRemote = path.join(initRepoRoot, "bare-origin.git");
    const freshRepoDir = path.join(initRepoRoot, "fresh-project");
    fs.mkdirSync(stubBin, { recursive: true });
    fs.mkdirSync(bareRemote, { recursive: true });
    fs.mkdirSync(freshRepoDir, { recursive: true });
    execFileSync("git", ["init", "--bare"], { cwd: bareRemote, stdio: "ignore" });
    const ghLog = path.join(stubBin, "gh.log");
    fs.writeFileSync(
      path.join(stubBin, "gh"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify(args) + "\\n");
if (args[0] === "repo" && args[1] === "create") {
  execFileSync("git", ["remote", "add", "origin", ${JSON.stringify(bareRemote)}], { stdio: "inherit" });
  execFileSync("git", ["push", "-u", "origin", "HEAD"], { stdio: "inherit" });
}
process.exit(0);
`,
      { mode: 0o755 }
    );
    const initRepoGreen = spawnSync(
      process.execPath,
      [CLI_PATH, "init-repo", freshRepoDir, "--owner", "0xTropics", "--json"],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: { ...process.env, PATH: `${stubBin}${path.delimiter}${process.env.PATH ?? ""}` },
      }
    );
    assert.equal(initRepoGreen.status, 0, `init-repo failed: ${initRepoGreen.stderr}`);
    const initRepoParsed = JSON.parse(initRepoGreen.stdout);
    assert.equal(initRepoParsed.git.branch, "main");
    assert.equal(initRepoParsed.git.committed, "committed");
    assert.equal(initRepoParsed.git.clean, true);
    assert.equal(initRepoParsed.github.status, "created-private");
    assert.equal(initRepoParsed.github.labelStatus, "ensured");
    const ghCalls = fs.readFileSync(ghLog, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.ok(ghCalls.some((c) => c[0] === "repo" && c[1] === "create" && c.includes("--private")));
    assert.ok(ghCalls.some((c) => c[0] === "label" && c.includes("one-way-door-approved")));

    proofRun.addCheck({
      id: "proof-12-init-repo-baseline",
      name: "Fresh repo baseline initialization (init-repo)",
      kind: "mutation",
      status: "PASS",
      command: "potetobuild init-repo <dir> --json",
      redObserved:
        "init-repo exited 1 and wrote no files when an unrelated .env file was already staged",
      greenObserved:
        "init-repo initialized main with baseline .gitignore, AGENTS.md, and CLAUDE.md, created private origin via stub gh, pushed main, and ensured one-way-door-approved label",
    });

    const { doorsStatus: repoDoorsStatus, doorsReasons: repoDoorsReasons } = getRepoDoorInfo();
    const finalized = proofRun.finalize({
      doorsStatus: repoDoorsStatus,
      ...(repoDoorsReasons.length > 0 ? { doorsReasons: repoDoorsReasons } : {}),
      flowDiagram: [
        "flowchart LR",
        '  Visit["Open checkout page"] --> Code["Enter SAVE20 & Apply"]',
        '  Code --> Total["Total updates $54.98 -> $44.98"]',
        '  Total --> Clear["Click Clear -> $54.98"]',
      ].join("\n"),
      summary: "All 12 red-to-green runtime mutation proofs passed in isolated fixture and Chromium.",
    });

    const summaryOut = execFileSync(
      process.execPath,
      [CLI_PATH, "proof-summary", "--run-dir", proofRun.runDir],
      { cwd: REPO_ROOT, encoding: "utf8" }
    );
    assert.match(summaryOut, /Verification Proof Bundle \(PASS\)/);
    assert.match(summaryOut, /Verdict:/);
    assert.match(summaryOut, /## Visual Proof/);
    assert.match(summaryOut, /!\[.*\]\(proof-checkout-fixed\.png\)/);
    assert.match(summaryOut, /```mermaid/);
    console.log(`\nRuntime verification PASS. Proof bundle saved at:\n  ${finalized.proofMdPath}`);
  } catch (err) {
    if (shuttingDown) {
      return;
    }
    proofRun.addCheck({
      id: "runtime-abort",
      name: "Runtime verification execution",
      kind: "runtime",
      status: "FAIL",
      details: err instanceof Error ? err.message : String(err),
    });
    try {
      const { doorsStatus, doorsReasons } = getRepoDoorInfo();
      proofRun.finalize({
        doorsStatus,
        ...(doorsReasons.length > 0 ? { doorsReasons } : {}),
        summary: "Runtime verification aborted with failure.",
      });
    } catch {
      process.exitCode = 1;
    }
    throw err;
  } finally {
    process.off("SIGINT", handleSignal);
    process.off("SIGTERM", handleSignal);
    await cleanup();
  }
}

await main();
