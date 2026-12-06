import { describe, expect, it } from "vitest";
import { MAX_ACTIVE_ORDERS, ORDERS_JQL, addOrder, checkOrder, describeDraft, describeOrders, digest, emptyDoc, isDue, lineChanges, orderComment, parseDoc, parseWaitfor, parseWatch, readUrl, stopOrder, type Draft, type Order } from "./orders";

const NOW = Date.UTC(2026, 11, 6, 12);
const MIN = 60_000;

describe("parseWaitfor", () => {
  it("reads a page, a quoted text, a transition and a deadline", () => {
    expect(parseWaitfor('github.com/acme/sdk/releases shows "v2.3.0" then to To Do by 2026-12-20', NOW)).toEqual({
      ok: true,
      draft: { watch: { kind: "shows", url: "https://github.com/acme/sdk/releases", needle: "v2.3.0" }, then: { kind: "transition", status: "To Do" }, deadline: "2026-12-20", everyMin: 30 },
    });
  });
  it.each([
    ['https://status.example.com stops showing "Degraded" then comment', { kind: "lacks", needle: "Degraded" }, { kind: "comment" }],
    ['https://status.example.com contains \u201cOperational\u201d', { kind: "shows", needle: "Operational" }, { kind: "comment" }],
    ['https://example.com/advisory no longer shows "affected" then move to "Ready for QA"', { kind: "lacks", needle: "affected" }, { kind: "transition", status: "Ready for QA" }],
  ])("reads %j", (arg, watch, then) => {
    const r = parseWaitfor(arg, NOW);
    expect(r.ok && r.draft.watch).toMatchObject(watch);
    expect(r.ok && r.draft.then).toEqual(then);
  });
  it("keeps checks at least 30 minutes apart and at most a week", () => {
    const at = (n: number | null) => {
      const r = parseWaitfor('https://example.com shows "x1"', NOW, n);
      return r.ok ? r.draft.everyMin : -1;
    };
    expect([at(null), at(5), at(90), at(99_999)]).toEqual([30, 30, 90, 10_080]);
  });
  it.each([
    ['shows "v2"', "Start with the page"],
    ['http://localhost:3000 shows "v2"', "not a public web page"],
    ["https://example.com v2.3.0", "Say what to wait for"],
    ["https://example.com shows v2.3.0", "double quotes"],
    ['https://example.com shows "v2" then explode', 'write "to <status>"'],
    ['https://example.com shows "v2" by 2026-02-30', "is not a date"],
    ['https://example.com shows "v2" by 2026-12-01', "has already passed"],
  ])("refuses %j", (arg, error) => {
    const r = parseWaitfor(arg, NOW);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toContain(error);
  });
});

describe("parseWatch and readUrl", () => {
  it("reads a page to watch for changes", () => {
    expect(parseWatch("stripe.com/docs/upgrades.", NOW)).toEqual({ ok: true, draft: { watch: { kind: "changes", url: "https://stripe.com/docs/upgrades" }, then: { kind: "comment" }, deadline: null, everyMin: 30 } });
  });
  it("refuses private addresses", () => {
    expect(readUrl("http://169.254.169.254/latest").ok).toBe(false);
    expect(readUrl("https://10.0.0.1/admin").ok).toBe(false);
  });
});

const draft = (o: Partial<Draft> = {}): Draft => ({ watch: { kind: "shows", url: "https://example.com/releases", needle: "v2.3.0" }, then: { kind: "transition", status: "To Do" }, deadline: null, everyMin: 30, ...o });
const order = (o: Partial<Draft> = {}): Order => {
  const r = addOrder(emptyDoc(), draft(o), "22222", NOW);
  if (!r.ok) throw new Error(r.error);
  return r.order;
};

describe("checkOrder", () => {
  it("meets a shows order when the text appears, whatever the case and spacing, and quotes the page", () => {
    const r = checkOrder(order(), { ok: true, text: "Releases\n\nSDK   V2.3.0 is out with refunds" }, NOW + MIN);
    expect(r).toMatchObject({ verdict: "MET", reason: "NEEDLE_SEEN" });
    expect(r.quote).toContain("V2.3.0 is out");
    expect(r.order).toMatchObject({ state: "met", checks: 1 });
  });
  it("waits, and schedules the next check, when the text is not there yet", () => {
    const r = checkOrder(order(), { ok: true, text: "v2.2.9" }, NOW);
    expect(r).toMatchObject({ verdict: "WAIT", reason: "NOT_YET" });
    expect(r.order).toMatchObject({ state: "active", nextCheckMs: NOW + 30 * MIN });
  });
  it("waits when the page could not be read: could not see is never met", () => {
    expect(checkOrder(order(), { ok: false, why: "http 503" }, NOW)).toMatchObject({ verdict: "WAIT", reason: "COULD_NOT_SEE" });
    const lacks = order({ watch: { kind: "lacks", url: "https://example.com", needle: "Degraded" } });
    expect(checkOrder(lacks, { ok: false, why: "timeout" }, NOW).verdict).toBe("WAIT");
  });
  it("meets a lacks order only after the text was seen once, so an error page cannot fake it", () => {
    const o = order({ watch: { kind: "lacks", url: "https://status.example.com", needle: "Degraded" } });
    expect(checkOrder(o, { ok: true, text: "502 Bad Gateway" }, NOW)).toMatchObject({ verdict: "WAIT", reason: "NEVER_SEEN" });
    const seen = checkOrder(o, { ok: true, text: "API: Degraded performance" }, NOW);
    expect(seen).toMatchObject({ verdict: "WAIT", reason: "STILL_SHOWN" });
    expect(checkOrder(seen.order, { ok: true, text: "API: Operational" }, NOW + 30 * MIN)).toMatchObject({ verdict: "MET", reason: "NEEDLE_GONE" });
  });
  it("expires after the deadline even if the page now matches", () => {
    const o = order({ deadline: "2026-12-07" });
    const late = Date.UTC(2026, 11, 8, 0, 0, 1);
    expect(checkOrder(o, { ok: true, text: "v2.3.0" }, late)).toMatchObject({ verdict: "EXPIRED", reason: "DEADLINE_PASSED", order: { state: "expired" } });
    expect(checkOrder(o, { ok: true, text: "v2.3.0" }, Date.UTC(2026, 11, 7, 23, 0)).verdict).toBe("MET");
  });
  it("takes a baseline first, then fires on each change and keeps watching", () => {
    const o = order({ watch: { kind: "changes", url: "https://example.com/pricing" }, then: { kind: "comment" } });
    const first = checkOrder(o, { ok: true, text: "Pro: $20\nTeam: $50" }, NOW);
    expect(first).toMatchObject({ verdict: "WAIT", reason: "BASELINE_TAKEN" });
    expect(checkOrder(first.order, { ok: true, text: "Pro:  $20\nTeam: $50" }, NOW + 30 * MIN).reason).toBe("NO_CHANGE");
    const changed = checkOrder(first.order, { ok: true, text: "Pro: $25\nTeam: $50" }, NOW + 60 * MIN);
    expect(changed).toMatchObject({ verdict: "MET", reason: "PAGE_CHANGED", changes: { added: ["Pro: $25"], removed: ["Pro: $20"] }, order: { state: "active" } });
  });
});

describe("the orders doc", () => {
  it("numbers orders, keeps the JQL flag in step, and stops one by id", () => {
    const a = addOrder(emptyDoc(), draft(), "22222", NOW);
    if (!a.ok) throw new Error("add");
    expect(a.order.id).toBe("o1");
    expect(a.doc.active).toBe(1);
    const b = addOrder(a.doc, draft(), null, NOW);
    expect(b.ok && b.order.id).toBe("o2");
    const s = stopOrder(a.doc, "O1");
    expect(s.ok && s.doc.active).toBe(0);
    expect(stopOrder(a.doc, "o9").ok).toBe(false);
    expect(ORDERS_JQL).toBe("issue.property[ultrapals-orders].active = 1");
  });
  it(`refuses a sixth active order`, () => {
    let doc = emptyDoc();
    for (let i = 0; i < MAX_ACTIVE_ORDERS; i++) {
      const r = addOrder(doc, draft(), null, NOW);
      if (r.ok) doc = r.doc;
    }
    expect(addOrder(doc, draft(), null, NOW).ok).toBe(false);
  });
  it("round-trips through the stored JSON and drops what no longer parses", () => {
    const a = addOrder(emptyDoc(), draft(), "22222", NOW);
    if (!a.ok) throw new Error("add");
    const stored = JSON.parse(JSON.stringify({ ...a.doc, orders: [...a.doc.orders, { id: "bad" }] }));
    expect(parseDoc(stored)).toEqual(a.doc);
    expect(parseDoc(null)).toEqual(emptyDoc());
    expect(parseDoc({ v: 2 })).toEqual(emptyDoc());
  });
  it("is due only while active and past its next check", () => {
    const o = order();
    expect(isDue(o, NOW)).toBe(true);
    expect(isDue({ ...o, nextCheckMs: NOW + 1 }, NOW)).toBe(false);
    expect(isDue({ ...o, state: "met" }, NOW)).toBe(false);
  });
});

describe("words", () => {
  it("describes a draft, the orders and the comment left when an order is met", () => {
    expect(describeDraft(draft({ deadline: "2026-12-20" }))).toBe('When https://example.com/releases shows "v2.3.0", move this work item to To Do and comment with the evidence. Checked every 30 minutes until 2026-12-20 (UTC).');
    const r = checkOrder(order(), { ok: true, text: "SDK v2.3.0 released" }, NOW + MIN);
    const text = orderComment(r, "Moved to To Do.");
    expect(text).toContain("UltraPals standing order o1: met.");
    expect(text).toContain('The page says: "SDK v2.3.0 released"');
    expect(text).toContain("Moved to To Do.");
    const doc = addOrder(emptyDoc(), draft(), null, NOW);
    expect(doc.ok && describeOrders(doc.doc, NOW)).toContain("- **o1** (active): when https://example.com/releases shows \"v2.3.0\"");
    expect(describeOrders(emptyDoc(), NOW)).toContain("No standing orders");
  });
  it("hashes and diffs page text", () => {
    expect(digest("a")).toMatch(/^[0-9a-f]{8}$/);
    expect(digest("a")).not.toBe(digest("b"));
    expect(lineChanges("one\ntwo\nthree", "one\nthree\nfour")).toEqual({ added: ["four"], removed: ["two"] });
  });
});
