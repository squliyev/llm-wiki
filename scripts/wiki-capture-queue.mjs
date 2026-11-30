#!/usr/bin/env node
// Report sessions that ended without /wiki-curator capture. Report only, always exit 0. Run from the repo root.
//   node scripts/wiki-capture-queue.mjs           list missed captures, then the --dream-due line
//   node scripts/wiki-capture-queue.mjs --prune   drop lines older than 30 days; offline only: run it with no
//                                                  Copilot session open here, or a hook append can be lost
// Lines come from scripts/wiki-hook.sh: `session-end` and `pre-compact` (CLI hooks) and `capture` (capture's receipt).
// A session end is covered by a capture line of the same session after that session's previous end (file order),
// so a resumed session needs a new capture for each end. When either line has no id, branch + head are compared
// instead, for the window too, which can match the wrong session when two share a commit.
// Sessions that changed nothing are listed too: capture runs only after repo-changing tasks, so judge each one.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dreamDueLine } from "./wiki-pending.mjs";

export const QUEUE = ".wiki-sync/capture-queue.jsonl";
const PRUNE_DAYS = 30;

/** @typedef {{ ts: string, event: string, sessionId: string, branch: string, head: string }} Entry */

/** @param {string} text */
export function parseQueue(text) {
  /** @type {Entry[]} */
  const entries = [];
  let bad = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (typeof o?.ts !== "string" || typeof o?.event !== "string") throw new Error("shape");
      const str = (/** @type {unknown} */ v) => (typeof v === "string" ? v : "");
      entries.push({
        ts: o.ts,
        event: o.event,
        sessionId: str(o.sessionId),
        branch: str(o.branch),
        head: str(o.head),
      });
    } catch {
      bad++;
    }
  }
  return { entries, bad };
}

/**
 * @param {Entry} end
 * @param {Entry} other
 */
const sameSession = (end, other) =>
  end.sessionId && other.sessionId
    ? end.sessionId === other.sessionId
    : Boolean(end.head) && end.branch === other.branch && end.head === other.head;

/** Session ends with no capture of the same session since its previous end (file order). @param {Entry[]} entries */
export function missedCaptures(entries) {
  return entries.filter((end, i) => {
    if (end.event !== "session-end") return false;
    for (let j = i - 1; j >= 0; j--) {
      const x = entries[j];
      if (!sameSession(end, x)) continue;
      if (x.event === "capture") return false;
      if (x.event === "session-end") break;
    }
    return true;
  });
}

/**
 * Drops lines older than `days` days. Unreadable lines and unparsable timestamps are kept, so a prune never
 * loses data the report couldn't read; blank lines go, and every kept line ends in a newline for the next append.
 * @param {string} text
 */
export function pruneQueue(text, now = Date.now(), days = PRUNE_DAYS) {
  const cutoff = now - days * 86_400_000;
  /** @type {string[]} */
  const kept = [];
  let pruned = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const [entry] = parseQueue(line).entries;
    if (entry && Date.parse(entry.ts) < cutoff) pruned++;
    else kept.push(`${line}\n`);
  }
  return { text: kept.join(""), pruned };
}

/** @param {string} path @returns {{ text?: string, error?: string }} */
function readQueue(path) {
  try {
    return { text: readFileSync(path, "utf8") };
  } catch (e) {
    const code = /** @type {NodeJS.ErrnoException} */ (e).code;
    return code === "ENOENT" ? {} : { error: code ?? "error" };
  }
}

function main() {
  const root = process.cwd();
  const path = join(root, QUEUE);
  const { text, error } = readQueue(path);
  const { entries, bad } = parseQueue(text ?? "");

  if (process.argv.includes("--prune")) {
    const kept = pruneQueue(text ?? "");
    if (error) console.log(`capture-queue: prune failed (${error})`);
    else if (kept.pruned > 0) {
      try {
        writeFileSync(path, kept.text);
        console.log(`capture-queue: pruned ${kept.pruned} line(s)`);
      } catch (e) {
        console.log(
          `capture-queue: prune failed (${/** @type {NodeJS.ErrnoException} */ (e).code ?? "error"})`,
        );
      }
    } else console.log("capture-queue: pruned 0 line(s)");
    return;
  }

  if (error) console.log(`capture-queue: queue unreadable (${error})`);
  else if (text === undefined) console.log("capture-queue: no sessions recorded");
  else {
    const missed = missedCaptures(entries);
    if (missed.length === 0) console.log("capture-queue: every session end has a capture");
    else {
      console.log(`capture-queue: ${missed.length} session(s) ended without capture`);
      for (const m of missed)
        console.log(
          `  ${m.ts}  ${m.branch || "?"}@${m.head || "?"}  session ${m.sessionId.slice(0, 8) || "?"}`,
        );
    }
    if (bad) console.log(`capture-queue: skipped ${bad} unreadable line(s)`);
  }
  console.log(dreamDueLine(join(root, "docs/wiki/log.md")));
}

function isMain() {
  try {
    return fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isMain()) main();
