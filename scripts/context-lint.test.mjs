import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { lintContext } from "./context-lint.mjs";

const CHECK = "pnpm lint && pnpm test";
const CI = `jobs:\n  ci:\n    steps:\n      - name: Install\n        run: |\n          pnpm install\n      - run: pnpm lint\n      - name: Test\n        run: pnpm test\n  other:\n    steps:\n      - run: pnpm audit\n`;

/**
 * @param {Record<string, string>} [overrides] path → content; "" removes the default file
 */
function repo(overrides = {}) {
  const r = mkdtempSync(join(tmpdir(), "cl-"));
  execFileSync("git", ["init", "-q"], { cwd: r });
  /** @type {Record<string, string>} */
  const files = {
    "AGENTS.md": `# A\nSee [arch](docs/arch.md) and \`src/app.ts\`; placeholder \`src/features/<feature>/\`.\n## Verify before done\n- \`${CHECK}\`. All must pass.\n`,
    "docs/arch.md": "# Arch\n",
    "src/app.ts": "export {};\n",
    "src/features/a/x.ts": "export {};\n",
    ".github/instructions/features.instructions.md": `---\ndescription: "Use when editing features."\napplyTo: "src/features/**"\n---\nMirror \`src/app.ts\`.\n`,
    ".github/workflows/ci.yml": CI,
    "package.json": JSON.stringify({ scripts: { "pre-commit": CHECK } }),
    "llm-wiki.config.json": JSON.stringify({ commandParity: {} }),
    ...overrides,
  };
  for (const [path, content] of Object.entries(files)) {
    if (content === "") continue;
    mkdirSync(join(r, dirname(path)), { recursive: true });
    writeFileSync(join(r, path), content);
  }
  return r;
}

test("consistent context files pass", () => {
  assert.deepEqual(lintContext(repo()).errors, []);
});

test("an applyTo glob that matches no file and a missing description are errors", () => {
  const errors = lintContext(
    repo({
      ".github/instructions/features.instructions.md": `---\napplyTo: "src/feature/**, src/app.ts"\n---\n`,
    }),
  ).errors;
  assert.equal(errors.length, 2);
  assert.match(errors[0], /missing description/);
  assert.match(errors[1], /applyTo "src\/feature\/\*\*" matches no file/);
});

test("missing applyTo is an error", () => {
  const errors = lintContext(
    repo({ ".github/instructions/features.instructions.md": `---\ndescription: "x"\n---\n` }),
  ).errors;
  assert.deepEqual(errors, [
    ".github/instructions/features.instructions.md: missing applyTo; the file is never applied",
  ]);
});

test("dead links and backticked paths are errors; placeholders are skipped", () => {
  const errors = lintContext(repo({ "docs/arch.md": "", "src/app.ts": "" })).errors;
  assert.deepEqual(errors, [
    "AGENTS.md: path does not exist: docs/arch.md",
    "AGENTS.md: path does not exist: src/app.ts",
    ".github/instructions/features.instructions.md: path does not exist: src/app.ts",
  ]);
});

test("a check command that drifts from CI or the pre-commit hook is an error", () => {
  const errors = lintContext(
    repo({
      ".github/workflows/ci.yml": CI.replace("run: pnpm test", "run: pnpm test:unit"),
      "package.json": JSON.stringify({ scripts: { "pre-commit": "pnpm lint" } }),
    }),
  ).errors;
  assert.equal(errors.length, 2);
  assert.match(errors[0], /differs from \.github\/workflows\/ci\.yml job "ci".*pnpm test:unit/);
  assert.match(errors[1], /differs from package\.json "pre-commit"/);
});

test("AGENTS.md without a check command under Verify is an error", () => {
  const errors = lintContext(repo({ "AGENTS.md": "# A\n## Verify\nRun the tests.\n" })).errors;
  assert.match(errors[0], /no check command/);
});

test("brace globs expand; a missing pre-commit script is an error", () => {
  const errors = lintContext(
    repo({
      ".github/instructions/features.instructions.md": `---\ndescription: "x"\napplyTo: "src/{features,nope}/**/*.{ts,tsx}"\n---\n`,
      "package.json": JSON.stringify({ scripts: {} }),
    }),
  ).errors;
  assert.deepEqual(errors, [
    'package.json: no "pre-commit" script; the hook must run the AGENTS.md check command',
  ]);
});

test("CRLF files, quoted runs and link titles pass; fenced links are ignored", () => {
  const crlf = (/** @type {string} */ s) => s.replace(/\n/g, "\r\n");
  const errors = lintContext(
    repo({
      "AGENTS.md": crlf(
        `# A\n[arch](docs/arch.md "Arch")\n\`\`\`md\n[x](docs/example-only.md)\n\`\`\`\n## Verify\n- \`${CHECK}\`\n`,
      ),
      ".github/workflows/ci.yml": crlf(CI.replace("run: pnpm test", 'run: "pnpm test"')),
    }),
  ).errors;
  assert.deepEqual(errors, []);
});

test("a CI step that may be skipped or may fail does not count", () => {
  const errors = lintContext(
    repo({
      ".github/workflows/ci.yml": CI.replace(
        "      - name: Test\n",
        "      - name: Test\n        if: github.event_name == 'push'\n",
      ),
    }),
  ).errors;
  assert.match(errors[0], /vs \[pnpm lint\]$/);
});

test("without commandParity a bare repo passes: no AGENTS.md, CI or hook needed", () => {
  const r = mkdtempSync(join(tmpdir(), "cl-"));
  execFileSync("git", ["init", "-q"], { cwd: r });
  assert.deepEqual(lintContext(r).errors, []);
});

test("commandParity accepts any command and a custom CI job and hook script", () => {
  const check = "npm run lint && npm test";
  const errors = lintContext(
    repo({
      "AGENTS.md": `# A\n## Verify\n- \`${check}\`\n`,
      ".github/workflows/ci.yml":
        "jobs:\n  build:\n    steps:\n      - run: npm run lint\n      - run: npm test\n",
      "package.json": JSON.stringify({ scripts: { precommit: check } }),
      "llm-wiki.config.json": JSON.stringify({
        commandParity: { ciJob: "build", preCommitScript: "precommit" },
      }),
    }),
  ).errors;
  assert.deepEqual(errors, []);
});

test("path checks follow codeDirs", () => {
  const errors = lintContext(
    repo({
      "AGENTS.md": "# A\nSee `lib/gone.js`.\n## Verify\n- `pnpm lint && pnpm test`\n",
      "llm-wiki.config.json": JSON.stringify({ codeDirs: ["lib"], commandParity: {} }),
    }),
  ).errors;
  assert.deepEqual(errors, ["AGENTS.md: path does not exist: lib/gone.js"]);
});
