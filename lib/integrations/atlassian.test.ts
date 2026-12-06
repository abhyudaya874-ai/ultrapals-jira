import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { adfToText, forgeJwks, getIssue, isAuthFailure, isIssueKey, parseIssue, parseSearch, recentInProjectJql, searchIssues } from "./atlassian";

const BASE = "https://api.atlassian.com/ex/jira/d0d52620-3203-4cfa-8db5-f2587155f0dd";
const TOKEN = "user-token-never-logged";

beforeAll(() => {
  vi.stubEnv("DATABASE_URL", "postgres://u:p@localhost/db");
  vi.stubEnv("PAYPAL_CLIENT_ID", "x");
  vi.stubEnv("PAYPAL_CLIENT_SECRET", "y");
  vi.stubEnv("PAYPAL_ENV", "sandbox");
  vi.stubEnv("CAP_ATLASSIAN", "1");
  vi.stubEnv("ATLASSIAN_APP_ID", "8db33809-1f32-48bb-8c52-5877dab48107");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const doc = (...content: unknown[]) => ({ type: "doc", version: 1, content });
const p = (...content: unknown[]) => ({ type: "paragraph", content });
const t = (text: string) => ({ type: "text", text });

describe("adfToText", () => {
  it("keeps text, breaks, headings and list items in reading order", () => {
    const d = doc(
      { type: "heading", attrs: { level: 2 }, content: [t("Acceptance criteria")] },
      { type: "bulletList", content: [{ type: "listItem", content: [p(t("Refund in 30 days"))] }, { type: "listItem", content: [p(t("Email the payer"))] }] },
      p(t("Line one"), { type: "hardBreak" }, t("Line two")),
    );
    expect(adfToText(d)).toBe("Acceptance criteria\n- Refund in 30 days\n\n- Email the payer\n\nLine one\nLine two");
  });
  it("writes mentions, emoji, links, statuses, dates and media as readable text", () => {
    const d = doc(
      p(
        { type: "mention", attrs: { id: "557058:x", text: "@Mia Krystof" } },
        t(" see "),
        { type: "inlineCard", attrs: { url: "https://example.atlassian.net/wiki/x" } },
        t(" "),
        { type: "status", attrs: { text: "BLOCKED", color: "red" } },
        t(" "),
        { type: "emoji", attrs: { shortName: ":warning:" } },
        t(" by "),
        { type: "date", attrs: { timestamp: String(Date.UTC(2026, 11, 22)) } },
      ),
      { type: "mediaSingle", content: [{ type: "media", attrs: { id: "abc", type: "file" } }] },
    );
    expect(adfToText(d)).toBe("@Mia Krystof see https://example.atlassian.net/wiki/x [BLOCKED] :warning: by 2026-12-22\n[attachment]");
  });
  it("separates table cells and keeps code", () => {
    const row = (a: string, b: string) => ({ type: "tableRow", content: [{ type: "tableCell", content: [p(t(a))] }, { type: "tableCell", content: [p(t(b))] }] });
    const d = doc({ type: "table", content: [row("Env", "Status"), row("prod", "down")] }, { type: "codeBlock", content: [t("npm run verify")] });
    expect(adfToText(d)).toContain("prod\n |");
    expect(adfToText(d)).toContain("npm run verify");
  });
  it("returns a plain string as it is, stops at maxChars, and survives junk and deep nesting", () => {
    expect(adfToText("already plain")).toBe("already plain");
    expect(adfToText(doc(p(t("x".repeat(500)))), 100).length).toBe(100);
    expect(adfToText(null)).toBe("");
    expect(adfToText({ type: "doc", content: "nope" })).toBe("");
    let deep: unknown = t("bottom");
    for (let i = 0; i < 200; i++) deep = { type: "blockquote", content: [deep] };
    expect(adfToText(doc(deep))).toBe("");
  });
});

// Shapes follow the GET /rest/api/3/issue/{key} reference (fields.comment, fields.issuelinks with inward/outward issues).
const issueBody = {
  id: "21930",
  key: "AW26-11",
  fields: {
    summary: "QA checkout flow updates",
    description: doc(p(t("Perform a comprehensive QA review of the checkout flow."))),
    status: { name: "In Progress" },
    priority: { name: "High" },
    issuetype: { name: "Task" },
    resolution: null,
    labels: ["checkout", "qa"],
    components: [{ name: "Payments" }],
    fixVersions: [{ name: "2026.12" }],
    assignee: { accountId: "11111", displayName: "UltraPals" },
    reporter: { accountId: "22222", displayName: "Mia Krystof" },
    created: "2026-12-01T10:00:00.000+0000",
    updated: "2026-12-05T09:30:00.000+0000",
    duedate: "2026-12-20",
    parent: { key: "AW26-1", fields: { summary: "Checkout v2" } },
    comment: {
      comments: [
        { id: "10000", author: { displayName: "Mia Krystof" }, body: doc(p(t("Error log is attached."))), created: "2026-12-02T12:34:00.000+0000" },
        { id: "bad" },
      ],
      total: 2,
      maxResults: 2,
      startAt: 0,
    },
    issuelinks: [
      { id: "10001", type: { id: "10000", name: "Blocks", inward: "is blocked by", outward: "blocks" }, outwardIssue: { id: "10004", key: "AW26-12", fields: { summary: "Ship checkout", status: { name: "Open" } } } },
      { id: "10002", type: { id: "10000", name: "Blocks", inward: "is blocked by", outward: "blocks" }, inwardIssue: { id: "10005", key: "AW26-9", fields: { status: { name: "Done" } } } },
      { id: "10003", type: { name: "broken" } },
    ],
  },
};

describe("parseIssue", () => {
  it("reads a work item into plain text and names", () => {
    expect(parseIssue(issueBody)).toEqual({
      id: "21930",
      key: "AW26-11",
      summary: "QA checkout flow updates",
      description: "Perform a comprehensive QA review of the checkout flow.",
      status: "In Progress",
      priority: "High",
      type: "Task",
      resolution: null,
      labels: ["checkout", "qa"],
      components: ["Payments"],
      fixVersions: ["2026.12"],
      assignee: "UltraPals",
      reporter: "Mia Krystof",
      created: "2026-12-01T10:00:00.000+0000",
      updated: "2026-12-05T09:30:00.000+0000",
      due: "2026-12-20",
      parent: { key: "AW26-1", summary: "Checkout v2" },
      comments: [{ id: "10000", author: "Mia Krystof", created: "2026-12-02T12:34:00.000+0000", text: "Error log is attached." }],
      commentTotal: 2,
      links: [
        { relation: "blocks", key: "AW26-12", summary: "Ship checkout", status: "Open" },
        { relation: "is blocked by", key: "AW26-9", summary: "", status: "Done" },
      ],
    });
  });
  it("reads comments given as a bare array, as in the reference example", () => {
    const body = { ...issueBody, fields: { ...issueBody.fields, comment: [{ id: "1", author: null, body: "plain", created: null }] } };
    expect(parseIssue(body)?.comments).toEqual([{ id: "1", author: "someone", created: null, text: "plain" }]);
  });
  it("fills defaults when Jira leaves fields out, and refuses a body that is not an issue", () => {
    const bare = parseIssue({ id: "1", key: "X-1", fields: {} });
    expect(bare).toMatchObject({ summary: "", description: "", status: null, labels: [], comments: [], commentTotal: 0, links: [], parent: null });
    expect(parseIssue({ errorMessages: ["Issue does not exist or you do not have permission to see it."] })).toBeNull();
    expect(parseIssue(null)).toBeNull();
  });
});

describe("parseSearch", () => {
  it("reads the rows of an enhanced JQL search and skips junk", () => {
    const body = {
      issues: [
        { id: "10002", key: "AW26-7", fields: { summary: "Refund flow", status: { name: "Done" }, issuetype: { name: "Bug" }, assignee: null, updated: "2026-12-04T00:00:00.000+0000" } },
        { id: "x" },
      ],
      isLast: true,
    };
    expect(parseSearch(body)).toEqual([{ key: "AW26-7", summary: "Refund flow", status: "Done", type: "Bug", assignee: null, updated: "2026-12-04T00:00:00.000+0000" }]);
    expect(parseSearch({ issues: "no" })).toEqual([]);
    expect(parseSearch(null)).toEqual([]);
  });
});

describe("keys, JQL and auth failures", () => {
  it.each([
    ["AW26-11", true],
    ["A_B-1", true],
    ["aw26-11", false],
    ["AW26-0", false],
    ["26AW-1", false],
    ['X-1" OR project = "Y', false],
  ])("isIssueKey(%j) is %s", (k, want) => {
    expect(isIssueKey(k)).toBe(want);
  });
  it("builds JQL only from a valid key", () => {
    expect(recentInProjectJql("AW26-11")).toBe('project = "AW26" AND key != "AW26-11" ORDER BY updated DESC');
    expect(recentInProjectJql('X-1" OR 1=1')).toBeNull();
  });
  it("knows which reasons mean the user token failed", () => {
    expect(isAuthFailure("atlassian http 401")).toBe(true);
    expect(isAuthFailure("atlassian http 403")).toBe(true);
    expect(isAuthFailure("atlassian http 404")).toBe(false);
    expect(isAuthFailure("atlassian http 4010")).toBe(false);
  });
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("getIssue", () => {
  it("reads the work item as the user, from the site's gateway only, with redirects refused", async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => json(issueBody));
    vi.stubGlobal("fetch", f);
    const r = await getIssue(BASE, TOKEN, "AW26-11");
    expect(r.ok && r.data.key).toBe("AW26-11");
    const [url, init] = f.mock.calls[0];
    expect(url).toMatch(new RegExp(`^${BASE.replace(/[.]/g, "\\.")}/rest/api/3/issue/AW26-11\\?fields=summary,description,`));
    expect(init.redirect).toBe("error");
    expect(init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}`, accept: "application/json" });
  });
  it("never sends the token to a base URL that is not a Jira gateway, or for a bad key", async () => {
    const f = vi.fn(async () => json(issueBody));
    vi.stubGlobal("fetch", f);
    expect(await getIssue("https://evil.example/ex/jira/d0d52620-3203-4cfa-8db5-f2587155f0dd", TOKEN, "AW26-11")).toEqual({ ok: false, degraded: true, reason: "atlassian bad request" });
    expect((await getIssue(BASE, TOKEN, "../../admin")).ok).toBe(false);
    expect((await getIssue(BASE, "", "AW26-11")).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
  it("reports 401 and 403 as auth failures, and a network error as a degraded result", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ message: "Unauthorized" }, 401)));
    const r = await getIssue(BASE, TOKEN, "AW26-11");
    expect(!r.ok && isAuthFailure(r.reason)).toBe(true);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const down = await getIssue(BASE, TOKEN, "AW26-11");
    expect(down).toEqual({ ok: false, degraded: true, reason: "atlassian: fetch failed" });
  });
});

describe("searchIssues", () => {
  it("posts the JQL with a capped page size", async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => json({ issues: [], isLast: true }));
    vi.stubGlobal("fetch", f);
    expect(await searchIssues(BASE, TOKEN, 'project = "AW26"', 500)).toEqual({ ok: true, data: [] });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`${BASE}/rest/api/3/search/jql`);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ jql: 'project = "AW26"', fields: ["summary", "status", "issuetype", "assignee", "updated"], maxResults: 50 });
  });
  it("refuses an empty query without calling Jira", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect((await searchIssues(BASE, TOKEN, "  ")).ok).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("forgeJwks", () => {
  it("returns the raw key set from Forge's CDN", async () => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => json({ keys: [] }));
    vi.stubGlobal("fetch", f);
    expect(await forgeJwks()).toEqual({ ok: true, data: { keys: [] } });
    expect(f.mock.calls[0][0]).toBe("https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json");
  });
});
