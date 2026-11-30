import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const KIT = join(dirname(fileURLToPath(import.meta.url)), "..");
const INSTALL = join(KIT, "install.sh");
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

/** @type {string[]} */
const dirs = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "llm wiki install-"));
  dirs.push(dir);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env: GIT_ENV });
  return dir;
}

/** @param {string[]} args */
const install = (...args) => spawnSync("bash", [INSTALL, ...args], { encoding: "utf8" });

/** @param {string} dir @param {string} rel */
const read = (dir, rel) => readFileSync(join(dir, rel), "utf8");

test("fresh npm repo: kit installs, lints clean and has nothing pending", () => {
  const dir = repo();
  const r = install(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /package manager: npm/);
  assert.match(r.stdout, /wrote scripts\/wiki-lint\.mjs/);
  assert.match(r.stdout, /## Project wiki/);

  const maintain = read(dir, ".github/workflows/wiki-maintain.md");
  assert.match(maintain, /^ {2}schedule:\n {4}- cron: "0 5 \* \* 1"$/m);
  assert.match(maintain, /# reviewers: \[\]/);
  assert.match(maintain, /base-branch: main/);
  assert.match(maintain, /bash: \["npm run:\*", /);
  // No lockfile: the bots skip the install rather than fail on `npm ci`.
  assert.match(
    maintain,
    /run: if \[ -f package-lock\.json \]; then npm ci --ignore-scripts; else echo "No package-lock\.json; skipping the install\."; fi/,
  );
  assert.equal(
    read(dir, ".llm-wiki-version"),
    `version=${JSON.parse(read(KIT, "package.json")).version}\nbase=main\nreviewer=\nschedule=1\n`,
  );
  assert.match(read(dir, ".gitattributes"), /^docs\/wiki\/log\.md merge=union text eol=lf$/m);
  assert.match(read(dir, ".gitignore"), /^\.wiki-sync\/$/m);

  execFileSync("git", ["add", "-A"], { cwd: dir, env: GIT_ENV });
  execFileSync("git", ["commit", "-qm", "kit"], { cwd: dir, env: GIT_ENV });
  const lint = spawnSync("node", ["scripts/wiki-lint.mjs"], { cwd: dir, encoding: "utf8" });
  assert.equal(lint.status, 0, lint.stdout + lint.stderr);
  assert.match(lint.stdout, /wiki:lint: 0 error/);
  const check = spawnSync("node", ["scripts/wiki-sync.mjs", "--check", "--strict"], {
    cwd: dir,
    encoding: "utf8",
  });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /wiki up to date/);
  assert.match(read(dir, "scripts/LICENSE.llm-wiki"), /MIT License/);
});

test("examples/demo keeps its own wiki and passes lint and --check --strict", () => {
  const dir = repo();
  cpSync(join(KIT, "examples/demo"), dir, { recursive: true });
  const r = install(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /skipped docs\/wiki\/index\.md/);
  execFileSync("git", ["add", "-A"], { cwd: dir, env: GIT_ENV });
  execFileSync("git", ["commit", "-qm", "demo"], { cwd: dir, env: GIT_ENV });
  for (const args of [
    ["scripts/wiki-lint.mjs"],
    ["scripts/wiki-sync.mjs", "--check", "--strict"],
  ]) {
    const run = spawnSync("node", args, { cwd: dir, encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  }
});

test("second run skips existing files and appends nothing twice", () => {
  const dir = repo();
  writeFileSync(join(dir, ".gitignore"), "node_modules");
  assert.equal(install(dir).status, 0);
  const r = install(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /wrote /);
  assert.match(r.stdout, /skipped docs\/wiki\/index\.md/);
  assert.doesNotMatch(r.stdout, /appended/);
  assert.equal(read(dir, ".gitignore"), "node_modules\n.wiki-sync/\n");
});

test("pnpm repo with base, reviewer and no schedule", () => {
  const dir = repo();
  writeFileSync(join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  const r = install(dir, "--base", "develop", "--reviewer", "octocat", "--no-schedule");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /package manager: pnpm/);
  assert.match(r.stdout, /`pnpm wiki:sync`/);

  for (const wf of ["wiki-maintain.md", "wiki-capture-pr.md"]) {
    const text = read(dir, `.github/workflows/${wf}`);
    assert.match(text, /reviewers: \[octocat\]/);
    assert.match(text, /base-branch: develop/);
    assert.match(
      text,
      /run: if \[ -f pnpm-lock\.yaml \]; then corepack enable && pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile; else/,
    );
    assert.match(text, /"pnpm wiki:lint", "pnpm wiki:sync"/);
    assert.match(text, /`pnpm wiki:sync --check`/);
    assert.doesNotMatch(text, /npm run wiki:|"npm run:\*"|\bmain\b/);
  }
  assert.match(read(dir, ".github/workflows/wiki-maintain.md"), /^ {2}# schedule:$/m);
  assert.match(read(dir, ".github/workflows/wiki-check.yml"), /branches: \[develop\]/);
  // Lint resolves cited commits; a shallow clone would fail it on any wiki that cites one.
  assert.match(read(dir, ".github/workflows/wiki-check.yml"), /fetch-depth: 0/);
  assert.doesNotMatch(read(dir, ".github/skills/wiki-curator/SKILL.md"), /npm run wiki:/);
});

test("yarn classic and berry get matching install lines", () => {
  const classic = repo();
  writeFileSync(join(classic, "yarn.lock"), "# yarn lockfile v1\n");
  assert.equal(install(classic).status, 0);
  assert.match(
    read(classic, ".github/workflows/wiki-maintain.md"),
    /run: if \[ -f yarn\.lock \]; then yarn install --frozen-lockfile --ignore-scripts; else/,
  );
  const berry = repo();
  writeFileSync(join(berry, "yarn.lock"), "__metadata:\n  version: 8\n");
  assert.equal(install(berry).status, 0);
  const text = read(berry, ".github/workflows/wiki-maintain.md");
  assert.match(text, /run: if \[ -f yarn\.lock \]; then corepack enable && yarn install --immutable; else/);
  assert.match(text, /`yarn wiki:sync --record <paths>`/);
});

test("bun repo installs with bun but agents keep npm run", () => {
  const dir = repo();
  writeFileSync(join(dir, "bun.lock"), "");
  assert.equal(install(dir).status, 0);
  const text = read(dir, ".github/workflows/wiki-maintain.md");
  assert.match(text, /run: if \[ -f bun\.lock \]; then bun install --frozen-lockfile --ignore-scripts; else/);
  assert.match(text, /bash: \["npm run:\*", /);
  assert.doesNotMatch(text, /bun run wiki:/);
});

test("rejects unsafe values and a missing target", () => {
  const dir = repo();
  assert.notEqual(install(dir, "--base", "main;rm").status, 0);
  for (const bad of ["a..b", "-x", "a.lock", "a//b", "a/"])
    assert.notEqual(install(dir, "--base", bad).status, 0, bad);
  assert.notEqual(install(dir, "--reviewer", "a b").status, 0);
  assert.notEqual(install(join(dir, "nope")).status, 0);
  assert.notEqual(install(KIT).status, 0);
});

test("refuses to write through a symlinked file or directory, before writing anything", () => {
  for (const [link, kind] of [
    ["docs", "dir"],
    [".gitignore", "file"],
  ]) {
    const dir = repo();
    const outside = mkdtempSync(join(tmpdir(), "llm-wiki-outside-"));
    dirs.push(outside);
    if (kind === "dir") symlinkSync(outside, join(dir, link));
    else symlinkSync(join(outside, "victim"), join(dir, link));
    const r = install(dir);
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, new RegExp(`symlink: ${link.replace(".", "\\.")}`));
    assert.equal(existsSync(join(dir, "scripts")), false);
    assert.equal(existsSync(join(outside, "victim")), false);
    assert.equal(existsSync(join(outside, "wiki")), false);
  }
});

test("refuses a subdirectory of a repository", () => {
  const dir = repo();
  mkdirSync(join(dir, "packages/app"), { recursive: true });
  const r = install(join(dir, "packages/app"));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /install at the repository root/);
  assert.equal(existsSync(join(dir, "packages/app/scripts")), false);
});

test("--force and --upgrade replace code, never the scaffold, and --upgrade keeps the options", () => {
  const dir = repo();
  assert.equal(install(dir, "--base", "develop", "--reviewer", "octocat", "--no-schedule").status, 0);
  writeFileSync(join(dir, "docs/wiki/index.md"), "# my index\n");
  writeFileSync(join(dir, "llm-wiki.config.json"), "{}\n");
  writeFileSync(join(dir, "scripts/wiki-lint.mjs"), "// local edit\n");

  const forced = install(dir, "--force");
  assert.equal(forced.status, 0, forced.stderr);
  assert.match(forced.stdout, /updated scripts\/wiki-lint\.mjs/);
  assert.match(forced.stdout, /skipped docs\/wiki\/index\.md/);
  assert.equal(read(dir, "docs/wiki/index.md"), "# my index\n");
  assert.equal(read(dir, "llm-wiki.config.json"), "{}\n");

  writeFileSync(join(dir, "scripts/wiki-lint.mjs"), "// local edit\n");
  const up = install(dir, "--upgrade");
  assert.equal(up.status, 0, up.stderr);
  assert.match(up.stdout, /updated scripts\/wiki-lint\.mjs/);
  assert.match(up.stdout, /unchanged scripts\/wiki-sync\.mjs/);
  assert.match(up.stdout, /Upgraded to llm-wiki/);
  assert.equal(read(dir, "docs/wiki/index.md"), "# my index\n");
  const wf = read(dir, ".github/workflows/wiki-maintain.md");
  assert.match(wf, /base-branch: develop/);
  assert.match(wf, /reviewers: \[octocat\]/);
  assert.match(wf, /^ {2}# schedule:$/m);
  assert.match(read(dir, ".llm-wiki-version"), /^base=develop\nreviewer=octocat\nschedule=0$/m);

  // An option given on the command line overrides the recorded one.
  assert.equal(install(dir, "--upgrade", "--reviewer", "").status, 0);
  assert.match(read(dir, ".github/workflows/wiki-maintain.md"), /# reviewers: \[\]/);
});

test("--upgrade refuses a project without the kit", () => {
  const r = install(repo(), "--upgrade");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no kit installed/);
});
