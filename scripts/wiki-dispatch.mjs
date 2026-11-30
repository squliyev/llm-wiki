#!/usr/bin/env node
// Lists the workflows the wiki bots dispatch on their PR branch, one file name per line. PRs opened
// with GITHUB_TOKEN start no workflows, so the bots' checks job dispatches these instead.
// Candidates: ci.yml, wiki-check.yml and the configured reviewWorkflow; each is kept only when it
// exists under .github/workflows/ and declares a workflow_dispatch trigger.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, rootArg } from "./wiki-config.mjs";

/**
 * Whether a workflow's top-level `on:` declares workflow_dispatch, in any of its YAML forms:
 * `on: workflow_dispatch`, `on: [push, workflow_dispatch]` or a nested `workflow_dispatch:` key.
 * @param {string} text workflow YAML
 */
export function hasDispatch(text) {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/(^|\s)#.*$/, "").trimEnd());
  const start = lines.findIndex((l) => /^(on|"on"|'on')\s*:/.test(l));
  if (start < 0) return false;
  const inline = lines[start].replace(/^[^:]*:/, "").trim();
  if (inline) return flowEvents(inline).includes("workflow_dispatch");
  const block = [];
  for (const l of lines.slice(start + 1)) {
    if (!l.trim()) continue;
    if (!/^\s/.test(l)) break;
    block.push(l);
  }
  if (!block.length) return false;
  const indent = (/** @type {string} */ l) => l.length - l.trimStart().length;
  const child = Math.min(...block.map(indent));
  return block.some(
    (l) =>
      indent(l) === child &&
      /^(-\s*)?["']?workflow_dispatch["']?\s*(:|$)/.test(l.trimStart()),
  );
}

/** @param {string} s */
const unquote = (s) => s.trim().replace(/^(["'])(.*)\1$/, "$2");

/**
 * Event names of an inline `on:` value: a scalar, a `[…]` sequence or a `{…}` map (its keys only,
 * so `{push: {branches: [workflow_dispatch]}}` doesn't count).
 * @param {string} value
 */
function flowEvents(value) {
  const open = value[0];
  if (open !== "[" && open !== "{") return [unquote(value)];
  /** @type {string[]} */
  const items = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of value.slice(1)) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      if (depth === 0) break;
      depth--;
    } else if (ch === "," && depth === 0) {
      items.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  items.push(cur);
  const key = (/** @type {string} */ item) => {
    const m = item.match(/^\s*("[^"]*"|'[^']*'|[^:]*)/);
    return unquote(m ? m[1] : item);
  };
  return items.map((i) => (open === "{" ? key(i) : unquote(i))).filter(Boolean);
}

/** @param {string} root */
export function dispatchable(root) {
  const cfg = loadConfig(root);
  const names = [...new Set(["ci.yml", "wiki-check.yml", ...(cfg.reviewWorkflow ? [cfg.reviewWorkflow] : [])])];
  /** @type {string[]} */
  const out = [];
  for (const name of names) {
    const path = join(root, ".github/workflows", name);
    if (!existsSync(path)) console.error(`Skipped ${name}: not on this branch.`);
    else if (!hasDispatch(readFileSync(path, "utf8")))
      console.error(`Skipped ${name}: no workflow_dispatch trigger.`);
    else out.push(name);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const root = rootArg(process.argv, process.cwd());
    for (const name of dispatchable(root)) console.log(name);
  } catch (e) {
    console.error(`wiki-dispatch: ${/** @type {Error} */ (e).message}`);
    process.exit(1);
  }
}
