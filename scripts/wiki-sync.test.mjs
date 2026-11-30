import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  copilotEnv,
  discardWikiRun,
  ingestPrompt,
  ingestToolFlags,
  splitSafeSources,
  wikiChanges,
} from "./wiki-sync.mjs";

const SYNC = fileURLToPath(new URL("./wiki-sync.mjs", import.meta.url));

test("ingest flags: no allow-all, writes scoped to the wiki by absolute path, risky tools denied", () => {
  const flags = ingestToolFlags("/repo");
  assert.ok(!flags.some((f) => f.startsWith("--allow-all") || f === "--yolo"), flags.join(" "));
  const allowed = flags.filter((f) => f.startsWith("--allow-tool="));
  assert.deepEqual(
    allowed.filter((f) => f.includes("write")),
    ["--allow-tool=write(/repo/docs/wiki/**)"],
  );
  assert.ok(!allowed.some((f) => /shell\((git:\*|node|sh|bash)?\)/.test(f)), allowed.join(" "));
  // git log/diff/show --output=<path> write files outside the wiki scope.
  assert.ok(!allowed.some((f) => f.includes("shell(git")), allowed.join(" "));
  // `npm run:*` is the only npm form the CLI matches, and `npm run --prefix <dir>` escapes it.
  assert.deepEqual(
    allowed.filter((f) => f.includes("shell(")),
    [],
  );
  for (const f of [
    "--deny-tool=shell(git commit)",
    "--deny-tool=shell(git push)",
    "--deny-tool=url",
    "--deny-tool=write(/repo/docs/wiki/log.md)",
    "--no-ask-user",
  ])
    assert.ok(flags.includes(f), f);
});

test("ingest flags escape glob characters in the repo root", () => {
  assert.ok(ingestToolFlags("/a*b").includes("--allow-tool=write(/a[*]b/docs/wiki/**)"));
});

test("nested copilot env turns the repo hooks off and keeps the caller's env", () => {
  const env = copilotEnv({ PATH: "/bin", WIKI_HOOKS: "on" }, "/h");
  assert.deepEqual(env, { PATH: "/bin", WIKI_HOOKS: "off", COPILOT_HOME: "/h" });
});

test("nested copilot env drops the caller's auto-approval variables", () => {
  const env = copilotEnv(
    { PATH: "/bin", COPILOT_ALLOW_ALL: "true", COPILOT_ASSISTED_APPROVAL: "1" },
    "/h",
  );
  assert.deepEqual(env, { PATH: "/bin", WIKI_HOOKS: "off", COPILOT_HOME: "/h" });
});

test("sources with unsafe path characters are split off and never reach the prompt", () => {
  const sources = ["docs/raw/ok-1.md", "docs/raw/a b.md", "docs/raw/$(touch x).md", "docs/raw/x;y"]
    .concat(["docs/raw/n\nl.md", "docs/raw/@scope/v1+2.md", "-x.md", "docs/../x.md", "../x.md"])
    .map((path) => ({ path }));
  const { safe, unsafe } = splitSafeSources(sources);
  assert.deepEqual(
    safe.map((s) => s.path),
    ["docs/raw/ok-1.md", "docs/raw/@scope/v1+2.md"],
  );
  assert.equal(unsafe.length, 7);
  const prompt = ingestPrompt(
    safe.map((s) => s.path),
    [],
  );
  for (const s of unsafe) assert.ok(!prompt.includes(s.path));
});

test("sync skips an unsafe source with a warning: not in the prompt, args or log", () => {
  /** @type {(cwd: string, ...a: string[]) => string} */
  const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const r = mkdtempSync(join(tmpdir(), "ws-"));
  git(r, "init", "-q");
  mkdirSync(join(r, "docs/wiki"), { recursive: true });
  mkdirSync(join(r, "docs/raw"), { recursive: true });
  writeFileSync(join(r, "docs/wiki/index.md"), "# Index\n");
  writeFileSync(join(r, "docs/wiki/log.md"), "# Wiki log\n");
  git(r, "add", "-A");
  git(r, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
  writeFileSync(join(r, "docs/raw/good.md"), "a note\n");
  writeFileSync(join(r, "docs/raw/bad $(id).md"), "a note\n");

  const bin = mkdtempSync(join(tmpdir(), "ws-bin-"));
  const seen = join(bin, "seen");
  writeFileSync(
    join(bin, "copilot"),
    `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\nprintf '%s\\n' "$@" "WIKI_HOOKS=$WIKI_HOOKS" > "${seen}"\necho '{"type":"result","usage":{"premiumRequests":1}}'\n`,
  );
  chmodSync(join(bin, "copilot"), 0o755);
  const run = spawnSync(process.execPath, [SYNC], {
    cwd: r,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  // The safe source is still ingested and recorded, but the run fails so the skip isn't missed.
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /skipped "docs\/raw\/bad \$\(id\)\.md": unsafe/);
  assert.match(run.stderr, /1 pending source\(s\) skipped/);
  const args = readFileSync(seen, "utf8");
  assert.match(args, /ingest --auto docs\/raw\/good\.md$/m);
  assert.ok(!args.includes("bad"));
  assert.ok(!args.includes("--allow-all-tools"));
  assert.match(args, /^WIKI_HOOKS=off$/m);
  const log = readFileSync(join(r, "docs/wiki/log.md"), "utf8");
  assert.match(log, /^Sources: docs\/raw\/good\.md@\w+$/m);
  assert.ok(!log.includes("bad"));
});

/** @type {(cwd: string, ...a: string[]) => string} */
const gitIn = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
function wikiRepo() {
  const r = mkdtempSync(join(tmpdir(), "ws-"));
  gitIn(r, "init", "-q");
  mkdirSync(join(r, "docs/wiki"), { recursive: true });
  writeFileSync(join(r, "docs/wiki/index.md"), "# Index\n");
  writeFileSync(join(r, "docs/wiki/log.md"), "# Wiki log\n");
  gitIn(r, "add", "-A");
  gitIn(r, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
  return r;
}

test("sync refuses a --root or working directory that isn't the git toplevel", () => {
  const r = wikiRepo();
  mkdirSync(join(r, "pkg"));
  for (const [args, cwd] of [[["--root", join(r, "pkg"), "--check"], r], [["--check"], join(r, "pkg")]]) {
    const run = spawnSync(process.execPath, [SYNC, ...args], { cwd, encoding: "utf8" });
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stderr, /is not the git toplevel .*run from the repository root/);
  }
  const ok = spawnSync(process.execPath, [SYNC, "--root", r, "--check"], { cwd: join(r, "pkg"), encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  writeFileSync(join(r, "llm-wiki.config.json"), '{ "codeDirs": ["../up"] }');
  const bad = spawnSync(process.execPath, [SYNC, "--check"], { cwd: r, encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /^wiki:sync: llm-wiki\.config\.json: codeDirs/m);
});

test("wiki paths with spaces and non-ASCII names survive the status parse and the discard", () => {
  const r = wikiRepo();
  const name = "docs/wiki/näme with space.md";
  writeFileSync(join(r, name), "new\n");
  writeFileSync(join(r, "docs/wiki/index.md"), "# Index\nchanged\n");
  assert.deepEqual(wikiChanges(r).sort(), ["docs/wiki/index.md", name].sort());
  const saved = discardWikiRun(r);
  const diff = readFileSync(join(r, saved), "utf8");
  assert.ok(diff.includes("+new"), diff);
  assert.equal(gitIn(r, "status", "--porcelain", "--", "docs/wiki"), "");
});
