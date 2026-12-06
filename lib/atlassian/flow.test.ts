import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { CEvent } from "@/lib/computer/events";
import { createKeyCache } from "./fit";
import { handleA2A, type HandlerDeps } from "./handler";
import { runJob, type Jira, type JobDeps } from "./run";
import { createTaskStore } from "./tasks";

// The whole chain as Jira drives it: a signed invocation token, the real handler, runner and task store. Only Jira's REST API and the team are fakes.
const APP_UUID = "8db33809-1f32-48bb-8c52-5877dab48107";
const KID = "forge/invocation-token/test";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwks = { keys: [{ ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" }] };
const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
function fit(nowMs: number): string {
  const s = Math.floor(nowMs / 1000);
  const input = `${b64({ alg: "RS256", kid: KID, typ: "JWT" })}.${b64({ iss: "forge/invocation-token", aud: `ari:cloud:ecosystem::app/${APP_UUID}`, iat: s, nbf: s, exp: s + 25, app: { id: `ari:cloud:ecosystem::app/${APP_UUID}`, installationId: "ari:cloud:ecosystem::installation/site-1", apiBaseUrl: "https://api.atlassian.com/ex/jira/d0d52620-3203-4cfa-8db5-f2587155f0dd", environment: { type: "DEVELOPMENT" } } })}`;
  return `${input}.${sign("sha256", Buffer.from(input), privateKey).toString("base64url")}`;
}

function world() {
  let now = Date.UTC(2026, 11, 6, 12);
  let n = 0;
  const store = createTaskStore(() => now, () => `id-${++n}`);
  const props = new Map<string, unknown>();
  const ok = <T,>(data: T) => ({ ok: true as const, data });
  const jira: Jira = {
    getIssue: async (_b, _t, key) => ok({ id: "1", key, summary: "Upgrade the SDK", description: "Blocked until the vendor ships v2.3.0.", status: "Blocked", priority: null, type: "Task", resolution: null, labels: [], components: [], fixVersions: [], assignee: null, reporter: null, created: null, updated: null, due: null, parent: null, comments: [], commentTotal: 0, links: [] }),
    searchIssues: async () => ok([]),
    getTransitions: async () => ok([{ id: "11", name: "Unblock", to: "To Do" }]),
    doTransition: async () => ok(true as const),
    addComment: async () => ok({ id: "c1" }),
    getIssueProperty: async (_b, _t, key, p) => ok(props.get(`${key}/${p}`) ?? null),
    setIssueProperty: async (_b, _t, key, p, v) => (props.set(`${key}/${p}`, v), ok(true as const)),
    myPermissions: async (_b, _t, _k, perms) => ok(Object.fromEntries(perms.map((p) => [p, true]))),
  };
  async function* team(): AsyncGenerator<CEvent> {
    yield { kind: "agent", id: "main", role: "main", title: "UltraPal", state: "running" };
    yield { kind: "answer", delta: 'The item is waiting on the vendor: "Blocked until the vendor ships v2.3.0."' };
    yield { kind: "done", used: [], model: "m · p", ms: 900 };
  }
  const jobDeps: JobDeps = {
    now: () => now,
    jira,
    team: () => ({ sessionId: "s-1", events: team() }),
    contest: () => team(),
    snapshot: async () => ({ ok: true, text: "Release v2.3.0" }),
    admit: () => ({ ok: true, release: () => undefined }),
    limits: { teams: 3, contests: 1, perDay: 60 },
    progressEveryMs: 0,
  };
  const keys = createKeyCache(async () => jwks);
  const deps: HandlerDeps = { appId: () => `ari:cloud:ecosystem::app/${APP_UUID}`, verify: (t, a, ms) => keys.verify(t, a, ms), now: () => now, store, run: (job) => runJob(job, jobDeps, store), allow: () => true, waitMs: 200 };
  const post = (body: unknown) =>
    handleA2A(new Request("https://ultrapals.example/api/atlassian/a2a", { method: "POST", headers: { authorization: `Bearer ${fit(now)}`, "x-forge-oauth-user": "user-tok", "x-forge-oauth-system": "sys-tok", "content-type": "application/json" }, body: JSON.stringify(body) }), deps);
  return { post, props, tick: (ms: number) => (now += ms) };
}

const send = (parts: unknown[], contextId?: string, method = "SendMessage") => ({ jsonrpc: "2.0", id: "1", method, params: { message: { role: "ROLE_USER", messageId: "m", parts, ...(contextId ? { contextId } : {}) } } });
const mention = (body: string) => [{ text: "You were mentioned in a comment." }, { data: { userAccountId: "u1", invocationType: "ISSUE_COMMENT_MENTION", issue: { id: "1", fields: { key: "AW26-11", summary: "Upgrade the SDK" } }, comment: { id: "9", body } } }];
type TaskBody = { result: { task: { id: string; contextId: string; status: { state: string; message: { parts: { text: string }[] } } } } };

describe("a Jira conversation, end to end", () => {
  it("answers a mention with a refereed report over a stream", async () => {
    const w = world();
    const res = await w.post(send(mention("@UltraPals what is this blocked on?"), undefined, "SendStreamingMessage"));
    const events = (await res.text()).split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)) as { result: { task?: { status: { state: string } }; statusUpdate?: { status: { state: string; message: { parts: { text: string }[] } } } } });
    const states = events.map((e) => e.result.task?.status.state ?? e.result.statusUpdate?.status.state);
    expect(states[0]).toBe("TASK_STATE_SUBMITTED");
    expect(states[states.length - 1]).toBe("TASK_STATE_COMPLETED");
    const last = events[events.length - 1].result.statusUpdate?.status.message.parts[0].text ?? "";
    expect(last).toContain("**Referee:** all 1 quote was found in what the team read.");
  });
  it("runs a standing order from mention to dry run to /confirm, then a yes to a second one", async () => {
    const w = world();
    const first = (await (await w.post(send(mention('@UltraPals /waitfor https://example.com/releases shows "v2.3.0" then to To Do')))).json()) as TaskBody;
    expect(first.result.task.status.state).toBe("TASK_STATE_INPUT_REQUIRED");
    const confirmed = (await (await w.post(send([{ text: "/confirm" }], first.result.task.contextId))).json()) as TaskBody;
    expect(confirmed.result.task.id).toBe(first.result.task.id);
    expect(confirmed.result.task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(confirmed.result.task.status.message.parts[0].text).toContain("Standing order **o1** is on for AW26-11.");
    const second = (await (await w.post(send(mention("@UltraPals /watch https://example.com/pricing")))).json()) as TaskBody;
    const yes = (await (await w.post(send([{ text: "yes please" }], second.result.task.contextId))).json()) as TaskBody;
    expect(yes.result.task.status.message.parts[0].text).toContain("Standing order **o2** is on");
    expect((w.props.get("AW26-11/ultrapals-orders") as { orders: unknown[] }).orders.length).toBe(2);
  });
  it("refuses a token signed by anyone else", async () => {
    const forged = await handleA2A(new Request("https://ultrapals.example/api/atlassian/a2a", { method: "POST", headers: { authorization: "Bearer a.b.c" }, body: "{}" }), {
      appId: () => `ari:cloud:ecosystem::app/${APP_UUID}`,
      verify: (t, a, ms) => createKeyCache(async () => jwks).verify(t, a, ms),
      now: Date.now,
      store: createTaskStore(Date.now, () => "x"),
      run: async () => undefined,
      allow: () => true,
    });
    expect(forged.status).toBe(401);
  });
});
