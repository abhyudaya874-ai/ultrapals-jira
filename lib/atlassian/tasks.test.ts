import { describe, expect, it } from "vitest";
import type { Task } from "./a2a";
import { createTaskStore, remember } from "./tasks";

const A = "ari:cloud:ecosystem::installation/aaaa";
const B = "ari:cloud:ecosystem::installation/bbbb";
const setup = () => {
  let t = Date.UTC(2026, 11, 6, 12);
  let n = 0;
  const clock = { now: () => t, tick: (ms: number) => (t += ms) };
  const store = createTaskStore(clock.now, () => `id-${++n}`);
  return { store, clock };
};

describe("contexts", () => {
  it("creates a context when Jira names none and finds it again by id within the same site", () => {
    const { store } = setup();
    const c = store.openContext(A, null, { userAccountId: "u1", issueKey: "AW26-11" });
    expect(store.openContext(A, c.id, { userAccountId: null, issueKey: null })).toBe(c);
    expect(store.openContext(B, c.id, { userAccountId: "u1", issueKey: null })).not.toBe(c);
  });
  it("adopts a context id this process does not know (after a restart) and refuses another person's context", () => {
    const { store } = setup();
    expect(store.openContext(A, "ctx-from-jira", { userAccountId: "u1", issueKey: null }).id).toBe("ctx-from-jira");
    const other = store.openContext(A, "ctx-from-jira", { userAccountId: "u2", issueKey: null });
    expect(other.id).not.toBe("ctx-from-jira");
    expect(other.userAccountId).toBe("u2");
  });
});

describe("tasks", () => {
  it("keeps one active task per context and frees the context when the task ends", () => {
    const { store } = setup();
    const c = store.openContext(A, null, { userAccountId: "u1", issueKey: null });
    const t = store.start(c, "team", "Starting");
    expect(store.active(c)).toBe(t);
    store.update(t, "TASK_STATE_WORKING", "Searching");
    expect(store.running("team")).toBe(1);
    store.update(t, "TASK_STATE_COMPLETED", "Done");
    expect(store.active(c)).toBeNull();
    expect(store.running()).toBe(0);
  });
  it("never changes a terminal task and tells listeners about every change until the end", () => {
    const { store } = setup();
    const c = store.openContext(A, null, { userAccountId: null, issueKey: null });
    const t = store.start(c, "team", "Starting");
    const seen: Task[] = [];
    store.subscribe(t, (x) => seen.push(x));
    store.update(t, "TASK_STATE_WORKING", "one");
    store.update(t, "TASK_STATE_CANCELED", "Canceled.");
    store.update(t, "TASK_STATE_COMPLETED", "too late");
    expect(seen.map((x) => [x.status.state, x.status.message.parts[0].text])).toEqual([["TASK_STATE_WORKING", "one"], ["TASK_STATE_CANCELED", "Canceled."]]);
    expect(store.task(t).status.state).toBe("TASK_STATE_CANCELED");
    expect(new Set(seen.map((x) => x.status.message.messageId)).size).toBe(2);
  });
  it("shows a task only to the site that started it", () => {
    const { store } = setup();
    const t = store.start(store.openContext(A, null, { userAccountId: null, issueKey: null }), "instant", "x");
    expect(store.get(A, t.id)).toBe(t);
    expect(store.get(B, t.id)).toBeNull();
  });
  it("counts a site's starts over the last day for /budget", () => {
    const { store, clock } = setup();
    const c = store.openContext(A, null, { userAccountId: null, issueKey: null });
    store.update(store.start(c, "contest", "x"), "TASK_STATE_COMPLETED", "ok");
    clock.tick(1_000);
    store.start(c, "team", "y");
    expect(store.startsSince(A, 0)).toBe(2);
    expect(store.startsSince(A, 0, "contest")).toBe(1);
    expect(store.startsSince(B, 0)).toBe(0);
  });
});

describe("sweep", () => {
  it("fails a task stuck for two hours and forgets idle records after four", () => {
    const { store, clock } = setup();
    const c = store.openContext(A, null, { userAccountId: null, issueKey: null });
    const t = store.start(c, "team", "x");
    clock.tick(2 * 3_600_000 + 1);
    store.sweep();
    expect(t.state).toBe("TASK_STATE_FAILED");
    expect(t.abort.signal.aborted).toBe(true);
    clock.tick(4 * 3_600_000 + 1);
    store.sweep();
    expect(store.get(A, t.id)).toBeNull();
    expect(store.openContext(A, c.id, { userAccountId: null, issueKey: null })).not.toBe(c);
  });
});

describe("remember", () => {
  it("keeps the last four exchanges, each clipped", () => {
    let h: ReturnType<typeof remember> = [];
    for (let i = 0; i < 6; i++) h = remember(h, `q${i}`, "a".repeat(2_000));
    expect(h.length).toBe(8);
    expect(h[0]).toEqual({ role: "user", content: "q2" });
    expect(h[1].content.length).toBe(1_500);
  });
});
