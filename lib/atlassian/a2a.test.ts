import { describe, expect, it } from "vitest";
import { RPC, isTerminal, parseRpc, readInvocation, rpcError, rpcResult, sseData, statusUpdate, taskObject, type InMessage } from "./a2a";

// The assignment request from the Jira remote-agent guide, verbatim in shape. Built by helpers so each test can vary one part.
const assignmentData = {
  userAccountId: "22222",
  agentAccountId: "11111",
  invocationType: "ISSUE_ASSIGNMENT",
  issue: { id: "21930", fields: { key: "AW26-11", summary: "QA checkout flow updates", description: "Perform a comprehensive QA review..." } },
};
const instruction = { text: 'Space Instructions:\nBe concise and cite Jira evidence.\n\nYou have been assigned to a work item "QA checkout flow updates".' };
const send = (parts: unknown[], message: Record<string, unknown> = {}): Record<string, unknown> => ({
  jsonrpc: "2.0",
  id: "03fbd406-dc47-472d-9c5c-03b6f2716fce",
  method: "SendMessage",
  params: { message: { role: "ROLE_USER", parts, messageId: "a198b5e2-342b-4159-b9e0-c063ba627a4c", ...message } },
});
const assignment = send([instruction, { data: assignmentData }]);

const messageOf = (body: unknown): InMessage => {
  const p = parseRpc(body);
  if (!p.ok || (p.rpc.method !== "SendMessage" && p.rpc.method !== "SendStreamingMessage")) throw new Error("not a message");
  return p.rpc.message;
};

describe("parseRpc", () => {
  it("reads the guide's assignment message", () => {
    const p = parseRpc(assignment);
    expect(p.ok).toBe(true);
    if (p.ok) expect(p.rpc.method).toBe("SendMessage");
  });
  it.each(["GetTask", "CancelTask", "SubscribeToTask"])("reads %s with a task id", (method) => {
    const p = parseRpc({ jsonrpc: "2.0", id: 7, method, params: { id: "task-1" } });
    expect(p).toEqual({ ok: true, rpc: { method, id: 7, taskId: "task-1" } });
  });
  it("reads a streaming message the same way as a plain one", () => {
    const p = parseRpc({ ...assignment, method: "SendStreamingMessage" });
    expect(p.ok && p.rpc.method).toBe("SendStreamingMessage");
  });
  it.each([
    [null, RPC.INVALID_REQUEST],
    [{ jsonrpc: "1.0", id: 1, method: "GetTask" }, RPC.INVALID_REQUEST],
    [{ jsonrpc: "2.0", id: 1, method: "DeleteEverything", params: {} }, RPC.METHOD_NOT_FOUND],
    [{ jsonrpc: "2.0", id: 1, method: "GetTask", params: {} }, RPC.INVALID_PARAMS],
    [{ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message: { parts: [] } } }, RPC.INVALID_PARAMS],
  ])("refuses %j with code %i", (body, code) => {
    const p = parseRpc(body);
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.code).toBe(code);
  });
  it("keeps the request id on an error when it can read one", () => {
    const p = parseRpc({ jsonrpc: "2.0", id: "abc", method: "Nope" });
    expect(!p.ok && p.id).toBe("abc");
  });
});

describe("readInvocation", () => {
  it("reads an assignment: type, user, work item and the instruction text", () => {
    const inv = readInvocation(messageOf(assignment));
    expect(inv.type).toBe("ISSUE_ASSIGNMENT");
    expect(inv.userAccountId).toBe("22222");
    expect(inv.issue).toEqual({ id: "21930", key: "AW26-11", summary: "QA checkout flow updates", description: "Perform a comprehensive QA review..." });
    expect(inv.text).toContain("You have been assigned");
    expect(inv.contextId).toBeNull();
  });
  it("reads a comment mention's body", () => {
    const m = send([instruction, { data: { ...assignmentData, invocationType: "ISSUE_COMMENT_MENTION", comment: { id: "91283", body: "Please review the checkout error log." } } }]);
    const inv = readInvocation(messageOf(m));
    expect(inv.type).toBe("ISSUE_COMMENT_MENTION");
    expect(inv.comment).toEqual({ id: "91283", body: "Please review the checkout error log." });
  });
  it("reads an automation prompt and drops a blank one", () => {
    const withPrompt = send([{ text: "Automation." }, { data: { invocationType: "AUTOMATION", automation: { prompt: "  Summarize the failures. " } } }]);
    expect(readInvocation(messageOf(withPrompt)).automationPrompt).toBe("Summarize the failures.");
    const blank = send([{ text: "Automation." }, { data: { invocationType: "AUTOMATION", automation: { prompt: "   " } } }]);
    expect(readInvocation(messageOf(blank)).automationPrompt).toBeNull();
  });
  it("treats a single text part as a Rovo chat message and keeps its context id", () => {
    const chat = send([{ text: "Open the pod bay doors." }], { contextId: "ctx-1", messageId: "m2" });
    const inv = readInvocation(messageOf(chat));
    expect(inv).toMatchObject({ type: "CHAT", text: "Open the pod bay doors.", contextId: "ctx-1", issue: null, comment: null });
  });
  it("loses only the odd field when Jira sends an unknown invocation type", () => {
    const m = send([instruction, { data: { ...assignmentData, invocationType: "SOMETHING_NEW" } }]);
    const inv = readInvocation(messageOf(m));
    expect(inv.type).toBe("CHAT");
    expect(inv.issue?.key).toBe("AW26-11");
  });
});

describe("builders", () => {
  const task = taskObject({ id: "t1", contextId: "c1", state: "TASK_STATE_WORKING", text: "Working", messageId: "m1", atMs: Date.UTC(2026, 11, 6, 12) });
  it("writes the task shape from the guide, with a markdown text part", () => {
    expect(task).toEqual({
      id: "t1",
      contextId: "c1",
      status: {
        state: "TASK_STATE_WORKING",
        message: { role: "ROLE_AGENT", parts: [{ text: "Working", mediaType: "text/markdown" }], messageId: "m1", taskId: "t1", contextId: "c1" },
        timestamp: "2026-12-06T12:00:00.000Z",
      },
    });
  });
  it("wraps a status for the stream", () => {
    expect(statusUpdate(task)).toEqual({ statusUpdate: { taskId: "t1", contextId: "c1", status: task.status } });
  });
  it("adds ErrorInfo only to the A2A codes", () => {
    const notFound = rpcError("1", RPC.TASK_NOT_FOUND, "Task not found", { taskId: "task-123" });
    expect(notFound.error.data?.[0]).toEqual({ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "TASK_NOT_FOUND", domain: "a2a-protocol.org", metadata: { taskId: "task-123" } });
    expect(rpcError(1, RPC.METHOD_NOT_FOUND, "no").error.data).toBeUndefined();
  });
  it("frames one SSE event per JSON-RPC response", () => {
    expect(sseData(rpcResult("1", { task }))).toBe(`data: ${JSON.stringify({ jsonrpc: "2.0", id: "1", result: { task } })}\n\n`);
  });
  it("shortens a message that would not fit", () => {
    const long = taskObject({ id: "t", contextId: "c", state: "TASK_STATE_COMPLETED", text: "x".repeat(40_000), messageId: "m", atMs: 0 });
    expect(long.status.message.parts[0].text.length).toBeLessThanOrEqual(30_000);
  });
  it("knows the terminal states", () => {
    expect(["TASK_STATE_COMPLETED", "TASK_STATE_FAILED", "TASK_STATE_CANCELED", "TASK_STATE_REJECTED"].every((s) => isTerminal(s as never))).toBe(true);
    expect(isTerminal("TASK_STATE_WORKING")).toBe(false);
    expect(isTerminal("TASK_STATE_INPUT_REQUIRED")).toBe(false);
  });
});
