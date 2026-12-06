import type { CEvent } from "@/lib/computer/events";
import { segmentCitations } from "@/lib/research/citations";
import type { Source } from "@/lib/research/sources";
import { refereeLine, type RefereeReport } from "./referee";

/**
 * Pure. Folds the UltraPals event stream (lib/computer/events.ts) into what Jira shows: a one-line progress status while the team works,
 * and the final markdown report with its sources, tool calls, bracket and token meter collapsed in <details> blocks
 * (Jira renders <details> but not <details open>). It also collects what the team really read, for the referee.
 */

type State = "running" | "ok" | "error";
interface Line {
  text: string;
  state: State;
}
export interface RunLog {
  startedMs: number;
  answer: string;
  lines: Record<string, Line>;
  order: string[];
  /** The main session's numbered sources, as the last `sources` event listed them. */
  sources: Source[];
  /** Pages and hits the Battle or Loop teams used, by address. */
  teamSources: Record<string, string>;
  /** Command output and files read: evidence the referee may match quotes against. */
  evidence: string[];
  usage: { model: string; provider: string; prompt: number; completion: number }[];
  titles: Record<string, string>;
  arena: { mode: "battle" | "loop"; question: string; names: Record<string, string>; teams: number; finished: number; matches: string[]; winner: string | null; why: string | null } | null;
  current: string | null;
  error: string | null;
  handoff: string | null;
  doneMs: number | null;
}

const MAX_LINES = 40;
const MAX_EVIDENCE_CHARS = 120_000;

export const newLog = (startedMs: number): RunLog => ({ startedMs, answer: "", lines: {}, order: [], sources: [], teamSources: {}, evidence: [], usage: [], titles: {}, arena: null, current: null, error: null, handoff: null, doneMs: null });

const PAL_BY_ROLE: Record<string, string> = { main: "UltraPal", research: "ResearchPal", browser: "BrowserPal", terminal: "TerminalPal" };
const titleOf = (log: RunLog, agent: string): string => log.titles[agent] ?? PAL_BY_ROLE[agent.replace(/-\d+$/, "")] ?? agent;
const oneLine = (s: string, n = 160): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= n ? t : `${t.slice(0, n - 1)}…`;
};

function put(log: RunLog, key: string, text: string, state: State): void {
  if (!log.lines[key]) {
    if (log.order.length >= MAX_LINES * 3) return;
    log.order.push(key);
  }
  log.lines[key] = { text, state };
  if (state === "running") log.current = text;
}
function keep(log: RunLog, text: string): void {
  const used = log.evidence.reduce((n, t) => n + t.length, 0);
  if (used < MAX_EVIDENCE_CHARS && text.trim()) log.evidence.push(text.slice(0, MAX_EVIDENCE_CHARS - used));
}

/** Pure apart from updating `log` in place. `team` is the Battle or Loop team an event came from, if any. */
export function applyEvent(log: RunLog, e: CEvent, team: string | null = null): RunLog {
  const scope = team ? `${team}/` : "";
  const who = (agent: string): string => `${team && log.arena ? `[${log.arena.names[team] ?? team}] ` : ""}${titleOf(log, agent)}`;
  switch (e.kind) {
    case "agent":
      log.titles[e.id] = e.title;
      break;
    case "step":
      put(log, `${scope}s/${e.agent}/${e.id}`, `${who(e.agent)}: ${oneLine(e.label)}${e.state === "error" && e.detail ? ` (${oneLine(e.detail, 80)})` : ""}`, e.state);
      break;
    case "visit": {
      const what = e.action === "search" ? `searched${e.via ? ` ${e.via}` : ""}: ${oneLine(e.label, 120)}` : `read ${e.url ?? oneLine(e.label, 120)}`;
      put(log, `${scope}v/${e.agent}/${e.id}`, `${who(e.agent)} ${what}`, e.state);
      break;
    }
    case "term":
      put(log, `${scope}t/${e.agent}/${e.id}`, `${who(e.agent)} ran \`${oneLine(e.command, 120).replace(/`/g, "'")}\`${e.exit !== undefined ? ` → exit ${e.exit}` : ""}`, e.state);
      if (e.state !== "running" && e.out) keep(log, `$ ${e.command}\n${e.out}`);
      break;
    case "file":
      if (e.mode === "read") keep(log, `${e.path}\n${e.preview}`);
      put(log, `${scope}f/${e.agent}/${e.id}`, `${who(e.agent)} ${e.mode === "read" ? "read" : "wrote"} ${e.path}`, "ok");
      break;
    case "sources":
      if (team) for (const s of e.sources) log.teamSources[s.url] = s.title;
      else log.sources = e.sources;
      for (const s of e.sources) keep(log, `${s.title}\n${s.snippet}`);
      break;
    case "usage":
      log.usage.push({ model: e.model, provider: e.provider, prompt: e.prompt, completion: e.completion });
      break;
    case "handoff":
      log.handoff = `${titleOf(log, e.agent)} stopped at ${e.url}: ${oneLine(e.reason, 120)}`;
      break;
    case "contender":
      return applyEvent(log, e.e, e.id);
    case "arena":
      log.arena = { mode: e.mode, question: e.question, names: Object.fromEntries(e.contenders.map((c) => [c.id, c.name])), teams: e.max, finished: 0, matches: [], winner: null, why: null };
      break;
    case "contender_add":
      if (log.arena) log.arena.names[e.info.id] = e.info.name;
      break;
    case "contender_done":
      if (log.arena) log.arena.finished += 1;
      break;
    case "arena_match":
      if (log.arena && !e.match.bye) {
        const m = e.match;
        const name = (id: string | null): string => (id ? (log.arena?.names[id] ?? id) : "nobody");
        log.arena.matches.push(`${m.label}: ${name(m.winner)} beat ${name(m.loser)}${m.why?.headline ? `: ${oneLine(m.why.headline, 140)}` : ""}${m.judged ? "" : " (no judge answered: decided on what was counted)"}`);
      }
      break;
    case "arena_final":
      if (log.arena) {
        log.arena.winner = log.arena.names[e.final.winner] ?? e.final.winner;
        log.arena.why = e.final.why || null;
      }
      break;
    case "answer":
      if (!team) log.answer += e.delta;
      break;
    case "done":
      if (!team) log.doneMs = e.ms;
      break;
    case "error":
      if (!team) log.error = e.message;
      break;
    default:
      break;
  }
  return log;
}

const elapsed = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

/** Pure. The status line Jira shows while the team works. */
export function progressLine(log: RunLog, nowMs: number): string {
  const time = elapsed(nowMs - log.startedMs);
  if (log.arena) {
    const a = log.arena;
    const what = a.mode === "battle" ? "Battle" : "Loop";
    const last = a.matches.length ? ` · ${a.matches[a.matches.length - 1]}` : "";
    return `${what}: ${a.finished} of ${a.teams} ${a.mode === "battle" ? "teams" : "rounds"} finished${last} · ${time}`;
  }
  const n = log.sources.length;
  return `${log.current ?? "UltraPal is planning"}${n ? ` · ${n} source${n === 1 ? "" : "s"}` : ""} · ${time}`;
}

/** Pure. Everything the team read in this run, for the referee. */
export const evidenceOf = (log: RunLog): string[] => [...log.evidence];

const plain = (s: string): string => s.replace(/[[\]]/g, "").replace(/\s+/g, " ").trim();
/** Pure. [n] markers become links to the source they name; markers that name nothing stay as written. */
export function linkCitations(text: string, sources: readonly Source[]): string {
  if (!sources.length) return text;
  return segmentCitations(text, sources.length)
    .map((s) => (s.kind === "text" ? s.text : s.ns.map((n) => `[[${n}]](${sources[n - 1].url})`).join("")))
    .join("");
}

const details = (summary: string, body: string): string => `<details>\n\n<summary>${summary}</summary>\n\n${body}\n\n</details>`;
const count = (n: number): string => n.toLocaleString("en-US");

/** Pure. The final report: the answer, the referee's line, then the collapsed sections. */
export function finalMarkdown(o: { log: RunLog; referee: RefereeReport | null; heading?: string }): string {
  const { log } = o;
  const parts: string[] = [];
  if (o.heading) parts.push(o.heading);
  const answer = log.answer.trim();
  if (answer) parts.push(log.arena ? answer : linkCitations(answer, log.sources));
  else parts.push(`UltraPals could not finish this one${log.error ? `: ${log.error}` : "."}`);
  if (log.handoff) parts.push(`_${log.handoff}. Nobody was there to help, so that part is not done._`);
  if (o.referee) parts.push(refereeLine(o.referee));
  if (log.arena && (log.arena.matches.length || log.arena.winner)) {
    const a = log.arena;
    const rows = [...a.matches.map((m) => `- ${m}`), ...(a.winner ? [`- **Winner: ${a.winner}**${a.why ? `: ${oneLine(a.why, 300)}` : ""}`] : [])];
    parts.push(details(a.mode === "battle" ? `Bracket (${a.teams} teams)` : `Rounds (${a.finished})`, rows.join("\n")));
  }
  const listed = log.sources.length
    ? log.sources.map((s) => `${s.n}. [${plain(s.title) || s.host}](${s.url}) · ${s.host}`)
    : Object.entries(log.teamSources).map(([url, title], i) => `${i + 1}. [${plain(title) || url}](${url})`);
  if (listed.length) parts.push(details(`Sources (${listed.length})`, listed.slice(0, 30).join("\n")));
  const done = log.order.map((k) => log.lines[k]);
  const mark = (l: Line): string => (l.state === "error" ? "⚠️ " : l.state === "running" ? "(did not finish) " : "");
  if (done.length) parts.push(details(`What the team did (${done.length} step${done.length === 1 ? "" : "s"})`, done.slice(0, MAX_LINES).map((l) => `- ${mark(l)}${l.text}`).join("\n") + (done.length > MAX_LINES ? `\n- …and ${done.length - MAX_LINES} more` : "")));
  if (log.usage.length) {
    const byModel = new Map<string, { prompt: number; completion: number; calls: number }>();
    for (const u of log.usage) {
      const k = `${u.model} · ${u.provider}`;
      const t = byModel.get(k) ?? { prompt: 0, completion: 0, calls: 0 };
      byModel.set(k, { prompt: t.prompt + u.prompt, completion: t.completion + u.completion, calls: t.calls + 1 });
    }
    const inTotal = log.usage.reduce((n, u) => n + u.prompt, 0);
    const outTotal = log.usage.reduce((n, u) => n + u.completion, 0);
    const time = log.doneMs !== null ? ` · ${elapsed(log.doneMs)}` : "";
    const rows = [...byModel.entries()].map(([k, t]) => `- ${k}: ${count(t.prompt)} in, ${count(t.completion)} out, ${t.calls} call${t.calls === 1 ? "" : "s"}`);
    parts.push(details(`Tokens: ${count(inTotal)} in · ${count(outTotal)} out · ${byModel.size} model${byModel.size === 1 ? "" : "s"}${time}`, rows.join("\n")));
  }
  return parts.join("\n\n");
}
