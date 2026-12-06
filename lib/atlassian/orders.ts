import { z } from "zod";
import { assertPublicHttpUrl } from "@/lib/integrations/url-guard";

/**
 * Pure. Standing orders: "/waitfor <page> shows "<text>" then to <status>" and "/watch <page>". An order lives on its work item as the
 * entity property ORDERS_PROPERTY, so it survives restarts and stays in the customer's own site; its `active` field is indexed for JQL
 * (jira:entityProperty in atlassian/manifest.yml) so a scheduled tick can find the items that have work to do.
 * The check is the Standing Promise rule applied to Jira: the outside world is read as a snapshot, code decides, and "could not see"
 * is WAIT, never met. Time comes in as nowMs; nothing here reads a clock or the network.
 */

export const ORDERS_PROPERTY = "ultrapals-orders";
/** JQL for the work items that hold at least one active order (the property's `active` is indexed as a number). */
export const ORDERS_JQL = `issue.property[${ORDERS_PROPERTY}].active = 1`;
export const MIN_EVERY_MIN = 30;
export const MAX_EVERY_MIN = 7 * 24 * 60;
export const MAX_ACTIVE_ORDERS = 5;
const SAMPLE_CHARS = 2_500;
const MIN = 60_000;

export type Watch = { kind: "shows" | "lacks"; url: string; needle: string } | { kind: "changes"; url: string };
export type Then = { kind: "transition"; status: string } | { kind: "comment" };
export interface Draft {
  watch: Watch;
  then: Then;
  /** yyyy-mm-dd, the last day (UTC) the order may be met, or null for no deadline. */
  deadline: string | null;
  everyMin: number;
}
export type DraftRead = { ok: true; draft: Draft } | { ok: false; error: string };

export const VERDICTS = ["MET", "WAIT", "EXPIRED"] as const;
export type Verdict = (typeof VERDICTS)[number];
/** Closed set. Every check ends in exactly one of these. */
export const ORDER_REASONS = ["NEEDLE_SEEN", "STILL_SHOWN", "NEEDLE_GONE", "NOT_YET", "NEVER_SEEN", "BASELINE_TAKEN", "NO_CHANGE", "PAGE_CHANGED", "COULD_NOT_SEE", "DEADLINE_PASSED"] as const;
export type OrderReason = (typeof ORDER_REASONS)[number];
export const REASON_WORDS: Record<OrderReason, string> = {
  NEEDLE_SEEN: "the page shows the text",
  STILL_SHOWN: "the page still shows the text",
  NEEDLE_GONE: "the page no longer shows the text",
  NOT_YET: "the page does not show the text yet",
  NEVER_SEEN: "the page has never shown the text, so it cannot stop showing it",
  BASELINE_TAKEN: "first read: this is the copy later reads are compared with",
  NO_CHANGE: "the page has not changed since the last read",
  PAGE_CHANGED: "the page changed",
  COULD_NOT_SEE: "the page could not be read, so nothing was decided",
  DEADLINE_PASSED: "the deadline passed before the condition was met",
};

export type OrderState = "active" | "met" | "expired" | "stopped";
export interface Order {
  id: string;
  watch: Watch;
  then: Then;
  deadlineMs: number | null;
  everyMin: number;
  createdBy: string | null;
  createdMs: number;
  state: OrderState;
  nextCheckMs: number;
  checks: number;
  last: { verdict: Verdict; reason: OrderReason; atMs: number; quote: string | null } | null;
  /** lacks: the text was seen at least once, so its absence now means something. */
  seen: boolean;
  /** changes: digest of the last copy, and its first lines for a short "what changed". */
  baseline: string | null;
  sample: string | null;
}
export interface OrdersDoc {
  v: 1;
  /** 1 while any order is active, else 0. Indexed for ORDERS_JQL. */
  active: 0 | 1;
  orders: Order[];
}
export type Snapshot = { ok: true; text: string } | { ok: false; why: string };

const QUOTED = /["\u201c\u201d]([^"\u201c\u201d]{2,200})["\u201c\u201d]/;
const URLISH = /^(https?:\/\/[^\s"\u201c\u201d]+|(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/?#][^\s"\u201c\u201d]*)?)/i;
const DATE = /\bby\s+(\d{4})-(\d{2})-(\d{2})\b/i;

/** Pure. The public page an order watches, or an error in words. A bare domain gets https://. */
export function readUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const m = URLISH.exec(raw.trim());
  if (!m) return { ok: false, error: "Start with the page to watch, e.g. https://github.com/acme/sdk/releases." };
  const candidate = m[1].replace(/[.,;:!?)\]]+$/, "");
  try {
    return { ok: true, url: assertPublicHttpUrl(/^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`) };
  } catch {
    return { ok: false, error: "That address is not a public web page." };
  }
}

function readDeadline(arg: string, nowMs: number): { ok: true; deadline: string | null } | { ok: false; error: string } {
  const m = DATE.exec(arg);
  if (!m) return { ok: true, deadline: null };
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const end = Date.UTC(y, mo - 1, d, 23, 59, 59);
  const back = new Date(end);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return { ok: false, error: `${m[1]}-${m[2]}-${m[3]} is not a date.` };
  if (end < nowMs) return { ok: false, error: `${m[1]}-${m[2]}-${m[3]} has already passed.` };
  return { ok: true, deadline: `${m[1]}-${m[2]}-${m[3]}` };
}

const clampEvery = (n: number | null): number => (n === null || !Number.isFinite(n) ? MIN_EVERY_MIN : Math.max(MIN_EVERY_MIN, Math.min(MAX_EVERY_MIN, Math.round(n))));

/**
 * Pure. Reads `<page> shows|lacks "<text>" [then to <status> | then comment] [by yyyy-mm-dd]`. "contains" and "has" mean shows;
 * "stops showing", "no longer shows" and "does not show" mean lacks. Without "then", the order only comments.
 */
export function parseWaitfor(arg: string, nowMs: number, everyMin: number | null = null): DraftRead {
  const url = readUrl(arg);
  if (!url.ok) return url;
  const verb = /\b(shows|contains|has|lacks|stops showing|no longer shows|does not show|doesn't show)\b/i.exec(arg);
  if (!verb) return { ok: false, error: 'Say what to wait for: shows "<text>" or lacks "<text>".' };
  const needle = QUOTED.exec(arg.slice(verb.index));
  if (!needle || !needle[1].trim()) return { ok: false, error: 'Put the text in double quotes, e.g. shows "v2.3.0".' };
  const kind = /^(shows|contains|has)$/i.test(verb[1]) ? "shows" : "lacks";
  // needle.index counts from the verb, because the quote was searched for in the text from the verb on
  const after = arg.slice(verb.index + needle.index + needle[0].length);
  const then = readThen(after);
  if (!then.ok) return then;
  const deadline = readDeadline(arg, nowMs);
  if (!deadline.ok) return deadline;
  return { ok: true, draft: { watch: { kind, url: url.url, needle: needle[1].trim() }, then: then.then, deadline: deadline.deadline, everyMin: clampEvery(everyMin) } };
}

function readThen(text: string): { ok: true; then: Then } | { ok: false; error: string } {
  const m = /\bthen\s+([\s\S]*)$/i.exec(text);
  if (!m) return { ok: true, then: { kind: "comment" } };
  const rest = m[1].replace(DATE, "").trim();
  if (/^comment\b/i.test(rest)) return { ok: true, then: { kind: "comment" } };
  const to = /^(?:move\s+(?:it\s+)?)?to\s+["\u201c\u201d']?([^"\u201c\u201d'\n]{1,60}?)["\u201c\u201d']?\s*$/i.exec(rest);
  if (!to) return { ok: false, error: 'After "then", write "to <status>" (e.g. then to To Do) or "comment".' };
  return { ok: true, then: { kind: "transition", status: to[1].trim() } };
}

/** Pure. Reads `<page> [by yyyy-mm-dd]`: comment on this work item whenever the page changes. */
export function parseWatch(arg: string, nowMs: number, everyMin: number | null = null): DraftRead {
  const url = readUrl(arg);
  if (!url.ok) return url;
  const deadline = readDeadline(arg, nowMs);
  if (!deadline.ok) return deadline;
  return { ok: true, draft: { watch: { kind: "changes", url: url.url }, then: { kind: "comment" }, deadline: deadline.deadline, everyMin: clampEvery(everyMin) } };
}

const deadlineMsOf = (d: string | null): number | null => (d ? Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)), 23, 59, 59) : null);
const everyWords = (min: number): string => (min % 1440 === 0 ? `${min / 1440} day${min === 1440 ? "" : "s"}` : min % 60 === 0 ? `${min / 60} hour${min === 60 ? "" : "s"}` : `${min} minutes`);
const thenWords = (t: Then): string => (t.kind === "transition" ? `move this work item to ${t.status} and comment with the evidence` : "comment here with the evidence");
const watchWords = (w: Watch): string => (w.kind === "changes" ? `${w.url} changes` : `${w.url} ${w.kind === "shows" ? "shows" : "stops showing"} "${w.needle}"`);

/** Pure. One sentence for the dry run and for /orders. */
export function describeDraft(d: Draft): string {
  return `When ${watchWords(d.watch)}, ${thenWords(d.then)}. Checked every ${everyWords(d.everyMin)}${d.deadline ? ` until ${d.deadline} (UTC)` : ""}.`;
}

const WatchSchema = z.union([
  z.object({ kind: z.enum(["shows", "lacks"]), url: z.string().max(2_000), needle: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("changes"), url: z.string().max(2_000) }),
]);
const OrderSchema = z.object({
  id: z.string().regex(/^o\d{1,4}$/),
  watch: WatchSchema,
  then: z.union([z.object({ kind: z.literal("transition"), status: z.string().min(1).max(60) }), z.object({ kind: z.literal("comment") })]),
  deadlineMs: z.number().nullable(),
  everyMin: z.number().int(),
  createdBy: z.string().max(200).nullable(),
  createdMs: z.number(),
  state: z.enum(["active", "met", "expired", "stopped"]),
  nextCheckMs: z.number(),
  checks: z.number().int(),
  last: z.object({ verdict: z.enum(VERDICTS), reason: z.enum(ORDER_REASONS), atMs: z.number(), quote: z.string().max(400).nullable() }).nullable(),
  seen: z.boolean(),
  baseline: z.string().max(16).nullable(),
  sample: z.string().max(SAMPLE_CHARS).nullable(),
});
const DocSchema = z.object({ v: z.literal(1), active: z.union([z.literal(0), z.literal(1)]), orders: z.array(z.unknown()).max(40) });

export const emptyDoc = (): OrdersDoc => ({ v: 1, active: 0, orders: [] });
/** Pure. A stored property value as a doc. Orders that no longer parse are dropped; anything else is an empty doc. */
export function parseDoc(value: unknown): OrdersDoc {
  const d = DocSchema.safeParse(value);
  if (!d.success) return emptyDoc();
  const orders = d.data.orders.flatMap((o) => {
    const p = OrderSchema.safeParse(o);
    return p.success ? [p.data] : [];
  });
  return withActive({ v: 1, active: 0, orders });
}
const withActive = (doc: OrdersDoc): OrdersDoc => ({ ...doc, active: doc.orders.some((o) => o.state === "active") ? 1 : 0 });

/** Pure. Adds an order, first checked at the next tick. Finished orders beyond the newest ten are forgotten so the property stays small. */
export function addOrder(doc: OrdersDoc, draft: Draft, by: string | null, nowMs: number): { ok: true; doc: OrdersDoc; order: Order } | { ok: false; error: string } {
  if (doc.orders.filter((o) => o.state === "active").length >= MAX_ACTIVE_ORDERS) return { ok: false, error: `This work item already has ${MAX_ACTIVE_ORDERS} active orders. Stop one with /stop <id> first.` };
  const n = doc.orders.reduce((m, o) => Math.max(m, Number(o.id.slice(1))), 0) + 1;
  const order: Order = { id: `o${n}`, watch: draft.watch, then: draft.then, deadlineMs: deadlineMsOf(draft.deadline), everyMin: draft.everyMin, createdBy: by, createdMs: nowMs, state: "active", nextCheckMs: nowMs, checks: 0, last: null, seen: false, baseline: null, sample: null };
  const finished = doc.orders.filter((o) => o.state !== "active").slice(-10);
  return { ok: true, doc: withActive({ v: 1, active: 0, orders: [...doc.orders.filter((o) => o.state === "active"), ...finished, order] }), order };
}

/** Pure. Stops one active order by id. */
export function stopOrder(doc: OrdersDoc, id: string): { ok: true; doc: OrdersDoc } | { ok: false; error: string } {
  const o = doc.orders.find((x) => x.id === id.trim().toLowerCase());
  if (!o) return { ok: false, error: `There is no order ${id} on this work item. /orders lists them.` };
  if (o.state !== "active") return { ok: false, error: `Order ${o.id} is already ${o.state}.` };
  return { ok: true, doc: withActive({ ...doc, orders: doc.orders.map((x) => (x.id === o.id ? { ...x, state: "stopped" as const } : x)) }) };
}

/** Pure. Replaces one order in the doc. */
export const putOrder = (doc: OrdersDoc, order: Order): OrdersDoc => withActive({ ...doc, orders: doc.orders.map((o) => (o.id === order.id ? order : o)) });

export const isDue = (o: Order, nowMs: number): boolean => o.state === "active" && nowMs >= o.nextCheckMs;

const squash = (s: string): string => s.replace(/\s+/g, " ").trim();
/** Pure. FNV-1a, 32 bits, as 8 hex characters: enough to tell one copy of a page from the next. */
export function digest(text: string): string {
  let x = 2166136261;
  for (let i = 0; i < text.length; i++) x = Math.imul(x ^ text.charCodeAt(i), 16777619) >>> 0;
  return x.toString(16).padStart(8, "0");
}
const linesOf = (text: string): string[] => [...new Set(text.split(/\n+/).map((l) => squash(l)).filter((l) => l.length >= 3 && l.length <= 200))];
/** Pure. Lines that appeared and disappeared between two copies, at most `max` of each. */
export function lineChanges(before: string, after: string, max = 5): { added: string[]; removed: string[] } {
  const a = new Set(linesOf(before));
  const b = linesOf(after);
  const bs = new Set(b);
  return { added: b.filter((l) => !a.has(l)).slice(0, max), removed: [...a].filter((l) => !bs.has(l)).slice(0, max) };
}
/** Pure. The words around the first place the needle appears, for the evidence line. */
function excerpt(text: string, needle: string): string {
  const flat = squash(text);
  const i = flat.toLowerCase().indexOf(squash(needle).toLowerCase());
  if (i < 0) return "";
  const from = Math.max(0, i - 60);
  const to = Math.min(flat.length, i + needle.length + 60);
  return `${from > 0 ? "…" : ""}${flat.slice(from, to)}${to < flat.length ? "…" : ""}`;
}

export interface CheckResult {
  verdict: Verdict;
  reason: OrderReason;
  quote: string | null;
  changes: { added: string[]; removed: string[] } | null;
  order: Order;
}

/**
 * Pure. One check of one order against one snapshot. The deadline is checked first, so a condition met after it does not count.
 * A "changes" watch stays active after it fires; the other kinds are finished by MET or EXPIRED.
 */
export function checkOrder(o: Order, snap: Snapshot, nowMs: number): CheckResult {
  const done = (verdict: Verdict, reason: OrderReason, extra: Partial<Order> = {}, quote: string | null = null, changes: CheckResult["changes"] = null): CheckResult => {
    const finished = verdict === "EXPIRED" || (verdict === "MET" && o.watch.kind !== "changes");
    const order: Order = { ...o, ...extra, checks: o.checks + 1, last: { verdict, reason, atMs: nowMs, quote: quote ? quote.slice(0, 400) : null }, nextCheckMs: nowMs + o.everyMin * MIN, state: finished ? (verdict === "MET" ? "met" : "expired") : o.state };
    return { verdict, reason, quote, changes, order };
  };
  if (o.deadlineMs !== null && nowMs > o.deadlineMs) return done("EXPIRED", "DEADLINE_PASSED");
  if (!snap.ok) return done("WAIT", "COULD_NOT_SEE");
  const w = o.watch;
  if (w.kind === "changes") {
    const now = digest(squash(snap.text));
    const sample = snap.text.slice(0, SAMPLE_CHARS);
    if (o.baseline === null) return done("WAIT", "BASELINE_TAKEN", { baseline: now, sample });
    if (o.baseline === now) return done("WAIT", "NO_CHANGE");
    return done("MET", "PAGE_CHANGED", { baseline: now, sample }, null, lineChanges(o.sample ?? "", snap.text));
  }
  const shown = squash(snap.text).toLowerCase().includes(squash(w.needle).toLowerCase());
  if (w.kind === "shows") return shown ? done("MET", "NEEDLE_SEEN", {}, excerpt(snap.text, w.needle)) : done("WAIT", "NOT_YET");
  if (shown) return done("WAIT", "STILL_SHOWN", { seen: true }, excerpt(snap.text, w.needle));
  return o.seen ? done("MET", "NEEDLE_GONE") : done("WAIT", "NEVER_SEEN");
}

const stamp = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** Pure. The comment UltraPals leaves when an order is met or expires. `outcome` says what happened to the work item, if anything. */
export function orderComment(r: CheckResult, outcome: string | null): string {
  const o = r.order;
  const lines = [`UltraPals standing order ${o.id}: ${r.verdict === "MET" ? "met" : "expired"}.`, `When ${watchWords(o.watch)}, ${thenWords(o.then)}.`];
  if (r.reason === "DEADLINE_PASSED") lines.push(`The deadline passed on ${o.deadlineMs ? stamp(o.deadlineMs) : "its last day"} and ${o.watch.kind === "changes" ? "the watch ended" : "the condition was never met"}.`);
  else lines.push(`Seen at ${stamp(o.last?.atMs ?? 0)}: ${REASON_WORDS[r.reason]}.`);
  if (r.quote) lines.push(`The page says: "${r.quote}"`);
  if (r.changes) {
    for (const l of r.changes.added) lines.push(`+ ${l}`);
    for (const l of r.changes.removed) lines.push(`- ${l}`);
  }
  if (outcome) lines.push(outcome);
  lines.push(`Checked ${o.checks} time${o.checks === 1 ? "" : "s"} since ${stamp(o.createdMs)}.${o.state === "active" ? ` Stop it with /stop ${o.id}.` : ""}`);
  return lines.join("\n");
}

/** Pure. One line per order for /orders, newest last. */
export function describeOrders(doc: OrdersDoc, nowMs: number): string {
  if (!doc.orders.length) return "No standing orders on this work item. Start one with /waitfor or /watch.";
  return doc.orders
    .map((o) => {
      const last = o.last ? ` Last check ${stamp(o.last.atMs)}: ${REASON_WORDS[o.last.reason]}.` : " Not checked yet.";
      const next = o.state === "active" ? ` Next check ${o.nextCheckMs <= nowMs ? "at the next tick" : stamp(o.nextCheckMs)}.` : "";
      return `- **${o.id}** (${o.state}): when ${watchWords(o.watch)}, ${thenWords(o.then)}.${last}${next}`;
    })
    .join("\n");
}
