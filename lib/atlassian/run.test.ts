import { describe, expect, it } from "vitest";
import type { CEvent } from "@/lib/computer/events";
import type { JiraHit, JiraIssue, JiraTransition } from "@/lib/integrations/atlassian";
import type { Invocation } from "./a2a";
import type { Fit } from "./fit";
import { ORDERS_JQL, ORDERS_PROPERTY, parseDoc } from "./orders";
import { kindFor, runJob, runTick, shareText, type ContestRun, type Jira, type JobDeps, type TeamRun } from "./run";
import { createTaskStore, type TaskRec } from "./tasks";

const NOW = Date.UTC(2026, 11, 6, 12);
const BASE = "https://api.atlassian.com/ex/jira/d0d52620-3203-4cfa-8db5-f2587155f0dd";
const fit: Fit = { appId: "ari:cloud:ecosystem::app/8db33809-1f32-48bb-8c52-5877dab48107", installationId: "ari:cloud:ecosystem::installation/aaaa", apiBaseUrl: BASE, cloudId: "d0d52620-3203-4cfa-8db5-f2587155f0dd", environment: "DEVELOPMENT", expMs: NOW + 25_000 };

const issue = (key = "AW26-11"): JiraIssue => ({
  id: "21930", key, summary: "QA checkout flow updates", description: "Acceptance criteria:\n- Refunds post within 30 days\nStaging: https://staging.example.com/checkout",
  status: "In Progress", priority: "High", type: "Task", resolution: null, labels: [], components: [], fixVersions: [], assignee: "UltraPals", reporter: "Mia Krystof",
  created: null, updated: null, due: null, parent: null, comments: [], commentTotal: 0, links: [{ relation: "is blocked by", key: "AW26-9", summary: "SDK upgrade", status: "Open" }],
});

function fakeJira(o: { getIssue?: "401" | "404"; transitions?: JiraTransition[]; perms?: Record<string, boolean> } = {}) {
  const props = new Map<string, unknown>();
  const comments: { key: string; text: string; token: string }[] = [];
  const moves: { key: string; id: string; token: string }[] = [];
  const searches: string[] = [];
  const no = (reason: string) => ({ ok: false as const, degraded: true as const, reason });
  const hit = (key: string): JiraHit => ({ key, summary: "", status: null, type: null, assignee: null, updated: null });
  const jira: Jira = {
    async getIssue(_b, _t, key) {
      if (o.getIssue === "401") return no("atlassian http 401");
      if (o.getIssue === "404") return no("atlassian http 404");
      return { ok: true, data: issue(key) };
    },
    async searchIssues(_b, _t, jql) {
      searches.push(jql);
      if (jql === ORDERS_JQL) return { ok: true, data: [...props.entries()].filter(([, v]) => parseDoc(v).active === 1).map(([k]) => hit(k.split("/")[0])) };
      return { ok: true, data: [{ ...hit("AW26-7"), summary: "Refund flow QA", status: "Done" }] };
    },
    async getTransitions() {
      return { ok: true, data: o.transitions ?? [{ id: "31", name: "Finish", to: "Done" }, { id: "11", name: "Back", to: "To Do" }] };
    },
    async doTransition(_b, token, key, id) {
      moves.push({ key, id, token });
      return { ok: true, data: true };
    },
    async addComment(_b, token, key, text) {
      comments.push({ key, text, token });
      return { ok: true, data: { id: String(comments.length) } };
    },
    async getIssueProperty(_b, _t, key, p) {
      return { ok: true, data: props.get(`${key}/${p}`) ?? null };
    },
    async setIssueProperty(_b, _t, key, p, value) {
      props.set(`${key}/${p}`, JSON.parse(JSON.stringify(value)));
      return { ok: true, data: true };
    },
    async myPermissions(_b, _t, _k, perms) {
      return { ok: true, data: Object.fromEntries(perms.map((p) => [p, o.perms?.[p] ?? true])) };
    },
  };
  return { jira, props, comments, moves, searches };
}

async function* stream(events: CEvent[]): AsyncGenerator<CEvent> {
  for (const e of events) yield e;
}
const answer = (text: string, extra: CEvent[] = []): CEvent[] => [...extra, { kind: "answer", delta: text }, { kind: "done", used: [], model: "m · p", ms: 1_000 }];

function setup(o: { jira?: ReturnType<typeof fakeJira>; events?: CEvent[]; page?: string | null; admit?: boolean } = {}) {
  const j = o.jira ?? fakeJira();
  let t = NOW;
  let n = 0;
  const store = createTaskStore(() => t, () => `id-${++n}`);
  const teamRuns: TeamRun[] = [];
  const contestRuns: ContestRun[] = [];
  const deps: JobDeps = {
    now: () => t,
    jira: j.jira,
    team: (run) => {
      teamRuns.push(run);
      return { sessionId: "session-1", events: stream(o.events ?? answer('The description says "Refunds post within 30 days".')) };
    },
    contest: (run) => {
      contestRuns.push(run);
      return stream(o.events ?? answer("Wait until Monday."));
    },
    snapshot: async () => (o.page === null ? { ok: false, why: "http 503" } : { ok: true, text: o.page ?? "Release v2.3.0 is out" }),
    admit: () => (o.admit === false ? { ok: false, why: "Two contests are already running on this server. Try again when one finishes." } : { ok: true, release: () => undefined }),
    limits: { teams: 3, contests: 1, perDay: 60 },
    progressEveryMs: 0,
  };
  const ctx = store.openContext(fit.installationId, null, { userAccountId: "u1", issueKey: null });
  const send = async (inv: Partial<Invocation>, tokens: { user?: string | null; system?: string | null } = {}, reuse?: TaskRec): Promise<TaskRec> => {
    const full: Invocation = { type: "ISSUE_COMMENT_MENTION", text: "You were mentioned in a comment.", userAccountId: "u1", issue: { id: "1", key: "AW26-11", summary: "QA checkout flow updates", description: "" }, comment: null, automationPrompt: null, contextId: ctx.id, ...inv };
    const task = reuse ?? store.start(ctx, kindFor(full), "Starting");
    await runJob({ fit, userToken: tokens.user === undefined ? "user-token" : tokens.user, systemToken: tokens.system === undefined ? "system-token" : tokens.system, inv: full, ctx, task }, deps, store);
    return task;
  };
  const mention = (body: string): Partial<Invocation> => ({ comment: { id: "9", body } });
  return { store, deps, ctx, send, mention, teamRuns, contestRuns, j, advance: (ms: number) => (t += ms) };
}

describe("replies that need no team", () => {
  it("answers /help, a typo and a coming command at once, without touching Jira", async () => {
    const s = setup();
    expect((await s.send(s.mention("@UltraPals /help"))).text).toContain("**UltraPals commands.**");
    expect((await s.send(s.mention("@UltraPals /repo"))).text).toBe("I don't know /repo. Did you mean **/repro**? Type /help for the list.");
    const soon = await s.send(s.mention("@UltraPals /bounty $50"));
    expect(soon).toMatchObject({ state: "TASK_STATE_COMPLETED" });
    expect(soon.text).toContain("coming soon");
    expect(s.teamRuns.length).toBe(0);
  });
});

describe("the playbook flow (no command)", () => {
  it("reads the item as the person, frames all playbooks, and has the referee check the answer", async () => {
    const s = setup();
    const t = await s.send(s.mention("@UltraPals is this blocked by anything?"));
    expect(t.state).toBe("TASK_STATE_COMPLETED");
    const run = s.teamRuns[0];
    expect(run.prompt).toContain("PLAYBOOKS (choose the ones that fit");
    expect(run.pageContext).toContain("WORK ITEM AW26-11: QA checkout flow updates");
    expect(run.pageContext).toContain("RECENT WORK ITEMS IN PROJECT AW26");
    expect(run.deny).toEqual(["promise", "rival", "situation", "automate"]);
    expect(run.first).toBeNull();
    expect(t.text).toContain("**Referee:** all 1 quote was found in what the team read.");
    expect(s.ctx.sessionId).toBe("session-1");
    expect(s.ctx.last?.answer).toBe('The description says "Refunds post within 30 days".');
  });
  it("flags a quote nobody read", async () => {
    const s = setup({ events: answer('The vendor promised "refunds in seven days flat".') });
    expect((await s.send(s.mention("@UltraPals summarize"))).text).toContain("⚠️ 1 of 1 quote was not found");
  });
  it("asks for Jira access instead of guessing when the token is refused", async () => {
    const s = setup({ jira: fakeJira({ getIssue: "401" }) });
    const t = await s.send(s.mention("@UltraPals summarize"));
    expect(t.state).toBe("TASK_STATE_AUTH_REQUIRED");
    expect(t.text).toContain("could not use your Jira access for AW26-11 (http 401)");
    expect(s.teamRuns.length).toBe(0);
  });
  it("starts a Battle when the person asks for one in words", async () => {
    const s = setup();
    await s.send(s.mention("@UltraPals battle: ship on Friday or wait? 2 teams"));
    expect(s.contestRuns[0]).toMatchObject({ mode: "battle", n: 2 });
  });
});

describe("team commands", () => {
  it("sends /look's page to BrowserPal first, with a self-contained task", async () => {
    const s = setup();
    await s.send(s.mention("@UltraPals /look status.stripe.com is the API degraded?"));
    const run = s.teamRuns[0];
    expect(run.first?.agent).toBe("browser");
    expect(run.first?.task).toContain("What the person asked (/look): status.stripe.com is the API degraded?");
    expect(run.prompt).toContain("COMMAND: /look status.stripe.com is the API degraded?");
  });
  it("takes the page from the work item when the command names none", async () => {
    const s = setup();
    await s.send(s.mention("@UltraPals /smoke"));
    expect(s.teamRuns[0].prompt).toContain("COMMAND: /smoke");
  });
  it("asks for what a command needs instead of running without it", async () => {
    const s = setup();
    const t = await s.send(s.mention("@UltraPals /status"));
    expect(t.text).toContain("/status needs more after it.");
    expect(s.teamRuns.length).toBe(0);
  });
  it("keeps /dupes and /ready to the Jira data: no tools, similar items searched", async () => {
    const s = setup();
    await s.send(s.mention("@UltraPals /dupes"));
    expect(s.teamRuns[0].deny).toEqual(["promise", "rival", "situation", "automate", "research", "browser", "terminal"]);
    expect(s.j.searches.some((q) => q.includes('text ~ "checkout flow"'))).toBe(true);
    expect(s.teamRuns[0].pageContext).toContain("SIMILAR WORK ITEMS");
  });
  it("passes the level option through", async () => {
    const s = setup();
    await s.send(s.mention("@UltraPals /spike level:high can Node parse 1 GB in 10 s?"));
    expect(s.teamRuns[0].level).toBe("high");
  });
});

describe("contests", () => {
  it("frames /jury for and against with two teams", async () => {
    const s = setup();
    const t = await s.send(s.mention("@UltraPals /jury should we ship on Friday?"));
    expect(s.contestRuns[0]).toMatchObject({ mode: "battle", n: 2 });
    expect(s.contestRuns[0].scenario.startsWith("Jury: decide yes or no. should we ship on Friday?")).toBe(true);
    expect(t.text.startsWith("Wait until Monday.")).toBe(true);
  });
  it("rejects a contest when the server has no room", async () => {
    const s = setup({ admit: false });
    const t = await s.send(s.mention("@UltraPals /battle teams:3 Postgres or DynamoDB?"));
    expect(t).toMatchObject({ state: "TASK_STATE_REJECTED", text: "Two contests are already running on this server. Try again when one finishes." });
  });
});

describe("standing orders", () => {
  const waitfor = '@UltraPals /waitfor https://example.com/releases shows "v2.3.0" then to Done';
  it("shows a dry run, starts it on /confirm, acts on /check, and lists it", async () => {
    const s = setup();
    const t = await s.send(s.mention(waitfor));
    expect(t.state).toBe("TASK_STATE_INPUT_REQUIRED");
    expect(t.text).toContain('When https://example.com/releases shows "v2.3.0", move this work item to Done and comment with the evidence.');
    expect(s.j.props.size).toBe(0);

    const confirmed = await s.send({ type: "CHAT", text: "/confirm", issue: null }, {}, t);
    expect(confirmed.text).toContain("Standing order **o1** is on for AW26-11.");
    expect(parseDoc(s.j.props.get(`AW26-11/${ORDERS_PROPERTY}`))).toMatchObject({ active: 1, orders: [{ id: "o1", state: "active", createdBy: "u1" }] });

    const checked = await s.send(s.mention("@UltraPals /check"));
    expect(checked.text).toContain("- **o1**: MET, the page shows the text.");
    expect(checked.text).toContain("Moved to Done.");
    expect(s.j.moves).toEqual([{ key: "AW26-11", id: "31", token: "system-token" }]);
    expect(s.j.comments[0].text).toContain("UltraPals standing order o1: met.");
    expect(parseDoc(s.j.props.get(`AW26-11/${ORDERS_PROPERTY}`))).toMatchObject({ active: 0, orders: [{ state: "met", checks: 1 }] });

    expect((await s.send(s.mention("@UltraPals /orders"))).text).toContain("- **o1** (met)");
  });
  it("refuses an order that would do what the person may not do", async () => {
    const s = setup({ jira: fakeJira({ transitions: [{ id: "11", name: "Back", to: "To Do" }] }) });
    const t = await s.send(s.mention(waitfor));
    expect(t.state).toBe("TASK_STATE_COMPLETED");
    expect(t.text).toBe('You cannot move AW26-11 to "Done" right now, so UltraPals will not do it for you. From its current status you can move it to: To Do.');
    const c = setup({ jira: fakeJira({ perms: { ADD_COMMENTS: false } }) });
    expect((await c.send(c.mention(waitfor))).text).toContain("You cannot comment on AW26-11");
  });
  it("explains a malformed order with its usage", async () => {
    const s = setup();
    const t = await s.send(s.mention("@UltraPals /waitfor https://example.com/releases v2.3.0"));
    expect(t.text).toContain('Say what to wait for: shows "<text>" or lacks "<text>".');
    expect(t.text).toContain("Usage: `/waitfor");
  });
  it("starts an order from an Automation rule without asking, since the rule's author chose it", async () => {
    const s = setup();
    const t = await s.send({ type: "AUTOMATION", automationPrompt: '/watch https://example.com/pricing', comment: null });
    expect(t.text).toContain("Standing order **o1** is on");
  });
  it("is checked by the scheduled tick with the app's token, and could-not-see waits", async () => {
    const s = setup({ page: null });
    const t = await s.send(s.mention(waitfor));
    await s.send({ type: "CHAT", text: "/confirm", issue: null }, {}, t);
    const blind = await runTick(fit, "system-token", s.deps, new AbortController().signal);
    expect(blind).toEqual({ items: 1, checked: 1, acted: 0, error: null });
    expect(s.j.moves.length).toBe(0);
    const again = await runTick(fit, "system-token", s.deps, new AbortController().signal);
    expect(again.checked).toBe(0);
    s.advance(31 * 60_000);
    expect((await runTick(fit, "system-token", s.deps, new AbortController().signal)).checked).toBe(1);
  });
  it("stops an order by id", async () => {
    const s = setup();
    const t = await s.send(s.mention(waitfor));
    await s.send({ type: "CHAT", text: "/confirm", issue: null }, {}, t);
    expect((await s.send(s.mention("@UltraPals /stop o1"))).text).toBe("Stopped o1.");
    expect(parseDoc(s.j.props.get(`AW26-11/${ORDERS_PROPERTY}`)).active).toBe(0);
  });
});

describe("share and why", () => {
  it("posts the last answer as the person, with the referee's line, and explains the check", async () => {
    const s = setup();
    await s.send(s.mention("@UltraPals summarize"));
    expect((await s.send({ type: "CHAT", text: "/share", issue: null })).text).toBe("Posted to AW26-11 as a comment.");
    expect(s.j.comments[0]).toMatchObject({ key: "AW26-11", token: "user-token" });
    expect(s.j.comments[0].text).toContain("Referee: all 1 quote was found");
    expect((await s.send({ type: "CHAT", text: "/why", issue: null })).text).toContain('- ✅ found: "Refunds post within 30 days"');
  });
  it("writes share text from the last answer", () => {
    expect(shareText({ request: "q", answer: "a", markdown: "", referee: null, issueKey: "X-1", sources: ["1. T https://t.example"] })).toBe("UltraPals report for: q\n\na\n\nSources:\n1. T https://t.example");
  });
});

describe("kindFor", () => {
  it("tells instant replies, team runs and contests apart before anything runs", () => {
    const base: Invocation = { type: "CHAT", text: "", userAccountId: null, issue: null, comment: null, automationPrompt: null, contextId: null };
    expect(kindFor({ ...base, text: "/help" })).toBe("instant");
    expect(kindFor({ ...base, text: "/waitfor x" })).toBe("instant");
    expect(kindFor({ ...base, text: "/repro" })).toBe("team");
    expect(kindFor({ ...base, text: "/jury ok?" })).toBe("contest");
    expect(kindFor({ ...base, text: "Loop: harden it" })).toBe("contest");
    expect(kindFor({ ...base, text: "what is blocked?" })).toBe("team");
  });
});
