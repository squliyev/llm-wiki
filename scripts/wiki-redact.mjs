// Secret and email patterns shared by wiki:lint and the walk warnings, so no diagnostic echoes a credential.
/** @type {Array<[string, RegExp]>} */
const SECRET_PATTERNS = [
  // JWT-shaped tokens behind a GitHub prefix: the prefix hides the header from the JWT check below.
  ["github token", /(?<![A-Za-z0-9])gh[pousr]_[\w-]{8,}(?:\.[\w-]+){2,4}/g],
  ["github token", /(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{36,255}(?![A-Za-z0-9])/g],
  ["github token", /(?<![A-Za-z0-9])github_pat_[A-Za-z0-9]{22}_[A-Za-z0-9]{59}(?![A-Za-z0-9])/g],
  ["npm token", /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g],
  ["aws key", /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g],
  ["private key", /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g],
  // Digits after the prefix keep placeholders like `xoxb-your-token-here` quiet.
  ["slack token", /(?<![A-Za-z0-9])xox[abposr]-\d+-[A-Za-z0-9-]{10,}/g],
  ["slack token", /(?<![A-Za-z0-9])xox[ar]-(?:\d-)?[A-Za-z0-9]{8,48}(?![A-Za-z0-9-])/g],
  ["slack token", /(?<![A-Za-z0-9])xoxe(?:\.xox[bp])?-1-[A-Za-z0-9-]{20,}/g],
];
// A possible header: starts only at a run boundary (linear scan) and doesn't consume the rest, so a
// rejected dotted name can't swallow a real header after it. isJwtHeader rules out dotted names.
const JWT_HEADER = /(?<![\w-])[\w-]{8,}(?=\.[\w-]*\.)/g;
// The rest of a JWS (3 parts) or JWE (5 parts); segments may be empty.
const JWT_REST = /(?:\.[\w-]*){2,4}/y;
// Bounded and boundary-guarded: an unbounded local part is quadratic on long lines.
// A letter TLD keeps `path@blob7` ledger lines and `pnpm@10.9.0` versions quiet.
export const EMAIL =
  /(?<![\w.%+-])[\w.%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,63}(?![\w-])/g;

/** @param {string} segment */
function isJwtHeader(segment) {
  try {
    const header = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return typeof header === "object" && header !== null && "alg" in header;
  } catch {
    return false;
  }
}
/** @param {string} line */
export function findSecret(line) {
  for (const [name, re] of SECRET_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(line)) return name;
  }
  return jwtSpans(line).length ? "jwt" : undefined;
}
/** @param {string} text */
function jwtSpans(text) {
  /** @type {Array<[number, number]>} */
  const spans = [];
  for (const m of text.matchAll(JWT_HEADER)) {
    if (!isJwtHeader(m[0])) continue;
    JWT_REST.lastIndex = m.index + m[0].length;
    JWT_REST.exec(text);
    spans.push([m.index, JWT_REST.lastIndex]);
  }
  return spans;
}
/**
 * A file name like `a@b.com.md` is not personal data worth hiding, but a credential in it is.
 * @param {string} diagnostic
 */
export function redactDiagnostic(diagnostic) {
  const cut = /^\S+?:(?:\d+:)?(?= )/.exec(diagnostic)?.[0].length ?? 0;
  return redact(diagnostic.slice(0, cut), false) + redact(diagnostic.slice(cut));
}
/**
 * Diagnostics never echo a secret: callers see only the pattern name.
 * @param {string} text
 */
export function redact(text, emails = true) {
  let out = "";
  let from = 0;
  for (const [start, end] of jwtSpans(text)) {
    if (start < from) continue;
    out += `${text.slice(from, start)}[redacted jwt]`;
    from = end;
  }
  out += text.slice(from);
  for (const [name, re] of SECRET_PATTERNS) out = out.replace(re, `[redacted ${name}]`);
  return emails ? out.replace(EMAIL, "[redacted email]") : out;
}
