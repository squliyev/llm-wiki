// Per-project settings, read from llm-wiki.config.json at the project root.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const CONFIG_FILE = "llm-wiki.config.json";

/**
 * @typedef {{ ciWorkflow: string, ciJob: string, preCommitScript: string | null }} CommandParity
 * @typedef {{
 *   codeDirs: string[],
 *   contractDirs: string[],
 *   featureDocs: { dir: string, names: string[] },
 *   commandParity: CommandParity | null,
 *   reviewWorkflow: string | null,
 * }} WikiConfig
 */

/** @type {WikiConfig} */
export const DEFAULTS = {
  codeDirs: ["src", "test", "scripts"],
  contractDirs: [],
  featureDocs: { dir: "docs/features", names: ["design.md", "spec.md", "*-spec.md"] },
  commandParity: null,
  reviewWorkflow: null,
};

/**
 * @param {string} root
 * @returns {WikiConfig}
 */
export function loadConfig(root) {
  const path = join(root, CONFIG_FILE);
  /** @type {Partial<WikiConfig>} */
  let user = {};
  if (existsSync(path)) {
    try {
      user = JSON.parse(readFileSync(path, "utf8"));
    } catch (e) {
      throw new Error(`${CONFIG_FILE}: invalid JSON (${/** @type {Error} */ (e).message})`);
    }
    if (!user || typeof user !== "object" || Array.isArray(user))
      throw new Error(`${CONFIG_FILE}: must be a JSON object`);
  }
  const unknown = Object.keys(user).filter((k) => !(k in DEFAULTS) && k !== "$schema");
  if (unknown.length) throw new Error(`${CONFIG_FILE}: unknown key ${unknown.join(", ")}`);
  return {
    codeDirs: dirs(user.codeDirs, "codeDirs") ?? DEFAULTS.codeDirs,
    contractDirs: dirs(user.contractDirs, "contractDirs") ?? DEFAULTS.contractDirs,
    featureDocs: featureDocs(user.featureDocs),
    commandParity: commandParity(user.commandParity),
    reviewWorkflow: workflowName(user.reviewWorkflow),
  };
}

/** @param {unknown} v */
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** @param {unknown} v */
function featureDocs(v) {
  if (v === undefined) return DEFAULTS.featureDocs;
  if (!isObject(v)) throw new Error(`${CONFIG_FILE}: featureDocs must be an object`);
  const { dir, names, ...rest } = /** @type {Record<string, unknown>} */ (v);
  if (Object.keys(rest).length)
    throw new Error(`${CONFIG_FILE}: featureDocs: unknown key ${Object.keys(rest).join(", ")}`);
  if (names !== undefined && (!Array.isArray(names) || names.some((n) => typeof n !== "string" || !n)))
    throw new Error(`${CONFIG_FILE}: featureDocs.names must be an array of file names`);
  return {
    dir: dir === undefined ? DEFAULTS.featureDocs.dir : repoDir(dir, "featureDocs.dir"),
    names: /** @type {string[] | undefined} */ (names) ?? DEFAULTS.featureDocs.names,
  };
}

/** @param {unknown} v @returns {CommandParity | null} */
function commandParity(v) {
  if (v === undefined || v === null) return null;
  if (!isObject(v)) throw new Error(`${CONFIG_FILE}: commandParity must be an object or null`);
  const p = { ciWorkflow: ".github/workflows/ci.yml", ciJob: "ci", preCommitScript: "pre-commit", ...v };
  const extra = Object.keys(p).filter((k) => !["ciWorkflow", "ciJob", "preCommitScript"].includes(k));
  if (extra.length) throw new Error(`${CONFIG_FILE}: commandParity: unknown key ${extra.join(", ")}`);
  for (const k of /** @type {const} */ (["ciWorkflow", "ciJob"]))
    if (typeof p[k] !== "string" || !p[k]) throw new Error(`${CONFIG_FILE}: commandParity.${k} must be a string`);
  if (p.preCommitScript !== null && (typeof p.preCommitScript !== "string" || !p.preCommitScript))
    throw new Error(`${CONFIG_FILE}: commandParity.preCommitScript must be a string or null`);
  return /** @type {CommandParity} */ (p);
}

/** @param {unknown} v */
function workflowName(v) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !/^[A-Za-z0-9._-]+\.ya?ml$/.test(v) || v.startsWith("."))
    throw new Error(`${CONFIG_FILE}: reviewWorkflow must be a file name under .github/workflows/ (for example "review.yml")`);
  return v;
}

/**
 * @param {unknown} v
 * @param {string} key
 * @returns {string[] | undefined}
 */
function dirs(v, key) {
  if (v === undefined) return undefined;
  if (!Array.isArray(v))
    throw new Error(`${CONFIG_FILE}: ${key} must be an array of repo-relative directories`);
  return [...new Set(v.map((d) => repoDir(d, key)))];
}

/**
 * A repo-relative directory, normalised: `./src/` → `src`. The value becomes a git pathspec and a
 * path prefix, so absolute paths, `..`, empty segments and pathspec magic (`:`) are refused.
 * @param {unknown} d
 * @param {string} key
 */
function repoDir(d, key) {
  const bad = () => new Error(`${CONFIG_FILE}: ${key}: ${JSON.stringify(d)} is not a repo-relative directory`);
  if (typeof d !== "string") throw bad();
  const norm = d.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  if (!norm || norm === "." || norm.startsWith("/") || /^[A-Za-z]:/.test(norm) || norm.startsWith(":"))
    throw bad();
  if (norm.split("/").some((s) => s === "" || s === "." || s === "..")) throw bad();
  return norm;
}

/**
 * Repo-relative path prefixes for code: the agent reads code directly, so it is never ingested.
 * @param {WikiConfig} cfg
 */
export const codePrefixes = (cfg) => cfg.codeDirs.map((d) => `${d}/`);

/**
 * @param {WikiConfig} cfg
 * @param {string} name file name
 */
export function isFeatureDoc(cfg, name) {
  return cfg.featureDocs.names.some((n) =>
    n.startsWith("*") ? name.endsWith(n.slice(1)) : name === n,
  );
}

/** Parses `--root <dir>`; defaults to `fallback`. @param {string[]} argv @param {string} fallback */
export function rootArg(argv, fallback) {
  const i = argv.indexOf("--root");
  if (i < 0) return fallback;
  const v = argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error("--root needs a directory");
  argv.splice(i, 2);
  return v;
}

/**
 * The project's package manager, from its lockfile; npm when there is none.
 * @param {string} root
 */
export function packageManager(root) {
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb"))) return "bun";
  return "npm";
}

/**
 * The shell command an agent runs for a package script. Bun projects use `npm run`: Copilot CLI
 * can only allow bun as a whole (`shell(bun)`, which includes `bun -e`), and the scripts are plain node.
 * @param {string} pm
 * @param {string} script
 */
export const runScript = (pm, script) =>
  pm === "pnpm" || pm === "yarn" ? `${pm} ${script}` : `npm run ${script}`;

