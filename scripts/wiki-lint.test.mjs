import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { lintWiki } from "./wiki-lint.mjs";
import { loggedBlobs } from "./wiki-pending.mjs";

/** @type {(cwd: string, ...a: string[]) => string} */
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
/**
 * @param {(sha: string) => string} page
 * @param {{ index?: boolean }} [opts]
 */
function repo(page, { index = true } = {}) {
  const r = mkdtempSync(join(tmpdir(), "wl-"));
  git(r, "init", "-q");
  mkdirSync(join(r, "docs/wiki/invariants"), { recursive: true });
  mkdirSync(join(r, "src"), { recursive: true });
  writeFileSync(join(r, "docs/design.md"), "# Design\nrule\n");
  writeFileSync(join(r, "src/a.ts"), "export const a = 1;\n");
  git(r, "add", "-A");
  git(r, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base");
  const sha = git(r, "rev-parse", "HEAD");
  writeFileSync(
    join(r, "docs/wiki/index.md"),
    index
      ? "# Wiki index\n<!-- - [title](path): summary -->\n- [Rule](invariants/rule.md): r\n"
      : "# Wiki index\n",
  );
  writeFileSync(join(r, "docs/wiki/log.md"), "# Wiki log\n## [2026-01-01] ingest | design\n");
  writeFileSync(join(r, "docs/wiki/invariants/rule.md"), page(sha));
  return { r, sha };
}
/** @type {(sha: string, src?: string) => string} */
const good = (sha, src = "docs/design.md") =>
  `---\ntitle: Rule\ntype: invariant\nstatus: verified\nsources:\n  - {path: ${src}, ref: ${sha}}\nupdated_at_commit: ${sha}\n---\n- A rule. (source: ${src} §Design)\n- ~~old~~ superseded by [x](rule.md) (2026-01-01)\n`;

test("a clean wiki passes", () => {
  const { r } = repo(good);
  assert.deepEqual(lintWiki(r).errors, []);
});
test("a repo without a wiki is skipped", () => {
  const r = mkdtempSync(join(tmpdir(), "wl-"));
  assert.equal(lintWiki(r).skipped, true);
});
test("an unindexed page, an uncited claim and a missing source are errors", () => {
  const { r } = repo(
    (sha) =>
      good(sha, "docs/gone.md").replace("- A rule. (source: docs/gone.md §Design)", "- A rule."),
    { index: false },
  );
  const e = lintWiki(r).errors.join("\n");
  assert.match(e, /not listed in index/);
  assert.match(e, /uncited claim/);
  assert.match(e, /source missing: docs\/gone.md/);
});
test("doc freshness follows the log ledger and names the citing page; code uses ref", () => {
  const doc = repo(good);
  const blob = () => git(doc.r, "hash-object", "docs/design.md").slice(0, 7);
  const record = () =>
    writeFileSync(
      join(doc.r, "docs/wiki/log.md"),
      `# Wiki log\n## [2026-01-01] ingest | design\nSources: docs/design.md@${blob()}\n`,
    );
  record();
  assert.deepEqual(lintWiki(doc.r).warnings, []);
  writeFileSync(join(doc.r, "docs/design.md"), "# Design\nchanged\n");
  const d = lintWiki(doc.r);
  assert.deepEqual(d.errors, []);
  assert.match(
    d.warnings.join(),
    /docs\/design.md: pending ingest \(changed\); docs\/wiki\/invariants\/rule.md needs re-ingest/,
  );
  // Committed after the page's ref, then recorded: fresh (one ledger, no ref drift).
  git(doc.r, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qam", "edit");
  record();
  assert.deepEqual(lintWiki(doc.r).warnings, []);
  const code = repo((sha) => good(sha, "src/a.ts"));
  writeFileSync(join(code.r, "src/a.ts"), "export const a = 2;\n");
  const res = lintWiki(code.r);
  assert.deepEqual(res.errors, []);
  assert.match(res.warnings.join(), /code citation/);
});
test("a ref missing from history is an error, not a silent pass", () => {
  const { r } = repo((sha) => good(sha).replaceAll(sha, "0000000"));
  assert.match(lintWiki(r).errors.join(), /not in this repo's history/);
});
test("a dream log entry lints clean", () => {
  const { r } = repo(good);
  appendFileSync(
    join(r, "docs/wiki/log.md"),
    "\n## [2026-11-24] dream | feat/x\nmerged 1, removed 0, struck 0, conflicts 0, overdue reviews 0\n",
  );
  assert.deepEqual(lintWiki(r).errors, []);
  appendFileSync(
    join(r, "docs/wiki/log.md"),
    "\n## [2026-02-30] capture | x\ny\n\n## [2026-11-25] capture |  \nz\n",
  );
  assert.deepEqual(lintWiki(r).errors.filter((e) => e.includes("bad entry heading")).length, 2);
});

test("bad frontmatter values and log headings are errors", () => {
  const { r } = repo((sha) => good(sha).replace("status: verified", "status: maybe"));
  writeFileSync(join(r, "docs/wiki/log.md"), "## yesterday stuff\n");
  const e = lintWiki(r).errors.join("\n");
  assert.match(e, /status must be/);
  assert.match(e, /bad entry heading/);
});
test("a lesson page in the SCHEMA claim format passes", () => {
  const { r } = repo(
    (sha) =>
      `---\ntitle: Lessons\ntype: lesson\nstatus: observed\nsources:\n  - {path: src/a.ts, ref: ${sha}}\nupdated_at_commit: ${sha}\n---\n- **Export dates:** naive parsing shifts a day. Because the export has no offset, parse as local time. (source: src/a.ts a; rationale: docs/design.md §Design)\n`,
  );
  assert.deepEqual(lintWiki(r).errors, []);
});
test("a feature design/spec must be in the index; other feature files are ignored", () => {
  const { r } = repo(good);
  assert.deepEqual(lintWiki(r).errors, []);
  mkdirSync(join(r, "docs/features/x"), { recursive: true });
  for (const f of ["design.md", "ui-spec.md", "README.md", "screenshot.png"])
    writeFileSync(join(r, "docs/features/x", f), "x\n");
  const e = lintWiki(r).errors;
  assert.equal(e.length, 2);
  assert.match(e.join("\n"), /docs\/features\/x\/design\.md: feature design\/spec not in/);
  assert.match(e.join("\n"), /docs\/features\/x\/ui-spec\.md: feature design\/spec not in/);
  writeFileSync(
    join(r, "docs/wiki/index.md"),
    "# Wiki index\n- [Rule](invariants/rule.md): r\n- [D](../features/x/design.md): d\n- [U](../features/x/ui-spec.md): u\n",
  );
  const after = lintWiki(r);
  assert.deepEqual(after.errors, []);
  assert.match(after.warnings.join("\n"), /docs\/features\/x\/design\.md: pending ingest/);
});

/** @type {(title: string, src: string, note?: string) => string} */
const entry = (title, src, note = "Nothing passed the gate.") =>
  `\n## [2026-11-20] ingest | ${title}\n${note}\nSources: ${src}\n`;
test("a repeated log entry is an error unless a same-day revert sits between the copies", () => {
  const { r } = repo(good);
  const log = join(r, "docs/wiki/log.md");
  appendFileSync(
    log,
    entry("design", "docs/design.md@aaaaaaa") + entry("design", "docs/design.md@aaaaaaa"),
  );
  assert.match(
    lintWiki(r).errors.join(),
    /duplicate entry: ## \[2026-11-20\] ingest \| design → remove the later copy/,
  );
  writeFileSync(
    log,
    `# Wiki log\n${entry("design", "docs/design.md@aaaaaaa")}${entry("design", "docs/design.md@bbbbbbb")}`,
  );
  assert.doesNotMatch(lintWiki(r).errors.join(), /duplicate entry/);
  appendFileSync(log, entry("design", "docs/design.md@aaaaaaa"));
  assert.doesNotMatch(lintWiki(r).errors.join(), /duplicate entry/);
  appendFileSync(log, entry("design", "docs/design.md@aaaaaaa"));
  assert.match(lintWiki(r).errors.join(), /duplicate entry/);
  writeFileSync(
    log,
    `# Wiki log\n${entry("x", "docs/design.md@aaaaaaa")}${entry("x", "docs/design.md@aaaaaaa")}`.replaceAll(
      "\n",
      "\r\n",
    ),
  );
  assert.match(lintWiki(r).errors.join(), /duplicate entry: ## \[2026-11-20\] ingest \| x →/);
});
test("a multi-path entry repeats legitimately only when one of its own paths moved between copies", () => {
  const { r } = repo(good);
  const log = join(r, "docs/wiki/log.md");
  const both = entry("pair", "docs/a.md@aaaaaaa, docs/b.md@bbbbbbb");
  writeFileSync(log, `# Wiki log\n${both}${entry("b", "docs/b.md@ccccccc")}${both}`);
  assert.doesNotMatch(lintWiki(r).errors.join(), /duplicate entry/);
  writeFileSync(log, `# Wiki log\n${both}${entry("a", "docs/a.md@aaaaaaa")}${both}`);
  assert.match(lintWiki(r).errors.join(), /duplicate entry: ## \[2026-11-20\] ingest \| pair →/);
  writeFileSync(log, `# Wiki log\n${both}${entry("c", "docs/c.md@ccccccc")}${both}`);
  assert.match(lintWiki(r).errors.join(), /duplicate entry: ## \[2026-11-20\] ingest \| pair →/);
});
test("a repeated entry without Sources asks whether it is a separate event", () => {
  const { r } = repo(good);
  const capture = "\n## [2026-11-20] capture | x\nNothing passed the gate.\n";
  appendFileSync(join(r, "docs/wiki/log.md"), capture + capture);
  assert.ok(
    lintWiki(r).errors.includes(
      "docs/wiki/log.md: duplicate entry: ## [2026-11-20] capture | x → if these are two separate events, give them distinct titles; otherwise remove the later copy",
    ),
  );
});

/** @type {(r: string, branch: string, text: string) => void} */
function appendOnBranch(r, branch, text) {
  git(r, "switch", "-q", "-c", branch, "main");
  appendFileSync(join(r, "docs/wiki/log.md"), text);
  git(r, "commit", "-qam", branch);
}
/** @type {() => string} */
function unionRepo() {
  const { r } = repo(good);
  git(r, "config", "user.email", "t@t");
  git(r, "config", "user.name", "t");
  git(r, "config", "merge.conflictStyle", "merge");
  git(r, "config", "core.autocrlf", "false");
  git(r, "branch", "-M", "main");
  const attrs = readFileSync(new URL("../.gitattributes", import.meta.url), "utf8");
  writeFileSync(
    join(r, ".gitattributes"),
    attrs
      .split("\n")
      .filter((l) => l.startsWith("docs/wiki/log.md "))
      .join("\n"),
  );
  git(r, "add", "-A");
  git(r, "commit", "-qm", "wiki");
  return r;
}
test("parallel log appends merge without a conflict under merge=union", () => {
  const r = unionRepo();
  appendOnBranch(r, "a", entry("one", "docs/design.md@1111111", "Note one."));
  appendOnBranch(r, "b", entry("two", "docs/design.md@2222222", "Note two."));
  git(r, "merge", "-q", "--no-edit", "a");
  const log = readFileSync(join(r, "docs/wiki/log.md"), "utf8");
  for (const n of ["one", "two"])
    assert.match(
      log,
      new RegExp(`## \\[2026-11-20\\] ingest \\| ${n}\nNote ${n}\\.\nSources: docs/design\\.md@`),
    );
  assert.deepEqual(lintWiki(r).errors, []);
});
test("same-heading appends fold into one entry that still records both sources", () => {
  const r = unionRepo();
  appendOnBranch(r, "a", entry("design", "docs/a.md@1111111"));
  appendOnBranch(r, "b", entry("design", "docs/b.md@2222222"));
  git(r, "merge", "-q", "--no-edit", "a");
  const log = readFileSync(join(r, "docs/wiki/log.md"), "utf8");
  assert.equal(log.match(/\[2026-11-20\] ingest \| design\n/g)?.length, 1);
  assert.deepEqual([...loggedBlobs(log).keys()].sort(), ["docs/a.md", "docs/b.md"]);
  assert.deepEqual(lintWiki(r).errors, []);
});

// Built at runtime so this file never holds a literal secret (push protection, the scan itself).
const b64 = (/** @type {string} */ s) => Buffer.from(s).toString("base64url");
const TOKENS = {
  "github token": [
    "ghp_" + "Ab3".repeat(12),
    "x_ghp_" + "Ab3".repeat(12),
    `ghs_${b64('{"alg":"none"}')}.${b64('{"sub":"1"}')}.${"Ab3".repeat(8)}`,
    `ghs_${b64('{"alg":"HS256","typ":"JWT"}')}.${b64('{"sub":"1"}')}.${"Ab3".repeat(8)}`,
  ],
  pat: ["github_pat_" + "Ab3".repeat(7) + "A_" + "Ab3".repeat(19) + "Ab"],
  "npm token": ["npm_" + "Ab3".repeat(12)],
  "aws key": ["AKIA" + "AB3D".repeat(4), "ASIA" + "AB3D".repeat(4)],
  "private key": [
    "-----BEGIN " + "OPENSSH PRIVATE KEY-----",
    "-----BEGIN " + "RSA PRIVATE KEY-----",
    "-----BEGIN " + "PGP PRIVATE KEY BLOCK-----",
  ],
  "slack token": [
    "xoxb-" + "1234567890-" + "Ab3".repeat(4),
    "xoxa-" + "Ab3".repeat(4),
    "xoxe.xoxp-1-" + "Ab3".repeat(10),
    "xoxe-1-" + "Ab3".repeat(10),
  ],
  jwt: [
    `${b64('{"alg":"HS256","typ":"JWT"}')}.${b64('{"sub":"1"}')}.${"Ab3".repeat(8)}`,
    `${b64('{\n"alg": "none"\n}')}.${b64('{"sub":"1"}')}.`,
    `${b64('{"alg":"HS256"}')}.${b64("{}")}.${"Ab3".repeat(8)}`,
    `session_cookie.${b64('{"alg":"HS256"}')}.${b64('{"sub":"1"}')}.${"Ab3".repeat(8)}`,
    `${b64('{"alg":"dir","enc":"A256GCM"}')}..${"Ab3".repeat(4)}.${"Cd4".repeat(8)}.${"Ef5".repeat(6)}`,
  ],
};
const NEAR_MISSES = [
  "ghp_" + "Ab3".repeat(11) + "Ab",
  "github_pat_" + "Ab3".repeat(7) + "A_" + "Ab3".repeat(19) + "A",
  "npm_" + "Ab3".repeat(11) + "Ab",
  "AKIA" + "AB3D".repeat(3) + "AB3",
  "-----BEGIN " + "PUBLIC KEY-----",
  "xoxb-your-token-here",
  "run scripts/wiki-lint.test.mjs and @example-org/auth-client with pnpm@10.9.0",
];
/** @param {{ errors: string[], warnings: string[] }} res */
const out = (res) => [...res.errors, ...res.warnings].join("\n");

test("each secret family is an error that names the pattern and never echoes the token", () => {
  for (const [name, tokens] of Object.entries(TOKENS)) {
    for (const token of tokens) {
      const { r } = repo(good);
      appendFileSync(
        join(r, "docs/wiki/invariants/rule.md"),
        `- Token ${token} (source: docs/design.md §Design)\n`,
      );
      // A malformed heading is echoed by an existing diagnostic, so this exercises redaction.
      appendFileSync(join(r, "docs/wiki/log.md"), `## oops ${token}\n`);
      const res = lintWiki(r);
      const want = name === "pat" ? "github token" : name;
      assert.ok(
        res.errors.some(
          (e) => e.startsWith("docs/wiki/invariants/rule.md:") && e.includes(`possible ${want}`),
        ),
        `${want}: ${out(res)}`,
      );
      assert.ok(res.errors.some((e) => e.includes("bad entry heading")));
      for (const part of [token.slice(-12), token.slice(8, 20)])
        assert.ok(!out(res).includes(part), `${want} echoed: ${out(res)}`);
    }
  }
});

test("near-miss strings and npm scopes are not secrets", () => {
  const { r } = repo(good);
  for (const s of NEAR_MISSES)
    appendFileSync(
      join(r, "docs/wiki/invariants/rule.md"),
      `- ${s} (source: docs/design.md §Design)\n`,
    );
  const res = lintWiki(r);
  assert.deepEqual(res.errors, []);
  assert.ok(!res.warnings.some((w) => w.includes("possible")), out(res));
});

test("existing diagnostics redact secrets, including a truncated uncited claim", () => {
  const token = TOKENS["github token"][0] ?? "";
  const { r } = repo((sha) => `${good(sha)}- ${"x".repeat(30)} ${token}\n`);
  appendFileSync(join(r, "docs/wiki/log.md"), `## oops ${token}\n`);
  const res = lintWiki(r);
  assert.ok(
    res.errors.some((e) => e.includes("uncited claim") && e.includes("[redacted github token]")),
  );
  assert.ok(res.errors.some((e) => e.includes("bad entry heading") && e.includes("[redacted")));
  assert.ok(!out(res).includes("Ab3Ab3"), out(res));
});

test("raw notes and a wiki without index.md are still scanned", () => {
  const r = mkdtempSync(join(tmpdir(), "wl-"));
  mkdirSync(join(r, "docs/raw/notes"), { recursive: true });
  mkdirSync(join(r, "docs/wiki"), { recursive: true });
  writeFileSync(join(r, "docs/raw/notes/x.txt"), `key ${TOKENS["aws key"][0]}\n`);
  writeFileSync(join(r, "docs/wiki/page.md"), `jwt ${TOKENS.jwt[0]}\n`);
  writeFileSync(join(r, "docs/raw/notes/bin.dat"), `\0${TOKENS["aws key"][0]}`);
  const res = lintWiki(r);
  assert.equal(res.skipped, true);
  assert.deepEqual(res.errors.map((e) => e.split(" ")[0]).sort(), [
    "docs/raw/notes/bin.dat:1:",
    "docs/raw/notes/x.txt:1:",
    "docs/wiki/page.md:1:",
  ]);
});

test("a symlinked or dangling scan root is reported, never followed", () => {
  const { r } = repo(good);
  const outside = mkdtempSync(join(tmpdir(), "wl-out-"));
  writeFileSync(join(outside, "x.md"), `${TOKENS["npm token"][0]}\n`);
  symlinkSync(outside, join(r, "docs/raw"));
  assert.deepEqual(lintWiki(r).errors, [
    "docs/raw: symlink not scanned for secrets → replace it with a regular file",
  ]);
  unlinkSync(join(r, "docs/raw"));
  symlinkSync(join(r, "nowhere"), join(r, "docs/raw"));
  assert.deepEqual(lintWiki(r).errors, [
    "docs/raw: dangling symlink not scanned for secrets → replace it with a regular file",
  ]);
});

test("a dangling symlink is a lint error, not a crash", () => {
  const { r } = repo(good);
  mkdirSync(join(r, "docs/raw"));
  symlinkSync(join(r, "nowhere.md"), join(r, "docs/raw/gone.md"));
  assert.deepEqual(lintWiki(r).errors, [
    "docs/raw/gone.md: dangling symlink not scanned for secrets → replace it with a regular file",
  ]);
});

test("the allow marker suppresses a finding on its own line only", () => {
  const { r } = repo(good);
  const token = TOKENS["npm token"][0];
  appendFileSync(
    join(r, "docs/wiki/invariants/rule.md"),
    `- ${token} <!-- wiki-lint:allow-secret --> (source: docs/design.md §Design)\n- ${token} (source: docs/design.md §Design)\n`,
  );
  assert.deepEqual(lintWiki(r).errors, [
    "docs/wiki/invariants/rule.md:12: possible npm token → remove it and rotate the credential",
  ]);
});

test("a token and an email on one line give both findings; CR-only line ends scope the marker", () => {
  const { r } = repo(good);
  const token = TOKENS["npm token"][0];
  mkdirSync(join(r, "docs/raw"));
  writeFileSync(
    join(r, "docs/raw/x.txt"),
    `${token} ops@example.com\r<!-- wiki-lint:allow-secret --> ok\r${token}\r`,
  );
  const res = lintWiki(r);
  assert.deepEqual(
    res.errors.map((e) => e.split(" ")[0]),
    ["docs/raw/x.txt:1:", "docs/raw/x.txt:3:"],
  );
  assert.ok(res.warnings.some((w) => w.startsWith("docs/raw/x.txt:1: possible email")));
});

test("an email address warns; ledger path@blob lines do not", () => {
  const { r } = repo(good);
  appendFileSync(
    join(r, "docs/wiki/invariants/rule.md"),
    "- Ask jane.doe@example.com (source: docs/design.md §Design)\n",
  );
  appendFileSync(
    join(r, "docs/wiki/log.md"),
    "Sources: docs/design.md@abc1234, src/gone.ts@deleted\n",
  );
  const res = lintWiki(r);
  assert.ok(!res.errors.some((e) => e.includes("email")));
  assert.deepEqual(
    res.warnings.filter((w) => w.includes("email")),
    ["docs/wiki/invariants/rule.md:11: possible email address → remove it or name a role"],
  );
  assert.ok(!out(res).includes("jane.doe"));
});

test("pathological and secret-rich long lines lint fast and still detect", () => {
  const { r } = repo(good);
  const jwt = TOKENS.jwt[0];
  appendFileSync(join(r, "docs/wiki/log.md"), `## oops ${`${jwt} `.repeat(20_000)}\n`);
  const lines = [
    "a".repeat(100_000),
    "_ey".repeat(33_334),
    "a@".repeat(50_000),
    "a.".repeat(50_000),
    "-".repeat(100_000),
    `${"a ".repeat(50_000)}${TOKENS["aws key"][0]}`,
  ];
  writeFileSync(join(r, "docs/wiki/notes.txt"), `${lines.join("\n")}\n`);
  const res = lintWiki(r);
  assert.ok(
    res.errors.includes(
      "docs/wiki/notes.txt:6: possible aws key → remove it and rotate the credential",
    ),
  );
  assert.ok(!out(res).includes(jwt.slice(-12)));
});

test("the allow marker also suppresses the email warning", () => {
  const { r } = repo(good);
  appendFileSync(
    join(r, "docs/wiki/invariants/rule.md"),
    "- Ask jane.doe@example.com <!-- wiki-lint:allow-secret --> (source: docs/design.md §Design)\n",
  );
  assert.deepEqual(
    lintWiki(r).warnings.filter((w) => w.includes("email")),
    [],
  );
});

/** @param {string} r */
function rawNames(r) {
  const token = TOKENS["npm token"][0] ?? "";
  mkdirSync(join(r, "docs/raw"));
  writeFileSync(join(r, "docs/raw/a@b.com.md"), "ops@example.com\n");
  writeFileSync(join(r, `docs/raw/${token}.md`), "ops@example.com\n");
  return token;
}
test("a diagnostic keeps an email-like file name but redacts a credential in it", () => {
  const { r } = repo(good);
  const token = rawNames(r);
  const res = lintWiki(r);
  assert.deepEqual(res.warnings.filter((w) => w.includes("email")).sort(), [
    "docs/raw/[redacted npm token].md:1: possible email address → remove it or name a role",
    "docs/raw/a@b.com.md:1: possible email address → remove it or name a role",
  ]);
  assert.ok(!out(res).includes(token.slice(-12)), out(res));
});
test("the CLI prints the same redacted diagnostics", () => {
  const { r } = repo(good);
  const token = rawNames(r);
  // Walks outside the secret scan report through the default warning, which must redact too.
  mkdirSync(join(r, "docs/features/x"), { recursive: true });
  symlinkSync(join(r, "nowhere.md"), join(r, `docs/features/x/${token}-spec.md`));
  symlinkSync(join(r, "nowhere"), join(r, `docs/raw/${token}-dir`));
  appendFileSync(join(r, "docs/wiki/log.md"), `## oops ${token} ops@example.com\n`);
  const root = realpathSync(r);
  mkdirSync(join(root, "scripts"));
  for (const f of [
    "wiki-lint.mjs",
    "wiki-pending.mjs",
    "wiki-redact.mjs",
    "context-lint.mjs",
    "wiki-config.mjs",
  ])
    copyFileSync(new URL(f, import.meta.url), join(root, "scripts", f));
  const res = spawnSync(process.execPath, [join(root, "scripts/wiki-lint.mjs")], {
    cwd: root,
    encoding: "utf8",
  });
  const all = res.stdout + res.stderr;
  assert.match(all, /warn {2}docs\/raw\/a@b\.com\.md:1: possible email address/);
  assert.match(all, /warn {2}docs\/raw\/\[redacted npm token\]\.md:1: possible email address/);
  assert.match(
    all,
    /error docs\/wiki\/log\.md: bad entry heading: ## oops \[redacted npm token\] \[redacted email\]/,
  );
  assert.match(all, /walk: skipped .*\[redacted npm token\]-spec\.md \(dangling symlink\)/);
  assert.ok(!all.includes(token.slice(-12)), all);
  assert.ok(!all.includes("ops@example.com"), all);
});

const TODAY = { today: "2026-06-01" };
const CITE = "(source: docs/design.md §Design)";
/** @param {string} r */
const hygiene = (r) => {
  const res = lintWiki(r, "docs/wiki", TODAY);
  return { ...res, warnings: res.warnings.filter((w) => !w.includes("pending ingest")) };
};
/** @type {(claims: string, fm?: string) => (sha: string) => string} */
const withClaims =
  (claims, fm = "") =>
  (sha) =>
    good(sha).replace("updated_at_commit", `${fm}updated_at_commit`) + claims;
/** @type {(r: string, sha: string, name: string, claims: string) => void} */
function addPage(r, sha, name, claims) {
  const text = good(sha)
    .replace("title: Rule", `title: ${name}`)
    .replace(/- A rule[\s\S]*$/, claims);
  writeFileSync(join(r, `docs/wiki/invariants/${name}.md`), text);
  appendFileSync(join(r, "docs/wiki/index.md"), `- [${name}](invariants/${name}.md): x\n`);
}
/** @param {string[]} lines */
const at = (lines) => lines.map((l) => l.split(" ")[0]);

test("page review_after: past or invalid warns; today and later are quiet", () => {
  for (const [value, want] of [
    ["2026-05-31", "review due since 2026-05-31"],
    ["2026-06-01", ""],
    ["2027-01-01", ""],
    ["", "review_after must be YYYY-MM-DD"],
    ["2026-02-30", "review_after must be YYYY-MM-DD"],
  ]) {
    const { r } = repo(withClaims("", `review_after: ${value}\n`));
    const res = hygiene(r);
    assert.deepEqual(res.errors, [], value);
    assert.deepEqual(
      res.warnings.map((w) => w.split(" → ")[0]),
      want ? [`docs/wiki/invariants/rule.md: ${want}`] : [],
      value,
    );
  }
});

test("claim review and effective suffixes: errors, warnings and what stays quiet", () => {
  const { r } = repo(
    withClaims(
      [
        `- a ${CITE} (review_after: 2026-05-01)`,
        `- b ${CITE} (review_after: 2026-13-01)`,
        `- c ${CITE} (effective: 2026-01-01..2026-05-31)`,
        `- d ${CITE} (effective: 2026-06-01..2026-06-01)`,
        `- e ${CITE} (effective: 2026-02-30..2026-12-31)`,
        `- f ${CITE} (effective: 2026-07-01..2026-06-30)`,
        `- g ${CITE} (effective: 2026-01-01)`,
        `- h ${CITE} (effective: 2026.01.01..2026-12-31)`,
        `- ~~i ${CITE} (effective: 2020-01-01..2020-12-31) (review_after: 2020-01-01)~~ superseded by [x](rule.md) (2026-01-01)`,
        `- Reject input \`(effective: 2026-02-30..2026-03-01)\` ${CITE}`,
        `- j ${CITE} (review_after: 2027-01-01) (effective: 2026-01-01..2026-12-31) (review_after: 2027-02-01)`,
        `- k ${CITE} (effective: 2026-01-01..2026-12-31`,
        "",
      ].join("\n"),
    ),
  );
  const res = hygiene(r);
  const p = "docs/wiki/invariants/rule.md";
  assert.deepEqual(
    at(res.errors),
    [15, 16, 17, 18, 22].map((n) => `${p}:${n}:`),
  );
  assert.deepEqual(
    at(res.warnings),
    [11, 12, 13, 21].map((n) => `${p}:${n}:`),
  );
  assert.match(res.warnings[2] ?? "", /effective range ended 2026-05-31 → strike/);
  assert.match(res.warnings[3] ?? "", /given twice/);
});

test("claim keys: kebab-case, unique across active claims, found before a comment", () => {
  const { r, sha } = repo(
    withClaims(
      [
        `- <a id="shared-key"></a>a ${CITE}`,
        `- <a id="Bad_Key"></a>b ${CITE}`,
        `- <a id="two words"></a>c ${CITE}`,
        `- <a id="shared-key"></a>d ${CITE}`,
        `- ~~<a id="old-key"></a>e ${CITE}~~ superseded by [a](#shared-key) (2026-01-01)`,
        `- <a id="kept"></a>f ${CITE} <!-- wiki-lint:allow-secret -->`,
        `- g ${CITE} {#x} trailing`,
        "",
      ].join("\n"),
    ),
  );
  addPage(r, sha, "other", `- <a id="kept"></a>h ${CITE}\n- <a id="old-key"></a>i ${CITE}\n`);
  const e = hygiene(r).errors;
  const p = "docs/wiki/invariants/rule.md";
  assert.equal(e.length, 5, e.join("\n"));
  assert.ok(e.some((x) => x.startsWith(`${p}:12: claim key Bad_Key must be kebab-case`)));
  assert.ok(e.some((x) => x.startsWith(`${p}:13: claim key two words`)));
  assert.ok(
    e.some((x) => x.startsWith(`${p}:14: duplicate claim key shared-key, also at ${p}:11`)),
  );
  assert.ok(
    e.some((x) =>
      x.startsWith(`${p}:16: duplicate claim key kept, also at docs/wiki/invariants/other.md:9`),
    ),
  );
  assert.ok(e.some((x) => x.startsWith(`${p}:17: {#key} must end the claim`)));
});

test("memory suffixes and moved receipts: lesson pages only, one suffix, keyed, well formed", () => {
  const { r, sha } = repo(withClaims(`- <a id="not-here"></a>r ${CITE} (memory-candidate)\n`));
  /** @type {(rel: string, claims: string[]) => void} */
  const lessonPage = (rel, claims) => {
    mkdirSync(join(r, "docs/wiki", rel, ".."), { recursive: true });
    const text = good(sha)
      .replace("title: Rule", "title: Lessons")
      .replace("type: invariant", "type: lesson")
      .replace(/- A rule[\s\S]*$/, `${claims.join("\n")}\n`);
    writeFileSync(join(r, "docs/wiki", rel), text);
    appendFileSync(join(r, "docs/wiki/index.md"), `- [Lessons](${rel}): x\n`);
  };
  const quiet = [
    `- <a id="a"></a>a ${CITE} (memory-candidate)`,
    `- <a id="b"></a>b ${CITE} (review_after: 2027-01-01) (memory-candidate)`,
    `- <a id="c"></a>c ${CITE} (memory: unknown 2026-05-01)`,
    `- d ${CITE} (memory: unknown 2026-05-01)`,
    `- ~~<a id="e"></a>e ${CITE}~~ moved to Copilot Memory (2026-05-01)`,
    `- ~~f ${CITE} (memory-candidate {#f}~~ superseded by [a](#a) (2026-01-01)`,
    `- Quote \`(memory-candidate)\` in prose ${CITE}`,
    `- <a id="g"></a>g (source: docs/design.md §Design (memory-candidate))`,
    `- see [f](#f) ${CITE}`,
    '- <a id="v"></a>v (source: docs/design.md §`(source: x)` and `(memory-candidate)`) (memory-candidate)',
    `- ~~<a id="w"></a>w ${CITE} (memory: unknown moved to Copilot Memory)~~ superseded by [a](#a) (2026-01-01)`,
  ];
  const bad = [
    `- <a id="h"></a>h ${CITE} (memory-candiate)`,
    `- <a id="i"></a>i ${CITE} (memory: unknown 2026-02-30)`,
    `- j ${CITE} (memory: unknown 2026-06-01X {#j}`,
    `- <a id="k"></a>k ${CITE} (memory-candidate) (memory: unknown 2026-05-01)`,
    `- <a id="l"></a>l ${CITE} (memory-candidate) (review_after: 2027-01-01)`,
    `- m ${CITE} (memory-candidate)`,
    `- ~~<a id="n"></a>n ${CITE}~~ moved to Copilot Memory (2026-02-30)`,
    `- ~~<a id="o"></a>o ${CITE}~~ moved to Copilot Memory (2026-05-01) later`,
    `- ~~p ${CITE}~~ moved to Copilot Memory (2026-05-01)`,
    `- ~~<a id="q"></a>q ${CITE} (memory-candidate)~~ moved to Copilot Memory (2026-05-01)`,
    `- s ${CITE} moved to Copilot Memory (2026-05-01)`,
    `- ~~t ${CITE} {#t} moved to Copilot Memory (2026-05-01)`,
    `- x ${CITE} (review_after: 2027-01-01 (memory-candidate)`,
    `- ~~<a id="y"></a>y ${CITE} (memory-candidate (other)~~ moved to Copilot Memory (2026-05-01)`,
  ];
  lessonPage("lessons.md", [...quiet, ...bad]);
  lessonPage("lessons/api.md", [`- <a id="u"></a>u ${CITE} (memory-candidate)`]);
  const e = hygiene(r).errors;
  const l = "docs/wiki/lessons.md";
  const first = 9 + quiet.length;
  assert.deepEqual(
    at(e).sort(),
    [
      "docs/wiki/invariants/rule.md:11:",
      ...bad.map((_, n) => `${l}:${first + n}:`),
      `${l}:${first + 11}:`,
    ].sort(),
    e.join("\n"),
  );
  for (const [n, want] of /** @type {Array<[number, RegExp]>} */ ([
    [0, /unknown memory suffix \(memory-candiate\)/],
    [1, /needs a YYYY-MM-DD date/],
    [2, /unclosed \(memory…/],
    [3, /at most one memory suffix/],
    [4, /must follow the dates/],
    [5, /needs a key/],
    [6, /moved receipt must be/],
    [7, /moved receipt must be/],
    [8, /keeps its <a id> key/],
    [9, /drops its memory suffix/],
    [10, /must be struck/],
    [11, /must be struck/],
    [12, /needs a key/],
    [13, /unclosed \(memory…/],
  ]))
    assert.ok(
      e.some((x) => x.startsWith(`${l}:${first + n}:`) && want.test(x)),
      `${bad[n]}\n${e.join("\n")}`,
    );
  assert.ok(e.some((x) => x.startsWith("docs/wiki/invariants/rule.md:11: memory suffixes")));
});

test("links to a claim key must resolve on the target page; struck keys still resolve", () => {
  const { r, sha } = repo(
    withClaims(
      [
        `- <a id="here"></a>a ${CITE}`,
        `- ~~<a id="old"></a>b ${CITE}~~ superseded by [a](#here) (2026-01-01)`,
        `- see [x](rule.md#old), [y](#here), [z](other.md#there), [w](https://x.com/a#b), [v](../../design.md#design) ${CITE}`,
        `- bad [m](rule.md#missing), [n](#missing), [o](sub/../rule.md#missing), [p](other.md#here) ${CITE}`,
        `<!-- [q](rule.md#nope) -->`,
        `- titled [r](rule.md#gone "t"), headings [s](#details), [u](other.md#more-notes) ${CITE}`,
        "## Details",
        "",
      ].join("\n"),
    ),
  );
  addPage(r, sha, "other", `- <a id="there"></a>t ${CITE}\n## More notes!\n`);
  appendFileSync(join(r, "docs/wiki/index.md"), "- [k](invariants/rule.md#lost): k\n");
  const e = hygiene(r).errors;
  assert.deepEqual(
    e.map((x) => x.split(" →")[0]),
    ["rule.md#missing", "#missing", "sub/../rule.md#missing", "other.md#here"]
      .map((l) => `docs/wiki/invariants/rule.md:14: link to missing key ${l}`)
      .concat(
        "docs/wiki/invariants/rule.md:16: link to missing key rule.md#gone",
        "docs/wiki/index.md:5: link to missing key invariants/rule.md#lost",
      ),
  );
});

test("the size trigger warns once above 50 pages or 150 index lines", () => {
  const trigger = (/** @type {number} */ pages, /** @type {number} */ indexLines) => {
    const { r, sha } = repo(good);
    for (let i = 1; i < pages; i++) addPage(r, sha, `p${i}`, `- c ${CITE}\n`);
    const text = readFileSync(join(r, "docs/wiki/index.md"), "utf8");
    const pad = indexLines - text.trimEnd().split("\n").length;
    writeFileSync(
      join(r, "docs/wiki/index.md"),
      `${text}${"<!-- pad -->\n".repeat(Math.max(0, pad))}`,
    );
    return hygiene(r).warnings.filter((w) => w.includes("index-first navigation")).length;
  };
  assert.equal(trigger(50, 150), 0);
  assert.equal(trigger(51, 150), 1);
  assert.equal(trigger(50, 151), 1);
  assert.equal(trigger(51, 151), 1);
});

test("a clean wiki with every hygiene suffix has no errors or warnings", () => {
  const { r } = repo(
    withClaims(
      `- <a id="all-suffixes"></a>a [self](#all-suffixes) ${CITE} (review_after: 2027-01-01) (effective: 2026-01-01..2026-12-31)\n`,
      "review_after: 2027-01-01\n",
    ),
  );
  const res = hygiene(r);
  assert.deepEqual([...res.errors, ...res.warnings], []);
});

test("hygiene diagnostics redact secrets in the claim excerpt", () => {
  const token = TOKENS["npm token"][0] ?? "";
  const { r } = repo(withClaims(`- <a id="Bad_Key"></a>${token} ${CITE}\n`));
  const res = hygiene(r);
  assert.ok(
    res.errors.some((e) => e.includes("must be kebab-case") && e.includes("[redacted npm token]")),
  );
  assert.ok(!out(res).includes(token.slice(-12)), out(res));
});

test("malformed suffix markers on long claims lint fast", () => {
  const lines = [
    `- a ${CITE} ${"(effective:".repeat(10_000)}`,
    `- b ${CITE} ${"(review_after:".repeat(8_000)}`,
    `- c ${CITE} ${"{#".repeat(50_000)}`,
    `- d ${"(source:".repeat(12_000)}`,
    // `](#` stresses fragmentLinks; a bare `](` run is slow in the older links() (out of S3).
    `- e [a${"](#".repeat(50_000)} ${CITE}`,
    `- <a id="ok"></a>f ${CITE} ${"x".repeat(100_000)}`,
    "<!--".repeat(5_000),
  ];
  const { r } = repo(withClaims(`${lines.join("\n")}\n`));
  const start = performance.now();
  const res = hygiene(r);
  assert.ok(performance.now() - start < 1000, `${performance.now() - start} ms`);
  assert.ok(
    res.errors.some((e) => e.startsWith("docs/wiki/invariants/rule.md:11: unclosed (effective:")),
  );
});

/** @param {string[]} w */
const symbolWarnings = (w) => w.filter((x) => x.includes("cited symbol not found"));

test("a cited symbol that still exists passes; a renamed one warns with page:line", () => {
  const { r } = repo(
    withClaims("- Uses a. (source: `a`)\n- Old. (source: docs/design.md §Design; `gone`)\n"),
  );
  const res = hygiene(r);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(symbolWarnings(res.warnings), [
    "docs/wiki/invariants/rule.md:12: cited symbol not found: gone → re-cite or strike the claim",
  ]);
});
test("only backticked identifiers inside the citation are symbols", () => {
  const { r } = repo(
    withClaims(
      [
        "- Member. (source: `Foo.a`)",
        "- Member gone. (source: `Foo.gone`)",
        "- Files. (source: `src/a.ts`; `gone.ts`; `rule.md`; `run --gone`; `sample.csv`; `notes.txt`)",
        "- Prose `gone` and `(source: x)` quoted. (source: docs/design.md §Design)",
        "- Heading. (source: docs/design.md §`Gone`; docs/design.md § `Gone2`)",
        "- ~~Struck. (source: `gone`)~~ superseded by [x](rule.md) (2026-01-01)",
        "- Comment. (source: docs/design.md §Design) <!-- (source: `gone`) -->",
        "",
      ].join("\n"),
    ),
  );
  assert.deepEqual(at(symbolWarnings(hygiene(r).warnings)), ["docs/wiki/invariants/rule.md:12:"]);
});
test("every citation on a [CONFLICT] line, past a Markdown link and on a continuation line is checked", () => {
  const { r } = repo(
    withClaims(
      "- [CONFLICT] x (source: `a`) vs y (source: `goneB`) (2026-01-01)\n- Linked. (source: [design](../../design.md); `goneL`)\n- Long claim (source: docs/design.md §Design;\n  `goneC`)\n- Next. (source: `a`)\n",
    ),
  );
  assert.deepEqual(at(symbolWarnings(hygiene(r).warnings)), [
    "docs/wiki/invariants/rule.md:11:",
    "docs/wiki/invariants/rule.md:12:",
    "docs/wiki/invariants/rule.md:13:",
  ]);
});
test("operationIds and components/schemas/<Name> are found in contractDirs", () => {
  const { r } = repo(
    withClaims(
      "- Op. (source: `getThing`)\n- Schema. (source: `components/schemas/Widget`)\n- Not a schema. (source: `components/schemas/a`)\n- Gone. (source: `components/schemas/Nope`)\n",
    ),
  );
  mkdirSync(join(r, "api"));
  writeFileSync(join(r, "llm-wiki.config.json"), '{ "contractDirs": ["api"] }');
  writeFileSync(
    join(r, "api/openapi.yaml"),
    "paths:\n  /x:\n    get:\n      operationId: getThing\ncomponents:\n  schemas:\n    Widget:\n      type: object\n",
  );
  assert.deepEqual(
    symbolWarnings(hygiene(r).warnings).map((w) => w.split(": ")[2]),
    [
      "components/schemas/a → re-cite or strike the claim",
      "components/schemas/Nope → re-cite or strike the claim",
    ],
  );
});
test("schema citations are not checked without contractDirs", () => {
  const { r } = repo(withClaims("- Gone. (source: `components/schemas/Nope`)\n"));
  assert.deepEqual(symbolWarnings(hygiene(r).warnings), []);
});
test("codeDirs from the config decide where symbols are searched", () => {
  const { r } = repo(withClaims("- Found. (source: `makeWidget`)\n"));
  mkdirSync(join(r, "lib"));
  writeFileSync(join(r, "lib/widget.js"), "export function makeWidget() {}\n");
  assert.equal(symbolWarnings(hygiene(r).warnings).length, 1);
  writeFileSync(join(r, "llm-wiki.config.json"), '{ "codeDirs": ["lib"] }');
  assert.deepEqual(symbolWarnings(hygiene(r).warnings), []);
});
test("git grep runs at most once per unique symbol per lint run", () => {
  const { r, sha } = repo(
    withClaims("- One. (source: `a`; `gone`)\n- Two. (source: `a`)\n- Three. (source: `X.gone`)\n"),
  );
  addPage(r, sha, "other", "- Four. (source: `a`; `gone`)\n");
  /** @type {string[]} */
  const calls = [];
  /** @type {(name: string) => number} */
  const grep = (name) => {
    calls.push(name);
    return name === "gone" ? 1 : 0;
  };
  const res = lintWiki(r, "docs/wiki", { ...TODAY, grep });
  assert.deepEqual(calls.sort(), ["a", "gone"]);
  assert.equal(symbolWarnings(res.warnings).length, 3);
  lintWiki(r, "docs/wiki", { ...TODAY, grep });
  assert.equal(calls.length, 4);
});
test("when git can't answer, a cited symbol never warns", () => {
  const { r } = repo(withClaims("- Gone. (source: `gone`)\n"));
  rmSync(join(r, ".git"), { recursive: true, force: true });
  assert.deepEqual(symbolWarnings(lintWiki(r, "docs/wiki", TODAY).warnings), []);
});
test("a symbol in a new, not-yet-added file is found", () => {
  const { r } = repo(withClaims("- New. (source: `freshSymbol`)\n"));
  writeFileSync(join(r, "src/new.ts"), "export const freshSymbol = 1;\n");
  assert.deepEqual(symbolWarnings(hygiene(r).warnings), []);
});

test("the default today is the UTC date, not the local one", () => {
  const { r } = repo(
    withClaims(`- a ${CITE} (review_after: 2026-05-31)\n- b ${CITE} (review_after: 2026-05-30)\n`),
  );
  const tz = process.env.TZ;
  process.env.TZ = "Europe/Stockholm";
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-05-31T22:30:00Z") });
  try {
    assert.equal(new Date().getDate(), 1, "local Stockholm time is already 1 June");
    const due = lintWiki(r).warnings.filter((w) => w.includes("review due"));
    assert.deepEqual(at(due), ["docs/wiki/invariants/rule.md:12:"]);
  } finally {
    mock.timers.reset();
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});

test("fenced code blocks are skipped by structural checks but still scanned for secrets", () => {
  const token = TOKENS["npm token"][0] ?? "";
  const { r } = repo(
    withClaims(
      [
        "```md",
        "- uncited in backticks [x](gone.md) [y](#nowhere)",
        "## Fenced heading",
        "```",
        "~~~",
        "- uncited in tildes {#Bad_Key}",
        "```",
        "- still in tildes [z](rule.md#nope)",
        "~~~",
        "  ````",
        "- uncited in four backticks",
        "```",
        `- ${token}`,
        "````",
        `- after ${CITE} [h](#fenced-heading)`,
        "```",
        "- unclosed runs to EOF",
        "",
      ].join("\n"),
    ),
  );
  const res = hygiene(r);
  assert.deepEqual(res.errors, [
    "docs/wiki/invariants/rule.md:23: possible npm token → remove it and rotate the credential",
    "docs/wiki/invariants/rule.md:25: link to missing key #fenced-heading → add <a id=\"fenced-heading\"></a> to the claim or fix the link",
  ]);
});

test("a fence opener inside an HTML comment doesn't hide the rest of the page", () => {
  const { r } = repo(withClaims(["<!--", "```", "-->", "- real uncited claim", ""].join("\n")));
  assert.deepEqual(
    hygiene(r).errors.map((e) => e.split(": uncited")[0]),
    ["docs/wiki/invariants/rule.md"],
  );
  assert.match(hygiene(r).errors[0] ?? "", /uncited claim: - real uncited claim/);
});

test("fragments match after percent-decoding and case-folding; malformed ones are errors", () => {
  const { r } = repo(
    withClaims(
      [
        `- <a id="here"></a>ok [a](#Foo), [b](#a%20b), [c](#HERE), [d](rule.md#a-B) ${CITE}`,
        `- bad [e](#%), [f](rule.md#%FF), [g](#a%20c) ${CITE}`,
        "## Foo",
        "## a b",
        "",
      ].join("\n"),
    ),
  );
  assert.deepEqual(
    hygiene(r).errors.map((e) => e.split(" →")[0]),
    [
      "docs/wiki/invariants/rule.md:12: malformed fragment #%",
      "docs/wiki/invariants/rule.md:12: malformed fragment rule.md#%FF",
      "docs/wiki/invariants/rule.md:12: link to missing key #a%20c",
    ],
  );
});

test("open questions older than 90 days warn on the active page only", () => {
  const { r, sha } = repo(good);
  /** @type {(title: string, type: string, lines: string[]) => string} */
  const q = (title, type, lines) =>
    `---\ntitle: ${title}\ntype: ${type}\nstatus: observed\nsources:\n  - {path: docs/design.md, ref: ${sha}}\nupdated_at_commit: ${sha}\n---\n## docs/design.md\n${lines.join("\n")}\n`;
  writeFileSync(
    join(r, "docs/wiki/open-questions.md"),
    q("Open questions", "open-questions", [
      `- Old? owner: wiki owner. needed-by: S1. raised: 2026-03-02. ${CITE}`,
      `- Recent? owner: unassigned. needed-by: S2. raised: 2026-03-03. ${CITE}`,
      `- ~~Struck? raised: 2020-01-01. ${CITE}~~ resolved by [x](open-questions-archive.md) (2026-01-01)`,
      `- No date? owner: unassigned. needed-by: S3. ${CITE}`,
    ]),
  );
  writeFileSync(
    join(r, "docs/wiki/open-questions-archive.md"),
    q("Archive", "open-questions", [`- Archived old? raised: 2020-01-01. ${CITE}`]),
  );
  appendFileSync(
    join(r, "docs/wiki/index.md"),
    "- [Open questions](open-questions.md): q\n- [Archive](open-questions-archive.md): a\n",
  );
  const res = hygiene(r);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, [
    "docs/wiki/open-questions.md:10: open since 2026-03-02 → decide, accept the default with a decider, or defer",
  ]);
});

/** @type {(sha: string, claims: string, sources?: string) => string} */
const pageWith = (sha, claims, sources = `\n  - {path: docs/design.md, ref: ${sha}}`) =>
  `---\ntitle: Rule\ntype: invariant\nstatus: verified\nsources:${sources}\nupdated_at_commit: ${sha}\n---\n${claims}`;

test("no code or contract dirs: the symbol check is skipped without a repo-wide grep", () => {
  const { r } = repo((sha) => pageWith(sha, "- A rule. (source: `nowhereFn`)\n"));
  writeFileSync(join(r, "llm-wiki.config.json"), '{ "codeDirs": [], "contractDirs": [] }');
  const grep = mock.fn(() => 1);
  const { errors, warnings } = lintWiki(r, undefined, { grep });
  assert.equal(grep.mock.callCount(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings.filter((w) => /symbol/.test(w)), []);
});
test("a bad config fails the lint with the file name", () => {
  const { r } = repo(good);
  writeFileSync(join(r, "llm-wiki.config.json"), '{ "codeDirs": ["/abs"] }');
  assert.throws(() => lintWiki(r), /llm-wiki\.config\.json: codeDirs/);
});
test("claim-level citation paths must exist", () => {
  const { r } = repo((sha) =>
    pageWith(
      sha,
      [
        "- Ok. (source: docs/design.md §Design, `src/a.ts:1`, docs/design.md#design, design.md, `components/schemas/Gone`, docs/raw/<note>.md)",
        "- Ok link. (source: [design](../../design.md); rationale: docs/design.md)",
        "- Gone. (source: docs/gone.md §X)",
        "- Gone code. (source: `src/b.ts`; rationale:docs/raw/x.md)",
        "- Gone link. (source: [n](../../nope.md))",
        "- Gone label. (source: rationale: docs/raw/y.md:3#top)",
        "- Path label. (source: [../../design.md](../../design.md); see owner/repo and text/plain)",
        "- Gone py. (source: src/gone.py, src/gone_dir, scripts/x)",
        "- ~~Old. (source: docs/old.md)~~ source deleted (2026-01-02)",
      ].join("\n") + "\n",
    ),
  );
  const e = lintWiki(r).errors;
  assert.deepEqual(
    e.flatMap((x) => x.match(/cited file missing: (\S+)/)?.[1] ?? []),
    ["docs/gone.md", "src/b.ts", "docs/raw/x.md", "docs/raw/y.md", "src/gone.py", "src/gone_dir"],
    e.join("\n"),
  );
  // A broken Markdown link is reported once, by the link check.
  assert.equal(e.filter((x) => x.includes("nope.md")).length, 1, e.join("\n"));
});
test("sources: [] is allowed only when every claim is struck as source deleted", () => {
  const deleted = "- ~~A rule. (source: docs/gone.md)~~ source deleted (2026-01-02)\n";
  for (const claims of [deleted, `${deleted}- ~~Older. (source: docs/gone.md)~~ superseded by [y](rule.md) (2026-01-01)\n`]) {
    const ok = repo((sha) => pageWith(sha, claims, " []"));
    assert.deepEqual(lintWiki(ok.r).errors, [], claims);
  }
  for (const claims of ["", `${deleted}- Live. (source: docs/design.md)\n`, "- ~~x~~ superseded by [y](rule.md) (2026-01-01)\n"]) {
    const bad = repo((sha) => pageWith(sha, claims, " []"));
    assert.match(lintWiki(bad.r).errors.join("\n"), /no sources/, JSON.stringify(claims));
  }
});
test("claim keys: <a id> prefix; legacy {#key} warns; both is an error", () => {
  const { r } = repo((sha) =>
    pageWith(
      sha,
      [
        '- <a id="new-key"></a>A rule. (source: docs/design.md) — see [old](rule.md#old-key)',
        '- ~~<a id="old-key"></a>Old. (source: docs/design.md)~~ superseded by [new](rule.md#new-key) (2026-01-01)',
        "- Legacy, see [l](rule.md#legacy-key). (source: docs/design.md) {#legacy-key}",
        '- <a id="both"></a>Both. (source: docs/design.md) {#both}',
        '- <a id="Bad_Key"></a>Bad. (source: docs/design.md)',
        '- Late <a id="late"></a>anchor. (source: docs/design.md)',
        '- <a id="new-key"></a>Dup. (source: docs/design.md) — [m](rule.md#missing)',
      ].join("\n") + "\n",
    ),
  );
  const { errors, warnings } = lintWiki(r);
  const e = errors.join("\n");
  const legacy = warnings.filter((w) => /legacy/.test(w));
  assert.equal(legacy.length, 1, legacy.join("\n"));
  assert.match(legacy[0] ?? "", /:11: legacy \{#legacy-key\}.*<a id="legacy-key"><\/a>/);
  assert.match(e, /:12: .*both <a id> and \{#key\}/);
  assert.match(e, /:13: claim key Bad_Key must be kebab-case/);
  assert.match(e, /:14: .*<a id> must start the claim/);
  assert.match(e, /:15: duplicate claim key new-key/);
  assert.match(e, /link to missing key rule\.md#missing → add <a id="missing"><\/a>/);
  assert.equal(errors.length, 5, e);
});
test("CRLF pages lint like LF pages", () => {
  const { r } = repo((sha) => good(sha).replaceAll("\n", "\r\n"));
  writeFileSync(join(r, "docs/wiki/index.md"), "# Wiki index\r\n- [Rule](invariants/rule.md): r\r\n");
  assert.deepEqual(lintWiki(r).errors, []);
  assert.deepEqual([...loggedBlobs("# Log\r\nSources: a b.md@abc1234\r\n")], [["a b.md", "abc1234"]]);
});
