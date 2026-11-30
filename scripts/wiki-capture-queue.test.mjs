import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { missedCaptures, parseQueue, pruneQueue, QUEUE } from "./wiki-capture-queue.mjs";

const REPORT = fileURLToPath(new URL("./wiki-capture-queue.mjs", import.meta.url));
const HOOK = fileURLToPath(new URL("./wiki-hook.sh", import.meta.url));
/** @type {(cwd: string, ...a: string[]) => string} */
const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
/** @param {string} cwd */
const head7 = (cwd) => git(cwd, "rev-parse", "HEAD").slice(0, 7);
const DAY = 86_400_000;

/** @param {Partial<import("./wiki-capture-queue.mjs").Entry>} o */
const e = (o) => ({
  ts: "2026-11-24T10:00:00Z",
  event: "session-end",
  sessionId: "",
  branch: "b",
  head: "abc1234",
  ...o,
});

function repo(branch = "main") {
  const r = mkdtempSync(join(tmpdir(), "wq-"));
  git(r, "init", "-q", "-b", branch);
  git(r, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "x");
  return r;
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {{ input?: string, env?: Record<string, string>, shell?: string }} [o]
 */
const hook = (cwd, args, o = {}) =>
  spawnSync(o.shell ?? "sh", [HOOK, ...args], {
    cwd,
    input: o.input ?? "",
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...o.env },
  });
/** @param {string} cwd */
const queue = (cwd) => parseQueue(readFileSync(join(cwd, QUEUE), "utf8")).entries;

test("parseQueue keeps valid lines and counts bad ones", () => {
  const r = parseQueue(`${JSON.stringify(e({}))}\n\nnot json\n{"event":"x"}\n`);
  assert.equal(r.entries.length, 1);
  assert.equal(r.bad, 2);
});

test("missedCaptures matches by id, in file order", () => {
  const cap = e({ event: "capture", sessionId: "s1" });
  assert.deepEqual(missedCaptures([cap, e({ sessionId: "s1" })]), []);
  assert.equal(missedCaptures([e({ sessionId: "s1" }), cap]).length, 1);
  assert.equal(missedCaptures([cap, e({ sessionId: "s2" })]).length, 1);
  assert.deepEqual(
    missedCaptures([cap, e({ sessionId: "s1" }), e({ sessionId: "s1", ts: "2nd" })]).map(
      (x) => x.ts,
    ),
    ["2nd"],
  );
  assert.deepEqual(missedCaptures([e({ event: "pre-compact", sessionId: "s3" })]), []);
  // Ids win over branch + head; file order wins over timestamps.
  assert.deepEqual(
    missedCaptures([cap, e({ sessionId: "s1", branch: "other", head: "def5678" })]),
    [],
  );
  const late = e({ event: "capture", sessionId: "s4", ts: "2026-11-24T12:00:00Z" });
  assert.deepEqual(missedCaptures([late, e({ sessionId: "s4", ts: "2026-11-24T08:00:00Z" })]), []);
  const early = e({ event: "capture", sessionId: "s5", ts: "2026-11-24T08:00:00Z" });
  assert.equal(
    missedCaptures([e({ sessionId: "s5", ts: "2026-11-24T12:00:00Z" }), early]).length,
    1,
  );
});

test("missedCaptures: a resumed session needs a capture for each end", () => {
  const cap = e({ event: "capture", sessionId: "s1" });
  const end = (/** @type {string} */ ts) => e({ sessionId: "s1", ts });
  assert.deepEqual(missedCaptures([cap, end("1"), cap, end("2")]), []);
  assert.deepEqual(
    missedCaptures([cap, end("1"), end("2"), cap, end("3"), end("4")]).map((x) => x.ts),
    ["2", "4"],
  );
  // Another session's end doesn't close s1's window.
  assert.deepEqual(
    missedCaptures([cap, e({ sessionId: "s2", ts: "x" }), end("1")]).map((x) => x.ts),
    ["x"],
  );
});

test("missedCaptures falls back to branch + head when an id is missing", () => {
  assert.deepEqual(missedCaptures([e({ event: "capture" }), e({ sessionId: "s1" })]), []);
  assert.equal(missedCaptures([e({ event: "capture", head: "def5678" }), e({})]).length, 1);
  assert.equal(missedCaptures([e({ event: "capture", branch: "other" }), e({})]).length, 1);
  // The window uses the same fallback: one id-less capture covers the next end at that branch + head only.
  assert.deepEqual(
    missedCaptures([e({ event: "capture" }), e({ ts: "1" }), e({ ts: "2" })]).map((x) => x.ts),
    ["2"],
  );
});

test("pruneQueue drops lines older than 30 days and keeps what it can't read", () => {
  const now = Date.parse("2026-11-24T00:00:00Z");
  const at = (/** @type {number} */ days, /** @type {string} */ sessionId) =>
    JSON.stringify(e({ ts: new Date(now - days * DAY).toISOString(), sessionId }));
  const text = [
    at(31, "old"),
    at(30, "boundary"),
    at(29, "new"),
    JSON.stringify(e({ ts: "not a date", sessionId: "badts" })),
    "not json",
    "",
  ].join("\n");
  const r = pruneQueue(text, now);
  assert.equal(r.pruned, 1);
  assert.deepEqual(r.text.split("\n").slice(3), ["not json", ""]);
  assert.deepEqual(
    parseQueue(r.text).entries.map((x) => x.sessionId),
    ["boundary", "new", "badts"],
  );
});

test("CLI: no file, a missed session, --prune, an unreadable queue", () => {
  const r = mkdtempSync(join(tmpdir(), "wq-"));
  const run = (/** @type {string[]} */ ...a) =>
    spawnSync(process.execPath, [REPORT, ...a], { cwd: r, encoding: "utf8" });
  let out = run();
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^capture-queue: no sessions recorded\ndream: not due/);
  out = run("--prune");
  assert.equal(out.stdout, "capture-queue: pruned 0 line(s)\n");
  assert.equal(existsSync(join(r, QUEUE)), false);

  mkdirSync(join(r, ".wiki-sync"));
  const recent = new Date(Date.now() - DAY).toISOString();
  const old = e({ ts: new Date(Date.now() - 40 * DAY).toISOString(), sessionId: "old" });
  writeFileSync(
    join(r, QUEUE),
    [old, e({ ts: recent, sessionId: "0000abcd-aaaa" })].map((x) => JSON.stringify(x)).join("\n") +
      "\nnot json\n",
  );
  out = run();
  assert.match(out.stdout, /^capture-queue: 2 session\(s\) ended without capture\n/);
  assert.ok(out.stdout.includes(`  ${recent}  b@abc1234  session 0000abcd\n`));
  assert.ok(out.stdout.includes("capture-queue: skipped 1 unreadable line(s)\n"));

  out = run("--prune");
  assert.equal(out.stdout, "capture-queue: pruned 1 line(s)\n");
  assert.deepEqual(
    queue(r).map((x) => x.sessionId),
    ["0000abcd-aaaa"],
  );
  assert.ok(readFileSync(join(r, QUEUE), "utf8").endsWith("\nnot json\n"));

  const u = mkdtempSync(join(tmpdir(), "wq-"));
  mkdirSync(join(u, QUEUE), { recursive: true });
  out = spawnSync(process.execPath, [REPORT], { cwd: u, encoding: "utf8" });
  assert.equal(out.status, 0);
  assert.match(out.stdout, /^capture-queue: queue unreadable \(EISDIR\)\ndream: /);
});

test("CLI reports an inaccessible queue dir", (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores permissions");
  const r = mkdtempSync(join(tmpdir(), "wq-"));
  mkdirSync(join(r, ".wiki-sync"));
  chmodSync(join(r, ".wiki-sync"), 0o000);
  try {
    const out = spawnSync(process.execPath, [REPORT], { cwd: r, encoding: "utf8" });
    assert.match(out.stdout, /^capture-queue: queue unreadable \(EACCES\)\n/);
  } finally {
    chmodSync(join(r, ".wiki-sync"), 0o700);
  }
});

test("importing the helpers never runs main", () => {
  const imp = spawnSync(process.execPath, ["--input-type=module", "-"], {
    input: `import { QUEUE } from ${JSON.stringify(pathToFileURL(REPORT).href)}; console.log(QUEUE);`,
    encoding: "utf8",
  });
  assert.deepEqual([imp.status, imp.stdout], [0, `${QUEUE}\n`]);
});

test("CLI runs from a path with spaces", () => {
  const d = join(mkdtempSync(join(tmpdir(), "wq-")), "my repo");
  mkdirSync(d);
  for (const f of [
    "wiki-capture-queue.mjs",
    "wiki-pending.mjs",
    "wiki-redact.mjs",
    "wiki-config.mjs",
  ])
    copyFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), join(d, f));
  const out = spawnSync(process.execPath, [join(d, "wiki-capture-queue.mjs")], {
    cwd: d,
    encoding: "utf8",
  });
  assert.match(out.stdout, /^capture-queue: no sessions recorded\n/);
});

test("hook: session-end appends one line with the payload's id, branch and head", () => {
  const r = repo("feat/x");
  const out = hook(r, ["session-end"], {
    input: '{"sessionId":"s1","timestamp":1,"cwd":"/x","reason":"complete"}',
  });
  assert.equal(out.status, 0);
  assert.equal(out.stdout, "");
  const q = queue(r);
  assert.equal(q.length, 1);
  assert.deepEqual(
    { ...q[0], ts: "" },
    {
      ts: "",
      event: "session-end",
      sessionId: "s1",
      branch: "feat/x",
      head: head7(r),
    },
  );
});

test("hook: session id falls back to COPILOT_AGENT_SESSION_ID, and unsafe ids are dropped", () => {
  const r = repo();
  const env = { COPILOT_AGENT_SESSION_ID: "env-id" };
  hook(r, ["session-end"], { input: "", env });
  hook(r, ["session-end"], { input: '{"reason":"complete"}', env });
  hook(r, ["session-end"], { input: '{"sessionId":""}', env });
  hook(r, ["session-end"], { input: '{"sessionId":"a b"}', env });
  hook(r, ["session-end"], { input: '{"sessionId":"stdin-id"}', env });
  assert.deepEqual(
    queue(r).map((x) => x.sessionId),
    ["env-id", "env-id", "env-id", "", "stdin-id"],
  );
});

test("hook: reads only the sessionId key, else falls back to the env id", () => {
  const r = repo();
  const env = { COPILOT_AGENT_SESSION_ID: "env-id" };
  for (const input of [
    '{"sessionId":"s1"}',
    '{"sessionId" : "s2", "reason":"complete"}',
    '{\n  "sessionId":\t"s3"\n}',
    '{"note":"sessionId evil","sessionId":"s4"}',
    '{"note":"sessionId","sessionId":"s5"}',
    '{"sessionIdX":"bad","sessionId":"s6"}',
    '{"note":"x","reason":"complete"}',
  ])
    assert.equal(hook(r, ["session-end"], { input, env }).status, 0);
  assert.deepEqual(
    queue(r).map((x) => x.sessionId),
    ["s1", "s2", "s3", "s4", "s5", "s6", "env-id"],
  );
});

test("hook: detached HEAD and a branch with a quote", () => {
  const r = repo('feat/"q"');
  hook(r, ["session-end"]);
  assert.equal(queue(r)[0].branch, 'feat/"q"');
  git(r, "checkout", "-q", "--detach");
  hook(r, ["session-end"]);
  assert.deepEqual([queue(r)[1].branch, queue(r)[1].head], ["HEAD", head7(r)]);
});

test("hook: WIKI_HOOKS=off skips hook events but not the capture receipt", () => {
  const r = repo();
  for (const ev of ["session-end", "pre-compact"]) {
    const out = hook(r, [ev], { input: '{"sessionId":"s1"}', env: { WIKI_HOOKS: "off" } });
    assert.deepEqual([out.status, out.stdout], [0, ""]);
  }
  assert.equal(existsSync(join(r, ".wiki-sync")), false);
  hook(r, ["capture"], { env: { WIKI_HOOKS: "off", COPILOT_AGENT_SESSION_ID: "s2" } });
  assert.deepEqual(
    queue(r).map((x) => [x.event, x.sessionId]),
    [["capture", "s2"]],
  );
});

test("hook: pre-compact prints one progress line; unknown events write nothing", () => {
  const r = repo();
  const out = hook(r, ["pre-compact"]);
  assert.equal(JSON.parse(out.stdout).type, "progress");
  assert.equal(out.stdout.trim().split("\n").length, 1);
  hook(r, ["bogus"]);
  assert.deepEqual(
    queue(r).map((x) => x.event),
    ["pre-compact"],
  );
});

test("hook: HEAD on a symbolic branch ref resolves to the commit", () => {
  const r = repo();
  git(r, "symbolic-ref", "refs/heads/sym", "refs/heads/main");
  git(r, "symbolic-ref", "HEAD", "refs/heads/sym");
  hook(r, ["session-end"]);
  assert.equal(queue(r)[0].head, head7(r));
});

test("hook: packed refs ignore core.abbrev and an inherited sha", () => {
  const r = repo("feat/p");
  git(r, "config", "core.abbrev", "12");
  git(r, "pack-refs", "--all");
  assert.equal(existsSync(join(r, ".git/refs/heads/feat/p")), false);
  hook(r, ["session-end"], { env: { sha: "1111111111111111111111111111111111111111" } });
  assert.deepEqual([queue(r)[0].branch, queue(r)[0].head], ["feat/p", head7(r)]);
});

for (const shell of ["sh", "dash"]) {
  test(`hook (${shell}): fails silently with exit 0 (queue not writable, outside git)`, (t) => {
    if (spawnSync(shell, ["-c", ":"]).error) return t.skip(`${shell} not installed`);
    const r = repo();
    mkdirSync(join(r, QUEUE), { recursive: true });
    let out = hook(r, ["session-end"], { shell });
    assert.deepEqual([out.status, out.stderr], [0, ""]);
    const plain = mkdtempSync(join(tmpdir(), "wq-"));
    out = hook(plain, ["session-end"], { shell, env: { GIT_CEILING_DIRECTORIES: tmpdir() } });
    assert.deepEqual([out.status, out.stderr], [0, ""]);
  });
}
