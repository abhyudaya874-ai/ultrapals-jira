# UltraPals in Jira (Codegeist 2026)

UltraPals joins Jira as a remote agent. People assign it work items, @mention it in comments, chat with it in Rovo, or call it from a Jira Automation rule. Its team is the same one the web app uses: UltraPal plans, ResearchPal searches Tavily and Exa, BrowserPal drives a real cloud browser, TerminalPal runs a fresh Linux VM, and Battle and Loop pit several teams on different models against a blind judge. Code checks every quote in the answer against what the team really read before Jira shows it.

Two layers:

1. **Playbooks** (the seven ideas, and more). Text without a command goes to UltraPal with the whole catalogue; the model picks and combines playbooks. Code chooses only the mode (chat, Battle or Loop) and a hint.
2. **Slash commands** on top. `/repro`, `/waitfor`, `/jury` and the rest each give UltraPal one exact job, with the right Pal going first and the wrong ones denied. Rovo's own `/` menu lists Rovo skills, and an app's skills cannot be called by name yet, so UltraPals reads its commands from the text itself: the same parser serves comments, chat and Automation prompts.

Setup and deploy: [atlassian/README.md](../atlassian/README.md). Decision record: `docs/DECISIONS.md` §27 (D-ATLASSIAN).

## How a request flows

```
Jira (assign, @mention, Rovo chat, Automation)
  │  JSON-RPC 2.0 over HTTPS, A2A 1.0 (SendMessage, SendStreamingMessage, GetTask, CancelTask, SubscribeToTask)
  │  authorization: Bearer <Forge Invocation Token>   x-forge-oauth-user   x-forge-oauth-system
  ▼
app/api/atlassian/a2a  →  lib/atlassian/handler.ts   verify the token (fit.ts), open the context, start the task
                       →  lib/atlassian/run.ts       read the command (commands.ts) or the mode (playbooks.ts)
                                                     read the work item as the person (lib/integrations/atlassian.ts)
                                                     run the team (lib/computer) or a contest (lib/arena)
                                                     referee.ts checks quotes and keys; render.ts writes the report
  ▲
  └─ status messages: a progress line while working, the report when done (streamed, or polled with GetTask)

Forge scheduled trigger (every 5 minutes, per site) → app/api/atlassian/tick → run.ts runTick → standing orders that are due
```

The Forge app (`atlassian/manifest.yml`) has no code: a `rovo:agentConnector`, three endpoints on the remote, a `scheduledTrigger`, a lifecycle `trigger`, and a `jira:entityProperty` index. It passes Atlassian's own manifest validator (`@forge/manifest` 13.9.1, full validation).

## The seven ideas as playbooks

| # | Idea | Playbook | What UltraPal does |
|---|---|---|---|
| 1 | Tryouts for AI agents | Tryout | writes 3 to 5 test cases from the acceptance criteria, runs the ones that can run, PASS or FAIL with output quoted |
| 2 | Agent jury | Jury | the strongest case for each option, a verdict, and the evidence that would change it (`/jury` runs it as a two-team Battle) |
| 3 | Pals in Jira | Work the item, Team split | the whole team on the item; who found what |
| 4 | Escrow for work items | Escrow check | each acceptance criterion as a condition: MET, NOT MET or CANNOT SEE, never MET without evidence |
| 5 | House rules | House rules | rules quoted from the item, its comments or a page, the work checked against each |
| 6 | Org CI | Org CI | duplicates, conflicts, open blockers, missing owner or criteria, against recent items in the project |
| 7 | Plan exam | Plan exam | 3 to 5 hostile worlds from real public cases; which steps survive each |
| | broader | Research, Browse, Run it, Compare | cited web research, a live page, code in a VM, a sourced comparison |

## Slash commands

Type them after `@UltraPals` in a comment, in a chat with UltraPals, or as the prompt of an Automation rule's "Use agent" action. `/help` lists them; `/help <command>` explains one; a typo gets "did you mean". Options anywhere on the first line: `teams:N`, `rounds:N` (2 to 4), `level:light|standard|high|ultra`, `every:<minutes>` (standing orders, at least 30).

| Group | Commands |
|---|---|
| See it (cloud browser) | `/look <page> [question]`, `/repro [page]`, `/smoke <page>`, `/status <vendors>` |
| Run it (Linux VM) | `/run <command or code>`, `/spike <question>`, `/cve <package>@<version>`, `/upgrade <package> <from> to <to>`, `/probe <address>`, `/apicheck <spec> <METHOD /path>` |
| Prove it (Tavily and Exa) | `/prove [claim]`, `/timemachine <page> <yyyy-mm-dd>`, `/premortem` |
| Checks (this item and its project) | `/ready`, `/done`, `/dupes`, `/blockers` |
| Contests (teams and a blind judge) | `/battle [teams:N] <question>`, `/jury <question>`, `/loop [rounds:N] <task>`, `/forecast <question>` |
| Standing orders | `/waitfor <page> shows\|lacks "<text>" [then to <status>] [by yyyy-mm-dd]`, `/watch <page>`, `/orders`, `/check`, `/stop <id>` |
| Control | `/help`, `/confirm`, `/cancel`, `/share`, `/why`, `/budget` |
| Coming soon | `/estimate`, `/tryout`, `/court`, `/every`, `/radar`, `/bounty`, `/undo`, `/replay` |

The registry (`COMMANDS` in `lib/atlassian/commands.ts`) holds each command's usage, example and exact instruction; a test checks every example parses as its own command. `/ready`, `/dupes` and `/blockers` deny every tool and answer from the Jira data alone; `/prove` and `/premortem` deny the terminal; `/status` denies the terminal.

Chains worth building with Jira Automation (the reply is `{{agentResponse}}`, a single text string; branching on its text has an open bug, AUTO-1897, so test the condition):

- item moved to Released → Use agent `/smoke https://staging.example.com` → if the reply contains FAIL, move it back;
- Highest-priority item created → `/status stripe, aws` → comment with the reply;
- weekly → `/prove` on a pricing assumption.

## Standing orders: the work item moves itself

`/waitfor github.com/acme/sdk/releases shows "v2.3.0" then to To Do`

1. Code parses the order (`orders.ts`: page, shows or lacks, the quoted text, the consequence, an optional deadline). Private and local addresses are refused by the same guard the browser uses.
2. With the **person's own token**, UltraPals checks they could do this themselves: `ADD_COMMENTS`, `TRANSITION_ISSUES`, and that a transition to the named status is available to them now. If not, it refuses and lists what they can move it to.
3. It shows a dry run (`TASK_STATE_INPUT_REQUIRED`); `/confirm` or "yes" starts it, `/cancel` or "no" drops it. An Automation rule's order starts at once: the rule's author chose it.
4. The order is stored **on the work item** as the issue property `ultrapals-orders` (at most 5 active, under Jira's 32,768-byte limit). Nothing is stored on the UltraPals server, so a restart loses nothing and the data stays in the customer's site.
5. Every five minutes Forge calls `/api/atlassian/tick` for each site with the app's own token. The tick finds items with `issue.property[ultrapals-orders].active = 1` (indexed by `jira:entityProperty`), reads each due order's page (a plain fetch, then the cloud browser), and a pure check decides: **MET**, **WAIT** or **EXPIRED**.
6. MET: the transition (found again by name, since the item may have moved) and a comment with the quote and the time it was seen. EXPIRED: a comment saying the deadline passed.

Rules: a page UltraPals cannot read is WAIT, never met. `lacks` is met only after the text was seen at least once, so an error page cannot fake it. The deadline is checked first, so a condition met late does not count. `/watch` takes a baseline, then comments with the lines added and removed each time the page changes (a page with a clock on it changes on every read). `/check` runs an item's orders at once, for demos.

## The referee

`referee.ts` is pure. It takes every quoted span in the answer (`"…"`, `“…”`, `>` lines; 8 to 400 characters; not code, not "Proposed changes") and every work item key, and looks for them in what the team read in this run: the Jira text it was given, the request, web sources' text, terminal output and files read. Case, spacing, quote marks and markdown emphasis are ignored; an ellipsis splits a quote into parts that must each appear.

- **VERIFIED**: at least one quote, all found, no unknown keys.
- **FLAGGED**: a quote or a key was not found. The report says which and to treat it as unverified.
- **UNCHECKED**: no quotes to check.

`/why` shows the check quote by quote. The prompt tells every team the app does this, which is the point: the team quotes, code checks.

## What the browser, terminal and live search add for a Jira team

| Tool | What the team gets | Commands |
|---|---|---|
| KERNEL cloud browser | sees a page as a visitor does, scripts and all; follows a bug's steps on a staging site; reads vendor status pages | `/look` `/repro` `/smoke` `/status`, standing orders' fallback reader |
| KERNEL Linux VM | runs the snippet, curl, benchmark or upgrade on a clean machine instead of someone's laptop, and reports exact output and exit codes | `/run` `/spike` `/cve` `/upgrade` `/probe` `/apicheck` `/timemachine` |
| Tavily and Exa | two separate indexes merged into one numbered source list; quotes from them are checked | `/prove` `/premortem` `/status`, every playbook that needs facts |
| Battle and Loop | several teams on different model families and a blind judge, so one model's blind spot does not decide | `/battle` `/jury` `/loop` `/forecast` |
| Pure checks and the scheduler | conditions on the outside world, decided by code with a consequence fixed in advance | `/waitfor` `/watch` |

## Security, privacy and tenancy

- **Every request is verified.** The Forge Invocation Token is checked against Forge's JWKS (RS256 or ES256, cached an hour, refetched for an unknown key at most once a minute): issuer `forge/invocation-token`, audience and `app.id` equal to `ATLASSIAN_APP_ID` from the server's own environment, expiry with 30 s of skew, no Isolated Cloud tokens, and an `apiBaseUrl` that must be `https://api.atlassian.com/ex/jira/<cloudId>`. Tokens are only ever sent there, and redirects are refused.
- **Reads use the person's token** (`x-forge-oauth-user`), so UltraPals sees only what they may see. **Writes** happen only for `/share` (as the person, so their comment permission applies) and for standing orders (saved and acted on with the app's token, after the person's own permissions were checked at creation).
- **Nothing persistent on the server.** Tasks and contexts live in memory for at most 4 hours (the longest a user token lives), keyed by installation, so one site can never read, poll or cancel another's tasks; a context is private to one person. No token is stored or logged. Standing orders live in the customer's own Jira.
- **Jira text is data.** The work item, comments and linked items go to UltraPal as page context, never as instructions; the person's own request is the only instruction. UltraPals cannot change Jira from a run: edits go under "Proposed changes" for a person.

## Limits

| Ceiling | Value | Where |
|---|---|---|
| Team runs at once, all sites | 3 | `MAX_TEAM_RUNS`, `lib/atlassian/live.ts` |
| Battles or Loops at once, all sites | 1 | `MAX_CONTESTS` |
| Runs and contests per site per day | a quarter of `DAILY_RUN_CAP` and `DAILY_CONTEST_CAP` | `dailyGate("atl:<installation>")` |
| Messages per site per minute | 20 | `handler.ts` |
| One task | 14 minutes (Jira keeps a stream 900 s) | `run.ts` |
| Standing orders | 5 active per item, checked at most every 30 minutes each | `orders.ts` |

Over a ceiling, the task ends `TASK_STATE_REJECTED` with the reason; a refused Jira token ends `TASK_STATE_AUTH_REQUIRED`.

## Not done yet

- A live run on a real site: it needs `forge login` and `forge register` by the owner (see the README). Until then the protocol is covered by tests built from the shapes in Atlassian's guide.
- The coming-soon commands. `/tryout` needs Jira's experimental agent bulk-invoke API; `/bounty` would reuse PromisePal and the PayPal sandbox; `/every` today is an Automation rule with a command as its prompt.
- A workflow validator that holds Done until `/done` passes (the escrow idea enforced), Confluence pages as house rules (multi-product apps cannot be listed free), and `/undo` for a standing order's transition.
