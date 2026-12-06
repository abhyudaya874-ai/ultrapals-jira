import { describe, expect, it } from "vitest";
import type { CEvent } from "@/lib/computer/events";
import type { Source } from "@/lib/research/sources";
import { referee } from "./referee";
import { applyEvent, evidenceOf, finalMarkdown, linkCitations, newLog, progressLine, type RunLog } from "./render";

const T0 = Date.UTC(2026, 11, 6, 12);
const src = (n: number, url: string, title: string, snippet: string): Source => ({ n, url, title, snippet, publishedDate: null, provider: "tavily", score: null, host: new URL(url).host });
const play = (events: CEvent[], log: RunLog = newLog(T0)): RunLog => events.reduce((l, e) => applyEvent(l, e), log);

const chat: CEvent[] = [
  { kind: "agent", id: "main", role: "main", title: "UltraPal", state: "running" },
  { kind: "agent", id: "research-1", role: "research", title: "ResearchPal", state: "running" },
  { kind: "visit", agent: "research-1", id: "q1", action: "search", label: "stripe status api", via: "tavily", state: "running" },
  { kind: "visit", agent: "research-1", id: "q1", action: "search", label: "stripe status api", via: "tavily", state: "ok", count: 2 },
  { kind: "sources", sources: [src(1, "https://status.stripe.com/", "Stripe [Status]", "API: Degraded performance since 09:12 UTC")] },
  { kind: "agent", id: "terminal-2", role: "terminal", title: "TerminalPal", state: "running" },
  { kind: "term", agent: "terminal-2", id: "c1", command: "curl -sI https://api.stripe.com", state: "running" },
  { kind: "term", agent: "terminal-2", id: "c1", command: "curl -sI https://api.stripe.com", state: "ok", exit: 0, out: "HTTP/2 401\nwww-authenticate: Bearer" },
  { kind: "usage", agent: "main", prompt: 1200, completion: 300, window: 128000, model: "gpt-oss-120b", provider: "groq", exact: true },
  { kind: "usage", agent: "research-1", prompt: 2000, completion: 500, window: 128000, model: "gpt-oss-120b", provider: "groq", exact: true },
  { kind: "answer", delta: 'Stripe shows "API: Degraded performance" [1], and the API answers ' },
  { kind: "answer", delta: '"HTTP/2 401" without a key.' },
  { kind: "done", used: [1], model: "gpt-oss-120b · groq", ms: 65_000 },
];

describe("a chat run", () => {
  const log = play(chat);
  it("collects the answer, the steps, the sources and the evidence", () => {
    expect(log.answer).toBe('Stripe shows "API: Degraded performance" [1], and the API answers "HTTP/2 401" without a key.');
    expect(log.order.map((k) => log.lines[k].text)).toEqual(["ResearchPal searched tavily: stripe status api", "TerminalPal ran `curl -sI https://api.stripe.com` → exit 0"]);
    expect(evidenceOf(log).join("\n")).toContain("HTTP/2 401");
    expect(referee(log.answer, evidenceOf(log)).status).toBe("VERIFIED");
  });
  it("writes the report with linked citations and collapsed details", () => {
    const md = finalMarkdown({ log, referee: referee(log.answer, evidenceOf(log)) });
    expect(md.startsWith('Stripe shows "API: Degraded performance" [[1]](https://status.stripe.com/)')).toBe(true);
    expect(md).toContain("**Referee:** all 2 quotes were found in what the team read.");
    expect(md).toContain("<details>\n\n<summary>Sources (1)</summary>\n\n1. [Stripe Status](https://status.stripe.com/) · status.stripe.com\n\n</details>");
    expect(md).toContain("<summary>What the team did (2 steps)</summary>");
    expect(md).toContain("<summary>Tokens: 3,200 in · 800 out · 1 model · 1 min 5 s</summary>");
    expect(md).toContain("- gpt-oss-120b · groq: 3,200 in, 800 out, 2 calls");
    expect(md).not.toContain("<details open");
  });
  it("shows a progress line while working", () => {
    const working = play(chat.slice(0, 7));
    expect(progressLine(working, T0 + 75_000)).toBe("TerminalPal ran `curl -sI https://api.stripe.com` · 1 source · 1 min 15 s");
    expect(progressLine(newLog(T0), T0 + 4_000)).toBe("UltraPal is planning · 4 s");
  });
});

describe("a battle", () => {
  const events: CEvent[] = [
    { kind: "arena", mode: "battle", plan: "auto", scenario: "s", question: "Ship Friday?", max: 2, adaptive: false, contenders: [{ id: "c1", name: "Team Ada", persona: "p", stance: "for", tool: "research" }, { id: "c2", name: "Team Bo", persona: "p", stance: "against", tool: "research" }] },
    { kind: "contender", id: "c1", e: { kind: "sources", sources: [src(1, "https://example.com/a", "Case A", "a rollout on a Friday failed")] } },
    { kind: "contender", id: "c1", e: { kind: "answer", delta: "team text that is not the final answer" } },
    { kind: "contender", id: "c2", e: { kind: "step", agent: "main", id: "plan", label: "Planning", state: "ok" } },
    { kind: "contender_done", id: "c1", outcome: null, facts: { sources: 1, cited: 1, roles: ["research"], files: 0, failed: false }, ok: true },
    { kind: "contender_done", id: "c2", outcome: null, facts: { sources: 0, cited: 0, roles: [], files: 0, failed: false }, ok: true },
    { kind: "arena_match", match: { id: "r1m1", label: "Final", round: 1, a: "c1", b: "c2", winner: "c2", loser: "c1", bye: false, duel: null, why: { headline: "better evidence", winner: [], loser: [] }, judged: true, hpAfter: null, hpNext: null } },
    { kind: "arena_final", final: { winner: "c2", text: "Wait until Monday.", provenance: [], why: "only one cited a real failure", judge: "llama" } },
    { kind: "answer", delta: "Wait until Monday." },
  ];
  const log = play(events);
  it("keeps team answers out of the final answer but their sources in the evidence", () => {
    expect(log.answer).toBe("Wait until Monday.");
    expect(evidenceOf(log).join("\n")).toContain("a rollout on a Friday failed");
    expect(log.order.map((k) => log.lines[k].text)).toEqual(["[Team Bo] UltraPal: Planning"]);
  });
  it("shows the teams' progress and the bracket", () => {
    expect(progressLine(log, T0 + 5_000)).toBe("Battle: 2 of 2 teams finished · Final: Team Bo beat Team Ada: better evidence · 5 s");
    const md = finalMarkdown({ log, referee: null });
    expect(md).toContain("<summary>Bracket (2 teams)</summary>\n\n- Final: Team Bo beat Team Ada: better evidence\n- **Winner: Team Bo**: only one cited a real failure");
    expect(md).toContain("1. [Case A](https://example.com/a)");
  });
});

describe("failures", () => {
  it("says what stopped the run and marks unfinished steps", () => {
    const log = play([
      { kind: "step", agent: "browser-1", id: "go", label: "Opening the page", state: "running" },
      { kind: "handoff", agent: "browser-1", reason: "a sign-in wall", need: "login", url: "https://app.example.com" },
      { kind: "error", message: "The model kept giving unusable replies." },
    ]);
    const md = finalMarkdown({ log, referee: null });
    expect(md).toContain("UltraPals could not finish this one: The model kept giving unusable replies.");
    expect(md).toContain("_BrowserPal stopped at https://app.example.com: a sign-in wall. Nobody was there to help, so that part is not done._");
    expect(md).toContain("- (did not finish) BrowserPal: Opening the page");
  });
  it("leaves citations that name no source as written", () => {
    expect(linkCitations("see [3]", [src(1, "https://a.example/", "A", "x")])).toBe("see [3]");
    expect(linkCitations("see [1]", [])).toBe("see [1]");
  });
});
