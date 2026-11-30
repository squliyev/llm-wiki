#!/usr/bin/env node
// Mechanical checks on the files agents load as context (AGENTS.md, .github/instructions).
// Agents follow stale pointers and commands without noticing, so drift here is an error.
// Run from wiki-lint.mjs, so the lint step (pre-commit and CI) enforces it.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { loadConfig } from "./wiki-config.mjs";

/** @param {string} path */
const read = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

const INSTRUCTIONS_DIR = ".github/instructions";

/**
 * @param {string} root
 * @returns {{ errors: string[] }}
 */
export function lintContext(root) {
  /** @type {string[]} */
  const errors = [];
  const contextFiles = [];
  if (existsSync(join(root, "AGENTS.md"))) contextFiles.push(join(root, "AGENTS.md"));

  for (const file of instructionFiles(root)) {
    contextFiles.push(file);
    const rel = relative(root, file);
    const fm = frontmatter(read(file));
    if (!fm.description)
      errors.push(`${rel}: missing description (agents see it when the file isn't attached)`);
    if (!fm.applyTo) {
      errors.push(`${rel}: missing applyTo; the file is never applied`);
      continue;
    }
    for (const pattern of splitOutsideBraces(fm.applyTo)) {
      if (pattern && !globMatches(root, pattern))
        errors.push(`${rel}: applyTo "${pattern}" matches no file; the rules never load`);
    }
  }

  const cfg = loadConfig(root);
  const prefixes = [...cfg.codeDirs, ...cfg.contractDirs, "docs", ".github"].map((d) => `${d}/`);
  for (const file of contextFiles) {
    const rel = relative(root, file);
    for (const p of repoPaths(read(file), prefixes)) {
      const target = p.link ? resolve(dirname(file), p.path) : join(root, p.path);
      if (!existsSync(target)) errors.push(`${rel}: path does not exist: ${p.path}`);
    }
  }

  if (cfg.commandParity) errors.push(...checkCommandParity(root, cfg.commandParity));
  return { errors };
}

/** @param {string} root */
function instructionFiles(root) {
  const dir = join(root, INSTRUCTIONS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".instructions.md"))
    .map((n) => join(dir, n));
}

/**
 * @param {string} text
 * @returns {{ applyTo?: string, description?: string }}
 */
function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  /** @type {Record<string, string>} */
  const fm = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return fm;
}

/**
 * VS Code treats a pattern without a leading "/" or "**\/" as "**\/<pattern>".
 * @param {string} root
 * @param {string} pattern
 */
function globMatches(root, pattern) {
  return expandBraces(pattern).some((alt) => gitMatches(root, alt));
}

/**
 * @param {string} root
 * @param {string} pattern
 */
function gitMatches(root, pattern) {
  const p = pattern.startsWith("/")
    ? pattern.slice(1)
    : pattern.startsWith("**/")
      ? pattern
      : `**/${pattern}`;
  const out = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", `:(glob)${p}`],
    { cwd: root, encoding: "utf8" },
  );
  return out.trim().length > 0;
}

/** @param {string} text */
function splitOutsideBraces(text) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    if (ch === "{") depth++;
    if (ch === "}") depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  return [...parts, cur].map((p) => p.trim()).filter(Boolean);
}

/**
 * Git pathspecs have no brace syntax: "a.{ts,tsx}" → ["a.ts", "a.tsx"].
 * @param {string} pattern
 * @returns {string[]}
 */
function expandBraces(pattern) {
  const m = pattern.match(/^(.*?)\{([^{}]*)\}(.*)$/);
  if (!m) return [pattern];
  return m[2].split(",").flatMap((alt) => expandBraces(`${m[1]}${alt}${m[3]}`));
}

/**
 * Markdown links (relative to the file) and backticked repo paths (relative to the root).
 * Placeholders and globs (`<slice>`, `*`, `{a,b}`) are skipped.
 * @param {string} text
 * @param {string[]} prefixes
 * @returns {{ path: string, link: boolean }[]}
 */
function repoPaths(text, prefixes) {
  const out = [];
  text = text.replace(/^```[\s\S]*?^```/gm, "");
  for (const m of text.matchAll(/\]\(([^)\s#]+)(?:#[^)\s]*)?(?:\s+"[^"]*")?\)/g)) {
    if (!/^[a-z]+:/i.test(m[1])) out.push({ path: m[1], link: true });
  }
  for (const m of text.matchAll(/`([^`\s]+)`/g)) {
    const t = m[1];
    if (prefixes.some((p) => t.startsWith(p)) && !/[<>*{}~]/.test(t))
      out.push({ path: t, link: false });
  }
  return out;
}

/**
 * AGENTS.md, CI and the pre-commit hook must run the same check command, so an agent's "done"
 * means the same as CI's green. Opt in with `commandParity` in llm-wiki.config.json.
 * @param {string} root
 * @param {import("./wiki-config.mjs").CommandParity} parity
 */
function checkCommandParity(root, { ciWorkflow, ciJob, preCommitScript }) {
  /** @type {string[]} */
  const errors = [];
  const agentsPath = join(root, "AGENTS.md");
  if (!existsSync(agentsPath)) return ["AGENTS.md: missing; agents get no check command"];
  const agents = agentsCheckCommand(read(agentsPath));
  if (!agents) return ['AGENTS.md: no check command (`… && …`) under a "## Verify" heading'];

  const ciPath = join(root, ciWorkflow);
  if (!existsSync(ciPath)) {
    errors.push(`${ciWorkflow}: missing; can't confirm the AGENTS.md check command runs in CI`);
  } else {
    const ci = ciCommands(read(ciPath), ciJob);
    if (!same(agents, ci))
      errors.push(
        `AGENTS.md check command differs from ${ciWorkflow} job "${ciJob}": [${agents.join(" | ")}] vs [${ci.join(" | ")}]`,
      );
  }

  if (!preCommitScript) return errors;
  const pkgPath = join(root, "package.json");
  const hook = existsSync(pkgPath)
    ? JSON.parse(read(pkgPath)).scripts?.[preCommitScript]
    : undefined;
  if (!hook)
    errors.push(
      `package.json: no "${preCommitScript}" script; the hook must run the AGENTS.md check command`,
    );
  else {
    if (!same(agents, splitCommand(hook)))
      errors.push(
        `AGENTS.md check command differs from package.json "${preCommitScript}": [${agents.join(" | ")}] vs [${splitCommand(hook).join(" | ")}]`,
      );
  }
  return errors;
}

/**
 * @param {string} text
 * @returns {string[] | undefined}
 */
function agentsCheckCommand(text) {
  const section = text.split(/^## /m).find((s) => s.startsWith("Verify"));
  const cmd = section?.match(/`([^`]*&&[^`]*)`/)?.[1];
  return cmd ? splitCommand(cmd) : undefined;
}

/**
 * Single-line `run:` steps of one job, in order. Multi-line scripts (install) are skipped, and so
 * are steps that may not run or may fail (`if:`, `continue-on-error: true`): they prove nothing.
 * @param {string} yaml
 * @param {string} job
 */
function ciCommands(yaml, job) {
  const lines = yaml.split("\n");
  const start = lines.indexOf(`  ${job}:`);
  if (start < 0) return [];
  /** @type {string[][]} */
  const steps = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}\S/.test(line) || /^\S/.test(line)) break;
    if (/^\s+- /.test(line)) steps.push([]);
    steps.at(-1)?.push(line.replace(/^(\s+)- /, "$1  ").trim());
  }
  const cmds = [];
  for (const step of steps) {
    if (step.some((l) => l.startsWith("if:") || /^continue-on-error:\s*true/.test(l))) continue;
    const run = step
      .find((l) => l.startsWith("run:"))
      ?.slice(4)
      .trim();
    if (run && !/^[|>]/.test(run)) cmds.push(run.replace(/^(["'])(.*)\1$/, "$2"));
  }
  return cmds;
}

/** @param {string} cmd */
function splitCommand(cmd) {
  return cmd.split("&&").map((c) => c.trim());
}

/**
 * @param {string[]} a
 * @param {string[]} b
 */
function same(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
