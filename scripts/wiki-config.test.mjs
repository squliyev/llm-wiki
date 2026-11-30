import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  allowRule,
  DEFAULTS,
  isFeatureDoc,
  loadConfig,
  packageManager,
  rootArg,
  runScript,
} from "./wiki-config.mjs";

const dir = (/** @type {string | undefined} */ config) => {
  const d = mkdtempSync(join(tmpdir(), "wc-"));
  if (config !== undefined) writeFileSync(join(d, "llm-wiki.config.json"), config);
  return d;
};

test("no config file gives the defaults", () => {
  assert.deepEqual(loadConfig(dir()), DEFAULTS);
});

test("a config overrides only the keys it sets", () => {
  const cfg = loadConfig(dir('{ "codeDirs": ["lib/"], "featureDocs": { "dir": "specs" } }'));
  assert.deepEqual(cfg.codeDirs, ["lib"]);
  assert.deepEqual(cfg.contractDirs, []);
  assert.deepEqual(cfg.featureDocs, { dir: "specs", names: DEFAULTS.featureDocs.names });
  assert.equal(cfg.commandParity, null);
});

test("commandParity: {} turns the check on with defaults", () => {
  assert.deepEqual(loadConfig(dir('{ "commandParity": {} }')).commandParity, {
    ciWorkflow: ".github/workflows/ci.yml",
    ciJob: "ci",
    preCommitScript: "pre-commit",
  });
});

test("bad JSON and bad dirs fail with the file name", () => {
  assert.throws(() => loadConfig(dir("{ nope")), /llm-wiki\.config\.json: invalid JSON/);
  assert.throws(() => loadConfig(dir("[]")), /must be a JSON object/);
  assert.throws(() => loadConfig(dir('{ "codeDirs": ["../x"] }')), /codeDirs must be/);
  assert.throws(() => loadConfig(dir('{ "codeDirs": "src" }')), /codeDirs must be/);
});

test("feature doc names: exact or *-suffix", () => {
  assert.ok(isFeatureDoc(DEFAULTS, "design.md"));
  assert.ok(isFeatureDoc(DEFAULTS, "ui-spec.md"));
  assert.ok(!isFeatureDoc(DEFAULTS, "notes.md"));
});

test("--root is parsed and removed from argv", () => {
  const argv = ["--root", "/x", "docs/wiki"];
  assert.equal(rootArg(argv, "/cwd"), "/x");
  assert.deepEqual(argv, ["docs/wiki"]);
  assert.equal(rootArg([], "/cwd"), "/cwd");
  assert.throws(() => rootArg(["--root"], "/cwd"), /--root needs a directory/);
});

test("the package manager comes from the lockfile and decides the script command", () => {
  const d = dir();
  assert.equal(packageManager(d), "npm");
  assert.equal(runScript("npm", "wiki:lint"), "npm run wiki:lint");
  writeFileSync(join(d, "pnpm-lock.yaml"), "");
  assert.equal(packageManager(d), "pnpm");
  assert.equal(runScript("pnpm", "wiki:lint"), "pnpm wiki:lint");
  assert.equal(runScript("bun", "wiki:lint"), "npm run wiki:lint");
});

// Copilot CLI rule forms verified against the CLI: `shell(npm run wiki:lint)` and `shell(bun run:*)` are denied.
test("the allow rule matches the script command with any arguments", () => {
  assert.equal(allowRule("npm", "wiki:lint"), "shell(npm run:*)");
  assert.equal(allowRule("bun", "wiki:lint"), "shell(npm run:*)");
  assert.equal(allowRule("pnpm", "wiki:sync"), "shell(pnpm wiki:sync)");
  assert.equal(allowRule("yarn", "wiki:lint"), "shell(yarn wiki:lint)");
});
