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
  return {
    codeDirs: dirs(user.codeDirs, "codeDirs") ?? DEFAULTS.codeDirs,
    contractDirs: dirs(user.contractDirs, "contractDirs") ?? DEFAULTS.contractDirs,
    featureDocs: { ...DEFAULTS.featureDocs, ...(user.featureDocs ?? {}) },
    commandParity:
      user.commandParity === undefined || user.commandParity === null
        ? null
        : {
            ciWorkflow: ".github/workflows/ci.yml",
            ciJob: "ci",
            preCommitScript: "pre-commit",
            ...user.commandParity,
          },
    reviewWorkflow: workflowName(user.reviewWorkflow),
  };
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
  if (!Array.isArray(v) || v.some((d) => typeof d !== "string" || !d || d.includes("..")))
    throw new Error(`${CONFIG_FILE}: ${key} must be an array of repo-relative directories`);
  return v.map((d) => d.replace(/\/+$/, ""));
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

