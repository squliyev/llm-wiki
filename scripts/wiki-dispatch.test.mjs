import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hasDispatch } from "./wiki-dispatch.mjs";

test("hasDispatch finds every YAML form of the trigger", () => {
  for (const yes of [
    "on: workflow_dispatch\n",
    "on: [push, workflow_dispatch]\n",
    'on: "workflow_dispatch"\n',
    'on: [push, "workflow_dispatch"]\n',
    "on: {workflow_dispatch: {}}\n",
    "on: { push: { branches: [main] }, 'workflow_dispatch': null }\n",
    "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n    inputs: {}\n",
    "on:\n  - push\n  - workflow_dispatch\n",
    '"on":\r\n  workflow_dispatch:\r\n',
    // Far down a long file: the old check read through a pipe and could stop early.
    `name: x\n${"# filler\n".repeat(5000)}on:\n  workflow_dispatch:\n`,
  ])
    assert.equal(hasDispatch(yes), true, yes.slice(0, 40));
  for (const no of [
    "on:\n  push:\n  # workflow_dispatch:\n",
    "on: push # workflow_dispatch later\n",
    "on:\n  push:\n    paths: [workflow_dispatch]\n",
    "on:\n  push:\njobs:\n  workflow_dispatch:\n    runs-on: x\n",
    "# on: workflow_dispatch\nname: x\n",
    "name: workflow_dispatch\non: push\n",
    "on: {push: {branches: [workflow_dispatch]}}\n",
    'on: [push, "workflow_dispatch_x"]\n',
  ])
    assert.equal(hasDispatch(no), false, no);
});

test("lists only existing workflows that declare the trigger, plus reviewWorkflow", () => {
  const dir = mkdtempSync(join(tmpdir(), "wiki-dispatch-"));
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  writeFileSync(join(dir, ".github/workflows/ci.yml"), "on:\n  pull_request:\n");
  writeFileSync(join(dir, ".github/workflows/wiki-check.yml"), "on:\n  workflow_dispatch:\n");
  writeFileSync(join(dir, ".github/workflows/review.yml"), "on: [workflow_dispatch]\n");
  writeFileSync(join(dir, "llm-wiki.config.json"), '{"reviewWorkflow": "review.yml"}');
  const r = spawnSync(process.execPath, ["scripts/wiki-dispatch.mjs", "--root", dir], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "wiki-check.yml\nreview.yml\n");
  assert.match(r.stderr, /Skipped ci\.yml: no workflow_dispatch trigger/);

  writeFileSync(join(dir, "llm-wiki.config.json"), '{"reviewWorkflow": "../x.yml"}');
  const bad = spawnSync(process.execPath, ["scripts/wiki-dispatch.mjs", "--root", dir], { encoding: "utf8" });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /reviewWorkflow/);
});
