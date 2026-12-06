import { issueKeysIn } from "./playbooks";

/**
 * Pure. The referee: every quote in an answer must be found in something the team really read (the Jira text it was given, the web
 * sources' text, the terminal's output), and every work item key must be one it was shown. A model writes the answer; code checks it.
 * Short spans (under 8 characters) are not quotes, and text under "Proposed changes" is a proposal, not a claim about evidence.
 */

export const REFEREE_CODES = ["QUOTES_VERIFIED", "QUOTE_NOT_IN_EVIDENCE", "KEY_NOT_IN_CONTEXT", "NO_QUOTES"] as const;
export type RefereeCode = (typeof REFEREE_CODES)[number];
export type RefereeStatus = "VERIFIED" | "FLAGGED" | "UNCHECKED";
export interface RefereeReport {
  status: RefereeStatus;
  codes: RefereeCode[];
  quotes: { text: string; found: boolean }[];
  keys: { key: string; found: boolean }[];
}

const MIN_QUOTE = 8;
const MAX_QUOTE = 400;

/** Pure. Lower case, one kind of quote mark and dash, no markdown emphasis, single spaces: how both sides are compared. */
export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Pure. The answer without fenced code and without its "Proposed changes" section. */
function claimsPart(answer: string): string {
  const noCode = answer.replace(/```[\s\S]*?```/g, " ");
  const out: string[] = [];
  let skipping = false;
  for (const line of noCode.split("\n")) {
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading) skipping = /^proposed changes\b/i.test(heading[1].trim());
    if (!skipping) out.push(line);
  }
  return out.join("\n");
}

/** Pure. Quoted spans ("…", “…”) and blockquote lines, in order, each once. */
export function extractQuotes(answer: string): string[] {
  const text = claimsPart(answer);
  const found: string[] = [];
  const add = (q: string): void => {
    const t = q.trim();
    if (t.length >= MIN_QUOTE && t.length <= MAX_QUOTE && !found.includes(t)) found.push(t);
  };
  for (const m of text.matchAll(/"([^"\n]+)"|\u201c([^\u201c\u201d\n]+)\u201d/g)) add(m[1] ?? m[2] ?? "");
  for (const m of text.matchAll(/^\s{0,3}>\s?(.+)$/gm)) add(m[1]);
  return found;
}

/** Pure. The parts of a quote that must each appear: an ellipsis means words were left out, so each side is checked alone. */
const fragments = (quote: string): string[] =>
  normalize(quote)
    .split(/\s*\.\.\.\s*|\s*\[\s*\.\.\.\s*\]\s*/)
    .map((f) => f.replace(/^[\s"',.;:!?()-]+|[\s"',.;:!?()-]+$/g, ""))
    .filter((f) => f.length >= MIN_QUOTE);

/**
 * Pure. Checks an answer against what was read. `evidence` is every text the team saw; `allowedKeys` are extra keys that may be named
 * (the request's own keys, for example). VERIFIED needs at least one checked quote and nothing missing; FLAGGED means something was not found.
 */
export function referee(answer: string, evidence: readonly string[], allowedKeys: readonly string[] = []): RefereeReport {
  const corpus = normalize(evidence.join("\n"));
  const quotes = extractQuotes(answer)
    .map((text) => ({ text, parts: fragments(text) }))
    .filter((q) => q.parts.length > 0)
    .map((q) => ({ text: q.text, found: q.parts.every((p) => corpus.includes(p)) }));
  const known = new Set([...issueKeysIn(evidence.join("\n"), 500), ...allowedKeys].map((k) => k.toUpperCase()));
  const keys = issueKeysIn(claimsPart(answer), 50).map((key) => ({ key, found: known.has(key) }));
  const codes: RefereeCode[] = [];
  if (quotes.some((q) => !q.found)) codes.push("QUOTE_NOT_IN_EVIDENCE");
  if (keys.some((k) => !k.found)) codes.push("KEY_NOT_IN_CONTEXT");
  if (codes.length) return { status: "FLAGGED", codes, quotes, keys };
  if (!quotes.length) return { status: "UNCHECKED", codes: ["NO_QUOTES"], quotes, keys };
  return { status: "VERIFIED", codes: ["QUOTES_VERIFIED"], quotes, keys };
}

const shorten = (s: string, n = 140): string => (s.length <= n ? s : `${s.slice(0, n - 1)}…`);

/** Pure. One line for the bottom of an answer. */
export function refereeLine(r: RefereeReport): string {
  const checked = r.quotes.length;
  const missing = r.quotes.filter((q) => !q.found);
  const badKeys = r.keys.filter((k) => !k.found);
  if (r.status === "VERIFIED") return `**Referee:** all ${checked} quote${checked === 1 ? " was" : "s were"} found in what the team read.`;
  if (r.status === "UNCHECKED") return "**Referee:** no quotes to check in this answer.";
  const parts: string[] = [];
  if (missing.length) parts.push(`${missing.length} of ${checked} quote${checked === 1 ? " was" : "s were"} not found in anything the team read: ${missing.slice(0, 3).map((q) => `"${shorten(q.text)}"`).join("; ")}`);
  if (badKeys.length) parts.push(`${badKeys.map((k) => k.key).join(", ")} ${badKeys.length === 1 ? "was" : "were"} not in the Jira data UltraPals was shown`);
  return `**Referee:** ⚠️ ${parts.join(". ")}. Treat ${parts.length > 1 || missing.length > 1 ? "these" : "it"} as unverified.`;
}

/** Pure. /why: the whole check, quote by quote. */
export function refereeDetail(r: RefereeReport): string {
  const rows = [
    `**Referee: ${r.status}** (${r.codes.join(", ")})`,
    ...(r.quotes.length ? r.quotes.map((q) => `- ${q.found ? "✅ found" : "❌ not found"}: "${shorten(q.text, 300)}"`) : ["- No quotes in the answer."]),
    ...r.keys.map((k) => `- ${k.found ? "✅" : "❌"} ${k.key} ${k.found ? "was in the data read" : "was not in the data read"}`),
    "A quote passes when its words appear, ignoring case, spacing and quote marks, in the Jira text, web sources or command output the team read during this run.",
  ];
  return rows.join("\n");
}
