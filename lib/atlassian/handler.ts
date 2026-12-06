import { RPC, isTerminal, parseRpc, readInvocation, rpcError, rpcResult, sseData, statusUpdate, type RpcId, type Task } from "./a2a";
import { bearer, type Fit, type FitCheck } from "./fit";
import { kindFor, type Job } from "./run";
import type { TaskRec, TaskStore } from "./tasks";

/**
 * The HTTP side of the Jira agent: /api/atlassian/a2a (JSON-RPC 2.0, A2A 1.0), the lifecycle webhook and the scheduled tick. Every request
 * must carry a Forge Invocation Token addressed to our app; the installation in that token scopes every task and context. Jira's tokens
 * arrive in x-forge-oauth-user and x-forge-oauth-system and are passed to the job, never stored or logged.
 */

export interface HandlerDeps {
  /** The normalized ATLASSIAN_APP_ID, or null when the Jira agent is off. */
  appId(): string | null;
  verify(token: string, appId: string, nowMs: number): Promise<FitCheck>;
  now(): number;
  store: TaskStore;
  run(job: Job): Promise<void>;
  allow(key: string, nowMs: number, limit: number): boolean;
  /** How long a plain SendMessage waits for a quick task to finish before answering with it as it is. */
  waitMs?: number;
  pingMs?: number;
}

const MAX_BODY_CHARS = 1_000_000;
const MESSAGES_PER_MINUTE = 20;
const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { "cache-control": "no-store" } });

/** Checks the invocation token. A failure is a 401 with the reason code only. */
export async function authenticate(req: Request, d: Pick<HandlerDeps, "appId" | "verify" | "now">): Promise<{ ok: true; fit: Fit } | { ok: false; res: Response }> {
  const appId = d.appId();
  if (!appId) return { ok: false, res: new Response("Not found", { status: 404 }) };
  const token = bearer(req.headers.get("authorization"));
  if (!token) return { ok: false, res: json({ error: "NO_TOKEN" }, 401) };
  const check = await d.verify(token, appId, d.now());
  return check.ok ? { ok: true, fit: check.fit } : { ok: false, res: json({ error: check.reason }, 401) };
}

const header = (req: Request, name: string): string | null => {
  const v = req.headers.get(name)?.trim();
  return v ? v : null;
};

/** Waits until the task ends or `ms` pass, whichever comes first. */
function settle(store: TaskStore, rec: TaskRec, ms: number): Promise<void> {
  if (isTerminal(rec.state) || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      off();
      resolve();
    }, ms);
    const off = store.subscribe(rec, (t) => {
      if (!isTerminal(t.status.state)) return;
      clearTimeout(timer);
      off();
      resolve();
    });
  });
}

/** An SSE stream that opens with the task, sends each status change, pings every `pingMs`, and closes at a terminal state. */
function streamTask(store: TaskStore, rec: TaskRec, id: RpcId, pingMs: number, begin?: () => void): Response {
  const enc = new TextEncoder();
  let stop: () => void = () => undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true;
      const send = (s: string): void => {
        if (!open) return;
        try {
          controller.enqueue(enc.encode(s));
        } catch {
          open = false;
        }
      };
      const ping = setInterval(() => send(": ping\n\n"), pingMs);
      const close = (): void => {
        if (!open) return;
        open = false;
        clearInterval(ping);
        off();
        try {
          controller.close();
        } catch {
          // the client already went away
        }
      };
      const off = store.subscribe(rec, (t: Task) => {
        send(sseData(rpcResult(id, statusUpdate(t))));
        if (isTerminal(t.status.state)) close();
      });
      stop = () => {
        open = false;
        clearInterval(ping);
        off();
      };
      send(sseData(rpcResult(id, { task: store.task(rec) })));
      if (isTerminal(rec.state)) close();
      begin?.();
    },
    cancel() {
      // Jira dropped the connection: stop sending, keep working (it may poll GetTask or SubscribeToTask)
      stop();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive" } });
}

export async function handleA2A(req: Request, d: HandlerDeps): Promise<Response> {
  const auth = await authenticate(req, d);
  if (!auth.ok) return auth.res;
  const fit = auth.fit;
  const raw = await req.text().catch(() => "");
  if (raw.length > MAX_BODY_CHARS) return json(rpcError(null, RPC.INVALID_REQUEST, "request too large"), 413);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(rpcError(null, RPC.PARSE, "body is not JSON"));
  }
  const p = parseRpc(body);
  if (!p.ok) return json(rpcError(p.id, p.code, p.message));
  const rpc = p.rpc;
  const { store } = d;

  if (rpc.method === "GetTask" || rpc.method === "CancelTask" || rpc.method === "SubscribeToTask") {
    const rec = store.get(fit.installationId, rpc.taskId);
    if (!rec) return json(rpcError(rpc.id, RPC.TASK_NOT_FOUND, "Task not found", { taskId: rpc.taskId }));
    if (rpc.method === "GetTask") return json(rpcResult(rpc.id, store.task(rec)));
    if (isTerminal(rec.state)) {
      return rpc.method === "CancelTask"
        ? json(rpcError(rpc.id, RPC.TASK_NOT_CANCELABLE, "Task is already finished", { taskId: rpc.taskId }))
        : json(rpcError(rpc.id, RPC.UNSUPPORTED_OPERATION, "Task is already finished", { taskId: rpc.taskId }));
    }
    if (rpc.method === "SubscribeToTask") return streamTask(store, rec, rpc.id, d.pingMs ?? 20_000);
    rec.abort.abort();
    return json(rpcResult(rpc.id, store.update(rec, "TASK_STATE_CANCELED", "Canceled. Anything UltraPals had started was stopped; nothing was changed in Jira.")));
  }

  if (rpc.method !== "SendMessage" && rpc.method !== "SendStreamingMessage") return json(rpcError(rpc.id, RPC.METHOD_NOT_FOUND, "method not supported"));
  const inv = readInvocation(rpc.message);
  const ctx = store.openContext(fit.installationId, inv.contextId, { userAccountId: inv.userAccountId, issueKey: inv.issue?.key ?? null });
  const streaming = rpc.method === "SendStreamingMessage";
  const reply = (rec: TaskRec, begin?: () => void): Response => (streaming ? streamTask(store, rec, rpc.id, d.pingMs ?? 20_000, begin) : json(rpcResult(rpc.id, { task: store.task(rec) })));
  const active = store.active(ctx);
  // a reply to a question UltraPals asked (a /confirm, say) continues that task; a message during a run gets the run as it is
  if (active && active.state !== "TASK_STATE_INPUT_REQUIRED") return reply(active);
  const rec = active ?? store.start(ctx, kindFor(inv), "Starting…");
  if (!d.allow(`atl:${fit.installationId}`, d.now(), MESSAGES_PER_MINUTE)) {
    store.update(rec, "TASK_STATE_REJECTED", "This Jira site sent UltraPals too many requests in the last minute. Try again in a minute.");
    return reply(rec);
  }
  const job: Job = { fit, userToken: header(req, "x-forge-oauth-user"), systemToken: header(req, "x-forge-oauth-system"), inv, ctx, task: rec };
  const start = (): void => {
    d.run(job).catch((e: unknown) => {
      store.update(rec, "TASK_STATE_FAILED", `UltraPals hit an error and stopped: ${e instanceof Error ? e.message.slice(0, 200) : "unknown error"}.`);
    });
  };
  if (streaming) return reply(rec, start);
  start();
  await settle(store, rec, d.waitMs ?? 1_500);
  return reply(rec);
}

/** avi:forge:installed:app and avi:forge:upgraded:app. Nothing is stored about an installation, so a verified event is simply acknowledged. */
export async function handleLifecycle(req: Request, d: Pick<HandlerDeps, "appId" | "verify" | "now">): Promise<Response> {
  const auth = await authenticate(req, d);
  if (!auth.ok) return auth.res;
  await req.text().catch(() => "");
  return json({ ok: true });
}

/**
 * The scheduled trigger (every five minutes per site). Forge waits 5 seconds for an answer, so the checks run after the response; a tick that
 * finds the previous one for the same site still running does nothing. Without the app's own token there is nothing it may do.
 */
export async function handleTick(req: Request, d: Pick<HandlerDeps, "appId" | "verify" | "now">, tick: (fit: Fit, systemToken: string) => Promise<unknown>, running: Set<string>): Promise<Response> {
  const auth = await authenticate(req, d);
  if (!auth.ok) return auth.res;
  const token = header(req, "x-forge-oauth-system");
  if (!token) return json({ ok: false, reason: "no app token was sent" });
  const site = auth.fit.installationId;
  if (running.has(site)) return json({ ok: true, started: false });
  running.add(site);
  void tick(auth.fit, token)
    .catch(() => undefined)
    .finally(() => running.delete(site));
  return json({ ok: true, started: true });
}
