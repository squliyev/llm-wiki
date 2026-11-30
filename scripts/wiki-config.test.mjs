import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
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
  assert.throws(() => loadConfig(dir('{ "codeDirs": "src" }')), /codeDirs must be/);
  for (const bad of ["../x", "a/../b", "/abs", "", ".", "a//b", ":(exclude)x", "C:/x", 3])
    assert.throws(
      () => loadConfig(dir(JSON.stringify({ codeDirs: [bad] }))),
      /llm-wiki\.config\.json: codeDirs: .* is not a repo-relative directory/,
      String(bad),
    );
});

test("dirs are normalised", () => {
  const cfg = loadConfig(dir('{ "codeDirs": ["./src/", "src", "lib//"], "featureDocs": { "dir": "./specs/" } }'));
  assert.deepEqual(cfg.codeDirs, ["src", "lib"]);
  assert.equal(cfg.featureDocs.dir, "specs");
});

test("nested and unknown keys are validated with the file name", () => {
  const bad = {
    '{ "codeDir": ["src"] }': /unknown key codeDir/,
    '{ "featureDocs": "docs" }': /featureDocs must be an object/,
    '{ "featureDocs": { "dir": 1 } }': /featureDocs\.dir/,
    '{ "featureDocs": { "names": "spec.md" } }': /featureDocs\.names must be/,
    '{ "featureDocs": { "name": [] } }': /featureDocs: unknown key name/,
    '{ "commandParity": [] }': /commandParity must be an object/,
    '{ "commandParity": { "ciJob": 1 } }': /commandParity\.ciJob must be a string/,
    '{ "commandParity": { "preCommitScript": false } }': /preCommitScript must be a string or null/,
    '{ "commandParity": { "ciJobs": "x" } }': /commandParity: unknown key ciJobs/,
  };
  for (const [json, re] of Object.entries(bad))
    assert.throws(() => loadConfig(dir(json)), (e) => /^llm-wiki\.config\.json: /.test(e.message) && re.test(e.message), json);
  assert.equal(loadConfig(dir('{ "$schema": "x", "commandParity": { "preCommitScript": null } }')).commandParity?.preCommitScript, null);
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

