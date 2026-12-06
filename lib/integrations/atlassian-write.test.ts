import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { addComment, doTransition, getIssueProperty, getTransitions, myPermissions, parsePermissions, parseTransitions, setIssueProperty, similarJql, textToAdf, transitionTo } from "./atlassian";

const BASE = "https://api.atlassian.com/ex/jira/d0d52620-3203-4cfa-8db5-f2587155f0dd";
const TOKEN = "system-token";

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
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const capture = (res: () => Response) => {
  const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => res());
  vi.stubGlobal("fetch", f);
  return f;
};

// Shape from the GET transitions reference example.
const transitions = { transitions: [{ id: "711", name: "QA Review", hasScreen: true, to: { id: "5", name: "Closed", statusCategory: { key: "completed" } } }, { id: "21", name: "Start", to: { id: "3", name: "In Progress" } }, { id: "x" }] };

describe("pure helpers", () => {
  it("writes plain text as ADF paragraphs and never an empty text node", () => {
    expect(textToAdf("one\n\n two \n")).toEqual({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }, { type: "paragraph", content: [{ type: "text", text: " two" }] }] });
    expect(textToAdf("  \n").content).toEqual([{ type: "paragraph", content: [{ type: "text", text: "(empty)" }] }]);
  });
  it("reads transitions and finds one by target status, then by name", () => {
    const list = parseTransitions(transitions);
    expect(list).toEqual([{ id: "711", name: "QA Review", to: "Closed" }, { id: "21", name: "Start", to: "In Progress" }]);
    expect(transitionTo(list, "in  progress")?.id).toBe("21");
    expect(transitionTo(list, "qa review")?.id).toBe("711");
    expect(transitionTo(list, "Done")).toBeNull();
  });
  it("reads permissions, missing ones as no", () => {
    expect(parsePermissions({ permissions: { ADD_COMMENTS: { havePermission: true }, EDIT_ISSUES: { havePermission: false } } }, ["ADD_COMMENTS", "EDIT_ISSUES", "TRANSITION_ISSUES"])).toEqual({ ADD_COMMENTS: true, EDIT_ISSUES: false, TRANSITION_ISSUES: false });
  });
  it("builds JQL for similar items from the summary's words only", () => {
    expect(similarJql("AW26-11", "QA the checkout flow updates for refunds")).toBe('project = "AW26" AND key != "AW26-11" AND text ~ "checkout flow refunds" ORDER BY updated DESC');
    expect(similarJql("AW26-11", 'x" OR 1=1 --')).toBeNull();
    expect(similarJql("bad key", "checkout")).toBeNull();
  });
});

describe("calls", () => {
  it("lists and performs transitions", async () => {
    const f = capture(() => json(transitions));
    expect((await getTransitions(BASE, TOKEN, "AW26-11")).ok).toBe(true);
    expect(f.mock.calls[0][0]).toBe(`${BASE}/rest/api/3/issue/AW26-11/transitions`);
    const p = capture(() => new Response(null, { status: 204 }));
    expect(await doTransition(BASE, TOKEN, "AW26-11", "21")).toEqual({ ok: true, data: true });
    expect(p.mock.calls[0][1]).toMatchObject({ method: "POST", redirect: "error", body: JSON.stringify({ transition: { id: "21" } }) });
    expect((await doTransition(BASE, TOKEN, "AW26-11", "21; drop")).ok).toBe(false);
  });
  it("adds a comment with an ADF body", async () => {
    const f = capture(() => json({ id: "10042" }, 201));
    expect(await addComment(BASE, TOKEN, "AW26-11", "Moved to To Do.")).toEqual({ ok: true, data: { id: "10042" } });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(`${BASE}/rest/api/3/issue/AW26-11/comment`);
    expect(JSON.parse(String(init.body))).toEqual({ body: textToAdf("Moved to To Do.") });
    expect(init.headers).toMatchObject({ authorization: `Bearer ${TOKEN}`, "content-type": "application/json" });
  });
  it("reads a property, treats 404 as none, and refuses a value over 32768 bytes before sending it", async () => {
    capture(() => json({ key: "ultrapals-orders", value: { v: 1, active: 1, orders: [] } }));
    expect(await getIssueProperty(BASE, TOKEN, "AW26-11", "ultrapals-orders")).toEqual({ ok: true, data: { v: 1, active: 1, orders: [] } });
    capture(() => json({ errorMessages: ["not found"] }, 404));
    expect(await getIssueProperty(BASE, TOKEN, "AW26-11", "ultrapals-orders")).toEqual({ ok: true, data: null });
    const f = capture(() => json({}, 200));
    expect(await setIssueProperty(BASE, TOKEN, "AW26-11", "ultrapals-orders", { big: "x".repeat(40_000) })).toEqual({ ok: false, degraded: true, reason: "atlassian property too large" });
    expect(await setIssueProperty(BASE, TOKEN, "AW26-11", "../../x", {})).toEqual({ ok: false, degraded: true, reason: "atlassian bad request" });
    expect(f).not.toHaveBeenCalled();
    expect(await setIssueProperty(BASE, TOKEN, "AW26-11", "ultrapals-orders", { v: 1 })).toEqual({ ok: true, data: true });
    expect(f.mock.calls[0][1]).toMatchObject({ method: "PUT", body: JSON.stringify({ v: 1 }) });
  });
  it("asks for the user's permissions on the item", async () => {
    const f = capture(() => json({ permissions: { ADD_COMMENTS: { havePermission: true } } }));
    expect(await myPermissions(BASE, TOKEN, "AW26-11", ["ADD_COMMENTS"])).toEqual({ ok: true, data: { ADD_COMMENTS: true } });
    expect(f.mock.calls[0][0]).toBe(`${BASE}/rest/api/3/mypermissions?issueKey=AW26-11&permissions=ADD_COMMENTS`);
    expect((await myPermissions(BASE, TOKEN, "AW26-11", ["add comments"])).ok).toBe(false);
  });
});
