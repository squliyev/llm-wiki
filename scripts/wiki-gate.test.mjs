import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const GATE = fileURLToPath(new URL("./wiki-gate.sh", import.meta.url));
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};
/** @type {(cwd: string, ...a: string[]) => string} */
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", env: GIT_ENV }).trim();

// Stand-ins for the real scripts: same output shape, decided by file contents. Lint writes a file
// in its cwd, so a run in the trusted clone's own working tree would leave it dirty.
const LINT_STUB = `import { readdirSync, readFileSync, writeFileSync } from "node:fs";
writeFileSync(".lint-ran", "");
for (const d of readdirSync("docs/wiki", { withFileTypes: true })) {
  if (d.isFile() && readFileSync(\`docs/wiki/\${d.name}\`, "utf8").includes("LINTERROR")) console.log(\`error docs/wiki/\${d.name}:3: bad\`);
}
console.log("wiki:lint: done");
`;
const SYNC_STUB = `import { readdirSync, readFileSync } from "node:fs";
const log = readFileSync("docs/wiki/log.md", "utf8");
const p = readdirSync("docs/raw", { recursive: true })
  .map((f) => \`docs/raw/\${f}\`)
  .filter((f) => f.endsWith(".md") && !f.endsWith("_template.md") && !log.includes(f));
for (const f of p) console.log(\`pending  \${f} (new)\`);
console.log(\`wiki:sync: \${p.length} pending\`);
process.exit(process.argv.includes("--strict") && p.length ? 1 : 0);
`;

/** @param {string} root @param {Record<string, string | Buffer | null>} files */
function write(root, files) {
  for (const [p, c] of Object.entries(files)) {
    const f = join(root, p);
    if (c === null) unlinkSync(f);
    else {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, c);
    }
  }
}

/**
 * A workspace on main, the trusted clone the pre-agent step makes from it, and the safe-outputs dir.
 * @param {import("node:test").TestContext} t
 * @param {{ files?: Record<string, string | Buffer | null>, gate?: boolean }} [o]
 */
function setup(t, o = {}) {
  const root = mkdtempSync(join(tmpdir(), "wiki-gate-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ws = join(root, "ws");
  const T = join(root, "wiki-trusted");
  const out = join(root, "gh-aw");
  mkdirSync(out);
  git(root, "init", "-q", "-b", "main", ws);
  write(ws, {
    "scripts/wiki-lint.mjs": LINT_STUB,
    "scripts/wiki-sync.mjs": SYNC_STUB,
    "docs/wiki/index.md": "# Index\n",
    "docs/wiki/a.md": "# A\n\none\n",
    "docs/wiki/log.md": "# Log\n",
    "docs/architecture.md": "# Arch\n\nQ?\n",
    "docs/a/b.md": "# B\n\nQ?\n",
    "docs/raw/decisions/_template.md": "# Template\n",
    "src/x.ts": "export const x = 1;\n",
    ".gitignore": ".lint-ran\n",
    ...o.files,
  });
  if (o.gate !== false) {
    mkdirSync(join(ws, "scripts"), { recursive: true });
    copyFileSync(GATE, join(ws, "scripts/wiki-gate.sh"));
  }
  git(ws, "add", "-A");
  git(ws, "commit", "-q", "-m", "base");
  git(root, "init", "-q", T);
  git(T, "fetch", "-q", "--no-tags", ws, "+HEAD:refs/wiki/base");
  git(T, "checkout", "-q", "--detach", "refs/wiki/base");
  const base = git(T, "rev-parse", "refs/wiki/base");
  git(ws, "checkout", "-q", "-b", "wiki-bot/x");
  return { ws, T, out, base };
}

/** @param {string} ws @param {Record<string, string | Buffer | null>} files */
function commit(ws, files) {
  write(ws, files);
  git(ws, "add", "-A");
  git(ws, "commit", "-q", "-m", "agent");
}

/** @param {{ ws: string, out: string, base: string }} f @param {string[]} [refs] */
function queue(f, refs = ["wiki-bot/x"], name = "aw-wiki-bot-x") {
  git(f.ws, "bundle", "create", "-q", join(f.out, `${name}.bundle`), ...refs, `^${f.base}`);
  writeFileSync(join(f.out, `${name}.patch`), "patch\n");
}

/** @param {{ T: string, out: string, base: string }} f @param {string[]} args */
function gate(f, args, script = join(f.T, "scripts/wiki-gate.sh"), env = {}) {
  const r = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      WIKI_GATE_TRUSTED: f.T,
      WIKI_GATE_BASE: f.base,
      WIKI_GATE_OUT: f.out,
      ...env,
    },
  });
  return { code: r.status, out: r.stdout + r.stderr };
}

/**
 * The trusted clone's working tree and HEAD are as the pre-agent step left them.
 * @param {{ T: string, base: string }} f
 */
function assertTrustedUntouched(f) {
  assert.equal(git(f.T, "status", "--porcelain", "--ignored"), "");
  assert.equal(git(f.T, "rev-parse", "HEAD"), f.base);
  assert.equal(git(f.T, "worktree", "list").split("\n").length, 1);
}

const MODES = ["capture", "maintain"];

test("rejects a missing or unknown mode", (t) => {
  const f = setup(t);
  for (const args of [[], ["dream"], ["capture", "extra"]]) {
    const r = gate(f, args);
    assert.equal(r.code, 2, args.join(" "));
    assert.match(r.out, /usage: wiki-gate\.sh <capture\|maintain>/);
  }
});

test("fails closed when the base has no gate script", (t) => {
  const f = setup(t, { gate: false });
  commit(f.ws, { "docs/wiki/a.md": "# A\n\ntwo\n" });
  queue(f);
  const r = gate(f, ["capture"]);
  assert.notEqual(r.code, 0);
  assert.equal(existsSync(join(f.T, "scripts/wiki-gate.sh")), false);
});

test("nothing queued: passes with nothing to publish", (t) => {
  const f = setup(t);
  for (const mode of MODES) {
    const r = gate(f, [mode]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /nothing to publish/);
  }
});

test("rejects a patch without its bundle, and two bundles", (t) => {
  const f = setup(t);
  writeFileSync(join(f.out, "aw-a.patch"), "patch\n");
  assert.match(gate(f, ["capture"]).out, /Expected one bundle and its patch/);
  assert.equal(gate(f, ["capture"]).code, 1);
  rmSync(join(f.out, "aw-a.patch"));
  commit(f.ws, { "docs/wiki/a.md": "# A\n\ntwo\n" });
  queue(f, undefined, "aw-a");
  queue(f, undefined, "aw-b");
  for (const mode of MODES) {
    const r = gate(f, [mode]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Expected one bundle and its patch/);
  }
});

test("rejects a bundle with more than one tip", (t) => {
  const f = setup(t);
  commit(f.ws, { "docs/wiki/a.md": "# A\n\ntwo\n" });
  git(f.ws, "checkout", "-q", "-b", "other", f.base);
  commit(f.ws, { "docs/wiki/a.md": "# A\n\nthree\n" });
  queue(f, ["wiki-bot/x", "other"]);
  for (const mode of MODES) {
    const r = gate(f, [mode]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /exactly one commit tip/);
  }
});

test("a wiki-only change passes in both modes and leaves the trusted clone untouched", (t) => {
  const f = setup(t);
  commit(f.ws, { "docs/wiki/a.md": "# A\n\ntwo\n", "docs/wiki/new.md": "# New\n" });
  queue(f);
  const tip = git(f.ws, "rev-parse", "HEAD");
  for (const mode of MODES) {
    const r = gate(f, [mode]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`${tip} passes`));
    assertTrustedUntouched(f);
  }
});

test("a change outside docs/ fails in both modes", (t) => {
  const f = setup(t);
  commit(f.ws, { "docs/wiki/a.md": "# A\n\ntwo\n", "src/x.ts": "export const x = 2;\n" });
  queue(f);
  assert.match(gate(f, ["capture"]).out, /capture may not change: src\/x\.ts\(M\)/);
  assert.match(gate(f, ["maintain"]).out, /outside docs\/wiki\/: src\/x\.ts/);
  for (const mode of MODES) assert.equal(gate(f, [mode]).code, 1);
  assertTrustedUntouched(f);
});

test("a path outside docs/ that contains ':docs/wiki/' fails in both modes", (t) => {
  const f = setup(t);
  commit(f.ws, { "src/x:docs/wiki/y.md": "# Y\n" });
  queue(f);
  assert.match(gate(f, ["capture"]).out, /capture may not change: src\/x:docs\/wiki\/y\.md\(A\)/);
  for (const mode of MODES) assert.equal(gate(f, [mode]).code, 1, mode);
});

test("a non-ASCII wiki file name passes in both modes", (t) => {
  const f = setup(t);
  commit(f.ws, { "docs/wiki/åäö.md": "# Å\n" });
  queue(f);
  for (const mode of MODES) assert.equal(gate(f, [mode]).code, 0, mode);
});

test("a symlink under docs/wiki/ fails in both modes", (t) => {
  const f = setup(t);
  symlinkSync("../../src/a.ts", join(f.ws, "docs/wiki/link.md"));
  symlinkSync("../../src/a.ts", join(f.ws, "docs/wiki/a b*.md"));
  commit(f.ws, {});
  queue(f);
  for (const mode of MODES) {
    const r = gate(f, [mode]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /docs\/wiki\/link\.md\(symlink\)/);
    assert.match(r.out, /docs\/wiki\/a b\*\.md\(symlink\)/);
  }
});

test("a failing git diff of the changed paths blocks the PR before any node run", (t) => {
  const f = setup(t);
  commit(f.ws, { "docs/wiki/a.md": "# A\n\ntwo\n", "src/x.ts": "export const x = 2;\n" });
  queue(f);
  const bin = mkdtempSync(join(tmpdir(), "wiki-gate-bin-"));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const marker = join(bin, "node-ran");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh\nif [ "$1" = diff ]; then case "$2" in --name-*) exit 128;; esac; fi\nexec "${realGit}" "$@"\n`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "node"),
    `#!/bin/sh\n: > "${marker}"\nexec "${process.execPath}" "$@"\n`,
    {
      mode: 0o755,
    },
  );
  for (const mode of MODES) {
    const r = gate(f, [mode], undefined, { PATH: `${bin}:${process.env.PATH}` });
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /passes/);
    assert.equal(existsSync(marker), false, `${mode}: node ran`);
  }
});

test("capture allows a recorded decision note and RESOLVE answers at any docs depth; maintain doesn't", (t) => {
  const f = setup(t);
  const note = "docs/raw/decisions/2026-11-26-x.md";
  commit(f.ws, {
    [note]: "# X\n",
    "docs/wiki/log.md": `# Log\n\n${note}\n`,
    "docs/architecture.md": "# Arch\n\nQ?\nA.\n",
    "docs/a/b.md": "# B\n\nQ?\nA.\n",
  });
  queue(f);
  assert.equal(gate(f, ["capture"]).code, 0);
  const r = gate(f, ["maintain"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /outside docs\/wiki\/: docs\/a\/b\.md/);
});

test("capture rejects removed lines in a nested doc, the decision template and changed notes", (t) => {
  /** @type {[Record<string, string | null>, RegExp][]} */
  const cases = [
    [{ "docs/a/b.md": "# B\n\nA.\n" }, /docs\/a\/b\.md\(removes-lines\)/],
    [{ "docs/architecture.md": "# Arch\n" }, /docs\/architecture\.md\(removes-lines\)/],
    [
      { "docs/raw/decisions/_template.md": "# Template\n\nmore\n" },
      / docs\/raw\/decisions\/_template\.md/,
    ],
    [{ "docs/notes.txt": "x\n" }, /docs\/notes\.txt\(A\)/],
    [{ "docs/architecture.md": null }, /docs\/architecture\.md\(D\)/],
  ];
  for (const [files, re] of cases) {
    const f = setup(t);
    commit(f.ws, files);
    queue(f);
    const r = gate(f, ["capture"]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, re);
  }
});

test("deleting a wiki page passes; renaming one out of docs/wiki/ fails", (t) => {
  const del = setup(t);
  commit(del.ws, { "docs/wiki/a.md": null });
  queue(del);
  for (const mode of MODES) assert.equal(gate(del, [mode]).code, 0);

  const ren = setup(t);
  renameSync(join(ren.ws, "docs/wiki/a.md"), join(ren.ws, "docs/wiki/b.md"));
  commit(ren.ws, {});
  queue(ren);
  for (const mode of MODES) assert.equal(gate(ren, [mode]).code, 0);

  const out = setup(t);
  renameSync(join(out.ws, "docs/wiki/a.md"), join(out.ws, "docs/a2.md"));
  commit(out.ws, {});
  queue(out);
  assert.match(gate(out, ["capture"]).out, /docs\/a2\.md\(A\)/);
  assert.match(gate(out, ["maintain"]).out, /outside docs\/wiki\/: docs\/a2\.md/);
});

test("a binary file passes under docs/wiki/ but fails as an edit to another doc", (t) => {
  const bin = Buffer.from([0, 1, 2, 0, 255, 0]);
  const wiki = setup(t);
  commit(wiki.ws, { "docs/wiki/img.png": bin });
  queue(wiki);
  for (const mode of MODES) assert.equal(gate(wiki, [mode]).code, 0);

  const doc = setup(t);
  commit(doc.ws, {
    "docs/architecture.md": Buffer.concat([
      readFileSync(join(doc.ws, "docs/architecture.md")),
      bin,
    ]),
  });
  queue(doc);
  const r = gate(doc, ["capture"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /docs\/architecture\.md\(removes-lines\)/);
});

test("rejects new lint errors, not ones already on the base", (t) => {
  const fresh = setup(t);
  commit(fresh.ws, { "docs/wiki/a.md": "# A\n\nLINTERROR\n" });
  queue(fresh);
  for (const mode of MODES) {
    const r = gate(fresh, [mode]);
    assert.equal(r.code, 1);
    assert.match(r.out, /New wiki:lint errors: error docs\/wiki\/a\.md: bad/);
  }

  const old = setup(t, { files: { "docs/wiki/a.md": "# A\n\nLINTERROR\n" } });
  commit(old.ws, { "docs/wiki/a.md": "# A\n\nLINTERROR\nmore\n" });
  queue(old);
  for (const mode of MODES) assert.equal(gate(old, [mode]).code, 0);
});

test("tool output in an error stays on one line and can't start a workflow command", (t) => {
  const f = setup(t);
  commit(f.ws, {
    "docs/wiki/a.md": "# A\n\nLINTERROR\n",
    "docs/wiki/b::warning::x.md": "# B\n\nLINTERROR\n",
  });
  queue(f);
  for (const mode of MODES) {
    const r = gate(f, [mode]);
    assert.equal(r.code, 1);
    const lines = r.out.split("\n").filter((l) => l.includes("New wiki:lint errors"));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /docs\/wiki\/a\.md: bad .*docs\/wiki\/b: :warning: :x\.md/);
    assert.doesNotMatch(r.out, /^::(?!error::)/m);
  }
});

test("pending sources: capture rejects only new ones, maintain rejects any", (t) => {
  const f = setup(t, { files: { "docs/raw/old.md": "# Old\n" } });
  commit(f.ws, { "docs/wiki/a.md": "# A\n\ntwo\n" });
  queue(f);
  assert.equal(gate(f, ["capture"]).code, 0);
  const strict = gate(f, ["maintain"]);
  assert.equal(strict.code, 1);
  assert.match(strict.out, /pending {2}docs\/raw\/old\.md/);

  const unrecorded = setup(t);
  commit(unrecorded.ws, { "docs/raw/decisions/2026-11-26-x.md": "# X\n" });
  queue(unrecorded);
  const r = gate(unrecorded, ["capture"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /didn't record: pending {2}docs\/raw\/decisions\/2026-11-26-x\.md/);
});

test("the agent job's token stays read-only in both compiled workflows", () => {
  for (const name of ["wiki-maintain", "wiki-capture-pr"]) {
    const lock = readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}.lock.yml`, import.meta.url)), "utf8");
    const job = lock.split(/\n {2}agent:\n/)[1]?.split(/\n {2}[a-z_]+:\n/)[0] ?? "";
    const perms = job.split(/\n {4}permissions:\n/)[1]?.split(/\n {4}\S/)[0] ?? "";
    const grants = perms
      .split("\n")
      .map((l) => l.replace(/#.*$/, "").trim())
      .filter(Boolean)
      .sort();
    assert.deepEqual(grants, ["contents: read", "copilot-requests: write", "pull-requests: read"], name);
  }
});
