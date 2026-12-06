import { z } from "zod";

/**
 * Pure. The part of A2A 1.0 over JSON-RPC 2.0 that Jira uses to talk to a remote agent
 * (developer.atlassian.com/platform/forge/remote-agents-in-jira, "JSON RPC method reference"). Parsing never throws, and every
 * id and timestamp a builder writes is passed in, so the same input always gives the same output.
 */

export const TASK_STATES = [
  "TASK_STATE_SUBMITTED",
  "TASK_STATE_WORKING",
  "TASK_STATE_INPUT_REQUIRED",
  "TASK_STATE_AUTH_REQUIRED",
  "TASK_STATE_REJECTED",
  "TASK_STATE_COMPLETED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_FAILED",
  "TASK_STATE_UNSPECIFIED",
] as const;
export type TaskState = (typeof TASK_STATES)[number];

const TERMINAL: readonly TaskState[] = ["TASK_STATE_REJECTED", "TASK_STATE_COMPLETED", "TASK_STATE_CANCELED", "TASK_STATE_FAILED"];
/** A terminal task can never change again; a new message in the same context gets a new task. */
export const isTerminal = (s: TaskState): boolean => TERMINAL.includes(s);

/** How Jira invoked the agent, from the data part. A Rovo chat message has no data part, so it is CHAT. */
export const INVOCATION_TYPES = ["ISSUE_ASSIGNMENT", "ISSUE_COMMENT_MENTION", "ISSUE_WORKFLOW_ASSIGNMENT", "ISSUE_MANUAL_TRIGGER", "AUTOMATION"] as const;
export type InvocationType = (typeof INVOCATION_TYPES)[number] | "CHAT";

/** Text parts carry markdown, as in Atlassian's own remote-agent sample. */
export interface TextPart {
  text: string;
  mediaType: "text/markdown";
}
export interface AgentMessage {
  role: "ROLE_AGENT";
  parts: TextPart[];
  messageId: string;
  taskId: string;
  contextId: string;
}
export interface TaskStatus {
  state: TaskState;
  message: AgentMessage;
  timestamp: string;
}
export interface Task {
  id: string;
  contextId: string;
  status: TaskStatus;
}

export type RpcId = string | number;

/** JSON-RPC 2.0 codes plus the three A2A codes Jira supports (each only for the method named in the guide). */
export const RPC = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  TASK_NOT_FOUND: -32001,
  TASK_NOT_CANCELABLE: -32002,
  UNSUPPORTED_OPERATION: -32004,
} as const;
const A2A_REASON: Partial<Record<number, string>> = {
  [RPC.TASK_NOT_FOUND]: "TASK_NOT_FOUND",
  [RPC.TASK_NOT_CANCELABLE]: "TASK_NOT_CANCELABLE",
  [RPC.UNSUPPORTED_OPERATION]: "UNSUPPORTED_OPERATION",
};

/** Jira's own message text is long enough for space instructions plus a description; anything past this is not a person typing. */
const Part = z
  .object({ text: z.string().max(200_000).optional(), data: z.record(z.string(), z.unknown()).optional() })
  .passthrough();
const InMessage = z.object({
  role: z.string().max(40).optional(),
  parts: z.array(Part).max(50),
  messageId: z.string().min(1).max(200),
  contextId: z.string().min(1).max(200).optional(),
  taskId: z.string().min(1).max(200).optional(),
});
export type InMessage = z.infer<typeof InMessage>;

const RpcIdSchema = z.union([z.string().max(200), z.number().int()]);
const Envelope = z.object({ jsonrpc: z.literal("2.0"), id: RpcIdSchema, method: z.string().max(80), params: z.unknown().optional() });

export type Rpc =
  | { method: "SendMessage" | "SendStreamingMessage"; id: RpcId; message: InMessage }
  | { method: "GetTask" | "CancelTask" | "SubscribeToTask"; id: RpcId; taskId: string };
export type ParsedRpc = { ok: true; rpc: Rpc } | { ok: false; id: RpcId | null; code: number; message: string };

const idOf = (body: unknown): RpcId | null => {
  const id = body && typeof body === "object" ? (body as { id?: unknown }).id : undefined;
  return typeof id === "string" || (typeof id === "number" && Number.isInteger(id)) ? id : null;
};

/** Pure. Reads one JSON-RPC request. Anything that is not one of the five methods Jira uses is an error, never a guess. */
export function parseRpc(body: unknown): ParsedRpc {
  const env = Envelope.safeParse(body);
  if (!env.success) return { ok: false, id: idOf(body), code: RPC.INVALID_REQUEST, message: "not a JSON-RPC 2.0 request" };
  const { id, method, params } = env.data;
  switch (method) {
    case "SendMessage":
    case "SendStreamingMessage": {
      const p = z.object({ message: InMessage }).safeParse(params);
      return p.success ? { ok: true, rpc: { method, id, message: p.data.message } } : { ok: false, id, code: RPC.INVALID_PARAMS, message: "params.message is missing or malformed" };
    }
    case "GetTask":
    case "CancelTask":
    case "SubscribeToTask": {
      const p = z.object({ id: z.string().min(1).max(200) }).safeParse(params);
      return p.success ? { ok: true, rpc: { method, id, taskId: p.data.id } } : { ok: false, id, code: RPC.INVALID_PARAMS, message: "params.id is required" };
    }
    default:
      return { ok: false, id, code: RPC.METHOD_NOT_FOUND, message: `method not supported: ${method}` };
  }
}

// Each field is read on its own (`catch`), so one odd value from Jira loses that field, not the whole invocation.
const InvocationData = z.object({
  userAccountId: z.string().max(200).optional().catch(undefined),
  agentAccountId: z.string().max(200).optional().catch(undefined),
  invocationType: z.enum(INVOCATION_TYPES).optional().catch(undefined),
  issue: z
    .object({
      id: z.string().max(40),
      fields: z.object({ key: z.string().max(60), summary: z.string().max(4000).optional(), description: z.string().max(200_000).nullable().optional() }),
    })
    .optional()
    .catch(undefined),
  comment: z.object({ id: z.string().max(40), body: z.string().max(200_000) }).optional().catch(undefined),
  automation: z.object({ prompt: z.string().max(40_000).nullable().optional() }).optional().catch(undefined),
});

export interface Invocation {
  type: InvocationType;
  /** Every text part, joined: Jira's instruction, space instructions, relevant resources, or the person's chat message. */
  text: string;
  userAccountId: string | null;
  issue: { id: string; key: string; summary: string; description: string } | null;
  comment: { id: string; body: string } | null;
  automationPrompt: string | null;
  /** Absent on a new assignment, mention or chat; present on a follow-up in the same chat. */
  contextId: string | null;
}

/** Pure. What Jira sent, in one shape for every invocation type. */
export function readInvocation(m: InMessage): Invocation {
  const text = m.parts
    .map((p) => (typeof p.text === "string" ? p.text.trim() : ""))
    .filter((t) => t.length > 0)
    .join("\n\n");
  const raw = m.parts.find((p) => p.data !== undefined)?.data;
  const parsed = raw ? InvocationData.safeParse(raw) : null;
  const d = parsed?.success ? parsed.data : null;
  const issue = d?.issue ? { id: d.issue.id, key: d.issue.fields.key, summary: d.issue.fields.summary ?? "", description: d.issue.fields.description ?? "" } : null;
  const prompt = d?.automation?.prompt?.trim();
  return {
    type: d?.invocationType ?? "CHAT",
    text,
    userAccountId: d?.userAccountId ?? null,
    issue,
    comment: d?.comment ?? null,
    automationPrompt: prompt ? prompt : null,
    contextId: m.contextId ?? null,
  };
}

/** Longest message text sent back. A Battle report with its tool calls collapsed fits well inside this. */
export const MAX_MESSAGE_CHARS = 30_000;
const clip = (s: string): string => (s.length <= MAX_MESSAGE_CHARS ? s : `${s.slice(0, MAX_MESSAGE_CHARS - 60)}\n\n…(shortened to fit the message)`);

export function agentMessage(text: string, ids: { taskId: string; contextId: string; messageId: string }): AgentMessage {
  return { role: "ROLE_AGENT", parts: [{ text: clip(text), mediaType: "text/markdown" }], messageId: ids.messageId, taskId: ids.taskId, contextId: ids.contextId };
}

/** Pure. The task object Jira reads from SendMessage, GetTask, CancelTask and the first event of a stream. */
export function taskObject(t: { id: string; contextId: string; state: TaskState; text: string; messageId: string; atMs: number }): Task {
  return {
    id: t.id,
    contextId: t.contextId,
    status: { state: t.state, message: agentMessage(t.text, { taskId: t.id, contextId: t.contextId, messageId: t.messageId }), timestamp: new Date(t.atMs).toISOString() },
  };
}

/** Pure. A stream event that moves the task to its current status. */
export const statusUpdate = (task: Task): { statusUpdate: { taskId: string; contextId: string; status: TaskStatus } } => ({
  statusUpdate: { taskId: task.id, contextId: task.contextId, status: task.status },
});

export const rpcResult = (id: RpcId | null, result: unknown): { jsonrpc: "2.0"; id: RpcId | null; result: unknown } => ({ jsonrpc: "2.0", id, result });

export interface RpcError {
  jsonrpc: "2.0";
  id: RpcId | null;
  error: { code: number; message: string; data?: { "@type": string; reason: string; domain: string; metadata: Record<string, string> }[] };
}
/** Pure. A2A 1.0 errors carry a google.rpc.ErrorInfo in `error.data`; plain JSON-RPC errors do not. */
export function rpcError(id: RpcId | null, code: number, message: string, metadata: Record<string, string> = {}): RpcError {
  const reason = A2A_REASON[code];
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(reason ? { data: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "a2a-protocol.org", metadata }] } : {}) },
  };
}

/** Pure. One server-sent event carrying one JSON-RPC response. */
export const sseData = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;
