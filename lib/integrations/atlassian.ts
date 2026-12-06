import { z } from "zod";
import { FORGE_JWKS_URL, isJiraApiBase } from "@/lib/atlassian/fit";
import { degrade, guard, isOn } from "./registry";
import type { AdapterResult } from "./types";

/**
 * Jira Cloud REST v3, read-only, called as the user who invoked the agent (the `x-forge-oauth-user` token), plus the Forge JWKS.
 * Endpoints: GET /rest/api/3/issue/{key} and POST /rest/api/3/search/jql (developer.atlassian.com/cloud/jira/platform/rest/v3,
 * "Issues" and "Issue search"), both under scope read:jira-work. Every call goes to the FIT's apiBaseUrl, which must be
 * https://api.atlassian.com/ex/jira/<cloudId>; a token is never sent anywhere else, never logged, never part of a reason.
 * The adapter returns snapshots of what Jira says. It never writes to Jira and never decides anything.
 */

const TIMEOUT_MS = 10_000;
const MAX_BODY_CHARS = 3_000_000;
const MAX_COMMENTS = 20;
const MAX_COMMENT_CHARS = 2_000;
const MAX_DESCRIPTION_CHARS = 20_000;

/** Pure. A Jira work item key such as AW26-11. Project keys are upper case and start with a letter. */
export const isIssueKey = (s: string): boolean => /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,9}$/.test(s);
/** Pure. 401 and 403 mean the user token is missing, expired or lacks a scope: the task needs auth, not a retry. */
export const isAuthFailure = (reason: string): boolean => /^atlassian http 40[13]$/.test(reason);

const rec = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const BLOCKS = new Set(["paragraph", "heading", "blockquote", "codeBlock", "panel", "tableRow", "mediaSingle", "mediaGroup", "expand", "nestedExpand", "decisionItem", "taskItem", "listItem"]);

/**
 * Pure. Plain text from an Atlassian Document Format node (descriptions and comment bodies in REST v3). Text, mentions, emoji,
 * links, dates and statuses are kept; media becomes "[attachment]". A plain string is returned as it is. Output stops at maxChars.
 */
export function adfToText(doc: unknown, maxChars = MAX_DESCRIPTION_CHARS): string {
  if (typeof doc === "string") return doc.slice(0, maxChars);
  const out: string[] = [];
  let size = 0;
  const push = (s: string): void => {
    if (size >= maxChars || !s) return;
    out.push(s);
    size += s.length;
  };
  const walk = (n: unknown, depth: number): void => {
    const node = rec(n);
    if (!node || depth > 40 || size >= maxChars) return;
    const type = str(node.type);
    const attrs = rec(node.attrs) ?? {};
    switch (type) {
      case "text":
        return push(str(node.text));
      case "hardBreak":
        return push("\n");
      case "mention":
        return push(str(attrs.text) || "@someone");
      case "emoji":
        return push(str(attrs.text) || str(attrs.shortName));
      case "inlineCard":
      case "blockCard":
      case "embedCard":
        return push(str(attrs.url));
      case "status":
        return push(`[${str(attrs.text)}]`);
      case "date": {
        const ms = Number(str(attrs.timestamp));
        return push(Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : "");
      }
      case "media":
      case "mediaInline":
        return push("[attachment]");
      case "rule":
        return push("\n---\n");
    }
    if (type === "listItem" || type === "taskItem") push("- ");
    for (const child of Array.isArray(node.content) ? node.content : []) walk(child, depth + 1);
    if (type === "tableCell" || type === "tableHeader") push(" | ");
    if (BLOCKS.has(type)) push("\n");
  };
  walk(doc, 0);
  return out
    .join("")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, maxChars);
}

export interface JiraComment {
  id: string;
  author: string;
  created: string | null;
  text: string;
}
export interface JiraLink {
  /** As Jira words it from this work item's side, e.g. "blocks" or "is blocked by". */
  relation: string;
  key: string;
  summary: string;
  status: string | null;
}
export interface JiraIssue {
  id: string;
  key: string;
  summary: string;
  description: string;
  status: string | null;
  priority: string | null;
  type: string | null;
  resolution: string | null;
  labels: string[];
  components: string[];
  fixVersions: string[];
  assignee: string | null;
  reporter: string | null;
  created: string | null;
  updated: string | null;
  due: string | null;
  parent: { key: string; summary: string } | null;
  /** The latest MAX_COMMENTS comments, oldest first. */
  comments: JiraComment[];
  commentTotal: number;
  links: JiraLink[];
}
export interface JiraHit {
  key: string;
  summary: string;
  status: string | null;
  type: string | null;
  assignee: string | null;
  updated: string | null;
}

const name = z.object({ name: z.string() }).nullish().catch(null);
const person = z.object({ displayName: z.string().optional() }).nullish().catch(null);
const when = z.string().nullish().catch(null);
const names = z.array(z.object({ name: z.string() })).catch([]);
const CommentRow = z.object({ id: z.string(), author: person, body: z.unknown(), created: when });
// GET issue returns { comments: [...], total }; the reference example shows a bare array. Both are read.
const Comments = z.union([z.object({ comments: z.array(z.unknown()), total: z.number().optional() }), z.array(z.unknown())]).optional().catch(undefined);
const Linked = z.object({ key: z.string(), fields: z.object({ summary: z.string().optional(), status: name }).optional() });
const Link = z.object({ type: z.object({ inward: z.string(), outward: z.string() }), inwardIssue: Linked.optional(), outwardIssue: Linked.optional() });
const IssueBody = z.object({
  id: z.string(),
  key: z.string(),
  fields: z.object({
    summary: z.string().catch(""),
    description: z.unknown().optional(),
    status: name,
    priority: name,
    issuetype: name,
    resolution: name,
    labels: z.array(z.string()).catch([]),
    components: names,
    fixVersions: names,
    assignee: person,
    reporter: person,
    created: when,
    updated: when,
    duedate: when,
    parent: z.object({ key: z.string(), fields: z.object({ summary: z.string().optional() }).optional() }).nullish().catch(null),
    comment: Comments,
    issuelinks: z.array(z.unknown()).catch([]),
  }),
});

/** Pure. One work item from GET /rest/api/3/issue/{key}, as plain text and names. Null when the body is not an issue. */
export function parseIssue(body: unknown): JiraIssue | null {
  const p = IssueBody.safeParse(body);
  if (!p.success) return null;
  const f = p.data.fields;
  const rawComments = Array.isArray(f.comment) ? f.comment : (f.comment?.comments ?? []);
  const comments = rawComments.flatMap((c) => {
    const r = CommentRow.safeParse(c);
    return r.success ? [{ id: r.data.id, author: r.data.author?.displayName ?? "someone", created: r.data.created ?? null, text: adfToText(r.data.body, MAX_COMMENT_CHARS) }] : [];
  });
  const total = Array.isArray(f.comment) ? f.comment.length : (f.comment?.total ?? rawComments.length);
  const links = f.issuelinks.flatMap((l): JiraLink[] => {
    const r = Link.safeParse(l);
    if (!r.success) return [];
    const other = r.data.outwardIssue ?? r.data.inwardIssue;
    if (!other) return [];
    return [{ relation: r.data.outwardIssue ? r.data.type.outward : r.data.type.inward, key: other.key, summary: other.fields?.summary ?? "", status: other.fields?.status?.name ?? null }];
  });
  return {
    id: p.data.id,
    key: p.data.key,
    summary: f.summary,
    description: adfToText(f.description ?? ""),
    status: f.status?.name ?? null,
    priority: f.priority?.name ?? null,
    type: f.issuetype?.name ?? null,
    resolution: f.resolution?.name ?? null,
    labels: f.labels,
    components: f.components.map((c) => c.name),
    fixVersions: f.fixVersions.map((v) => v.name),
    assignee: f.assignee?.displayName ?? null,
    reporter: f.reporter?.displayName ?? null,
    created: f.created ?? null,
    updated: f.updated ?? null,
    due: f.duedate ?? null,
    parent: f.parent ? { key: f.parent.key, summary: f.parent.fields?.summary ?? "" } : null,
    comments: comments.slice(-MAX_COMMENTS),
    commentTotal: Math.max(total, comments.length),
    links,
  };
}

const Hit = z.object({
  key: z.string(),
  fields: z.object({ summary: z.string().catch(""), status: name, issuetype: name, assignee: person, updated: when }).catch({ summary: "", status: null, issuetype: null, assignee: null, updated: null }),
});
/** Pure. The rows of a POST /rest/api/3/search/jql response; a row that is not an issue is skipped. */
export function parseSearch(body: unknown): JiraHit[] {
  const issues = rec(body)?.issues;
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((i) => {
    const r = Hit.safeParse(i);
    if (!r.success) return [];
    const f = r.data.fields;
    return [{ key: r.data.key, summary: f.summary, status: f.status?.name ?? null, type: f.issuetype?.name ?? null, assignee: f.assignee?.displayName ?? null, updated: f.updated ?? null }];
  });
}

/** Pure. JQL for the other recently updated work items in the same project, newest first. The key is checked, so nothing is injected. */
export function recentInProjectJql(key: string): string | null {
  if (!isIssueKey(key)) return null;
  const project = key.slice(0, key.lastIndexOf("-"));
  return `project = "${project}" AND key != "${key}" ORDER BY updated DESC`;
}

const ISSUE_FIELDS = "summary,description,status,priority,issuetype,labels,components,assignee,reporter,created,updated,duedate,resolution,parent,comment,issuelinks,fixVersions";
const HIT_FIELDS = ["summary", "status", "issuetype", "assignee", "updated"];

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.length > MAX_BODY_CHARS) throw new Error("response too large");
  return JSON.parse(text);
}
const signalFor = (signal?: AbortSignal): AbortSignal => AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]);
const jiraHeaders = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}`, accept: "application/json" });

/** One work item, read as the invoking user. 401/403 come back as `atlassian http 401|403` (see isAuthFailure). */
export async function getIssue(apiBaseUrl: string, userToken: string, key: string, signal?: AbortSignal): Promise<AdapterResult<JiraIssue>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  if (!isJiraApiBase(apiBaseUrl) || !isIssueKey(key) || !userToken) return degrade("atlassian bad request");
  return guard("atlassian", async () => {
    // redirect "error": a token must never follow a redirect to another host
    const res = await fetch(`${apiBaseUrl}/rest/api/3/issue/${encodeURIComponent(key)}?fields=${ISSUE_FIELDS}`, { redirect: "error", signal: signalFor(signal), headers: jiraHeaders(userToken) });
    if (!res.ok) return degrade(`atlassian http ${res.status}`);
    const issue = parseIssue(await readJson(res));
    return issue ? { ok: true, data: issue } : degrade("atlassian unreadable issue");
  });
}

/** Up to `max` work items for a JQL query, read as the invoking user. An empty result is data, not a failure. */
export async function searchIssues(apiBaseUrl: string, userToken: string, jql: string, max = 10, signal?: AbortSignal): Promise<AdapterResult<JiraHit[]>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  if (!isJiraApiBase(apiBaseUrl) || !jql.trim() || jql.length > 2_000 || !userToken) return degrade("atlassian bad request");
  return guard("atlassian", async () => {
    const res = await fetch(`${apiBaseUrl}/rest/api/3/search/jql`, {
      method: "POST",
      redirect: "error",
      signal: signalFor(signal),
      headers: { ...jiraHeaders(userToken), "content-type": "application/json" },
      body: JSON.stringify({ jql, fields: HIT_FIELDS, maxResults: Math.max(1, Math.min(50, Math.trunc(max))) }),
    });
    if (!res.ok) return degrade(`atlassian http ${res.status}`);
    return { ok: true, data: parseSearch(await readJson(res)) };
  });
}

/** Forge's signing keys, as the raw JWKS body. lib/atlassian/fit.ts parses and caches them. */
export async function forgeJwks(signal?: AbortSignal): Promise<AdapterResult<unknown>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  return guard("atlassian", async () => {
    const res = await fetch(FORGE_JWKS_URL, { redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(5_000), ...(signal ? [signal] : [])]), headers: { accept: "application/json" } });
    if (!res.ok) return degrade(`atlassian jwks http ${res.status}`);
    return { ok: true, data: await readJson(res) };
  });
}

// --- writes (scope write:jira-work). Only for what a person asked for: /share, and the consequence of a standing order they confirmed. ---

const PROPERTY_KEY = /^[a-zA-Z0-9._-]{1,255}$/;
/** Set issue property: "The maximum length of the property value is 32768 bytes" (REST v3, Issue properties). */
export const MAX_PROPERTY_BYTES = 32_768;
const MAX_COMMENT_TEXT = 30_000;

export interface AdfDoc {
  type: "doc";
  version: 1;
  content: { type: "paragraph"; content: { type: "text"; text: string }[] }[];
}
/** Pure. Plain text as an Atlassian Document Format body: one paragraph per non-blank line (ADF text nodes may not be empty). */
export function textToAdf(text: string): AdfDoc {
  const lines = text.slice(0, MAX_COMMENT_TEXT).split("\n").map((l) => l.trimEnd()).filter((l) => l.trim().length > 0);
  return { type: "doc", version: 1, content: (lines.length ? lines : ["(empty)"]).map((l) => ({ type: "paragraph", content: [{ type: "text", text: l }] })) };
}

export interface JiraTransition {
  id: string;
  name: string;
  /** The status the transition leads to. */
  to: string;
}
const TransitionRow = z.object({ id: z.string(), name: z.string(), to: z.object({ name: z.string() }) });
/** Pure. The transitions in a GET .../transitions response; Jira lists only those the token's user may perform. */
export function parseTransitions(body: unknown): JiraTransition[] {
  const list = rec(body)?.transitions;
  if (!Array.isArray(list)) return [];
  return list.flatMap((t) => {
    const r = TransitionRow.safeParse(t);
    return r.success ? [{ id: r.data.id, name: r.data.name, to: r.data.to.name }] : [];
  });
}
const sameWords = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
/** Pure. The transition that leads to the named status, or failing that one that is itself named so, ignoring case and spacing. */
export function transitionTo(list: readonly JiraTransition[], status: string): JiraTransition | null {
  return list.find((t) => sameWords(t.to, status)) ?? list.find((t) => sameWords(t.name, status)) ?? null;
}

/** Pure. GET /rest/api/3/mypermissions: which of the asked permissions the token's user has on the item. Missing means no. */
export function parsePermissions(body: unknown, wanted: readonly string[]): Record<string, boolean> {
  const perms = rec(rec(body)?.permissions) ?? {};
  return Object.fromEntries(wanted.map((p) => [p, rec(perms[p])?.havePermission === true]));
}

async function jiraCall(apiBaseUrl: string, token: string, path: string, method: "GET" | "POST" | "PUT", body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(`${apiBaseUrl}${path}`, {
    method,
    redirect: "error",
    signal: signalFor(signal),
    headers: { ...jiraHeaders(token), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const usable = (apiBaseUrl: string, token: string, key: string): boolean => isJiraApiBase(apiBaseUrl) && isIssueKey(key) && !!token;

/** The transitions the token's user may perform on the item now. */
export async function getTransitions(apiBaseUrl: string, token: string, key: string, signal?: AbortSignal): Promise<AdapterResult<JiraTransition[]>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  if (!usable(apiBaseUrl, token, key)) return degrade("atlassian bad request");
  return guard("atlassian", async () => {
    const res = await jiraCall(apiBaseUrl, token, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, "GET", undefined, signal);
    if (!res.ok) return degrade(`atlassian http ${res.status}`);
    return { ok: true, data: parseTransitions(await readJson(res)) };
  });
}

/** Moves the item through one transition (POST .../transitions with { transition: { id } }). */
export async function doTransition(apiBaseUrl: string, token: string, key: string, transitionId: string, signal?: AbortSignal): Promise<AdapterResult<true>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  if (!usable(apiBaseUrl, token, key) || !/^\d{1,12}$/.test(transitionId)) return degrade("atlassian bad request");
  return guard("atlassian", async () => {
    const res = await jiraCall(apiBaseUrl, token, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, "POST", { transition: { id: transitionId } }, signal);
    return res.ok ? { ok: true, data: true } : degrade(`atlassian http ${res.status}`);
  });
}

/** Adds a plain-text comment (POST .../comment with an ADF body). */
export async function addComment(apiBaseUrl: string, token: string, key: string, text: string, signal?: AbortSignal): Promise<AdapterResult<{ id: string }>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  if (!usable(apiBaseUrl, token, key) || !text.trim()) return degrade("atlassian bad request");
  return guard("atlassian", async () => {
    const res = await jiraCall(apiBaseUrl, token, `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, "POST", { body: textToAdf(text) }, signal);
    if (!res.ok) return degrade(`atlassian http ${res.status}`);
    const id = rec(await readJson(res))?.id;
    return { ok: true, data: { id: typeof id === "string" ? id : "" } };
  });
}

/** An issue property's value, or null when the item has none (404). */
export async function getIssueProperty(apiBaseUrl: string, token: string, key: string, property: string, signal?: AbortSignal): Promise<AdapterResult<unknown>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  if (!usable(apiBaseUrl, token, key) || !PROPERTY_KEY.test(property)) return degrade("atlassian bad request");
  return guard("atlassian", async () => {
    const res = await jiraCall(apiBaseUrl, token, `/rest/api/3/issue/${encodeURIComponent(key)}/properties/${property}`, "GET", undefined, signal);
    if (res.status === 404) return { ok: true, data: null };
    if (!res.ok) return degrade(`atlassian http ${res.status}`);
    return { ok: true, data: rec(await readJson(res))?.value ?? null };
  });
}

/** Stores a JSON value on the item (PUT .../properties/{key}); refused before sending when it is over the 32768-byte limit. */
export async function setIssueProperty(apiBaseUrl: string, token: string, key: string, property: string, value: unknown, signal?: AbortSignal): Promise<AdapterResult<true>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  if (!usable(apiBaseUrl, token, key) || !PROPERTY_KEY.test(property)) return degrade("atlassian bad request");
  if (Buffer.byteLength(JSON.stringify(value ?? null), "utf8") > MAX_PROPERTY_BYTES) return degrade("atlassian property too large");
  return guard("atlassian", async () => {
    const res = await jiraCall(apiBaseUrl, token, `/rest/api/3/issue/${encodeURIComponent(key)}/properties/${property}`, "PUT", value, signal);
    return res.ok ? { ok: true, data: true } : degrade(`atlassian http ${res.status}`);
  });
}

/** Which of the named permissions (e.g. ADD_COMMENTS) the token's user has on the item. */
export async function myPermissions(apiBaseUrl: string, token: string, key: string, permissions: readonly string[], signal?: AbortSignal): Promise<AdapterResult<Record<string, boolean>>> {
  if (!isOn("atlassian")) return degrade("atlassian off");
  if (!usable(apiBaseUrl, token, key) || !permissions.length || !permissions.every((p) => /^[A-Z_]{3,60}$/.test(p))) return degrade("atlassian bad request");
  return guard("atlassian", async () => {
    const q = `issueKey=${encodeURIComponent(key)}&permissions=${encodeURIComponent(permissions.join(","))}`;
    const res = await jiraCall(apiBaseUrl, token, `/rest/api/3/mypermissions?${q}`, "GET", undefined, signal);
    if (!res.ok) return degrade(`atlassian http ${res.status}`);
    return { ok: true, data: parsePermissions(await readJson(res), permissions) };
  });
}

/** Pure. JQL for items in the same project whose text shares the summary's most telling words (for /dupes). Null when nothing is usable. */
export function similarJql(key: string, summary: string): string | null {
  if (!isIssueKey(key)) return null;
  const STOP = new Set(["the", "and", "for", "with", "from", "into", "that", "this", "when", "then", "than", "should", "would", "could", "about", "after", "before", "update", "updates", "issue", "task", "work", "item"]);
  const words = [...new Set((summary.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []).filter((w) => !STOP.has(w)))].slice(0, 4);
  if (!words.length) return null;
  const project = key.slice(0, key.lastIndexOf("-"));
  return `project = "${project}" AND key != "${key}" AND text ~ "${words.join(" ")}" ORDER BY updated DESC`;
}
