import { randomUUID } from "node:crypto";
import { proposePlan, runArena } from "@/lib/arena/run";
import { dailyGate, personalShare } from "@/lib/budget/daily";
import { defaultDeps } from "@/lib/computer/ctx";
import type { CEvent } from "@/lib/computer/events";
import { runMain } from "@/lib/computer/main-agent";
import { modelDepsFor, parseChoice, roundsFor } from "@/lib/computer/models";
import { endSession, findSession, getSession, pushHistory } from "@/lib/computer/session";
import { getEnv } from "@/lib/env";
import { addComment, doTransition, forgeJwks, getIssue, getIssueProperty, getTransitions, myPermissions, searchIssues, setIssueProperty } from "@/lib/integrations/atlassian";
import { closeBrowser } from "@/lib/integrations/kbrowser";
import { observePage } from "@/lib/integrations/kernel";
import { isOn } from "@/lib/integrations/registry";
import { fetchPageText } from "@/lib/integrations/webpage";
import { allow } from "@/lib/research/rate-limit";
import { createKeyCache, normalizeAppId, type Fit, type KeyCache } from "./fit";
import type { HandlerDeps } from "./handler";
import type { Snapshot } from "./orders";
import { runJob, runTick, type Admission, type ContestRun, type JobDeps, type TeamRun } from "./run";
import { createTaskStore, type TaskStore } from "./tasks";

/**
 * Production wiring for the Jira agent: the real team (lib/computer), the Battle and Loop arena (lib/arena), Jira's REST API, the page
 * reader for standing orders, and the ceilings. Kept on globalThis like the other stores, because Next bundles each route separately and
 * re-creates modules in development.
 */

/** Team runs and contests at the same time on this server, for every Jira site together. A contest opens a cloud computer per team. */
export const MAX_TEAM_RUNS = 3;
export const MAX_CONTESTS = 1;
const TICK_MS = 10 * 60_000;

interface Shared {
  store: TaskStore;
  keys: KeyCache;
  running: { team: number; contest: number };
  ticks: Set<string>;
}
const g = globalThis as unknown as { __upAtlassian?: Shared };
function shared(): Shared {
  g.__upAtlassian ??= {
    store: createTaskStore(Date.now, randomUUID),
    keys: createKeyCache(async () => {
      const r = await forgeJwks();
      if (!r.ok) throw new Error(r.reason);
      return r.data;
    }),
    running: { team: 0, contest: 0 },
    ticks: new Set<string>(),
  };
  return g.__upAtlassian;
}

const choiceFor = (level: string | null) => parseChoice(level ? { level } : undefined);

function team(run: TeamRun, signal: AbortSignal): { sessionId: string; events: AsyncGenerator<CEvent> } {
  const known = run.sessionId ? findSession(run.sessionId) : undefined;
  const session = getSession(known && !known.busy ? known.id : undefined, closeBrowser);
  // a follow-up whose session was reaped (8 idle minutes) starts a new one that still knows the conversation
  if (session.id !== run.sessionId) for (const turn of run.history) session.history = pushHistory(session.history, turn);
  const choice = choiceFor(run.level);
  const deps = { ...defaultDeps, model: modelDepsFor(defaultDeps.model, choice) };
  async function* events(): AsyncGenerator<CEvent> {
    session.busy = true;
    try {
      yield* runMain(
        session,
        { prompt: run.prompt, attachments: [], path: "/jira", pageContext: run.pageContext, maxRounds: roundsFor(choice), deny: run.deny, interactive: false, ...(run.first ? { firstDelegate: { agent: run.first.agent, task: run.first.task } } : {}) },
        deps,
        signal,
      );
    } finally {
      session.busy = false;
      session.lastUsed = Date.now();
    }
  }
  return { sessionId: session.id, events: events() };
}

async function* contest(run: ContestRun, signal: AbortSignal): AsyncGenerator<CEvent> {
  const choice = choiceFor(run.level);
  const deps = { ...defaultDeps, model: modelDepsFor(defaultDeps.model, choice) };
  const session = getSession(undefined, closeBrowser);
  session.busy = true;
  try {
    yield { kind: "step", agent: "main", id: "plan", label: run.mode === "battle" ? "Choosing the teams and their predictions" : "Choosing the scenarios", state: "running" };
    const { plan } = await proposePlan(run.mode, run.n, run.scenario, deps, signal);
    yield { kind: "step", agent: "main", id: "plan", label: run.mode === "battle" ? "Chose the teams and their predictions" : "Chose the scenarios", state: "ok" };
    const arena = { open: () => getSession(undefined, closeBrowser), close: async (s: { id: string }) => void (await endSession(s.id, closeBrowser)), now: Date.now };
    yield* runArena(session, { prompt: run.scenario, plan, planMode: "auto", choice }, deps, arena, signal);
  } finally {
    session.busy = false;
    await endSession(session.id, closeBrowser);
  }
}

/** A standing order's view of a page: a plain read first, the cloud browser when that fails or finds almost nothing. */
async function snapshot(url: string, signal: AbortSignal): Promise<Snapshot> {
  const r = await fetchPageText(url, signal);
  if (r.ok && r.data.text.trim().length >= 40) return { ok: true, text: r.data.text };
  if (isOn("kernel")) {
    const k = await observePage(url, signal);
    if (k.ok && k.data.text.trim()) return { ok: true, text: k.data.text };
  }
  return { ok: false, why: r.ok ? "the page had almost no text" : r.reason };
}

function admit(kind: "team" | "contest", installationId: string): Admission {
  const s = shared();
  const limit = kind === "team" ? MAX_TEAM_RUNS : MAX_CONTESTS;
  if (s.running[kind] >= limit) return { ok: false, why: kind === "team" ? `UltraPals is already running ${limit} Jira tasks on this server. Try again in a few minutes.` : "A Battle or Loop is already running on this server (they hold several cloud computers). Try again when it finishes." };
  const e = getEnv();
  const day = dailyGate(`atl:${installationId}`, kind === "team" ? "run" : "contest", { run: e.DAILY_RUN_CAP, contest: e.DAILY_CONTEST_CAP });
  if (!day.ok) return { ok: false, why: day.error };
  s.running[kind] += 1;
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      s.running[kind] -= 1;
    },
  };
}

export function liveJobDeps(): JobDeps {
  const e = getEnv();
  return {
    now: Date.now,
    jira: { getIssue, searchIssues, getTransitions, doTransition, addComment, getIssueProperty, setIssueProperty, myPermissions },
    team,
    contest,
    snapshot,
    admit,
    limits: { teams: MAX_TEAM_RUNS, contests: MAX_CONTESTS, perDay: personalShare(e.DAILY_RUN_CAP) },
  };
}

export function liveHandlerDeps(): HandlerDeps {
  const s = shared();
  return {
    appId: () => (isOn("atlassian") ? normalizeAppId(getEnv().ATLASSIAN_APP_ID) : null),
    verify: (token, appId, nowMs) => s.keys.verify(token, appId, nowMs),
    now: Date.now,
    store: s.store,
    run: (job) => runJob(job, liveJobDeps(), s.store),
    allow: (key, nowMs, limit) => allow(key, nowMs, limit),
  };
}

/** One scheduled tick for one site, with a ten-minute ceiling. */
export const liveTick = (fit: Fit, systemToken: string): Promise<unknown> => runTick(fit, systemToken, liveJobDeps(), AbortSignal.timeout(TICK_MS));
export const tickRunning = (): Set<string> => shared().ticks;
