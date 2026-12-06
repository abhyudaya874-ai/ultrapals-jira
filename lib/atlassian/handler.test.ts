import { describe, expect, it } from "vitest";
import type { Fit, FitCheck } from "./fit";
import { handleA2A, handleLifecycle, handleTick, type HandlerDeps } from "./handler";
import type { Job } from "./run";
import { createTaskStore } from "./tasks";

const APP = "ari:cloud:ecosystem::app/8db33809-1f32-48bb-8c52-5877dab48107";
const fitFor = (site: string): Fit => ({ appId: APP, installationId: `ari:cloud:ecosystem::installation/${site}`, apiBaseUrl: "https://api.atlassian.com/ex/jira/d0d52620-3203-4cfa-8db5-f2587155f0dd", cloudId: "d0d52620-3203-4cfa-8db5-f2587155f0dd", environment: "DEVELOPMENT", expMs: 0 });

// The token's text names the site it is for, so tests can act as two different Jira sites.
const verify = async (token: string): Promise<FitCheck> => (token.startsWith("good-") ? { ok: true, fit: fitFor(token.slice(5)) } : { ok: false, reason: "BAD_SIGNATURE" });

function setup(o: { appId?: string | null; run?: (job: Job, d: HandlerDeps) => Promise<void>; allow?: boolean } = {}) {
  let n = 0;
  const store = createTaskStore(() => Date.UTC(2026, 11, 6, 12), () => `id-${++n}`);
  const jobs: Job[] = [];
  const d: HandlerDeps = {
    appId: () => (o.appId === undefined ? APP : o.appId),
    verify,
    now: () => Date.UTC(2026, 11, 6, 12),
    store,
    allow: () => o.allow ?? true,
    run: async (job) => {
      jobs.push(job);
      if (o.run) return o.run(job, d);
      store.update(job.task, "TASK_STATE_COMPLETED", `done: ${job.inv.text}`);
    },
    waitMs: 50,
    pingMs: 10_000,
  };
  const post = (body: unknown, token = "good-siteA", headers: Record<string, string> = {}) =>
    handleA2A(new Request("https://ultrapals.onrender.com/api/atlassian/a2a", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-forge-oauth-user": "user-tok", "x-forge-oauth-system": "sys-tok", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), d);
  return { d, store, jobs, post };
}
const message = (text: string, contextId?: string) => ({ jsonrpc: "2.0", id: "r1", method: "SendMessage", params: { message: { role: "ROLE_USER", parts: [{ text }], messageId: "m1", ...(contextId ? { contextId } : {}) } } });
const call = (method: string, id: string) => ({ jsonrpc: "2.0", id: "r2", method, params: { id } });

async function readStream(res: Response): Promise<unknown[]> {
  const text = await res.text();
  return text.split("\n\n").filter((b) => b.startsWith("data: ")).map((b) => JSON.parse(b.slice(6)));
}

describe("authentication", () => {
  it("is off (404) without an app id, and 401 without a good token", async () => {
    expect((await setup({ appId: null }).post(message("hi"))).status).toBe(404);
    const s = setup();
    expect((await s.post(message("hi"), "")).status).toBe(401);
    const bad = await s.post(message("hi"), "forged");
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: "BAD_SIGNATURE" });
    expect(s.jobs.length).toBe(0);
  });
});

describe("SendMessage", () => {
  it("starts a job with both tokens and answers with the task once it finishes", async () => {
    const s = setup();
    const res = await s.post(message("/help"));
    const body = (await res.json()) as { result: { task: { id: string; contextId: string; status: { state: string; message: { parts: { text: string }[] } } } } };
    expect(body.result.task.status.state).toBe("TASK_STATE_COMPLETED");
    expect(body.result.task.status.message.parts[0].text).toBe("done: /help");
    expect(s.jobs[0]).toMatchObject({ userToken: "user-tok", systemToken: "sys-tok", inv: { type: "CHAT", text: "/help" } });
    expect(body.result.task.contextId).toBe(s.jobs[0].ctx.id);
  });
  it("answers with the working task when the job takes longer, and Jira polls GetTask", async () => {
    const s = setup({ run: async (job, d) => void d.store.update(job.task, "TASK_STATE_WORKING", "Searching…") });
    const body = (await (await s.post(message("research this"))).json()) as { result: { task: { id: string; status: { state: string } } } };
    expect(body.result.task.status.state).toBe("TASK_STATE_WORKING");
    const polled = (await (await s.post(call("GetTask", body.result.task.id))).json()) as { result: { id: string; status: { state: string } } };
    expect(polled.result).toMatchObject({ id: body.result.task.id, status: { state: "TASK_STATE_WORKING" } });
  });
  it("returns the running task for a message in a busy context instead of starting a second one", async () => {
    const s = setup({ run: async (job, d) => void d.store.update(job.task, "TASK_STATE_WORKING", "busy") });
    const first = (await (await s.post(message("one"))).json()) as { result: { task: { id: string; contextId: string } } };
    const second = (await (await s.post(message("two", first.result.task.contextId))).json()) as { result: { task: { id: string } } };
    expect(second.result.task.id).toBe(first.result.task.id);
    expect(s.jobs.length).toBe(1);
  });
  it("continues a task that asked for input, and rejects when the site sends too much", async () => {
    const s = setup({ run: async (job, d) => void d.store.update(job.task, job.inv.text === "/confirm" ? "TASK_STATE_COMPLETED" : "TASK_STATE_INPUT_REQUIRED", job.inv.text) });
    const asked = (await (await s.post(message("/waitfor x"))).json()) as { result: { task: { id: string; contextId: string; status: { state: string } } } };
    expect(asked.result.task.status.state).toBe("TASK_STATE_INPUT_REQUIRED");
    const confirmed = (await (await s.post(message("/confirm", asked.result.task.contextId))).json()) as { result: { task: { id: string; status: { state: string } } } };
    expect(confirmed.result.task).toMatchObject({ id: asked.result.task.id, status: { state: "TASK_STATE_COMPLETED" } });
    const limited = setup({ allow: false });
    const r = (await (await limited.post(message("hi"))).json()) as { result: { task: { status: { state: string } } } };
    expect(r.result.task.status.state).toBe("TASK_STATE_REJECTED");
    expect(limited.jobs.length).toBe(0);
  });
  it("answers JSON-RPC errors for a broken body or an unknown method", async () => {
    const s = setup();
    expect(await (await s.post("{not json")).json()).toMatchObject({ error: { code: -32700 } });
    expect(await (await s.post({ jsonrpc: "2.0", id: 1, method: "Nope" })).json()).toMatchObject({ id: 1, error: { code: -32601 } });
  });
});

describe("GetTask, CancelTask, SubscribeToTask", () => {
  it("hides one site's tasks from another", async () => {
    const s = setup({ run: async (job, d) => void d.store.update(job.task, "TASK_STATE_WORKING", "w") });
    const t = (await (await s.post(message("x"))).json()) as { result: { task: { id: string } } };
    const other = await (await s.post(call("GetTask", t.result.task.id), "good-siteB")).json();
    expect(other).toMatchObject({ error: { code: -32001, data: [{ reason: "TASK_NOT_FOUND" }] } });
  });
  it("cancels a running task once, stops its work, and refuses to cancel or subscribe to it again", async () => {
    const s = setup({ run: async (job, d) => void d.store.update(job.task, "TASK_STATE_WORKING", "w") });
    const t = (await (await s.post(message("x"))).json()) as { result: { task: { id: string } } };
    const canceled = (await (await s.post(call("CancelTask", t.result.task.id))).json()) as { result: { status: { state: string } } };
    expect(canceled.result.status.state).toBe("TASK_STATE_CANCELED");
    expect(s.jobs[0].task.abort.signal.aborted).toBe(true);
    expect(await (await s.post(call("CancelTask", t.result.task.id))).json()).toMatchObject({ error: { code: -32002 } });
    expect(await (await s.post(call("SubscribeToTask", t.result.task.id))).json()).toMatchObject({ error: { code: -32004 } });
  });
});

describe("streaming", () => {
  it("opens with the task, sends each status change and closes at the end", async () => {
    const s = setup({
      run: async (job, d) => {
        d.store.update(job.task, "TASK_STATE_WORKING", "Searching…");
        d.store.update(job.task, "TASK_STATE_COMPLETED", "Answer.");
      },
    });
    const res = await s.post({ ...message("go"), method: "SendStreamingMessage" });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const events = (await readStream(res)) as { id: string; result: { task?: { status: { state: string } }; statusUpdate?: { status: { state: string; message: { parts: { text: string }[] } } } } }[];
    expect(events.map((e) => e.result.task?.status.state ?? e.result.statusUpdate?.status.state)).toEqual(["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_COMPLETED"]);
    expect(events.every((e) => e.id === "r1")).toBe(true);
    expect(events[2].result.statusUpdate?.status.message.parts[0].text).toBe("Answer.");
  });
});

describe("lifecycle and tick", () => {
  const req = (token: string, system?: string) => new Request("https://ultrapals.onrender.com/api/atlassian/tick", { method: "POST", headers: { authorization: `Bearer ${token}`, ...(system ? { "x-forge-oauth-system": system } : {}) }, body: "{}" });
  it("acknowledges a verified lifecycle event and refuses an unverified one", async () => {
    const s = setup();
    expect((await handleLifecycle(req("good-siteA"), s.d)).status).toBe(200);
    expect((await handleLifecycle(req("forged"), s.d)).status).toBe(401);
  });
  it("starts one tick per site at a time, and none without the app's token", async () => {
    const s = setup();
    const running = new Set<string>();
    let release: () => void = () => undefined;
    const ticks: string[] = [];
    const tick = (fit: Fit, token: string) => {
      ticks.push(`${fit.installationId} ${token}`);
      return new Promise<void>((r) => (release = r));
    };
    expect(await (await handleTick(req("good-siteA", "sys"), s.d, tick, running)).json()).toEqual({ ok: true, started: true });
    expect(await (await handleTick(req("good-siteA", "sys"), s.d, tick, running)).json()).toEqual({ ok: true, started: false });
    expect(await (await handleTick(req("good-siteB"), s.d, tick, running)).json()).toEqual({ ok: false, reason: "no app token was sent" });
    expect(ticks).toEqual(["ari:cloud:ecosystem::installation/siteA sys"]);
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(running.size).toBe(0);
  });
});
