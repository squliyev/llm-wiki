#!/usr/bin/env node
// Mechanical wiki checks. Read-only: reports problems, never edits.
// Errors = the wiki is broken or a feature design/spec isn't in the index (so agents can't find it).
// Freshness (a source changed or was never ingested) only warns, so editing an indexed doc or the
// contract never blocks a commit; `npm run wiki:sync` fixes it.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, resolve } from "node:path";
import { lintContext } from "./context-lint.mjs";
import { isFeatureDoc, loadConfig, rootArg } from "./wiki-config.mjs";
import {
  body,
  frontmatter,
  lf,
  isCode,
  isRealDay,
  LOG_HEADING,
  links,
  loggedBlobs,
  maskFences,
  pendingSources,
  SPECIAL,
  walk,
} from "./wiki-pending.mjs";
import { EMAIL, findSecret, redact, redactDiagnostic } from "./wiki-redact.mjs";

/** @type {Set<string | undefined>} */
const TYPES = new Set(["invariant", "entity", "open-questions", "concept", "lesson"]);
/** @type {Set<string | undefined>} */
const STATUSES = new Set(["observed", "verified"]);
const ALLOW_SECRET = "<!-- wiki-lint:allow-secret -->";

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ANCHOR_OPEN = '<a id="';
// A claim key: `- <a id="key"></a>Claim …`. GitHub renders it as a link target; `{#key}` doesn't render.
const KEY_ANCHOR = /^<a id="([^"]*)"><\/a>/;
const SOURCE_DELETED = /^~~\s*source deleted \(\d{4}-\d{2}-\d{2}\)/;
const MOVED = "moved to Copilot Memory";
const MOVED_RECEIPT = /^moved to Copilot Memory \((\d{4}-\d{2}-\d{2})\)$/;
// Bracket and paren characters are excluded, so a run of unclosed `](` stays linear.
const FRAGMENT_LINK = /\]\(([^()[\]\s#]*)#([^()[\]\s]*)(?:\s+"[^"]*")?\)/g;
const MAX_PAGES = 50;
const MAX_INDEX_LINES = 150;
const IDENT = /^[A-Za-z_$][\w$.]*$/;
const SCHEMA_REF = /^components\/schemas\/([A-Za-z_$][\w$]*)$/;
const FILE_EXT = new Set([
  "md",
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "json",
  "yaml",
  "yml",
  "sh",
  "csv",
  "txt",
  "html",
  "css",
  "sql",
  "xml",
  "env",
  "lock",
]);

/** @param {string} p */
const isDir = (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/**
 * @param {string} root
 * @param {string} [wikiRel]
 * @param {{ today?: string, grep?: (name: string, dirs: string[]) => number | null }} [opts]
 *   `grep` returns git grep's exit status (0 found, 1 missing); tests inject it to count calls.
 * @returns {{ errors: string[], warnings: string[], skipped: boolean }}
 */
export function lintWiki(
  root,
  wikiRel = "docs/wiki",
  { today = new Date().toISOString().slice(0, 10), grep = gitGrep(root) } = {},
) {
  const wiki = join(root, wikiRel);
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const warnings = [];
  // scanSecrets reports every non-regular entry under these roots as an error; later walks stay quiet.
  scanSecrets(root, [wikiRel, "docs/raw"], errors, warnings);
  const reported = () => {};
  if (!existsSync(join(wiki, "index.md"))) return finish(errors, warnings, true);

  const pages = walk(wiki, undefined, reported).filter((p) => !SPECIAL.has(relative(wiki, p)));
  const indexText = lf(readFileSync(join(wiki, "index.md"), "utf8"));
  const indexMasked = maskFences(indexText);
  const indexed = new Set(links(indexMasked).map((l) => resolve(wiki, l)));
  /** @type {Map<string, string[]>} doc source → pages that cite it */
  const citedBy = new Map();
  /** @type {Map<string, string>} active claim key → `page:line` that owns it */
  const owners = new Map();
  /** @type {Map<string, Set<string>>} page → keys a link may target (struck claims included) */
  const anchors = new Map();
  /** @type {Array<{ page: string, rel: string, text: string }>} */
  const linked = [];
  const missing = symbolLookup(grep);
  const cfg = loadConfig(root);

  for (const page of pages) {
    const rel = relative(root, page);
    const text = lf(readFileSync(page, "utf8"));
    const fm = frontmatter(text);
    if (!fm) {
      errors.push(`${rel}: missing frontmatter`);
      continue;
    }
    if (!fm.title) errors.push(`${rel}: missing title`);
    if (!TYPES.has(fm.type)) errors.push(`${rel}: type must be one of ${[...TYPES].join("|")}`);
    if (!STATUSES.has(fm.status)) errors.push(`${rel}: status must be observed|verified`);
    if (!fm.updated_at_commit) errors.push(`${rel}: missing updated_at_commit`);
    const masked = maskFences(text);
    if (fm.sources.length === 0 && !allSourcesDeleted(masked))
      errors.push(
        `${rel}: no sources → cite one, or strike every claim as ~~…~~ source deleted (YYYY-MM-DD)`,
      );
    if (!indexed.has(page)) errors.push(`${rel}: not listed in index.md`);
    if (fm.review_after !== undefined) {
      if (!isDate(fm.review_after))
        warnings.push(`${rel}: review_after must be YYYY-MM-DD → fix the date`);
      else if (fm.review_after < today)
        warnings.push(
          `${rel}: review due since ${fm.review_after} → re-check the page and move review_after`,
        );
    }

    for (const { path, ref } of fm.sources) {
      if (!existsSync(join(root, path))) {
        errors.push(`${rel}: source missing: ${path}`);
        continue;
      }
      if (ref && !refExists(root, ref)) {
        errors.push(`${rel}: ref ${ref} is not in this repo's history: ${path} → re-ingest`);
        continue;
      }
      // Doc freshness comes from the log ledger (pendingSources); `ref` only dates code citations.
      if (!isCode(root, path)) citedBy.set(path, [...(citedBy.get(path) ?? []), rel]);
      else if (ref && changedSince(root, ref, path))
        warnings.push(
          `${rel}: code source changed since ${ref}: ${path} (code citation; re-check)`,
        );
    }
    for (const line of body(masked).split("\n")) {
      if (/^- /.test(line) && !line.includes("(source:") && !line.startsWith("- ~~")) {
        errors.push(`${rel}: uncited claim: ${redact(line).slice(0, 60)}`);
      }
    }
    checkLinks(page, masked, rel, errors);
    if (relative(wiki, page) === "open-questions.md")
      checkOpenQuestions(masked, rel, today, warnings);
    const lesson = /^lessons(?:\.md$|[\\/])/.test(relative(wiki, page));
    anchors.set(
      page,
      checkClaims(
        masked,
        rel,
        { today, owners, missing, lesson, cfg, root },
        errors,
        warnings,
      ),
    );
    linked.push({ page, rel, text: masked });
  }
  linked.push({
    page: join(wiki, "index.md"),
    rel: relative(root, join(wiki, "index.md")),
    text: indexMasked,
  });
  for (const { page, rel, text } of linked) {
    for (const { target, key, line } of fragmentLinks(text)) {
      if (!key) continue;
      const decoded = decodeFragment(key);
      if (decoded === undefined) {
        errors.push(
          `${rel}:${line}: malformed fragment ${target}#${key} → fix the percent-encoding`,
        );
        continue;
      }
      const keys = anchors.get(target ? resolve(dirname(page), target) : page);
      if (keys && !fragmentMatches(keys, decoded))
        errors.push(
          `${rel}:${line}: link to missing key ${target}#${key} → add <a id="${key}"></a> to the claim or fix the link`,
        );
    }
  }
  const indexLines = indexText.replace(/\r?\n$/, "").split(/\r?\n/).length;
  if (pages.length > MAX_PAGES || indexLines > MAX_INDEX_LINES)
    warnings.push(
      `${wikiRel}: index-first navigation is getting long (${pages.length} pages, ${indexLines} index lines) → split pages by domain or add a search layer`,
    );
  for (const doc of featureDocs(root, cfg)) {
    if (!indexed.has(doc))
      errors.push(
        `${relative(root, doc)}: feature design/spec not in docs/wiki/index.md → add one line for it`,
      );
  }
  for (const target of indexed) {
    if (!existsSync(target))
      errors.push(`docs/wiki/index.md: broken link ${relative(wiki, target)}`);
  }
  if (existsSync(join(wiki, "log.md"))) {
    const logText = readFileSync(join(wiki, "log.md"), "utf8").replaceAll("\r\n", "\n");
    for (const line of logText.split("\n")) {
      const m = line.startsWith("## ") ? new RegExp(LOG_HEADING.source).exec(line) : null;
      if (line.startsWith("## ") && !(m && isRealDay(m[1] ?? ""))) {
        errors.push(`docs/wiki/log.md: bad entry heading: ${line}`);
      }
    }
    // A same-day revert (A→B→A) legitimately repeats an entry; dropping a copy would change the ledger.
    const blocks = logText
      .split(/^(?=## )/m)
      .slice(1)
      .map((b) => b.trim());
    /** @type {Map<string, number>} */
    const lastAt = new Map();
    blocks.forEach((block, i) => {
      const j = lastAt.get(block);
      lastAt.set(block, i);
      if (j === undefined) return;
      const mine = loggedBlobs(block);
      const moved = blocks
        .slice(j + 1, i)
        .some((between) =>
          [...loggedBlobs(between)].some(
            ([path, blob]) => mine.has(path) && mine.get(path) !== blob,
          ),
        );
      if (moved) return;
      // Without a Sources line there is no blob to tell a re-run from an accidental copy.
      const hint =
        mine.size === 0
          ? "if these are two separate events, give them distinct titles; otherwise remove the later copy"
          : "remove the later copy";
      errors.push(`docs/wiki/log.md: duplicate entry: ${block.split("\n")[0]} → ${hint}`);
    });
  }
  for (const p of pendingSources(root, wikiRel, reported)) {
    const pages = citedBy.get(p.path);
    const stale = pages ? `; ${pages.join(", ")} needs re-ingest` : "";
    warnings.push(
      `${p.path}: pending ingest (${p.reason})${stale} → ingested after merge by wiki-capture-pr`,
    );
  }
  return finish(errors, warnings, false);
}

/**
 * @param {string[]} errors
 * @param {string[]} warnings
 * @param {boolean} skipped
 */
function finish(errors, warnings, skipped) {
  return {
    errors: errors.map(redactDiagnostic),
    warnings: warnings.map(redactDiagnostic),
    skipped,
  };
}
/**
 * @param {string} root
 * @param {string[]} dirs
 * @param {string[]} errors
 * @param {string[]} warnings
 */
function scanSecrets(root, dirs, errors, warnings) {
  for (const dir of dirs) {
    const unscanned = (/** @type {string} */ p, /** @type {string} */ why) =>
      errors.push(
        `${relative(root, p)}: ${why} not scanned for secrets → replace it with a regular file`,
      );
    for (const file of walk(join(root, dir), () => true, unscanned)) {
      const text = readFileSync(file, "utf8");
      const rel = relative(root, file);
      text.split(/\r\n|\r|\n/).forEach((line, i) => {
        if (line.includes(ALLOW_SECRET)) return;
        const name = findSecret(line);
        EMAIL.lastIndex = 0;
        if (name)
          errors.push(`${rel}:${i + 1}: possible ${name} → remove it and rotate the credential`);
        if (EMAIL.test(line))
          warnings.push(`${rel}:${i + 1}: possible email address → remove it or name a role`);
      });
    }
  }
}

/** @param {string} root
 * @param {import("./wiki-config.mjs").WikiConfig} cfg */
function featureDocs(root, cfg) {
  return walk(join(root, cfg.featureDocs.dir), (n) => isFeatureDoc(cfg, n));
}
/**
 * @param {string} page
 * @param {string} text
 * @param {string} rel
 * @param {string[]} errors
 */
function checkLinks(page, text, rel, errors) {
  for (const l of links(body(text))) {
    if (!existsSync(resolve(dirname(page), l))) errors.push(`${rel}: broken link ${l}`);
  }
}
/**
 * Body lines with comments blanked, numbered as in the file.
 * @param {string} text
 */
function bodyLines(text) {
  const b = body(text);
  const offset = text.slice(0, text.length - b.length).split("\n").length - 1;
  return stripComments(b)
    .split(/\r?\n/)
    .map((line, i) => ({ line, at: offset + i + 1 }));
}
const RAISED = /\braised: (\d{4}-\d{2}-\d{2})\b/;
/**
 * 90 days matches Copilot Memory's default expiry (spec G11); the archive page is never checked.
 * @param {string} text
 * @param {string} rel
 * @param {string} today
 * @param {string[]} warnings
 */
function checkOpenQuestions(text, rel, today, warnings) {
  const cutoff = new Date(Date.parse(today) - 90 * 864e5).toISOString().slice(0, 10);
  for (const { line, at } of bodyLines(text)) {
    if (!line.startsWith("- ") || line.startsWith("- ~~")) continue;
    const raised = line.match(RAISED)?.[1];
    if (raised && isDate(raised) && raised < cutoff)
      warnings.push(
        `${rel}:${at}: open since ${raised} → decide, accept the default with a decider, or defer`,
      );
  }
}
/**
 * Blanks `<!-- … -->` but keeps newlines; indexOf keeps it linear even with unclosed comments.
 * @param {string} text
 */
function stripComments(text) {
  let out = "";
  let from = 0;
  for (;;) {
    const start = text.indexOf("<!--", from);
    if (start < 0) return out + text.slice(from);
    const end = text.indexOf("-->", start + 4);
    const stop = end < 0 ? text.length : end + 3;
    out += text.slice(from, start) + text.slice(start, stop).replace(/[^\n]/g, "");
    from = stop;
  }
}
/** @param {string} s */
function isDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y = 0, m = 0, d = 0] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
/**
 * End of the `(source: …)` starting at `at`: nested parens outside backticks (a Markdown link or a
 * `§Heading (x)` inside the citation) don't close it. Unbalanced → the first `)`, as before.
 * @param {string} claim
 * @param {number} at
 */
function citationEnd(claim, at) {
  let tick = false;
  let depth = 0;
  for (let i = at + "(source:".length; i < claim.length; i++) {
    const c = claim[i];
    if (c === "`") tick = !tick;
    else if (tick) continue;
    else if (c === "(") depth++;
    else if (c === ")" && depth-- === 0) return i;
  }
  return claim.indexOf(")", at);
}
/**
 * Text after the last outer `(source: …)`; a `(source:` inside backticks or inside another
 * citation is citation text. "" when there is no closed citation.
 * @param {string} claim
 */
function afterCitation(claim) {
  let end = -1;
  let tick = false;
  for (let i = 0; i < claim.length; i++) {
    if (claim[i] === "`") tick = !tick;
    else if (!tick && claim.startsWith("(source:", i)) {
      const close = citationEnd(claim, i);
      if (close < 0) return "";
      end = close;
      i = close;
    }
  }
  return end < 0 ? "" : claim.slice(end + 1);
}
/**
 * The `)` closing the suffix at `i`, or -1 if another `(` or `{#` comes first (the suffix is unclosed).
 * @param {string} tail
 * @param {number} i
 */
function suffixEnd(tail, i) {
  const end = tail.indexOf(")", i);
  const open = tail.indexOf("(", i + 1);
  const key = tail.indexOf("{#", i);
  if (end < 0 || (open >= 0 && open < end) || (key >= 0 && key < end)) return -1;
  return end;
}
/**
 * Reads only the tail after the citation (dates, then a memory suffix, then `{#key}` last), so prose
 * that quotes a suffix is never parsed. Scans with indexOf/startsWith: no regex backtracking on long
 * claims. Memory suffixes are parsed only when asked (active claims and struck moved receipts), so a
 * malformed leftover on ordinary history can't swallow the key that links still target.
 * @param {string} claim
 * @param {{ memory?: boolean }} [opts]
 */
function claimMeta(claim, { memory: parseMemory = false } = {}) {
  /** @type {{ review_after?: string, effective?: string }} */
  const fields = {};
  const lead = claim.startsWith("- ") ? claim.slice(2) : claim;
  /** @type {string | undefined} */
  let key = lead.match(KEY_ANCHOR)?.[1];
  /** @type {string | undefined} */
  let legacy;
  /** @type {string[]} */
  const memory = [];
  /** @type {Array<{ field: "review_after" | "effective" | "key" | "memory", msg: string }>} */
  const problems = [];
  if (lead.indexOf(ANCHOR_OPEN, key === undefined ? 0 : 1) >= 0)
    problems.push({ field: "key", msg: '<a id> must start the claim: - <a id="key"></a>Claim …' });
  const tail = afterCitation(claim);
  let i = 0;
  while (i < tail.length) {
    const field = /** @type {const} */ (["review_after", "effective"]).find((f) =>
      tail.startsWith(`(${f}:`, i),
    );
    if (field) {
      const end = suffixEnd(tail, i);
      if (end < 0) {
        problems.push({ field, msg: `unclosed (${field}: …` });
        const next = tail.indexOf("(", i + 1);
        if (next < 0) break;
        i = next;
        continue;
      }
      if (memory.length)
        problems.push({ field: "memory", msg: "the memory suffix must follow the dates" });
      if (fields[field] !== undefined) problems.push({ field, msg: `(${field}: …) given twice` });
      else fields[field] = tail.slice(i + field.length + 2, end).trim();
      i = end + 1;
    } else if (parseMemory && tail.startsWith("(memory", i)) {
      const end = suffixEnd(tail, i);
      if (end < 0) {
        problems.push({ field: "memory", msg: "unclosed (memory…" });
        const next = tail.indexOf("(", i + 1);
        if (next < 0) break;
        i = next;
        continue;
      }
      const raw = tail.slice(i, end + 1);
      memory.push(raw);
      const unknown = "(memory: unknown ";
      if (raw.startsWith(unknown)) {
        if (!isDate(raw.slice(unknown.length, -1).trim()))
          problems.push({ field: "memory", msg: "(memory: unknown …) needs a YYYY-MM-DD date" });
      } else if (raw !== "(memory-candidate)")
        problems.push({
          field: "memory",
          msg: `unknown memory suffix ${raw}; use (memory-candidate) or (memory: unknown YYYY-MM-DD)`,
        });
      i = end + 1;
    } else if (tail.startsWith("{#", i)) {
      const end = tail.indexOf("}", i);
      if (end < 0) problems.push({ field: "key", msg: "unclosed {#…" });
      else {
        legacy = tail.slice(i + 2, end);
        if (tail.slice(end + 1).trim())
          problems.push({ field: "key", msg: "{#key} must end the claim" });
        if (key !== undefined) {
          problems.push({ field: "key", msg: "both <a id> and {#key}: keep only the <a id>" });
          legacy = undefined;
        } else key = legacy;
      }
      break;
    } else i++;
  }
  return { ...fields, key, legacy, memory, moved: tail.includes(MOVED), problems };
}
/**
 * @param {string} text
 * @param {string} rel
 * @param {{ today: string, owners: Map<string, string>, missing: (s: { name: string, dirs: string[] }) => boolean, lesson: boolean, cfg: import("./wiki-config.mjs").WikiConfig, root: string }} ctx
 * @param {string[]} errors
 * @param {string[]} warnings
 * @returns {Set<string>} link targets on the page: valid keys (struck claims included) and heading anchors
 */
function checkClaims(text, rel, { today, owners, missing, lesson, cfg, root }, errors, warnings) {
  /** @type {Set<string>} */
  const keys = new Set();
  /** @type {Set<string>} */
  const headings = new Set();
  const lines = bodyLines(text);
  for (const [n, { line, at }] of lines.entries()) {
    const heading = line.match(/^#{1,6}[ \t]+(.*?)[ \t#]*$/)?.[1];
    if (heading !== undefined) addAnchor(headings, heading);
    if (!line.startsWith("- ")) continue;
    const where = `${rel}:${at}`;
    const excerpt = redact(line).slice(0, 60);
    // A struck claim is history: its key still anchors supersede links, its dates no longer matter.
    const struck = line.startsWith("- ~~");
    const close = struck ? line.indexOf("~~", 4) : -1;
    const after = close < 0 ? "" : line.slice(close + 2).trim();
    const receipt = struck && after.startsWith(MOVED);
    const meta = claimMeta(struck ? line.slice(4, close < 0 ? line.length : close) : line, {
      memory: !struck || receipt,
    });
    if (receipt) {
      const date = after.match(MOVED_RECEIPT)?.[1];
      if (!date || !isDate(date))
        errors.push(`${where}: moved receipt must be "${MOVED} (YYYY-MM-DD)" → fix it: ${excerpt}`);
      if (meta.key === undefined)
        errors.push(
          `${where}: a moved lesson keeps its <a id> key inside the strike → restore it: ${excerpt}`,
        );
      if (meta.memory.length)
        errors.push(`${where}: a moved lesson drops its memory suffix → remove it: ${excerpt}`);
    } else if ((!struck && meta.moved) || (struck && close < 0 && line.includes(MOVED)))
      errors.push(
        `${where}: a moved lesson must be struck as - ~~<a id="key"></a><claim> (source: …)~~ ${MOVED} (YYYY-MM-DD) → fix it: ${excerpt}`,
      );
    if ((receipt || meta.memory.length) && !lesson)
      errors.push(
        `${where}: memory suffixes and moved receipts belong on lessons.md or lessons/<domain>.md → move or remove it: ${excerpt}`,
      );
    for (const { field, msg } of meta.problems) {
      if (struck && field !== "key" && !(receipt && field === "memory")) continue;
      (field === "review_after" ? warnings : errors).push(
        `${where}: ${msg} → fix the suffix: ${excerpt}`,
      );
    }
    if (meta.legacy !== undefined && meta.legacy === meta.key)
      warnings.push(
        `${where}: legacy {#${meta.key}} → move it to the start as - <a id="${meta.key}"></a>… ({#key} support ends in 0.3.0): ${excerpt}`,
      );
    if (meta.key !== undefined) {
      if (!KEBAB.test(meta.key))
        errors.push(`${where}: claim key ${meta.key} must be kebab-case → rename it: ${excerpt}`);
      else {
        keys.add(meta.key);
        const first = owners.get(meta.key);
        if (!struck && first)
          errors.push(
            `${where}: duplicate claim key ${meta.key}, also at ${first} → give one claim a new key`,
          );
        else if (!struck) owners.set(meta.key, where);
      }
    }
    if (struck) continue;
    if (meta.memory.length > 1)
      errors.push(`${where}: a lesson carries at most one memory suffix → keep one: ${excerpt}`);
    if (meta.memory.includes("(memory-candidate)") && meta.key === undefined)
      errors.push(`${where}: a (memory-candidate) needs a key → start it with <a id="key"></a>: ${excerpt}`);
    if (meta.review_after !== undefined) {
      if (!isDate(meta.review_after))
        warnings.push(`${where}: claim review_after must be YYYY-MM-DD → fix the date: ${excerpt}`);
      else if (meta.review_after < today)
        warnings.push(
          `${where}: claim review due since ${meta.review_after} → re-check it and move the date: ${excerpt}`,
        );
    }
    if (meta.effective !== undefined) {
      const [from = "", to = "", ...rest] = meta.effective.split("..");
      if (rest.length || !isDate(from) || !isDate(to) || from > to)
        errors.push(
          `${where}: effective must be YYYY-MM-DD..YYYY-MM-DD with start ≤ end → fix the range: ${excerpt}`,
        );
      else if (to < today)
        warnings.push(
          `${where}: effective range ended ${to} → strike the claim through or extend the range: ${excerpt}`,
        );
    }
    let claim = line;
    for (let k = n + 1; /^[ \t]+\S/.test(lines[k]?.line ?? ""); k++)
      claim += ` ${lines[k]?.line.trim()}`;
    for (const path of missingCitedPaths(claim, root))
      errors.push(`${where}: cited file missing: ${path} → re-cite or strike the claim: ${excerpt}`);
    for (const sym of citedSymbols(claim, cfg))
      if (missing(sym))
        warnings.push(`${where}: cited symbol not found: ${sym.sym} → re-cite or strike the claim`);
  }
  return new Set([...keys, ...headings]);
}
/**
 * A page may drop its last source once every claim on it is struck, at least one as `source deleted`;
 * other struck receipts (moved to Copilot Memory, superseded) are history and stay as they are.
 * @param {string} masked page text, fences blanked
 */
function allSourcesDeleted(masked) {
  const claims = body(masked).split("\n").filter((l) => l.startsWith("- "));
  const tail = (/** @type {string} */ l) => l.slice(l.indexOf("~~", 4));
  return (
    claims.every((l) => l.startsWith("- ~~") && l.indexOf("~~", 4) > 0) &&
    claims.some((l) => SOURCE_DELETED.test(tail(l)))
  );
}
/**
 * The text of each `(source: …)`, up to its closing paren; parens inside backticks or nested
 * Markdown links don't close it.
 * @param {string} claim
 */
function citationBodies(claim) {
  /** @type {string[]} */
  const out = [];
  let at = claim.indexOf("(source:");
  while (at >= 0) {
    let tick = false;
    let depth = 0;
    let i = at + "(source:".length;
    for (; i < claim.length && (tick || depth > 0 || claim[i] !== ")"); i++) {
      if (claim[i] === "`") tick = !tick;
      else if (!tick && claim[i] === "(") depth++;
      else if (!tick && claim[i] === ")") depth--;
    }
    out.push(claim.slice(at + "(source:".length, i));
    at = claim.indexOf("(source:", i);
  }
  return out;
}
/**
 * Cited file paths that don't exist. A bare token counts as a path only when it has a `/` and either
 * a file extension or a first segment that is a directory in the repo (so `design.md`, `owner/repo`,
 * `§Headings` and symbols are skipped); placeholders (`<x>`), URLs and `components/schemas/…` are
 * skipped. Markdown links, label included, are left to checkLinks, which resolves them per page.
 * @param {string} claim
 * @param {string} root
 */
function missingCitedPaths(claim, root) {
  /** @type {string[]} */
  const out = [];
  for (const cite of citationBodies(claim)) {
    for (const tok of cite.replace(/\[[^\]]*\]\([^()\s]*\)/g, " ").split(/[\s,;]+/)) {
      let t = tok.replace(/^[`'"(]+/, "").replace(/[`'".,;:)]+$/, "");
      if (!t || /[<>*{}$]|:\/\//.test(t) || t.startsWith("components/schemas/")) continue;
      t = t.replace(/^[A-Za-z][\w-]*:(?=[^/\d])/, "").replace(/^\.\//, "");
      t = (t.split("#")[0] ?? "").replace(/:\d+(?:-\d+)?$/, "");
      const last = t.split("/").at(-1) ?? "";
      const hasExt = /\.[A-Za-z0-9]{1,10}$/.test(last);
      if (!t.includes("/") || t.startsWith("/") || t.startsWith("../")) continue;
      if (!hasExt && !isDir(join(root, t.split("/")[0] ?? ""))) continue;
      if (!existsSync(join(root, t))) out.push(t);
    }
  }
  return [...new Set(out)];
}
/**
 * Backticked code symbols inside each `(source: …)`; paths, file names and `§` headings are not symbols.
 * @param {string} claim
 * @param {import("./wiki-config.mjs").WikiConfig} cfg
 */
function citedSymbols(claim, cfg) {
  /** @type {Map<string, { sym: string, name: string, dirs: string[] }>} */
  const found = new Map();
  let at = claim.indexOf("(source:");
  while (at >= 0) {
    let open = -1;
    // Nested parens outside backticks (a Markdown link inside the citation) don't close it.
    let depth = 0;
    let i = at + "(source:".length;
    for (; i < claim.length && (open >= 0 || depth > 0 || claim[i] !== ")"); i++) {
      if (open < 0 && claim[i] === "(") depth++;
      else if (open < 0 && claim[i] === ")") depth--;
      if (claim[i] !== "`") continue;
      if (open < 0) {
        open = i;
        continue;
      }
      const sym = claim.slice(open + 1, i);
      const isHeading = /§\s?$/.test(claim.slice(Math.max(at, open - 2), open));
      const schema = sym.match(SCHEMA_REF)?.[1];
      const name = sym.split(".").at(-1) ?? "";
      const isFile = sym.includes(".") && FILE_EXT.has(name.toLowerCase());
      if (!isHeading && schema) {
        if (cfg.contractDirs.length) found.set(sym, { sym, name: schema, dirs: cfg.contractDirs });
      } else if (!isHeading && IDENT.test(sym) && name && !isFile)
        found.set(sym, { sym, name, dirs: [...cfg.codeDirs, ...cfg.contractDirs] });
      open = -1;
    }
    at = claim.indexOf("(source:", i);
  }
  return [...found.values()];
}
/**
 * At most one grep per unique symbol per lint run; an unknown answer (git error) never warns.
 * @param {(name: string, dirs: string[]) => number | null} grep
 */
function symbolLookup(grep) {
  /** @type {Map<string, boolean>} */
  const cache = new Map();
  return (/** @type {{ name: string, dirs: string[] }} */ { name, dirs }) => {
    // Without a pathspec, git grep would search the whole repo, docs and wiki included.
    if (!dirs.length) return false;
    const key = `${dirs.join(",")}:${name}`;
    let miss = cache.get(key);
    if (miss === undefined) {
      miss = grep(name, dirs) === 1;
      cache.set(key, miss);
    }
    return miss;
  };
}
/** @param {string} root */
function gitGrep(root) {
  return (/** @type {string} */ name, /** @type {string[]} */ dirs) =>
    spawnSync("git", ["grep", "-q", "-w", "-F", "--untracked", "-e", name, "--", ...dirs], {
      cwd: root,
      stdio: "ignore",
    }).status;
}
/**
 * GitHub's heading anchor: lowercase, punctuation dropped, spaces to hyphens, repeats numbered.
 * @param {Set<string>} keys
 * @param {string} heading
 */
function addAnchor(keys, heading) {
  const slug = slugify(heading);
  let anchor = slug;
  for (let n = 1; keys.has(anchor); n++) anchor = `${slug}-${n}`;
  keys.add(anchor);
}
/** @param {string} text */
function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");
}
/** @param {string} fragment */
function decodeFragment(fragment) {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return undefined;
  }
}
/**
 * Wiki rule: a decoded fragment matches a key or heading anchor case-insensitively; one with
 * spaces (`#a%20b`) is also tried as a heading slug (`a-b`).
 * @param {Set<string>} keys
 * @param {string} decoded
 */
function fragmentMatches(keys, decoded) {
  const lower = decoded.toLowerCase();
  if ([...keys].some((k) => k.toLowerCase() === lower)) return true;
  return /\s/.test(decoded) && keys.has(slugify(decoded));
}
/** @param {string} text */
function fragmentLinks(text) {
  return bodyLines(text).flatMap(({ line, at }) =>
    [...line.matchAll(FRAGMENT_LINK)]
      .map((m) => ({ target: m[1] ?? "", key: m[2] ?? "", line: at }))
      .filter((l) => !/^[a-z]+:/i.test(l.target)),
  );
}
/**
 * @param {string} root
 * @param {string} ref
 */
function refExists(root, ref) {
  try {
    execFileSync("git", ["cat-file", "-e", `${ref}^{commit}`], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
/**
 * @param {string} root
 * @param {string} ref
 * @param {string} path
 */
function changedSince(root, ref, path) {
  try {
    execFileSync("git", ["diff", "--quiet", ref, "--", path], { cwd: root, stdio: "ignore" });
    return false;
  } catch (e) {
    return /** @type {{ status?: number }} */ (e).status === 1;
  }
}

function isMain() {
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMain()) {
  const argv = process.argv.slice(2);
  const root = resolve(rootArg(argv, process.cwd()));
  /** @type {ReturnType<typeof lintWiki>} */
  let result;
  try {
    result = lintWiki(root, argv[0]);
  } catch (e) {
    console.error(`error ${redactDiagnostic(/** @type {Error} */ (e).message)}`);
    process.exit(1);
  }
  const { errors, warnings, skipped } = result;
  if (skipped) console.log("wiki:lint: no docs/wiki/index.md, skipping wiki checks");
  errors.push(...lintContext(root).errors);
  for (const w of warnings) console.warn(`warn  ${redactDiagnostic(w)}`);
  for (const e of errors) console.error(`error ${redactDiagnostic(e)}`);
  console.log(`wiki:lint: ${errors.length} error(s), ${warnings.length} warning(s)`);
  process.exit(errors.length ? 1 : 0);
}
