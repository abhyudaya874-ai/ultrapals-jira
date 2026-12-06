import { CONTEST_CAP } from "./playbooks";

/**
 * Pure. Slash commands, read from plain text: a comment ("@UltraPals /repro"), a chat with UltraPals, or the prompt of a Jira
 * Automation rule. Rovo's own "/" menu lists Rovo skills, and an app's skills cannot be called by name yet, so UltraPals reads its
 * commands itself. Commands sit on top of the playbook flow: text without a command still goes to UltraPal with every playbook.
 */

export type Tool = "research" | "browser" | "terminal";
export const TOOLS: readonly Tool[] = ["research", "browser", "terminal"];
export type Group = "See it" | "Run it" | "Prove it" | "Checks" | "Contests" | "Standing orders" | "Control";
const GROUP_BLURB: Record<Group, string> = {
  "See it": "a real cloud browser",
  "Run it": "a fresh Linux VM",
  "Prove it": "Tavily and Exa, every quote checked in code",
  Checks: "this work item and its project",
  Contests: "teams on different models and a blind judge",
  "Standing orders": "checked on a schedule; the work item moves itself",
  Control: "",
};

interface Base {
  name: string;
  group: Group;
  usage: string;
  summary: string;
  example: string;
}
export type CommandSpec =
  | (Base & { kind: "team"; how: string; first?: Tool; deny?: readonly Tool[]; needsArg?: boolean; needsUrl?: boolean; similar?: boolean })
  | (Base & { kind: "contest"; mode: "battle" | "loop"; n: number; frame: (question: string) => string })
  | (Base & { kind: "control" })
  | (Base & { kind: "order" });

const NO_TOOLS: readonly Tool[] = ["research", "browser", "terminal"];

export const COMMANDS: readonly CommandSpec[] = [
  {
    name: "look", group: "See it", kind: "team", usage: "<page> [what to check]", summary: "Open a page in a real cloud browser and answer from what it shows", example: "/look status.stripe.com is the API degraded?",
    first: "browser", needsUrl: true,
    how: "BrowserPal opens the page in a real cloud browser and answers the question, or reports what the page says that matters to this work item. Quote the exact words on the page.",
  },
  {
    name: "repro", group: "See it", kind: "team", usage: "[page]", summary: "Reproduce the bug in this work item", example: "/repro",
    how: "Reproduce the bug described in the work item. Follow its steps exactly: the browser for a web page (a public or staging address), the terminal for code, an API or a stack trace. First line: REPRODUCED, NOT REPRODUCED or BLOCKED (a sign-in or CAPTCHA you cannot pass). Then the steps taken and what happened, with the error text quoted exactly.",
  },
  {
    name: "smoke", group: "See it", kind: "team", usage: "<page>", summary: "Check each acceptance criterion on a live page", example: "/smoke https://staging.example.com",
    needsUrl: true,
    how: "Turn each acceptance criterion in the work item into a check on the page given, run the checks in the cloud browser, and list every criterion as PASS or FAIL with what the page showed, quoted. A criterion you could not check is CANNOT SEE, never PASS.",
  },
  {
    name: "status", group: "See it", kind: "team", usage: "<vendor>, <vendor>…", summary: "Read vendors' status pages now: is it us or them?", example: "/status stripe, github",
    needsArg: true, deny: ["terminal"],
    how: "For each vendor named, find its official status page (research if you do not know it) and read it now in the cloud browser. Report each relevant component's state exactly as the page words it, quoted, and say whether any open incident matches this work item.",
  },
  {
    name: "run", group: "Run it", kind: "team", usage: "<command or code>", summary: "Run code or a command in a fresh Linux VM", example: '/run python3 -c "print(2**64)"',
    first: "terminal",
    how: "TerminalPal runs it in a fresh Linux VM exactly as written and reports the command, the exit code and the output verbatim. Change nothing unless it cannot run as written, and say what you changed. With nothing after /run, run the code or command in the work item's description.",
  },
  {
    name: "spike", group: "Run it", kind: "team", usage: "<question>", summary: "Answer a technical question by measuring it", example: "/spike can Node parse a 1 GB CSV in under 10 s?",
    needsArg: true,
    how: "Answer by measuring, not guessing: research the known approaches briefly, then have TerminalPal build a small test with generated data, time each approach in the VM, and report the measured numbers, the script and a clear yes or no.",
  },
  {
    name: "cve", group: "Run it", kind: "team", usage: "<package>@<version>", summary: "Known vulnerabilities in a package version", example: "/cve lodash@4.17.20",
    needsArg: true, first: "terminal",
    how: "TerminalPal checks the package version for known vulnerabilities in the VM: npm audit for an npm package (pip-audit for a Python one) and the OSV.dev database. Report each advisory with its id, severity and fixed version, quoted from the tool output, and propose one work item per fix under Proposed changes.",
  },
  {
    name: "upgrade", group: "Run it", kind: "team", usage: "<package> <from> to <to>", summary: "What breaks when you upgrade a dependency", example: "/upgrade express 4.21.2 to 5.1.0",
    needsArg: true,
    how: "Install both versions in the VM, run the snippet from the work item (or the package's own example) against each, read the package's changelog between the two versions, and report what breaks, with the exact output and changelog lines quoted.",
  },
  {
    name: "probe", group: "Run it", kind: "team", usage: "<address>", summary: "Status, timings, TLS and headers of an endpoint", example: "/probe https://api.example.com/health",
    needsUrl: true, first: "terminal",
    how: "TerminalPal probes the address with curl from the VM: HTTP status, redirects, DNS, connect and TLS time, time to first byte, the certificate's expiry date and any missing security headers (HSTS, CSP, X-Content-Type-Options). Report the numbers exactly as measured.",
  },
  {
    name: "apicheck", group: "Run it", kind: "team", usage: "<spec address> <METHOD /path>", summary: "Is the endpoint this item relies on in the vendor's OpenAPI spec?", example: "/apicheck https://api.example.com/openapi.json POST /v2/refunds",
    needsUrl: true, first: "terminal",
    how: "TerminalPal downloads the OpenAPI or Swagger file and searches it for the endpoint and the fields this work item relies on. Report FOUND with the matching spec lines quoted, or MISSING with the closest matches.",
  },
  {
    name: "prove", group: "Prove it", kind: "team", usage: "[claim]", summary: "Check claims against the live web, with quotes", example: "/prove Twilio raised US SMS prices this year",
    first: "research", deny: ["terminal"],
    how: "Check each claim (the one given, or every factual claim in the work item when none is given) against the web with research. For each: SUPPORTED, CONTRADICTED or NOT FOUND, with a short verbatim quote from a source and its [n].",
  },
  {
    name: "timemachine", group: "Prove it", kind: "team", usage: "<page> <yyyy-mm-dd>", summary: "What a page said on a past date, against today", example: "/timemachine https://vendor.com/pricing 2026-09-01",
    needsUrl: true, first: "terminal",
    how: "TerminalPal asks the Internet Archive's Wayback Machine (its availability API) for the copy of the page nearest that date, downloads it and the live page, and reports what changed, quoting both copies.",
  },
  {
    name: "premortem", group: "Prove it", kind: "team", usage: "", summary: "How this plan fails: hostile worlds from real cases", example: "/premortem",
    deny: ["terminal"],
    how: "Treat the work item as a plan. Name 3 to 5 hostile worlds that would break it (a traffic spike, an outage, a dependency slipping, a policy or price change), find a real public case of each with research, and say which steps survive each world and which need a change.",
  },
  {
    name: "ready", group: "Checks", kind: "team", usage: "", summary: "Is this item ready to start?", example: "/ready",
    deny: NO_TOOLS,
    how: "Check the work item against a definition of ready: a clear outcome, acceptance criteria, an owner, an estimate or size, a due date when it matters, and no open blocker. First line READY or NOT READY, then each check with the evidence quoted from PAGE CONTEXT.",
  },
  {
    name: "done", group: "Checks", kind: "team", usage: "", summary: "Is every acceptance criterion met, with evidence?", example: "/done",
    how: "Treat each acceptance criterion or definition-of-done line as a condition. For each, write MET, NOT MET or CANNOT SEE with quoted evidence; use the browser or the terminal to gather evidence where a criterion can be checked. Never MET without evidence. First line: DONE only when every condition is MET, else NOT DONE.",
  },
  {
    name: "dupes", group: "Checks", kind: "team", usage: "", summary: "Likely duplicates of this item in its project", example: "/dupes",
    deny: NO_TOOLS, similar: true,
    how: "Compare this work item with SIMILAR WORK ITEMS and RECENT WORK ITEMS in PAGE CONTEXT. List the likely duplicates, most likely first, with the overlapping words quoted from both, or say there are none. Name keys exactly as listed.",
  },
  {
    name: "blockers", group: "Checks", kind: "team", usage: "", summary: "What blocks this item, and what would unblock it", example: "/blockers",
    deny: NO_TOOLS,
    how: "From LINKS in PAGE CONTEXT, list each item that blocks this one and is not done, with its status and what the comments say about it. For a blocker outside Jira (a vendor release, a status page), write the /waitfor order a person could start, under Proposed changes.",
  },
  {
    name: "battle", group: "Contests", kind: "contest", usage: "[teams:N] <question>", summary: "Teams on different models argue; a blind judge decides", example: "/battle teams:3 Postgres or DynamoDB for the event store?",
    mode: "battle", n: 3, frame: (q) => q,
  },
  {
    name: "jury", group: "Contests", kind: "contest", usage: "<question>", summary: "For and against, then a verdict", example: "/jury should we ship on Friday?",
    mode: "battle", n: 2,
    frame: (q) => `Jury: decide yes or no. ${q} One team argues for and the other against; the verdict names the one reason that decides it and the evidence that would change it.`,
  },
  {
    name: "loop", group: "Contests", kind: "contest", usage: "[rounds:N] <task>", summary: "Rounds that attack the weakest point of the best answer", example: "/loop rounds:3 harden this migration plan",
    mode: "loop", n: 3, frame: (q) => q,
  },
  {
    name: "forecast", group: "Contests", kind: "contest", usage: "<question>", summary: "Teams give a probability, with reasons", example: "/forecast will this ship by its due date?",
    mode: "battle", n: 3,
    frame: (q) => `Forecast: give a probability from 0 to 100% for this: ${q} Show the reasons and the evidence behind the number, using the work item's own history and the project's recent items.`,
  },
  { name: "waitfor", group: "Standing orders", kind: "order", usage: '<page> shows|lacks "<text>" [then to <status>] [by yyyy-mm-dd]', summary: "This item moves itself when the outside world changes", example: '/waitfor github.com/acme/sdk/releases shows "v2.3.0" then to To Do' },
  { name: "watch", group: "Standing orders", kind: "order", usage: "<page> [by yyyy-mm-dd]", summary: "Comment here whenever a page changes", example: "/watch stripe.com/docs/upgrades" },
  { name: "orders", group: "Standing orders", kind: "control", usage: "", summary: "List this item's standing orders", example: "/orders" },
  { name: "check", group: "Standing orders", kind: "control", usage: "", summary: "Check this item's active orders now", example: "/check" },
  { name: "stop", group: "Standing orders", kind: "control", usage: "<id>", summary: "Stop a standing order", example: "/stop o1" },
  { name: "help", group: "Control", kind: "control", usage: "[command]", summary: "The commands, or one command in detail", example: "/help waitfor" },
  { name: "confirm", group: "Control", kind: "control", usage: "", summary: "Start the standing order you were just shown", example: "/confirm" },
  { name: "cancel", group: "Control", kind: "control", usage: "", summary: "Drop the standing order you were just shown", example: "/cancel" },
  { name: "share", group: "Control", kind: "control", usage: "", summary: "Post my last answer here as a comment", example: "/share" },
  { name: "why", group: "Control", kind: "control", usage: "", summary: "The referee's check of my last answer, quote by quote", example: "/why" },
  { name: "budget", group: "Control", kind: "control", usage: "", summary: "Today's use on this site and the ceilings", example: "/budget" },
];

export const SOON: readonly { name: string; summary: string }[] = [
  { name: "estimate", summary: "an estimate from how long similar Done items took" },
  { name: "tryout", summary: "run another agent on test work items and grade every result" },
  { name: "court", summary: "prosecution and defence challenge each other's quotes; code strikes what it cannot find" },
  { name: "every", summary: "repeat a command on a schedule (today: a Jira Automation rule with the command as its prompt)" },
  { name: "radar", summary: "dated, cited vendor news for a component, on a schedule" },
  { name: "bounty", summary: "a PayPal sandbox bounty paid when /done passes" },
  { name: "undo", summary: "put back what a standing order changed" },
  { name: "replay", summary: "the recording of the last browser run" },
];

const ALIASES: Record<string, string> = { debate: "battle", vote: "jury", commands: "help", duplicates: "dupes", dup: "dupes", blocked: "blockers", wait: "waitfor", unwatch: "stop", verify: "prove", test: "smoke" };

export const LEVEL_NAMES = ["light", "standard", "high", "ultra"] as const;
export type LevelName = (typeof LEVEL_NAMES)[number];
export interface Options {
  teams?: number;
  rounds?: number;
  level?: LevelName;
  every?: number;
}

export type CommandRead =
  | { kind: "none" }
  | { kind: "command"; spec: CommandSpec; arg: string; options: Options }
  | { kind: "unknown"; typed: string; suggestion: string | null }
  | { kind: "soon"; name: string; summary: string };

const TOKEN = /(^|\s)\/([a-zA-Z][\w-]{0,23})(?=\s|$)/;
const OPTION = /(^|\s)(teams|rounds|level|every):(\S+)/gi;
// What may stand before the command on its line: a mention, as plain text ("@Ultra Pals") or as Jira's account link.
const MENTION = /^(@\S+(\s+\S+){0,3}|\[~accountid:[^\]\s]{1,128}\])$/;

/** Pure. Edit distance, for "did you mean". */
export function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

/** Pure. The closest known command name to what was typed, if it is close enough to be a typo. */
export function suggest(typed: string): string | null {
  const names = [...COMMANDS.map((c) => c.name), ...Object.keys(ALIASES), ...SOON.map((s) => s.name)];
  let best: { name: string; d: number } | null = null;
  for (const n of names) {
    const d = distance(typed, n);
    if (!best || d < best.d) best = { name: n, d };
  }
  if (!best || best.d > 2 || best.d >= Math.max(2, Math.ceil(typed.length / 2))) return null;
  return ALIASES[best.name] ?? best.name;
}

const intIn = (v: string, lo: number, hi: number): number | undefined => {
  const n = /^\d{1,5}$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : undefined;
};

/** Pure. `teams:3 rounds:2 level:high every:60` anywhere on the command's first line; unknown values are ignored. */
export function readOptions(line: string): { options: Options; rest: string } {
  const options: Options = {};
  const rest = line.replace(OPTION, (_m, lead: string, name: string, value: string) => {
    const k = name.toLowerCase();
    const v = value.toLowerCase();
    if (k === "teams") options.teams = intIn(v, 2, CONTEST_CAP);
    else if (k === "rounds") options.rounds = intIn(v, 2, CONTEST_CAP);
    else if (k === "every") options.every = intIn(v, 1, 99_999);
    else if ((LEVEL_NAMES as readonly string[]).includes(v)) options.level = v as LevelName;
    return lead;
  });
  for (const k of Object.keys(options) as (keyof Options)[]) if (options[k] === undefined) delete options[k];
  return { options, rest: rest.replace(/[ \t]{2,}/g, " ").trim() };
}

/**
 * Pure. The slash command in a text, if it starts with one. Before the command there may only be a mention, so "please /run" and
 * paths such as "/var/log" are ordinary text. Everything after the command, including later lines (a pasted snippet), is its argument.
 */
export function readCommand(text: string): CommandRead {
  const t = text.trimStart();
  const nl = t.indexOf("\n");
  const firstLine = nl < 0 ? t : t.slice(0, nl);
  const m = TOKEN.exec(firstLine);
  if (!m) return { kind: "none" };
  const before = firstLine.slice(0, m.index).trim();
  if (before && !MENTION.test(before)) return { kind: "none" };
  const typed = m[2].toLowerCase();
  const name = ALIASES[typed] ?? typed;
  const spec = COMMANDS.find((c) => c.name === name);
  if (!spec) {
    const soon = SOON.find((s) => s.name === name);
    return soon ? { kind: "soon", name: soon.name, summary: soon.summary } : { kind: "unknown", typed, suggestion: suggest(typed) };
  }
  const after = t.slice(m.index + m[0].length);
  const lineEnd = after.indexOf("\n");
  const { options, rest } = readOptions(lineEnd < 0 ? after : after.slice(0, lineEnd));
  const more = lineEnd < 0 ? "" : after.slice(lineEnd + 1).trim();
  return { kind: "command", spec, arg: [rest, more].filter(Boolean).join("\n"), options };
}

/** Pure. The first web address in a text, as written (a bare domain counts when it has a path or a known shape). */
export function firstUrl(text: string): string | null {
  const m = /\bhttps?:\/\/[^\s"'<>\u201c\u201d)\]]+/i.exec(text) ?? /(?:^|\s)((?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|ai|co|cloud|sh|so|gg|me|us|uk|in|de)(?:\/[^\s"'<>\u201c\u201d)\]]*)?)(?=\s|$|[.,;:!?])/i.exec(text);
  if (!m) return null;
  const raw = (m[1] ?? m[0]).replace(/[.,;:!?]+$/, "");
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
}

/** Pure. A self-contained task for the Pal that goes first: subagents cannot see the conversation or the work item. */
export function firstTask(spec: Extract<CommandSpec, { kind: "team" }>, arg: string, url: string | null): string {
  const where = url && !arg.includes(url) ? `\nThe page: ${url}` : "";
  return `${spec.how}\n\nWhat the person asked (/${spec.name}): ${arg.slice(0, 1_200) || "(nothing more)"}${where}\nReport back exactly what you saw, with the output or the page text quoted verbatim.`;
}

const line = (c: CommandSpec): string => `- \`/${c.name}${c.usage ? ` ${c.usage}` : ""}\` ${c.summary}`;

/** Pure. /help: every command by group, or one command in detail. */
export function helpText(about = ""): string {
  const q = about.trim().replace(/^\//, "").toLowerCase();
  if (q) {
    const name = ALIASES[q] ?? q;
    const c = COMMANDS.find((x) => x.name === name);
    if (c) return `**/${c.name}${c.usage ? ` ${c.usage}` : ""}**\n\n${c.summary}.\n\nExample: \`${c.example}\``;
    const s = SOON.find((x) => x.name === name);
    if (s) return `**/${s.name}** is coming soon: ${s.summary}.`;
    const hint = suggest(q);
    return `There is no /${q} command.${hint ? ` Did you mean /${hint}?` : ""} Type /help for the list.`;
  }
  const groups = [...new Set(COMMANDS.map((c) => c.group))];
  const blocks = groups.map((g) => `**${g}**${GROUP_BLURB[g] ? ` (${GROUP_BLURB[g]})` : ""}\n${COMMANDS.filter((c) => c.group === g).map(line).join("\n")}`);
  return [
    "**UltraPals commands.** Type one after @UltraPals in a comment, in a chat with UltraPals, or as the prompt of a Jira Automation rule. Without a command, UltraPals reads your request and chooses its own approach.",
    ...blocks,
    `**Options:** \`teams:N\` and \`rounds:N\` (2 to ${CONTEST_CAP}), \`level:light|standard|high|ultra\`, \`every:<minutes>\` for standing orders (at least 30).`,
    `**Coming soon:** ${SOON.map((s) => `/${s.name}`).join(" ")}`,
  ].join("\n\n");
}
