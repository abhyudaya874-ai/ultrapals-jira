import { isTerminal, taskObject, type Task, type TaskState } from "./a2a";
import type { Draft } from "./orders";
import type { RefereeReport } from "./referee";

/**
 * Jira's tasks and contexts, in this process's memory. Everything is keyed by the installation from the verified invocation token, so
 * one Jira site can never read, poll or cancel another site's tasks. A context holds at most one active task (Jira's "single active task
 * per context" rule); it remembers the last answer for /why and /share, and a standing order waiting for /confirm.
 * No token is ever stored here: tokens live only inside the job that received them. Records expire after `ttlMs` without use (4 hours,
 * the longest a Jira user token lives), and a task left running for `stuckMs` is failed by the sweep.
 */

export type TaskKind = "instant" | "team" | "contest" | "orders";
export interface TaskRec {
  id: string;
  contextId: string;
  installationId: string;
  kind: TaskKind;
  state: TaskState;
  text: string;
  messageId: string;
  atMs: number;
  createdMs: number;
  abort: AbortController;
  listeners: Set<(t: Task) => void>;
}
export interface Pending {
  draft: Draft;
  issueKey: string;
  apiBaseUrl: string;
  /** The words shown in the dry run, repeated when it is confirmed. */
  describe: string;
}
export interface LastAnswer {
  request: string;
  answer: string;
  markdown: string;
  referee: RefereeReport | null;
  issueKey: string | null;
  /** "n. title url" for each numbered source the answer could cite, for /share. */
  sources: string[];
}
export interface ContextRec {
  id: string;
  installationId: string;
  userAccountId: string | null;
  issueKey: string | null;
  /** The UltraPals session (its cloud computer and chat history) that follow-ups in this context continue. */
  sessionId: string | null;
  activeTaskId: string | null;
  last: LastAnswer | null;
  pending: Pending | null;
  history: { role: "user" | "assistant"; content: string }[];
  lastUsedMs: number;
}

export interface TaskStore {
  /** The context Jira named (or a new one when it named none, or one this process no longer knows). */
  openContext(installationId: string, contextId: string | null, init: { userAccountId: string | null; issueKey: string | null }): ContextRec;
  active(ctx: ContextRec): TaskRec | null;
  start(ctx: ContextRec, kind: TaskKind, text: string): TaskRec;
  get(installationId: string, taskId: string): TaskRec | null;
  contextOf(rec: TaskRec): ContextRec | null;
  /** Moves a task to a new state and message and tells its listeners. A terminal task never changes again. */
  update(rec: TaskRec, state: TaskState, text: string): Task;
  subscribe(rec: TaskRec, fn: (t: Task) => void): () => void;
  task(rec: TaskRec): Task;
  running(kind?: TaskKind): number;
  /** Tasks this installation started since `sinceMs` (for /budget). */
  startsSince(installationId: string, sinceMs: number, kind?: TaskKind): number;
  sweep(): void;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_HISTORY = 8;

export function createTaskStore(now: () => number, newId: () => string, ttlMs = 4 * HOUR, stuckMs = 2 * HOUR): TaskStore {
  const tasks = new Map<string, TaskRec>();
  const contexts = new Map<string, ContextRec>();
  const starts = new Map<string, { ms: number; kind: TaskKind }[]>();
  const k = (installationId: string, id: string): string => `${installationId}\n${id}`;
  const toTask = (r: TaskRec): Task => taskObject({ id: r.id, contextId: r.contextId, state: r.state, text: r.text, messageId: r.messageId, atMs: r.atMs });

  const store: TaskStore = {
    openContext(installationId, contextId, init) {
      store.sweep();
      const found = contextId ? contexts.get(k(installationId, contextId)) : undefined;
      // a context is private to one person: a different user id on a known context starts a new one instead of reading the old
      const sameUser = !found || !found.userAccountId || !init.userAccountId || found.userAccountId === init.userAccountId;
      if (found && sameUser) {
        found.lastUsedMs = now();
        if (init.issueKey) found.issueKey = init.issueKey;
        return found;
      }
      const id = contextId && !found ? contextId : newId();
      const ctx: ContextRec = { id, installationId, userAccountId: init.userAccountId, issueKey: init.issueKey, sessionId: null, activeTaskId: null, last: null, pending: null, history: [], lastUsedMs: now() };
      contexts.set(k(installationId, id), ctx);
      return ctx;
    },
    active(ctx) {
      const r = ctx.activeTaskId ? tasks.get(k(ctx.installationId, ctx.activeTaskId)) : undefined;
      return r && !isTerminal(r.state) ? r : null;
    },
    start(ctx, kind, text) {
      const t = now();
      const rec: TaskRec = { id: newId(), contextId: ctx.id, installationId: ctx.installationId, kind, state: "TASK_STATE_SUBMITTED", text, messageId: newId(), atMs: t, createdMs: t, abort: new AbortController(), listeners: new Set() };
      tasks.set(k(ctx.installationId, rec.id), rec);
      ctx.activeTaskId = rec.id;
      ctx.lastUsedMs = t;
      const list = (starts.get(ctx.installationId) ?? []).filter((s) => t - s.ms < DAY);
      list.push({ ms: t, kind });
      starts.set(ctx.installationId, list);
      return rec;
    },
    get(installationId, taskId) {
      return tasks.get(k(installationId, taskId)) ?? null;
    },
    contextOf(rec) {
      return contexts.get(k(rec.installationId, rec.contextId)) ?? null;
    },
    update(rec, state, text) {
      if (isTerminal(rec.state)) return toTask(rec);
      rec.state = state;
      rec.text = text;
      rec.atMs = now();
      rec.messageId = newId();
      const ctx = store.contextOf(rec);
      if (ctx) {
        ctx.lastUsedMs = rec.atMs;
        if (isTerminal(state) && ctx.activeTaskId === rec.id) ctx.activeTaskId = null;
      }
      const t = toTask(rec);
      for (const fn of [...rec.listeners]) fn(t);
      if (isTerminal(state)) rec.listeners.clear();
      return t;
    },
    subscribe(rec, fn) {
      rec.listeners.add(fn);
      return () => rec.listeners.delete(fn);
    },
    task: toTask,
    running(kind) {
      let n = 0;
      for (const r of tasks.values()) if (!isTerminal(r.state) && (kind === undefined || r.kind === kind)) n++;
      return n;
    },
    startsSince(installationId, sinceMs, kind) {
      return (starts.get(installationId) ?? []).filter((s) => s.ms >= sinceMs && (kind === undefined || s.kind === kind)).length;
    },
    sweep() {
      const t = now();
      for (const [key, r] of tasks) {
        if (!isTerminal(r.state) && t - r.createdMs > stuckMs) {
          r.abort.abort();
          store.update(r, "TASK_STATE_FAILED", "UltraPals stopped this task: it ran far longer than any task should.");
        }
        if (isTerminal(r.state) && t - r.atMs > ttlMs) tasks.delete(key);
      }
      for (const [key, c] of contexts) if (t - c.lastUsedMs > ttlMs && !store.active(c)) contexts.delete(key);
    },
  };
  return store;
}

/** Pure. Adds one exchange to a context's short memory, newest last, each turn clipped. */
export function remember(history: ContextRec["history"], request: string, answer: string): ContextRec["history"] {
  return [...history, { role: "user" as const, content: request.slice(0, 1_500) }, { role: "assistant" as const, content: answer.slice(0, 1_500) }].slice(-MAX_HISTORY);
}
