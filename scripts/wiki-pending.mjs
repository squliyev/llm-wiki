// Which sources still need a wiki ingest. Read-only, no agent calls.
// Ledger: `Sources: <path>@<blob>, …` lines in docs/wiki/log.md (latest entry per path wins).
// A blob is `git hash-object` of the file content, so uncommitted edits are tracked too.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { codePrefixes, loadConfig } from "./wiki-config.mjs";
import { redact } from "./wiki-redact.mjs";

/** @typedef {{ path: string, ref: string | undefined }} Source */
/** @typedef {{ path: string, reason: "new" | "changed" | "deleted", blob: string, logged?: string }} Pending */

export const SPECIAL = new Set(["index.md", "log.md", "SCHEMA.md"]);
/**
 * Code is never tracked as a source: the agent reads it directly.
 * @param {string} root
 * @param {string} path repo-relative
 */
export const isCode = (root, path) =>
  codePrefixes(loadConfig(root)).some((c) => path.startsWith(c));
export const BLOB_LEN = 7;
/** Ledger blob for a source that was removed from the repo. */
export const DELETED = "deleted";

/** @typedef {(path: string, reason: string) => void} OnSkip */

// A file name can carry a credential, so the default warning never echoes one.
/** @type {OnSkip} */
const warnSkip = (path, reason) => console.warn(`walk: skipped ${redact(path, false)} (${reason})`);

/**
 * Symlinks are never followed (a link can leave the repo or loop), not even as `dir` itself, and,
 * like other non-regular entries, are skipped and reported through `onSkip` (default: a redacted
 * stderr warning), never silently dropped. A missing `dir` yields no files.
 * @param {string} dir
 * @param {(name: string) => boolean} [keep]
 * @param {OnSkip} [onSkip]
 * @returns {string[]}
 */
export function walk(dir, keep = (n) => n.endsWith(".md"), onSkip = warnSkip) {
  let st;
  try {
    st = lstatSync(dir);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return [];
    throw e;
  }
  if (st.isDirectory()) return walkDir(dir, keep, onSkip);
  skip(dir, st, onSkip);
  return [];
}
/**
 * @param {string} dir
 * @param {(name: string) => boolean} keep
 * @param {OnSkip} onSkip
 * @returns {string[]}
 */
function walkDir(dir, keep, onSkip) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    const st = lstatSync(p);
    if (st.isDirectory()) return walkDir(p, keep, onSkip);
    if (st.isFile()) return keep(n) ? [p] : [];
    skip(p, st, onSkip);
    return [];
  });
}
/**
 * @param {string} p
 * @param {import("node:fs").Stats} st
 * @param {OnSkip} onSkip
 */
function skip(p, st, onSkip) {
  if (st.isSymbolicLink()) onSkip(p, existsSync(p) ? "symlink" : "dangling symlink");
  else onSkip(p, "not a regular file");
}
/** @param {string} text */
export function links(text) {
  let stripped = text;
  let prev;
  do {
    prev = stripped;
    stripped = stripped.replace(/<!--[\s\S]*?-->/g, "");
  } while (stripped !== prev);
  return [...stripped.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
    .map((m) => m[1] ?? "")
    .filter((l) => !/^[a-z]+:/i.test(l));
}
/** Markdown read from disk may be CRLF; every parser here works on LF. @param {string} text */
export const lf = (text) => text.replaceAll("\r\n", "\n");
/** @param {string} text */
export function body(text) {
  text = lf(text);
  return text.replace(/^---\n[\s\S]*?\n---\n?/, "");
}
/**
 * Blanks fenced code blocks (``` or ~~~, CommonMark rules) but keeps the line count, so structural
 * checks skip examples while line numbers still match the file. An unclosed fence runs to EOF.
 * Outside a fence, lines inside `<!-- … -->` never open one; inside a fence, comment markers are text.
 * @param {string} text
 */
export function maskFences(text) {
  text = lf(text);
  const b = body(text);
  /** @type {{ char: string, len: number } | undefined} */
  let open;
  let inComment = false;
  const lines = b.split("\n").map((line) => {
    if (open) {
      const close = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/)?.[1];
      if (close && close[0] === open.char && close.length >= open.len) open = undefined;
      return "";
    }
    const m = inComment ? null : line.match(/^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/);
    const fence = m?.[1] ?? m?.[2];
    if (!fence) {
      inComment = commentOpenAfter(line, inComment);
      return line;
    }
    open = { char: fence[0] ?? "", len: fence.length };
    return "";
  });
  return text.slice(0, text.length - b.length) + lines.join("\n");
}
/**
 * Whether an HTML comment is still open at the end of `line`.
 * @param {string} line
 * @param {boolean} inComment open at the start of `line`
 */
function commentOpenAfter(line, inComment) {
  let open = inComment;
  let at = 0;
  for (;;) {
    const next = open ? line.indexOf("-->", at) : line.indexOf("<!--", at);
    if (next < 0) return open;
    at = next + (open ? 3 : 4);
    open = !open;
  }
}
/** @param {string} text */
export function frontmatter(text) {
  const m = lf(text).match(/^---\n([\s\S]*?)\n---/);
  if (!m) return null;
  const fm = m[1] ?? "";
  /** @param {string} k */
  const get = (k) => fm.match(new RegExp(`^${k}:\\s*(.+?)\\s*(#.*)?$`, "m"))?.[1];
  const sources = [...fm.matchAll(/\{\s*path:\s*([^,}]+?)\s*(?:,\s*ref:\s*([^}]+?)\s*)?\}/g)].map(
    /** @returns {Source} */ (s) => ({ path: s[1] ?? "", ref: s[2] }),
  );
  return {
    title: get("title"),
    type: get("type"),
    status: get("status"),
    updated_at_commit: get("updated_at_commit"),
    // Line-local: `get` would read the next line when the value is empty.
    review_after: fm.match(/^review_after:[ \t]*([^#\n]*?)[ \t]*(?:#.*)?$/m)?.[1],
    sources,
  };
}

/**
 * @param {string} root
 * @param {string} path repo-relative
 */
export function blobOf(root, path) {
  return execFileSync("git", ["hash-object", "--", path], { cwd: root, encoding: "utf8" })
    .trim()
    .slice(0, BLOB_LEN);
}

/**
 * @param {string} logText
 * @returns {Map<string, string>} path → blob of the latest entry naming it
 */
export function loggedBlobs(logText) {
  /** @type {Map<string, string>} */
  const out = new Map();
  for (const line of lf(logText).split("\n")) {
    const m = line.match(/^Sources:\s*(.+)$/);
    if (!m) continue;
    for (const item of (m[1] ?? "").split(",")) {
      const at = item.trim().lastIndexOf("@");
      if (at > 0) out.set(item.trim().slice(0, at), item.trim().slice(at + 1));
    }
  }
  return out;
}

export const DREAM_AFTER = 5;

/** One `log.md` entry heading; lint and dreamDue share it so a lint-clean entry always counts. */
export const LOG_HEADING = /^## \[(\d{4}-\d{2}-\d{2})\] (ingest|capture|lint|dream) \| \S.*$/gm;

/** @param {string} day YYYY-MM-DD */
export const isRealDay = (day) =>
  !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().startsWith(day);

/**
 * Whether enough captures have piled up since the last dream.
 * Union merges reorder the log, so the latest dream is the max date across all dream headings, not the last one.
 * Dates are days: captures on the dream's own day don't count.
 * @param {string} logText
 * @returns {{ due: boolean, reason: string }}
 */
export function dreamDue(logText) {
  const headings = [...logText.matchAll(LOG_HEADING)].filter((m) => isRealDay(m[1] ?? ""));
  /** @param {string} kind */
  const dates = (kind) => headings.filter((m) => m[2] === kind).map((m) => m[1] ?? "");
  const last = dates("dream").sort().at(-1);
  const n = dates("capture").filter((d) => !last || d > last).length;
  const since = last ? `since the last dream (${last})` : "and no dream yet";
  return n >= DREAM_AFTER
    ? { due: true, reason: `${n} captures ${since}` }
    : { due: false, reason: `${n} of ${DREAM_AFTER} captures ${since}` };
}

/**
 * The one `dream: …` line for `--dream-due` and the capture-queue report. Never throws:
 * capture runs it on every task, so an unreadable log must not fail the task.
 * @param {string} logPath
 */
export function dreamDueLine(logPath) {
  let text = "";
  try {
    if (existsSync(logPath)) text = readFileSync(logPath, "utf8");
  } catch (e) {
    return `dream: not due — log.md unreadable (${/** @type {NodeJS.ErrnoException} */ (e).code ?? "error"})`;
  }
  const r = dreamDue(text);
  return `dream: ${r.due ? "due" : "not due"} — ${r.reason}`;
}

/**
 * Index-linked documents outside the wiki, everything under docs/raw/ except `_`-prefixed templates,
 * and doc sources of pages.
 * Code (`codeDirs` in llm-wiki.config.json) is never tracked: the agent reads it directly.
 * @param {string} root
 * @param {string} [wikiRel]
 * @param {OnSkip} [onSkip]
 * @returns {string[]}
 */
export function trackedSources(root, wikiRel = "docs/wiki", onSkip = warnSkip) {
  const wiki = join(root, wikiRel);
  if (!existsSync(join(wiki, "index.md"))) return [];
  /** @type {Set<string>} */
  const out = new Set();
  /** @param {string} p repo-relative */
  const add = (p) => {
    if (!p.startsWith("..") && !isCode(root, p) && existsSync(join(root, p))) out.add(p);
  };
  for (const l of links(maskFences(readFileSync(join(wiki, "index.md"), "utf8")))) {
    const p = relative(root, resolve(wiki, l));
    if (!p.startsWith(`${wikiRel}/`)) add(p);
  }
  for (const f of walk(join(root, "docs/raw"), (n) => !n.startsWith("_"), onSkip))
    add(relative(root, f));
  for (const page of walk(wiki, undefined, onSkip).filter((p) => !SPECIAL.has(relative(wiki, p)))) {
    for (const s of frontmatter(readFileSync(page, "utf8"))?.sources ?? []) add(s.path);
  }
  return [...out].sort();
}

/**
 * @param {string} root
 * @param {string} [wikiRel]
 * @param {OnSkip} [onSkip]
 * @returns {Pending[]}
 */
export function pendingSources(root, wikiRel = "docs/wiki", onSkip = warnSkip) {
  const logPath = join(root, wikiRel, "log.md");
  const logged = loggedBlobs(existsSync(logPath) ? readFileSync(logPath, "utf8") : "");
  /** @type {Pending[]} */
  const out = [];
  for (const path of trackedSources(root, wikiRel, onSkip)) {
    const blob = blobOf(root, path);
    const prev = logged.get(path);
    if (!prev) out.push({ path, reason: "new", blob });
    else if (!blob.startsWith(prev) && !prev.startsWith(blob))
      out.push({ path, reason: "changed", blob, logged: prev });
  }
  // A once-ingested source that no longer exists: pages may still cite it.
  for (const [path, prev] of logged) {
    if (prev === DELETED || existsSync(join(root, path))) continue;
    out.push({ path, reason: "deleted", blob: DELETED, logged: prev });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
