import type { CEvent } from "@/lib/computer/events";
import { isAuthFailure, recentInProjectJql, similarJql, transitionTo, type JiraHit, type JiraIssue, type JiraTransition } from "@/lib/integrations/atlassian";
import type { AdapterResult } from "@/lib/integrations/types";
import type { Invocation } from "./a2a";
import { firstTask, firstUrl, helpText, readCommand, type CommandSpec, type LevelName, type Options, type Tool } from "./commands";
import type { Fit } from "./fit";
import { ORDERS_JQL, ORDERS_PROPERTY, addOrder, checkOrder, describeDraft, describeOrders, isDue, orderComment, parseDoc, parseWaitfor, parseWatch, putOrder, stopOrder, REASON_WORDS, type CheckResult, type Order, type OrdersDoc, type Snapshot } from "./orders";
import { CONTEST_CAP, chooseMode, contestScenario, formatJiraContext, framePrompt, issueKeysIn, pickPlaybooks, requestText, type JiraContext } from "./playbooks";
import { referee, refereeDetail, refereeLine } from "./referee";
import { applyEvent, evidenceOf, finalMarkdown, newLog, progressLine, type RunLog } from "./render";
import { remember, type ContextRec, type LastAnswer, type TaskKind, type TaskRec, type TaskStore } from "./tasks";

/**
 * One Jira request, start to finish. Code reads the slash command (or, without one, the mode and likely playbooks), gathers the work item
 * as the person who asked, hands the work to UltraPals, and has the referee check the answer before it is shown. Standing orders are
 * parsed, permission-checked with the person's own token, shown as a dry run, and only started on /confirm.
 * Every outside effect (Jira, the team, the page reader, the ceilings, the clock) comes in through JobDeps, so this file is tested without
 * a network. Tokens are used here and never stored, logged or put into a message.
 */

export interface Jira {
  getIssue(base: string, token: string, key: string, signal?: AbortSignal): Promise<AdapterResult<JiraIssue>>;
  searchIssues(base: string, token: string, jql: string, max?: number, signal?: AbortSignal): Promise<AdapterResult<JiraHit[]>>;
  getTransitions(base: string, token: string, key: string, signal?: AbortSignal): Promise<AdapterResult<JiraTransition[]>>;
  doTransition(base: string, token: string, key: string, transitionId: string, signal?: AbortSignal): Promise<AdapterResult<true>>;
  addComment(base: string, token: string, key: string, text: string, signal?: AbortSignal): Promise<AdapterResult<{ id: string }>>;
  getIssueProperty(base: string, token: string, key: string, property: string, signal?: AbortSignal): Promise<AdapterResult<unknown>>;
  setIssueProperty(base: string, token: string, key: string, property: string, value: unknown, signal?: AbortSignal): Promise<AdapterResult<true>>;
  myPermissions(base: string, token: string, key: string, permissions: readonly string[], signal?: AbortSignal): Promise<AdapterResult<Record<string, boolean>>>;
}
export interface TeamRun {
  prompt: string;
  pageContext: string;
  deny: string[];
  first: { agent: Tool; task: string } | null;
  level: LevelName | null;
  /** The session a follow-up continues; null starts a new one. */
  sessionId: string | null;
  history: ContextRec["history"];
}
export interface ContestRun {
  scenario: string;
  mode: "battle" | "loop";
  n: number;
  level: LevelName | null;
}
export type Admission = { ok: true; release: () => void } | { ok: false; why: string };
export interface JobDeps {
  now(): number;
  jira: Jira;
  team(run: TeamRun, signal: AbortSignal): { sessionId: string; events: AsyncGenerator<CEvent> };
  contest(run: ContestRun, signal: AbortSignal): AsyncGenerator<CEvent>;
  snapshot(url: string, signal: AbortSignal): Promise<Snapshot>;
  admit(kind: "team" | "contest", installationId: string): Admission;
  limits: { teams: number; contests: number; perDay: number };
  progressEveryMs?: number;
  timeoutMs?: number;
}
export interface Job {
  fit: Fit;
  userToken: string | null;
  systemToken: string | null;
  inv: Invocation;
  ctx: ContextRec;
  task: TaskRec;
}

const ALWAYS_DENIED = ["promise", "rival", "situation", "automate"];
const DAY = 86_400_000;

/** Pure. What a request will cost, decided before it runs: replies and orders are instant, a contest holds several cloud computers. */
export function kindFor(inv: Invocation): TaskKind {
  const request = requestText(inv);
  const read = readCommand(request);
  if (read.kind === "command") return read.spec.kind === "contest" ? "contest" : read.spec.kind === "team" ? "team" : "instant";
  if (read.kind !== "none") return "instant";
  return chooseMode([request, inv.text]).kind === "chat" ? "team" : "contest";
}

const usageOf = (spec: CommandSpec): string => `Usage: \`/${spec.name}${spec.usage ? ` ${spec.usage}` : ""}\`\nExample: \`${spec.example}\``;
const authText = (key: string | null, reason: string): string =>
  `UltraPals could not use your Jira access${key ? ` for ${key}` : ""} (${reason.replace(/^atlassian /, "")}). If the app was just installed or upgraded, a Jira admin may need to approve its new permissions.`;

export async function runJob(job: Job, deps: JobDeps, store: TaskStore): Promise<void> {
  const { inv, ctx, task } = job;
  const say = (state: Parameters<TaskStore["update"]>[1], text: string): void => void store.update(task, state, text);
  const done = (text: string): void => say("TASK_STATE_COMPLETED", text);
  const signal = AbortSignal.any([task.abort.signal, AbortSignal.timeout(deps.timeoutMs ?? 14 * 60_000)]);
  try {
    const request = requestText(inv);
    const read = readCommand(request);
    const key = inv.issue?.key ?? ctx.issueKey ?? issueKeysIn(request, 1)[0] ?? null;
    if (key) ctx.issueKey = key;
    // a plain "yes" or "no" answers the dry run UltraPals just showed, the same as /confirm or /cancel
    if (ctx.pending && read.kind === "none") {
      const words = request.trim().toLowerCase();
      if (/^(yes|yep|ok|okay|sure|confirm(ed)?|go( ahead)?|start( it)?|do it)\b/.test(words)) return done(await confirmOrder(job, deps, signal));
      if (/^(no|nope|cancel|drop( it)?|don't)\b/.test(words)) {
        ctx.pending = null;
        return done("Dropped. Nothing was started.");
      }
    }
    if (read.kind === "unknown") return done(`I don't know /${read.typed}.${read.suggestion ? ` Did you mean **/${read.suggestion}**?` : ""} Type /help for the list.`);
    if (read.kind === "soon") return done(`/${read.name} is coming soon: ${read.summary}.\n\nType /help for what works today.`);
    const command = read.kind === "command" ? read : null;
    if (command) {
      const { spec, arg, options } = command;
      switch (spec.name) {
        case "help":
          return done(helpText(arg));
        case "why":
          return done(ctx.last?.referee ? refereeDetail(ctx.last.referee) : "There is no earlier answer in this conversation to check.");
        case "budget":
          return done(budgetText(store, job.fit.installationId, deps));
        case "cancel": {
          const had = ctx.pending;
          ctx.pending = null;
          return done(had ? "Dropped. Nothing was started." : "Nothing was waiting for /confirm.");
        }
        case "confirm":
          return done(await confirmOrder(job, deps, signal));
        case "share":
          return done(await share(job, deps, signal));
        case "orders":
          return done(await ordersCommand(job, deps, "orders", arg, key, signal));
        case "stop":
          return done(await ordersCommand(job, deps, "stop", arg, key, signal));
        case "check":
          return done(await ordersCommand(job, deps, "check", arg, key, signal));
      }
      if (spec.kind === "order") return await draftOrder(job, deps, store, spec, arg, options, key, signal);
    }
    if (!job.userToken) return say("TASK_STATE_AUTH_REQUIRED", authText(key, "no user token was sent"));
    say("TASK_STATE_WORKING", key ? `Reading ${key}…` : "Getting started…");
    const spec = command?.spec ?? null;
    const gathered = await gather(job, deps, key, request, spec?.kind === "team" && !!spec.similar, signal);
    if ("auth" in gathered) return say("TASK_STATE_AUTH_REQUIRED", gathered.auth);
    const jctx = gathered.ctx;
    const evidence = [request, inv.text, formatJiraContext(jctx, inv, 50_000)];
    const allowedKeys = [...issueKeysIn(`${request}\n${inv.text}`, 20), ...(key ? [key] : [])];
    const level = command?.options.level ?? null;

    if (spec?.kind === "contest" || (!spec && chooseMode([request, inv.text]).kind !== "chat")) {
      const auto = chooseMode([request, inv.text]);
      const mode = spec?.kind === "contest" ? spec.mode : auto.kind === "loop" ? "loop" : "battle";
      const asked = command?.options.teams ?? command?.options.rounds;
      const n = Math.max(2, Math.min(CONTEST_CAP, asked ?? (spec?.kind === "contest" ? spec.n : auto.kind !== "chat" ? auto.n : 3)));
      const question = spec?.kind === "contest" ? spec.frame(command?.arg.trim() || jctx.primary?.summary || inv.issue?.summary || request) : request;
      const admitted = deps.admit("contest", job.fit.installationId);
      if (!admitted.ok) return say("TASK_STATE_REJECTED", admitted.why);
      try {
        const log = newLog(deps.now());
        say("TASK_STATE_WORKING", `${mode === "battle" ? "Battle" : "Loop"}: choosing ${n} ${mode === "battle" ? "teams and their positions" : "scenarios"}…`);
        await follow(deps.contest({ scenario: contestScenario({ request: question, ctx: jctx, inv }), mode, n, level }, signal), log, deps, say);
        return finish(job, store, log, request, key, evidence, allowedKeys);
      } finally {
        admitted.release();
      }
    }

    const team = spec?.kind === "team" ? spec : null;
    const arg = command?.arg ?? "";
    const url = team?.needsUrl ? (firstUrl(arg) ?? firstUrl(jctx.primary?.description ?? inv.issue?.description ?? "")) : null;
    if (team?.needsUrl && !url) return done(`/${team.name} needs a page to open, and the work item does not name one.\n\n${usageOf(team)}`);
    if (team?.needsArg && !arg.trim()) return done(`/${team.name} needs more after it.\n\n${usageOf(team)}`);
    const admitted = deps.admit("team", job.fit.installationId);
    if (!admitted.ok) return say("TASK_STATE_REJECTED", admitted.why);
    try {
      const deny = [...ALWAYS_DENIED, ...(team?.deny ?? [])];
      const first = team?.first && (arg.trim() || url) && !deny.includes(team.first) ? { agent: team.first, task: firstTask(team, arg, url) } : null;
      const prompt = framePrompt({ inv, request, key, picked: team ? [] : pickPlaybooks(request), ...(team ? { command: { name: team.name, how: team.how, arg, denied: team.deny ?? [] } } : {}) });
      const log = newLog(deps.now());
      say("TASK_STATE_WORKING", team ? `/${team.name}: UltraPal is planning…` : "UltraPal is planning…");
      const run = deps.team({ prompt, pageContext: formatJiraContext(jctx, inv), deny, first, level, sessionId: ctx.sessionId, history: ctx.history }, signal);
      ctx.sessionId = run.sessionId;
      await follow(run.events, log, deps, say);
      return finish(job, store, log, request, key, evidence, allowedKeys);
    } finally {
      admitted.release();
    }
  } catch (e) {
    say("TASK_STATE_FAILED", `UltraPals hit an error and stopped: ${e instanceof Error ? e.message.slice(0, 300) : "unknown error"}.`);
  }
}

/** Feeds the team's events into the log and posts a progress line at most every `progressEveryMs`. A crash inside the team ends the run, not the job. */
async function follow(events: AsyncGenerator<CEvent>, log: RunLog, deps: JobDeps, say: (s: "TASK_STATE_WORKING", t: string) => void): Promise<void> {
  const every = deps.progressEveryMs ?? 2_500;
  let last = 0;
  let line = "";
  try {
    for await (const e of events) {
      applyEvent(log, e);
      const t = deps.now();
      if (t - last >= every) {
        const next = progressLine(log, t);
        if (next !== line) {
          say("TASK_STATE_WORKING", next);
          line = next;
        }
        last = t;
      }
    }
  } catch (e) {
    log.error = e instanceof Error ? e.message.slice(0, 300) : "the team stopped";
  }
}

function finish(job: Job, store: TaskStore, log: RunLog, request: string, key: string | null, evidence: string[], allowedKeys: string[]): void {
  const { ctx, task } = job;
  const answer = log.answer.trim();
  const report = answer ? referee(answer, [...evidence, ...evidenceOf(log)], allowedKeys) : null;
  // the team always writes something unless it was stopped: by the person (the task is already canceled) or by the time limit
  if (!answer && !log.error) log.error = "the run stopped before the team wrote an answer (the 14-minute limit)";
  const markdown = finalMarkdown({ log, referee: report });
  const last: LastAnswer = { request, answer, markdown, referee: report, issueKey: key, sources: log.sources.map((s) => `${s.n}. ${s.title} ${s.url}`) };
  ctx.last = last;
  ctx.history = remember(ctx.history, request, answer || markdown);
  store.update(task, answer ? "TASK_STATE_COMPLETED" : "TASK_STATE_FAILED", markdown);
}

/** The work item, other items the request names, recent and (for /dupes) similar items, all read with the person's own token. */
async function gather(job: Job, deps: JobDeps, key: string | null, request: string, wantSimilar: boolean, signal: AbortSignal): Promise<{ ctx: JiraContext } | { auth: string }> {
  const base = job.fit.apiBaseUrl;
  const token = job.userToken ?? "";
  const notes: string[] = [];
  let primary: JiraIssue | null = null;
  if (key) {
    const r = await deps.jira.getIssue(base, token, key, signal);
    if (r.ok) primary = r.data;
    else if (isAuthFailure(r.reason)) return { auth: authText(key, r.reason) };
    else notes.push(`could not read ${key} (${r.reason.replace(/^atlassian /, "")})`);
  }
  const otherKeys = issueKeysIn(request, 4).filter((k) => k !== key).slice(0, 2);
  const recent = key ? recentInProjectJql(key) : null;
  const like = wantSimilar && key && primary ? similarJql(key, primary.summary) : null;
  const [others, related, similar] = await Promise.all([
    Promise.all(otherKeys.map((k) => deps.jira.getIssue(base, token, k, signal).then((r) => (r.ok ? r.data : (notes.push(`could not read ${k} (${r.reason.replace(/^atlassian /, "")})`), null))))),
    recent ? deps.jira.searchIssues(base, token, recent, 10, signal) : Promise.resolve(null),
    like ? deps.jira.searchIssues(base, token, like, 10, signal) : Promise.resolve(null),
  ]);
  if (related && !related.ok) notes.push(`could not list recent items (${related.reason.replace(/^atlassian /, "")})`);
  if (similar && !similar.ok) notes.push(`could not search for similar items (${similar.reason.replace(/^atlassian /, "")})`);
  return {
    ctx: {
      primary,
      others: others.filter((o): o is JiraIssue => o !== null),
      related: related?.ok ? related.data : [],
      similar: similar?.ok ? similar.data.filter((h) => h.key !== key) : [],
      notes,
    },
  };
}

function budgetText(store: TaskStore, installationId: string, deps: JobDeps): string {
  const since = deps.now() - DAY;
  const teams = store.startsSince(installationId, since, "team");
  const contests = store.startsSince(installationId, since, "contest");
  return [
    `**This site, last 24 hours:** ${teams} team run${teams === 1 ? "" : "s"} and ${contests} Battle${contests === 1 ? "" : "s"} or Loops (up to ${deps.limits.perDay} runs a day per site).`,
    `**Running now on this server:** ${store.running("team")} of ${deps.limits.teams} team runs, ${store.running("contest")} of ${deps.limits.contests} contests.`,
    "Standing orders are checked at most every 30 minutes each, and replies like this one cost nothing.",
  ].join("\n");
}

/** A standing order: parsed, checked against the person's own permissions, then shown as a dry run waiting for /confirm. */
async function draftOrder(job: Job, deps: JobDeps, store: TaskStore, spec: CommandSpec, arg: string, options: Options, key: string | null, signal: AbortSignal): Promise<void> {
  const { ctx, task } = job;
  const done = (text: string): void => void store.update(task, "TASK_STATE_COMPLETED", text);
  if (!key) return done(`A standing order lives on a work item. Use /${spec.name} in a comment on the item, or name its key.`);
  if (!job.userToken) return void store.update(task, "TASK_STATE_AUTH_REQUIRED", authText(key, "no user token was sent"));
  const parsed = spec.name === "waitfor" ? parseWaitfor(arg, deps.now(), options.every ?? null) : parseWatch(arg, deps.now(), options.every ?? null);
  if (!parsed.ok) return done(`${parsed.error}\n\n${usageOf(spec)}`);
  const d = parsed.draft;
  const base = job.fit.apiBaseUrl;
  const wanted = d.then.kind === "transition" ? ["ADD_COMMENTS", "TRANSITION_ISSUES"] : ["ADD_COMMENTS"];
  const perms = await deps.jira.myPermissions(base, job.userToken, key, wanted, signal);
  if (!perms.ok) return isAuthFailure(perms.reason) ? void store.update(task, "TASK_STATE_AUTH_REQUIRED", authText(key, perms.reason)) : done(`UltraPals could not check your permissions on ${key} (${perms.reason}), so nothing was started.`);
  if (!perms.data.ADD_COMMENTS) return done(`You cannot comment on ${key}, so UltraPals will not comment there for you either.`);
  if (d.then.kind === "transition") {
    const list = await deps.jira.getTransitions(base, job.userToken, key, signal);
    const t = list.ok ? transitionTo(list.data, d.then.status) : null;
    if (!perms.data.TRANSITION_ISSUES || !t) {
      const choices = list.ok && list.data.length ? ` From its current status you can move it to: ${[...new Set(list.data.map((x) => x.to))].join(", ")}.` : "";
      return done(`You cannot move ${key} to "${d.then.status}" right now, so UltraPals will not do it for you.${choices}`);
    }
  }
  const describe = describeDraft(d);
  ctx.pending = { draft: d, issueKey: key, apiBaseUrl: base, describe };
  if (job.inv.type === "AUTOMATION") return done(await confirmOrder(job, deps, signal));
  store.update(task, "TASK_STATE_INPUT_REQUIRED", `**Standing order for ${key} (not started yet)**\n\n${describe}\n\nReply **/confirm** to start it or **/cancel** to drop it. A page UltraPals cannot read never counts as met.`);
}

const writeToken = (job: Job): string => job.systemToken ?? job.userToken ?? "";

async function readDoc(deps: JobDeps, base: string, token: string, key: string, signal: AbortSignal): Promise<{ ok: true; doc: OrdersDoc } | { ok: false; why: string }> {
  const r = await deps.jira.getIssueProperty(base, token, key, ORDERS_PROPERTY, signal);
  return r.ok ? { ok: true, doc: parseDoc(r.data) } : { ok: false, why: r.reason.replace(/^atlassian /, "") };
}

async function confirmOrder(job: Job, deps: JobDeps, signal: AbortSignal): Promise<string> {
  const p = job.ctx.pending;
  if (!p) return "Nothing is waiting for /confirm. Start a standing order with /waitfor or /watch.";
  const token = writeToken(job);
  const current = await readDoc(deps, p.apiBaseUrl, token, p.issueKey, signal);
  if (!current.ok) return `UltraPals could not start it (${current.why}).`;
  const added = addOrder(current.doc, p.draft, job.ctx.userAccountId, deps.now());
  if (!added.ok) return added.error;
  const saved = await deps.jira.setIssueProperty(p.apiBaseUrl, token, p.issueKey, ORDERS_PROPERTY, added.doc, signal);
  if (!saved.ok) return `UltraPals could not start it (${saved.reason.replace(/^atlassian /, "")}).`;
  job.ctx.pending = null;
  return `Standing order **${added.order.id}** is on for ${p.issueKey}.\n\n${p.describe}\n\nThe first check happens within a few minutes. /orders lists it, /check checks now, /stop ${added.order.id} stops it.`;
}

/** Plain text for a comment: the answer, its sources, and the referee's line. */
export function shareText(last: LastAnswer): string {
  const sources = last.sources.length ? `\n\nSources:\n${last.sources.slice(0, 12).join("\n")}` : "";
  const ref = last.referee ? `\n\n${refereeLine(last.referee).replace(/\*\*/g, "")}` : "";
  return `UltraPals report for: ${last.request.slice(0, 300)}\n\n${last.answer}${sources}${ref}`;
}

async function share(job: Job, deps: JobDeps, signal: AbortSignal): Promise<string> {
  const last = job.ctx.last;
  if (!last?.answer) return "There is no answer in this conversation to share yet.";
  const key = last.issueKey ?? job.ctx.issueKey;
  if (!key) return "This conversation is not about a work item, so there is nowhere to post it.";
  if (!job.userToken) return authText(key, "no user token was sent");
  // posted as the person who asked, so Jira applies their own comment permission
  const r = await deps.jira.addComment(job.fit.apiBaseUrl, job.userToken, key, shareText(last), signal);
  if (r.ok) return `Posted to ${key} as a comment.`;
  return isAuthFailure(r.reason) ? `Jira did not let you comment on ${key}, so nothing was posted.` : `The comment could not be posted (${r.reason.replace(/^atlassian /, "")}).`;
}

/** What a met or expired order does: the transition it was given (re-found by name now), then a comment with the evidence. */
async function consequence(deps: JobDeps, base: string, token: string, key: string, r: CheckResult, signal: AbortSignal): Promise<string | null> {
  let outcome: string | null = null;
  if (r.verdict === "MET" && r.order.then.kind === "transition") {
    const status = r.order.then.status;
    const list = await deps.jira.getTransitions(base, token, key, signal);
    const t = list.ok ? transitionTo(list.data, status) : null;
    if (!t) outcome = `Could not move it to ${status}: ${list.ok ? "no transition leads there from its current status" : list.reason.replace(/^atlassian /, "")}.`;
    else {
      const moved = await deps.jira.doTransition(base, token, key, t.id, signal);
      outcome = moved.ok ? `Moved to ${t.to}.` : `Could not move it to ${t.to} (${moved.reason.replace(/^atlassian /, "")}).`;
    }
  }
  const c = await deps.jira.addComment(base, token, key, orderComment(r, outcome), signal);
  return c.ok ? outcome : `${outcome ?? ""} The comment could not be posted (${c.reason.replace(/^atlassian /, "")}).`.trim();
}

/** Checks the chosen orders on one item, applies what they say, and saves the item's orders once. */
export async function checkItem(deps: JobDeps, base: string, token: string, key: string, doc: OrdersDoc, pick: (o: Order) => boolean, signal: AbortSignal): Promise<{ doc: OrdersDoc; lines: string[] }> {
  let next = doc;
  const lines: string[] = [];
  for (const o of doc.orders.filter(pick)) {
    if (signal.aborted) break;
    const snap = await deps.snapshot(o.watch.url, signal).catch((): Snapshot => ({ ok: false, why: "the read failed" }));
    const r = checkOrder(o, snap, deps.now());
    const outcome = r.verdict === "WAIT" ? null : await consequence(deps, base, token, key, r, signal);
    next = putOrder(next, r.order);
    lines.push(`- **${o.id}**: ${r.verdict}, ${REASON_WORDS[r.reason]}.${r.quote ? ` The page says: "${r.quote}"` : ""}${outcome ? ` ${outcome}` : ""}`);
  }
  if (lines.length) {
    const saved = await deps.jira.setIssueProperty(base, token, key, ORDERS_PROPERTY, next, signal);
    if (!saved.ok) lines.push(`- The results could not be saved on ${key} (${saved.reason.replace(/^atlassian /, "")}); the next check repeats them.`);
  }
  return { doc: next, lines };
}

async function ordersCommand(job: Job, deps: JobDeps, name: "orders" | "stop" | "check", arg: string, key: string | null, signal: AbortSignal): Promise<string> {
  if (!key) return "Standing orders live on work items: use this in a comment on the item, or name its key.";
  if (!job.userToken) return authText(key, "no user token was sent");
  const base = job.fit.apiBaseUrl;
  // the person must be able to read the item before UltraPals touches its orders with the app's own token
  const seen = await deps.jira.getIssue(base, job.userToken, key, signal);
  if (!seen.ok) return isAuthFailure(seen.reason) ? authText(key, seen.reason) : `UltraPals could not read ${key} (${seen.reason.replace(/^atlassian /, "")}).`;
  const token = name === "orders" ? job.userToken : writeToken(job);
  const current = await readDoc(deps, base, token, key, signal);
  if (!current.ok) return `UltraPals could not read the orders on ${key} (${current.why}).`;
  if (name === "orders") return describeOrders(current.doc, deps.now());
  if (name === "stop") {
    const id = arg.trim().split(/\s+/)[0] ?? "";
    if (!id) return "Say which order to stop, e.g. /stop o1. /orders lists them.";
    const stopped = stopOrder(current.doc, id);
    if (!stopped.ok) return stopped.error;
    const saved = await deps.jira.setIssueProperty(base, token, key, ORDERS_PROPERTY, stopped.doc, signal);
    return saved.ok ? `Stopped ${id.toLowerCase()}.` : `UltraPals could not stop it (${saved.reason.replace(/^atlassian /, "")}).`;
  }
  const active = current.doc.orders.filter((o) => o.state === "active");
  if (!active.length) return "No active standing orders on this work item.";
  const r = await checkItem(deps, base, token, key, current.doc, (o) => o.state === "active", signal);
  return [`Checked ${active.length} order${active.length === 1 ? "" : "s"} on ${key} now:`, ...r.lines].join("\n");
}

/** A scheduled tick for one site: every item with an active order, each order that is due, checked and acted on with the app's token. */
export async function runTick(fit: Fit, systemToken: string, deps: JobDeps, signal: AbortSignal): Promise<{ items: number; checked: number; acted: number; error: string | null }> {
  const found = await deps.jira.searchIssues(fit.apiBaseUrl, systemToken, ORDERS_JQL, 50, signal);
  if (!found.ok) return { items: 0, checked: 0, acted: 0, error: found.reason };
  let checked = 0;
  let acted = 0;
  for (const hit of found.data) {
    if (signal.aborted) break;
    const current = await readDoc(deps, fit.apiBaseUrl, systemToken, hit.key, signal);
    if (!current.ok) continue;
    const now = deps.now();
    const due = current.doc.orders.filter((o) => isDue(o, now));
    if (!due.length) continue;
    const r = await checkItem(deps, fit.apiBaseUrl, systemToken, hit.key, current.doc, (o) => isDue(o, now), signal);
    checked += due.length;
    acted += r.doc.orders.filter((o) => due.some((d) => d.id === o.id) && o.last?.verdict !== "WAIT").length;
  }
  return { items: found.data.length, checked, acted, error: null };
}
