# DECISIONS: choices that differ from the original rule text, and why

These were flagged as "decisions" when this pack was delivered. They are deliberate and tested, not defects.
If you disagree with one, change it through the named workflow, in one commit, with the tests.

## 1. Time is `nowMs: number`, not `now: Date`

Original rule: `VerdictInput.now: Date`. Now: `nowMs` (epoch milliseconds) and `windowEndsAtMs`.

**Why:** the replay feature recomputes a verdict from its stored input (`GET /api/verdict/replay`). The input is stored as JSON.
A `Date` does not survive a JSON round trip (it comes back as a string), so a `Date`-based input could not be replayed byte-for-byte.
An integer survives exactly. It also removes `new Date()` / timezone parsing from the pure file entirely, and makes the boundary test trivial
(`nowMs >= windowEndsAtMs`). The test "survives a JSON round trip of its input" in `lib/verdict.test.ts` is the guard.

**If you really want `Date` at the edges:** keep `nowMs` in `lib/verdict.ts` and convert at the boundary:
`nowMs: new Date(x).getTime()` in the route, `new Date(ms)` in the UI. Do not change the pure function's input type.

## 2. The verdict has world conditions and 3 extra reason codes

`CONDITION_MET`, `CONDITION_PENDING`, `CONDITION_UNMET` (and the `world: ConditionFact` input).

**Why:** without a condition in the world, Channel3 (a product price) and KERNEL (a page's text) have no job: PayPal alone can only tell you that
the payer approved an amount. The condition is what makes it a *standing* promise. Vendor data enters as a **frozen snapshot** and the verdict stays pure.
A promise with `condition: {kind:"none"}` behaves exactly like the original product (`AMOUNT_MET` / `AMOUNT_SHORT` / …).

**To remove it:** delete the three codes via `add-reason-code` in reverse, set `Condition = {kind:"none"}` only, drop `resolver`. You lose Channel3/KERNEL's role.

## 3. Payable currencies exclude INR

PayPal ended domestic payment services in India in 2021 and the Orders API rejects INR. `SUPPORTED_CURRENCIES` is the payable list;
INR stays parseable so an INR product reads fine and then yields `CURRENCY_MISMATCH` (WAIT). Demo in USD. (`check-invariants.mjs` fails if INR is added to the payable list.)

## 4. Astropods hosts an agent that calls us, not the other way round

The docs describe deployed agents as human-facing (web UI behind sign-in, Slack) and `frontend` agents as port-80 web apps; they do not describe a
programmatic invoke API. So the concierge calls our read-only endpoints and the app only links to it.

## 5. D-UI: Perplexity-Computer skin overrides (authorized 2026-11-08)

The UI overhaul task (`make Standing Promise look and behave like Perplexity Computer`) carries four owner-authorized
overrides. Everything else in `.devin/rules/*` still binds.

- **O1 — Permanent dark theme, no toggle.** Rule 20 lists "dark mode" under Deferred by default; the owner authorized a
  permanent dark theme for this overhaul (no toggle, no OS switch). Token values live in `app/globals.css` `@theme`.
- **O2 — Presentational files may exceed 60 changed lines.** Still one concern per file; the cap is waived for new UI
  files only, not for money-path or agent code.
- **O3 — A source file and its own `*.test.ts` count as one file** toward the "2 files per slice" cap.
- **O4 — CSS-only motion up to 200ms** (disclosure, drawer, pulse). No JS animation, no animation library.

## 6. D-BROWSE: Promise Browser overrides (authorized 2026-11-08)

The owner asked for an agentic browser (Comet-style, live in the UI) that pays through Standing Promises, CrawlerPal-style.
Three narrow overrides; everything else in `.devin/rules/*` still binds.

- **O5 — One extra browser origin, at runtime only.** The page may embed the KERNEL live view (`*.kernel.sh`, `*.onkernel.com`)
  in an iframe. The URL comes from the server and passes `safeLiveViewUrl` (https + host allowlist) before it reaches `src`;
  no source file names the host (the `no-external-origins` test stays untouched). Read-only by default, "Take over" is explicit.
- **O6 — The dev server may sit behind a free quick tunnel.** A cloud browser cannot reach `localhost`, so `PUBLIC_URL` points at
  the tunnel (trycloudflare). Sandbox money only. While the tunnel runs, `/api/promise` is publicly writable: stop the tunnel when not demoing.
- **O7 — Credentials never reach a model.** The PayPal sandbox buyer login is scripted server code (`PAYPAL_SANDBOX_BUYER_*` via
  `getEnv`), run on the live browser so it is visible, but the LLM only sees "approval done". Payment is always a Standing Promise
  (create -> approve -> settle); the verdict stays `computeVerdict`, and the agent can never call or influence it.

## 7. D-COMPUTER: one agent, not modes (authorized 2026-11-08)

The owner asked for a Perplexity-Computer surface: "I don't want ask mode as a standalone feature… all must be
connected." Consequences recorded so the structure is not re-litigated:

- **One chat, one endpoint.** `POST /api/agent` streams `CEvent`s for every request; `AgentProvider` lives in
  `AppShell` so the same conversation follows the user across `/`, `/p`, `/board`, `/timeline`. The earlier
  standalone `/ask` page, `components/ask/*` and `POST /api/research` were removed; their pure parts
  (`lib/research/*`, `AnswerText`, `SourcePane`) moved under `components/agent/`.
- **Screen context, not screen scraping.** The client sends `path`; on `/p?id=` the server adds the promise's
  stored facts (title, amount, state, condition, latest verdict, event kinds) as read-only `pageContext`.
  Selected text arrives as capped `attachments`. Nothing else on screen is captured.
- **Subagents are workers, not products.** research/browser/terminal run inside `runMain` on one shared KERNEL
  VM; they emit the same `CEvent` stream and report back to the main agent as messages. No subagent has its own
  route, page or session.
- **Free models only, enforced.** OpenRouter calls require the `:free` suffix (`isFreeModel`); Groq uses its
  free-tier chat models. Rotation + 429 cooldown live in `lib/computer/model.ts`.
- **The agent still cannot touch money.** It has no write tool; PayPal actions stay on the promise path
  (create/approve/settle via `/api/promise`). A future paywall beat (CrawlerPal-style 402) must route payment
  through a Standing Promise — never a direct capture.

## 8. D-PAYWALL: newsroom 402 + promise-agent payment (2026-11-08)

CrawlerPal beat: premium newsroom articles answer HTTP 402 with a `standing-promise` offer; a captured
Standing Promise unlocks them. Consequences:

- **Proof, not payment, is the condition.** `/api/newsroom/proof?article=<slug>` returns `locked:<slug>` or
  `unlocked:<slug> order=<STATUS>` — that public URL is the promise's `page_contains` needle, so the verdict
  path stays pure: PayPal order APPROVED + captured promise = unlock. No new reason codes, no protected edits.
- **The promise agent owns the money story.** `lib/computer/promise-agent.ts` matches the article (weighted
  slug/title/dek scoring, premium fallback for vague tasks), creates the promise via `/api/promise`, approves
  the sandbox order on the session's live VM (`paypal-approve.ts`, credentials never reach a model), settles,
  and returns the unlock URL. Main only delegates; the promise agent only ever calls the public ops.
- **Scripted approval is best-effort.** PayPal serves variants (en/pt_BR, honeypot password fields, two checkout
  UIs, cleared programmatic fills) that make full automation unreliable. The adapter uses visible-field selectors,
  real keystrokes and text-matched buttons, degrades honestly, and the agent then polls PayPal ~75s so a manual
  approval on the visible browser still completes the flow — that IS the demo beat.
- **Resolver budget raised for cloud browsers.** `kernel.observePage` spins a full cloud browser (~13-18s cold);
  the 14s resolver cap discarded completed snapshots as `unavailable` → FACT_MISSING → WAIT. Resolver is now
  20s inside a 30s cycle budget (`lib/agent/{registry,budget}.ts` — runtime layer, not the verdict).
- **`PUBLIC_URL` is required for the paywall proof.** `page_contains` URLs must pass `assertPublicHttpUrl`
  and KERNEL observes from the cloud, so the tunnel origin is used for proof/article URLs while `APP_URL`
  stays the app's own base.

## 9. D-LLM: four-provider free LLM layer (authorized 2026-11-09)

- **O8 — `lib/swarm/**` is a new top-level module** (5th-file rule satisfied once, here). Pure code plus the governor,
  `askJson` and `fanOut` toolkit. Its tests count with the file they test (as O3).
- **O9 — Size cap waived for test tables only.** Money-path and agent code keep the 60-line slice cap.
- Free models only on all four providers; allowlists are the enforcement. A paid or unknown model id is refused before any request.
- The LLM layer produces typed DATA. It never builds a Verdict and never reaches PayPal.
- **O18 — Owner-funded paid credits supersede "free-only" (authorized 2026-11-10).** TokenRouter
  (api.tokenrouter.com/v1), NVIDIA NIM (integrate.api.nvidia.com/v1) and Bluesminds (api.bluesminds.com/v1) join the
  provider layer behind `CAP_*` flags. The allowlist is still the only way a model id reaches the wire — the rule is now
  "allowlisted-only", not "free-only". Rotation is a full-roster round-robin with per-provider cooldowns
  (`lib/computer/model.ts`). Every new model id was confirmed in that gateway's live `/v1/models` before listing.

## 10. D-TREE: bounded recursive subagents (authorized 2026-11-09)

- **O10 — Tree shape is requested by models but ADMITTED by a pure function (`admitSpawn`)** inside `lib/swarm/tree/**`.
  Depth, fan-out, node count, privileges, budget and VM leases are code constants, not model choices.
- Children never get more capability than their parent (attenuation). No node at any depth reaches PayPal, the DB or a verdict.
- `lib/agent/**` keeps its fixed graph (rule 60). D-TREE does not apply there.

## 11. D-BUILDER: canvas editor for charters (authorized 2026-11-09)

- **O11 — The run view stays a list** (no tree canvas). Only the Chartering Office screen may show a node canvas.
- **O12 — Pointer drag is JavaScript;** motion stays CSS-only up to 200 ms (D-UI O4).
- **O13 — No new dependency or origin:** hand-built SVG plus pointer events.

## 12. D-CAMPUS: university naming layer — SUPERSEDED by D-PALS (2026-11-10)

The owner rejected the university theme. `lib/campus/**` was never built and must not be.

## 12b. D-PALS: the app is UltraPals (authorized 2026-11-10)

- **O19 — Display names only.** The app is **UltraPals**; the lead is UltraPal and the workers are ResearchPal, BrowserPal,
  TerminalPal, PromisePal (next to PayPal, on purpose). `lib/computer/pals.ts` is the single display map (`PAL_NAMES`, `palName`).
  Roles, ids, events, reason codes and receipts keep their canonical names; the delegate JSON still says `research|browser|terminal|promise`.
- "Standing Promise" stays as the name of the money mechanism (create -> approve -> settle), not of the app.
- New agents follow the same rule: a `<Thing>Pal` display name, a canonical role in data.

## 13. D-RIVAL: exchange programme (authorized 2026-11-09)

- **O15 — Exchange Fellows act only in competitor TEST environments** with test keys scoped outside the VM. Key prefixes are
  validated and any live key is refused.
- **O16 — Never enter a real card.** If a signup asks for one, the row is NOT_MEASURABLE (card required) and that rival is dropped.
- **O17 — Rival rows compare structure only** (never sandbox milliseconds, approval rates or fees) and carry a provenance label.

## 14. D-EXAM: RivalPal and the exam ladder (authorized 2026-11-10)

- **O20 — `lib/pals/**` is a new top-level module** (5th-file rule satisfied once, here). Pure code plus injected deps; tests count with
  the file they test (O3). It never imports a vendor adapter: search and models arrive through `GenDeps`.
- **Examiners, not deciders.** RivalPal researches how a deal fails (Tavily + Exa), spawns rivals, attacks the REAL `computeVerdict`
  with ten hostile worlds (`lib/pals/attacks.ts`) and reports a ladder. It changes nothing at runtime and never moves money. The seal
  (SEALED / CONDITIONAL / REFUSED) applies to a program before it ships, never to a runtime verdict.
- **Cite or die.** A rival survives only if every source is a page the fetcher fetched, every quote is a substring of that page, the
  timestamp and operator are the fetcher's (never the model's), `thesisOwner` appears in the evidence and the counter points at
  developer.paypal.com. Cited is not true: a substring check proves the quote exists, so every rival carries a confidence
  (independent domains, staleness) and one-domain rivals are `low`.
- **Fixed bars, honest blanks.** Pass lines live in `ARCHETYPE_TABLE`; the model never writes one. A missing measurement is
  NOT_MEASURABLE and never a pass. The judge always faces the full battery; other axes appear only where a cited rival owns them, and
  the rest print as excluded.
- **Known limit.** A text-only exam cannot observe most non-counterparty axes (identity, reversal need a real run), so those rows are
  NOT_MEASURABLE and a rival on a hard or unobservable axis REFUSES the deal. Measuring them from a real PromisePal run is the next step.
- Each model gets its own 40s deadline in `callModel` (`MODEL_TIMEOUT_MS`): a live run once spent 144s on stalled models.

## 15. D-SUPERPALS: rival examiners, seeded (authorized 2026-11-10)

- **O21 — The SuperPals are a FROZEN seeded roster** (`lib/pals/superpals.ts`): StripePal, ShopifyPal, ApplePal, AdyenPal,
  WisePal, KlarnaPal, X402Pal, SquarePal. Frozen so scores stay comparable across runs; the bars are analyst-set or measured,
  never model-written. This realises D-RIVAL (O15-O17) with Pal naming: their sandbox keys arrive later, act only in competitor
  TEST environments, never a real card, rows compare structure only.
- **A SuperPal row is the competitive delta on the receipt; it NEVER gates the seal.** A missed delta is information for the
  next build, not a refusal. Only the exam's own rows (lib/pals/ladder.ts ARCHETYPE_TABLE) feed decideSeal.
- **A missing sandbox key is NOT_MEASURABLE with the env key named** (`STRIPE_SANDBOX_KEY not provided yet`) — never a pass,
  never an invented score. X402Pal needs no key: its bar (no human at capture) is measured from the real run log.
- **The run log (`lib/pals/measure.ts`).** PromisePal records what really happened (approved, settled, state, order read-back
  after settle, money ops carried the promise id) and RivalPal measures the exam against it: consent is not capture
  (human_steps_at_capture = 0), a release is only verified when the read-back shows no money moved, and identity is measured
  from the mandate ref on every money op. Until a run exists those rows stay NOT_MEASURABLE.

## 16. D-CHAIN: SuperPals spawn their own workers (authorized 2026-11-10)

- **O22 — D-TREE is realised in `lib/swarm/tree/**` (pure: `types`, `policy`, `budget`, `merge`).** `admitSpawn` is the only place a spawn
  is allowed or refused (reason, privilege, dedupe, repeat, depth, fan-out, nodes, loop caps, budget share, deadline). `attenuate` makes
  a child's tools, spawn kinds and budget an intersection of its parent's. The tool enum has no PayPal, database or money member.
- **The chain is main -> RivalPal -> SuperPal -> ResearchPal.** Each SuperPal sends one script-mode ResearchPal (one Tavily or Exa
  search, 0 model calls). It returns a verbatim cited line (`lib/pals/evidence.ts`). Evidence is context: it never changes a row's
  status and never gates the seal (D-SUPERPALS still binds). Sandbox keys, when they arrive, are a separate Fellow, not this worker.
- **UI follows 9b of the swarm spec:** one status line, one collapsed Process row labelled from counts (`processLabel`), children
  indented at most 2 levels under their parent (`disclosureRows`), declined spawns shown as muted rows, one read-only node panel.
- **Speed:** `callModelHedged` races `hedge` models (default 2) and aborts the loser; an aborted loser is never put on cooldown.
  `generateRivals` starts the default searches while the model plans and caches (queries, pages) per deal for 10 minutes.
- Not built from the long spec, on purpose: charter canvas (D-BUILDER), Case Desk, Proctor, Presenter, live rival sandboxes.
- **O23 — Exam scorecard chart (`lib/pals/chart.ts`, `components/agent/ExamChart.tsx`).** A chart spec holds a kind, a reason and row ids
  only; every plotted number is looked up from the sealed card, so no value can be invented. A row that was not measured is drawn as a
  dashed break, never a zero. Same rows give the same geometry. A model-chosen spec is not wired yet; the default spec is deterministic.

## 17. D-SITUATION: SituationPal compares rails for an idea (authorized 2026-11-10)

- **O24 — SituationPal** takes an idea, picks its payment needs from a CLOSED list (`lib/pals/situation.ts` NEEDS; the model cannot invent
  one), gives every rail (PayPal + 8 rivals) its own Pal, and researches with Tavily and Exa in rounds (max 3, max 27 searches) until each
  (rail, need) pair has a cited answer or a budget ends. The card records why it stopped and how many pairs are still unknown.
- **Cite or die per cell.** A classified cell survives only if its url was fetched for that rail, its quote is a verbatim substring of the page,
  the page names the rail, and the need was one of the idea's. Time and operator are the fetcher's. Unknown is a band (fit..upper), never a zero.
- **Real sandbox checks, structure only (O15-O17).** `lib/integrations/rails.ts`: Stripe TEST mode (`sk_test_` only, capability off for any other
  prefix) and the Square SANDBOX (host hard-coded) each run: bad request -> typed error, charge with the documented test token, same-key
  replay, refund, refund read-back. PayPal is READ-ONLY (a GET of a missing order for its typed error, plus the last real promise run); what
  needs a PayPal write says why it was not measured. The agent still holds no PayPal write tool.
- **Not used:** the Coinbase CDP key pasted by the owner. CDP has no sandbox, so it stays out of `.env.local`; X402Pal is still measured from the run log.
- **The future is an inference.** Fit is today's published support weighted by the idea. Nothing in the card is a forecast and the summary says so.

## 18. D-DESK: SituationPal runs as a Case Desk; no separate Case Desk agent (authorized 2026-11-10)

- **O25 — The Case Desk pipeline lives inside SituationPal** (`lib/pals/recommend.ts`, `lib/computer/situation-agent.ts`): intake from a closed
  list -> typed evidence -> pure rubric `judgeRecommendation` (APPROVE / HOLD / FLAG, closed reason codes, no REJECT) -> blind check -> hashed receipt
  a person confirms. Missing or conflicting evidence is HOLD; a failed sandbox defect check or a blind pick outside the contenders is FLAG.
- **Open-ended rails.** A ScoutPal's models propose rails beyond the nine seeds (Lemon Squeezy, Razorpay ...). A rail enters the comparison only if a
  fetched page names it and the quote is verbatim (`verifyRails`); the comparison is capped at 14.
- **"Until the best is met" is an algorithm, not a vibe.** After each round, rails whose best case (upper bound) cannot reach the leader's cited fit
  are eliminated and no longer searched. Research stops when one rail's cited fit beats every other's best case and the leader's weight is
  >= 75% cited (`best_found`), or on `complete`, `max_rounds` (4), `search_budget` (40), `no_progress`. The card says which.
- **Blind check.** The blind reader's family (the second family in the roster) is fixed up front and every other call is kept off it, so it can never
  be the family that classified the evidence. It sees the typed grid only: no idea text, no rubric, no reasoning. One family reachable = HOLD.
- **The human marker is local.** "I confirm" is stored in the browser's localStorage under the receipt id; it is not a server record.

## 19. D-PROCTOR: scheduled checks that open a case only on a confirmed change (authorized 2026-11-10)

- **O26 — `lib/proctor/**`** (pure `core.ts`, in-memory `store.ts`, `run.ts`) and `POST/GET /api/proctor`. One job today, `sandbox_canary` (the same Stripe-test,
  Square-sandbox and PayPal-read-only checks SituationPal runs). Diff-first: an equal structural fingerprint stops with no further work; a change is
  re-checked at once; only a CONFIRMED change opens a case, subject to a daily case budget and quiet hours. A check that cannot run is `missed`, never "no change".
- **Zero model calls.** `POST` requires `x-proctor-token` when `PROCTOR_TOKEN` is set and is rate-limited. Set the token before exposing the app.
- **Known limit:** state is per server process (a restart makes a new baseline, never a false alarm). Durable state needs a schema change to a protected file.
## 20. D-STREAM: stream per step, show sources, keep artifacts as context (authorized 2026-11-10)
- **O27 — No silent waits.** The hang had three causes: `ask` in `rival-agent.ts` drained model events without emitting, the hedged call dropped the
  leader's reasoning, and the final answer arrived as one delta. `lib/computer/pump.ts` forwards model events as steps, `callModelHedged` forwards
  only the leader's reasoning, and `streamAnswer` + `answerTextSoFar` (`lib/computer/json-text.ts`) stream the answer text out of the partial JSON.
- **Visits are events.** A `visit` CEvent (search query or page read) feeds `Run.visits`; the UI groups them per host (`visits.ts`) and shows chips.
  No favicons or remote images (no external origins): letter tiles from `avatarOf`.
- **Artifacts are RAG context.** Agents write `<agent>-sources.csv`, `<agent>-notes.md`, `rivals.csv`, `situation-*.csv` into the session files
  (mirrored into the VM). `csvOf` neutralises leading `= + - @` (formula guard). `workspaceDigest` puts file names and heads into the main prompt.
- **Reader chain.** `lib/computer/reader.ts`: plain fetch -> live browser (max 3 per conversation, serialized by a lock) -> terminal curl. Every hop
  is SSRF-guarded (`lib/integrations/webpage.ts`). A page under 400 characters counts as unreadable and falls to the next step.
- **Friction is measured.** A scripted PayPal approval counts `BUYER_STEPS = 3` (email, password, pay), logged as `buyer_steps`. The analyst bar is
  <= 2, so friction reads BAR_MISSED after a real run. Latency (`human_steps_at_capture`) reads 0 and is met. Without a real PromisePal run in the
  same chat the exam has nothing to measure, so it stays CONDITIONAL.
## 21. D-WORKSPACE: UltraPal is the main screen; screens became artifacts; automations are real (authorized 2026-11-10)
- **O28 — `/` is UltraPal.** The promise form moved to `/new`. Dashboard, Timeline, Newsroom and Proctor are artifact tabs in the right panel (`components/agent/ArtifactPanel.tsx`),
  opened from the panel's "+" menu, the Artifacts page, or by UltraPal's `open` action. `/board`, `/timeline`, `/newsroom` still exist as URLs (the browser agent and the paywall demo use them).
  `open` writes the same data as CSV under `app/*.csv` in the session workspace (read-only; premium story bodies are never included) so the planner and TerminalPal can read it.
- **O29 — One panel, one tab per artifact.** Tab ids are `browser|terminal|sources|file:<path>|app:<name>|agent:<id>`. A file the agent writes opens beside the chat the first time; later edits update its tab.
  File events carry a line diff (`lib/computer/diff.ts`): added lines green, removed red, long unchanged runs folded; a read shows numbered lines with no red or green.
- **O30 — The model pill is honest.** Light/Standard/High/Ultra change which allowlisted models go first, how many race (2 or 3) and how many planning rounds UltraPal gets (4/6/6/8);
  "Custom" pins one roster model first with the rest as fallbacks. The roster is never filtered (SituationPal's blind check needs a second model family) and a pin that is not on the server roster is ignored.
- **O31 — Pictures are read by a vision model, not by the planner.** The browser shrinks them (max 3, about 270 KB each); the server checks mime, base64 and magic bytes, and
  `lib/integrations/vision.ts` asks `nemotron-3.5-super-vl:free` (then gemma-4) for a description that enters the prompt as data. Nothing is stored. If vision is off, the planner is told the picture could not be read.
- **O32 — Automations run the whole team unattended, inside hard limits.** `lib/automations/**`: schedule (every N minutes >= 30, or daily/weekdays/weekends at a local time), at most 8 automations,
  12 runs per automation per 24 h, one run at a time per process, 8 minute timeout. **PromisePal and `automate` are denied** inside a run: no sandbox money moves and no automation creates another without a person.
  UltraPal's `automate` action works only when the user's own message has a scheduling word (`asksForSchedule`), so a web page cannot talk it into one. After downtime a run happens once, not once per missed interval.
- **Persistence:** `.data/automations.json` (git-ignored), re-read on every operation and replaced atomically. A throwaway disk (free Render) loses it on redeploy; a table needs a migration of protected `db/schema.ts`, a separate decision.
  Scheduler: an in-process 30 s timer started from `instrumentation.ts` (`AUTOMATIONS_SCHEDULER=off` disables it), plus `POST /api/automations/tick` (`x-automations-token` when `AUTOMATIONS_TOKEN` is set) for an external timer.
- **Known limits:** the app has no login, so anyone who can reach it can create automations (bounded by the limits above); conversations are not saved across a page reload (only the files are, in localStorage).
## 22. D-LAYOUT: a calmer stream, a corner browser, resizable panels, search that is a palette, and charts chosen to fit (authorized 2026-11-10)
- **O33 — Pages are opened only when a rail is blocked.** SituationPal first classifies from the search results. A page is fetched (then browser, then curl) only for a rail that is still in the race, still has
  unanswered pairs after its snippets were read, and has an unopened page. The thread says "N rails are still blocked, opening their best pages" so it is visible why.
- **O34 — Events are shown one at a time.** The UI queues stream events and paces them (`components/agent/pace.ts`): files 420 ms apart, site chips 150 ms, steps 70 ms, faster when the backlog grows; a long answer block is cut into word-sized pieces.
  Only the first written file of a run opens a tab by itself; every file is a row with an Open button. The newest file's diff streams in line by line.
- **O35 — The live browser is a small player bottom right** (`BrowserPip`): the real KERNEL view, a ticker of the agent's last browser steps, drag by the top bar, expand to Take over. It replaces the Browser tab.
- **O36 — Panels resize like docked panels.** Drag the seam (min/max per panel), double-click or Enter to collapse into a rail with a vertical title, arrow keys nudge, widths are remembered (`components/shell/layout.ts`). Artifact tabs can be dragged to reorder.
- **O37 — The search icon is a command palette (Ctrl/Cmd+K), not a filter.** Actions, app artifacts, promises, automations and files in one fuzzy list; "Ask UltraPal: …" at the end. Sorting and grouping of the promise list is a separate menu
  (Group by none/date/state, Sort by newest/oldest/name/amount) plus pins and a per-row menu. A promise cannot be renamed or deleted: its history is the audit log.
- **O38 — Charts: a model picks the TYPE and the columns, code supplies every number.** 22 types (`lib/charts/spec.ts`): line, area (stacked, percent), bar (stacked, horizontal), composed, scatter, bubble, pie, donut, radar, radial bar, funnel,
  treemap, sunburst, candlestick, waterfall, heatmap, box plot, pyramid. UltraPal's `chart` action sends the column profile and a few rows to a model, reads its pick, builds the spec from the file's real rows, and `resolveSpec` replaces a pick
  that does not fit the data (a pie of negatives) with a rule-based one and says so. Recharts (new dependency) draws most; candlestick, waterfall, heatmap, box plot and the schedule timeline are hand-drawn SVG.
- **O39 — Dashboard and Timeline show the unattended work.** Dashboard: automation reliability heatmap, run-time candlesticks, agents used, where promised money went (waterfall), outcomes, verdict activity. Timeline: a lane per automation with finished
  and planned runs, Proctor checks and verdicts, plus "Up next" with Run now. UltraPal gets the same data as CSV (`app/automations.csv`, `app/automation-runs.csv`). The AG Studio and Bryntum views stay at `/board` and `/timeline`.

## 23. D-ARENA: UltraPals Battle and Loop, orbs with faces, a quiet interface (authorized 2026-11-10)
- **O40 — The input has three modes: Chat, Battle, Loop** (`ModeBar`, `lib/arena/mode.ts`). Battle and Loop add a count (2 to 6 teams, or up to 6 rounds) and who sets the scenarios: Autopilot (UltraPal drafts and starts), AI draft (a model drafts, the person edits and
  approves in `PlanDialog`), or I set it (the person writes them). All three produce the same `Plan` and pass the same `planProblems` checks before anything runs. A Battle needs different personas and at least two different predictions; a Loop needs a distinct
  scenario per round. An Autopilot Loop is adaptive (each next scenario targets the weakness the judge found in the best answer so far); a fixed or approved Loop runs its list in order.
- **O41 — Battle is a judged knockout, played as a fight.** Teams run in parallel (3 at a time), each in its own session and cloud computer, pinned to a different model family. An assigned prediction is a hypothesis to test with real evidence, never to fake: the prompt says
  to report contrary evidence and lower confidence. Then a single-elimination bracket (`bracket.ts`: byes to top seeds, a third-place match from 4 teams). Every match is the two reports scored side by side by a blind judge (`scrub` removes persona names).
  Health (`duel.ts`): both start at 100; for each of five measures the higher score hits the other for gap x weight (evidence 3, consistency 2.5, calibration 2.5, actionability 2, fit 2); each cited source is 3% armour (at most 18%); the winner recovers 30% of the
  health it lost; zero health is a knock-out; ties go to the counted score, then the higher seed. A team with no report loses on what was counted, and the match says so (`unjudged: "no_report"`), which is different from a judge failing (`"no_judge"`).
  Every sentence on the hover card is generated from the numbers (`whyResult`), so each one is true.
- **O42 — Loop runs one team per round and shows what changed.** After each round the blind judge ranks all rounds so far. It stops at the round limit, when the best is at least 8 and the last round did not beat it, or after two rounds without improvement (`loopStop`).
  A round is told what it must beat from round 2, and its weakness only once a judge has found one. `roundDiff` compares scenario, score and each measure, confidence, whether the prediction changed (word overlap), sites added and dropped, and whether the report now
  mentions the weakness it was asked to fix (a word match, said as such). `stability` counts the other scenarios whose prediction shares most of its wording with the best round's ("held in N of M").
- **O43 — Honesty and limits.** Score = 0.4 x counted facts (sources cited, kinds of work, files, finishing cleanly, numbers) + 0.6 x the judge's mean; with no judge the counted score stands alone and the screen says so. The judge is picked from the model families that wrote
  the fewest reports. Contenders cannot use `promise` or `automate` (no money, no schedules). Per IP: 2 contests a minute; per server: 2 running at once. A contender is told to write its report at 100 s (`hurry`) and is cut off at 170 s, so a slow team still has something to be judged.
  A real 2-team run took 173 s and exposed the cut-off problem that `hurry` fixes.
- **O44 — The screens are quiet.** Plain type, hairlines, one accent, no icons beyond what a control needs; no combine animation, no sparkles, glows, trophies or swords (removed on the user's direction). `Stage` covers the chat column and keeps the sidebar.
  Battle: Panels (a resizable, rearrangeable board of live team panels, each with its own activity, terminal, browser and report), Bracket (the latest match played back, then the bracket with a hover card per match), Results. Loop: a rail at the top left where each finished
  round's orb flies in from the middle (a FLIP animation, skipped under reduced motion) wearing a ring for its score and a change from the last round; any orb opens that round's whole run in a popover; then Results. Results answer "why this one": the champion and numbers,
  the combined outcome, reasons computed from the data, radar and heat map of all teams on the same five measures, how each score was made, confidence against score, which sites agree, each team's own words with its sources in hover cards, and where the answer came from.
- **O45 — Orbs.** Workers are a plain colour, Pals and SuperPals a gradient, contenders a Thinking Orbs dot sphere in a gradient of their own, UltraPal one soft sphere; all have eyes that follow the pointer, blink and glance. At most 8 WebGL orbs at once; the rest are flat discs with the same eyes.
  In a match the two orbs close in, lunge, touch and recoil once per hit (`lib/arena/replay.ts`, 2.5 s for five blows; reduced motion shows the end state). orb-ui was not used: it has no eyes and needs `livekit-client`.
- **O46 — Snappy rules.** One easing and three durations (`globals.css`: 110, 160, 260 ms); `.pop-in`, `.sheet-in`, `.press`, `.snap-grow`. Pictures show as thumbnails the frame they are chosen and the prompt box grows around them while they are shrunk behind; send waits for them.
  Dragging a panel edge writes a CSS variable instead of rendering the app per pointer move. Inline citations show a card (site, title, the passage found, link) on hover or focus, drawn in the page body (`HoverCard`) so no scrolling panel clips it.
- **O47 — A display bug found by running it.** The UI shows stream events through a queue. It tracked "is the queue running" with the promise the run returned, but a batch that needs no pauses (a team's events) finishes before that promise is stored, so the stale promise blocked every later
  batch and the screen froze after the first burst. `components/agent/pump.ts` tracks a flag instead, with a regression test.

## 24. D-HANDOFF: a browser a person can use, and an agent that knows when to ask for them (authorized 2026-11-10)
- **O48 — The corner player is a browser window.** Address bar, Back, Forward and Reload (`/api/browser`), and a box for telling the agent what to do on the page that is open (a normal run with `browse: true`: the browser agent goes first, 20 steps). `normalizeAddress`: a host
  without a scheme becomes https, `localhost` becomes http, other words become a Google search, any scheme but http(s) is refused; the SSRF guard stays in `gotoUrl`. Cloud browsers are created with `kiosk_mode`, so the live view has no Chrome toolbar (the app draws its own) and the mouse
  offset is 0. Stealth mode was tried and rejected: it brings Google's CAPTCHA on sooner.
- **O49 — Why the window said "Connecting…" for ever.** Kernel deletes a browser after its inactivity timeout. The dead live view only says "Session not found" and posts no messages, and the old player waited for `KERNEL_PLAYING`. Fixed in layers: a connection state machine
  (`pip-model.ts`: 60 s watchdog, one automatic retry, a server liveness check, a `closed` state with "Open a new browser"); `ensureVm` asks Kernel whether the browser is still there (`vmAlive`, remembered for 15 s); the Kernel timeout is 600 s, longer than our 8-minute `IDLE_MS`;
  and the session map lives on `globalThis`, because dev hot reload emptied it and every message then said "session expired".
- **O50 — The agent browses like a person, and is quick about it.** Actions: goto, click, type (with Enter), select, key (a closed list), scroll (down, up, top, bottom), find, back, forward, reload, wait, read, handoff, finish. After each action the next look says what changed
  (`changeNote`) and the PAGE line says how far down the page it is. A page that has drawn nothing yet gets one 3 s wait before a model is asked. The model may add a `note` to any step; notes (newest 1500 characters) are shown on every later step, so a task can span pages.
  Each step took 15 to 25 s, nearly all of it a slow thinking model (browser 0.5 s). Timed on one real prompt: GPT-OSS 120B 2.5 s and valid, 20B 0.8 s but invalid, Nemotron Ultra 13 s, Muse 29 s, several Nemotrons spent their whole budget thinking. So a browsing step tries
  `BROWSING_FIRST` first (`browsingDeps`) unless the person pinned a model or chose High or Ultra, and a reply that is not an action (`accept`) moves on to the next model inside the same step instead of costing a step. When every model gave one, the call fails with
  `ModelResult.rejected`, and the agent tells the next try what was wrong, three times at most.
- **O51 — Asking for the person.** A CAPTCHA or block page stops the browser agent without a model call (`needsHuman`: a challenge path at a site's root, or a few lines of text with the usual phrases; a long article about CAPTCHAs is not one). A password field or a code prompt is only
  a hint to the model, and the model may call `handoff {reason}`; it never types credentials. In a run a person is watching (chat, the browser box) the run ends with a fixed message saying what to do, a `handoff` event (the corner player opens, the person takes over), and `done` with
  model "waiting for you"; the pause (task, reason, steps done, notes, pages visited) stays on the conversation for 30 minutes. The next message that is a resume phrase (`parseResume`: continue, go ahead, resume, done, ok, "I solved it", thanks ... plus anything they add)
  runs the browser again from the page that is open; any other reply goes to the planner with what was pending. Runs nobody watches (Battle and Loop teams, automations) do not wait: the result starts with "Blocked:" and the planner is told not to retry.
- **O52 — Continuing has to mean continuing.** In live runs the resumed agent started the whole task again (opened google.com and searched again), and once asked for the same help it had just been given. Telling it not to in the prompt was not enough, so the code does it:
  the continued run starts with the steps already taken in its history, is told where the person left the browser, may not repeat the request it was just helped with (`sameAsk`), and is questioned once before going back to a page it visited before the pause (`sameSpot`; if it insists it is allowed). Notes survive the pause.
- **O53 — A reader does not take a wall for a page.** `readPage` reports a security check as blocked and returns nothing from it, from the plain fetch and from the browser (the terminal would meet the same wall). Reading is background work and never interrupts the person.
- **O54 — Two honest corrections found by running it.** A planner that used every round without answering was reported as a finished run; it still shows what the team found, but an automation now records it as an error (`NO_FINAL_ANSWER`). NVIDIA and Bluesminds stream their thinking
  as `reasoning_content`, which the parser ignored; it now reads both names.

## 25. D-HISTORY: one history, eight kinds of automation, effort you can see, context you can read (authorized 2026-11-11)
- **O55 — The sidebar is one history, not a promises list.** Chats, battles, loops, automations and promises are rows of the same shape (`components/shell/history.ts`), so filter, group, sort, pin and select work the same for all. Kind chips can be combined
  (Chats + Battles); group by none, date, type or status; sort by newest, oldest, name or amount. Select mode pins or deletes many at once, with a confirmation; a promise is never deleted (its history is the audit log) and the bar says so. Saved sort, group and pins carry over from the
  old promises-only list. Automations come from a light listing (`GET /api/automations?brief=1`: no prompts, no run output) polled every 30 s; promises from the database as before.
- **O56 — Chats, battles and loops are kept in this browser** (`components/agent/convos.ts`). A saved conversation is a trimmed copy of its runs: the model's thinking, long terminal output and diffs are dropped, because what a person comes back for is the answer, the sources and the results.
  One conversation is capped at 450K characters (trimmed harder, then oldest messages dropped), the whole store at 2.8M, 60 conversations; when the browser refuses a write the oldest other conversation goes. A run still going when it was saved is saved as interrupted. Opening one restores its runs
  (a Battle or Loop reopens on its results) and, after a reload, the conversation that was open comes back. Events still arriving for a conversation the person has left are dropped (`generation`), so they cannot open tabs in the new one.
- **O57 — Eight kinds of automation** (`lib/automations/kinds.ts`): Team task, Research brief, Browser task, Page watch, Rail check, Deal exam, Battle, Loop. Each has its own shortest interval, daily cap and time limit; Battle and Loop open a cloud computer per team, so they repeat at most every 6 hours,
  run 3 times a day, and only 2 may be on at once (the store refuses a third, and says why). A Page watch hands the browser the page and compares with the last finished run; its answer must start with BASELINE, CHANGED or UNCHANGED, which code reads (`parseWatch`) rather than trusting a model's tone.
  A run nobody could help through a CAPTCHA records the wall (`blocked`) and the page offers "Run with me watching", which runs the same job as a normal chat run where the browser can stop and ask. Files written before kinds existed load as Team tasks; an entry with a kind the code does not know is dropped, not run as something else.
  UltraPal's `automate` action takes the kind and a count, and the gate that lets it create one (`asksForSchedule`) now needs a time word: a test found that "a few cents each" and "use each one's fee page" counted as asking for a schedule.
- **O58 — Effort has a colour and a size.** One table (`components/orbs/effort.ts`) feeds everything: Light is green, Standard blue, High red, Ultra purple; the slider's dotted fill, the pill's dots, UltraPal's gradient and the halo it breathes in follow it, and every orb is drawn a little bigger with each step
  (0.92, 1, 1.08, 1.16, by the CSS `scale` property so nothing around it moves). A form with its own slider (Automations) passes its level to the orbs on the page, so choosing Ultra there turns the orb purple.
- **O59 — Context rings are counts, not guesses.** `callModel` reports each finished call as a `usage` event (the winner's, once, when models race). Groq, Bluesminds and OpenRouter send exact counts on a stream; NVIDIA sometimes sends none, so the text is estimated
  (`lib/usage/tokens.ts`: characters divided by a number that falls as punctuation rises, calibrated against Groq's exact counts, worst error 5.7% against 12.3% for chars/4) and the ring says "about". A ring is the latest call of UltraPal (prompt plus reply) over the window of the model that made it
  (`WINDOWS`, from each provider's published list; the `:free` ids differ from the paid ones). A chat has one ring; a Battle has one per team and a Loop one per round, each with that team's own numbers, which a real 2-team battle showed (3.7K of 131K and 2.9K of 262K, two models). Before the first call a ring shows UltraPal's own instructions
  (`MAIN_BASELINE_TOKENS`, kept within 10% of the real prompt by a test), and the message being typed adds its estimate. Amber from 70%, red from 90%.
- **O60 — Pages sit in the middle of the window, like the chat's.** The Automations form is the first screen, centered, with the orb after the title, a dropdown for the kind (the control Chat, Battle and Loop use) and a stack of overlapping orbs showing who works on it with the specialist in front; the list is below.
  The UltraPal side panel when empty, and a promise's page, are centered too.
- **O61 — Suggestions are per mode** (`components/agent/suggestions.ts`). Chat: one job per Pal, plus two that ask UltraPal to schedule something. Battle: questions where methods can disagree and a fee page can settle it. Loop: questions whose first answer is never the best, each naming how a round will attack it. A chat suggestion starts at once; a Battle or Loop one only fills the box,
  because it opens several cloud computers.
- **O62 — Two things found by running it.** The dev server keeps the automation store across hot reloads, so after the schema gained a field it served old-shaped entries and the sidebar threw; every place that reads a kind from the network now falls back to Team task. And a delete confirmation on the Automations page is two clicks: a script that clicks twice deletes.

## 26. D-GEMINI: Google AI Studio's free tier joins the rotation (authorized 2026-11-14)
- **O63 — Free models only, by allowlist.** `GEMINI_FREE_MODELS` holds the three ids whose Free Tier column says "Free of charge" on Google's pricing page (read 2026-11-14) and that answered on this key: Gemini 3 Flash (preview), 3.5 Flash-Lite and 3.1 Flash-Lite. Paid-only ids (Gemini 4 Carbon and Argon, 3.1 Pro) and moving aliases (`gemini-flash-latest`) are refused before any request.
  Free but left out after measuring: 3.8 Flash and 4 Hydrogen (503 "high demand", or 40 to 150 s before a first byte), 3.6 Flash (15 to 25 s), Gemma 4 (500s, and 16 s of thinking), the 2.5 models (404 for new users). These models are free only while the key's Google project has no billing account; with one, every token is billed. Google may use free-tier prompts to improve its products.
- **O64 — One adapter, Google's OpenAI compatibility.** `openChat("gemini", …)` posts to `generativelanguage.googleapis.com/v1beta/openai` with the key as a Bearer token (`chatBody`). It asks for token counts (`stream_options.include_usage`: Gemini sends none otherwise, unlike the providers for which §25 kept this off) and a short, summarised think (`extra_body.google.thinking_config`, level low). The summary streams as `<thought>` text in chunks flagged
  `extra_content.google.thought`; `splitThought` turns it into thinking, so it shows as the agent's reasoning and never as part of an answer or a planner's JSON. Google counts thinking in `total_tokens` but not `completion_tokens`, so the ring uses the larger of the two. Google's 429 has no Retry-After header; `failureReason` reads "Please retry in 57.1s" or `retryDelay`, and a quota id with PerDay marks the day's limit.
- **O65 — Where each model sits, from its real limits.** The 429s gave the numbers Google no longer publishes: 15 requests a minute per Flash-Lite model, and 20 a day for Gemini 3 Flash. So 3.5 Flash-Lite takes a turn leading the Standard rotation (6 leaders: Groq ×3, NVIDIA ×2, Google ×1, neighbours on different providers), 3.1 Flash-Lite (stalled 15 s, 70 s and a 503 in nine tries) is a fallback, and Gemini 3 Flash never leads.
  It races in Ultra (three families: NVIDIA, OpenAI's open weights, Google) and High's fallback, Light races GPT-OSS 20B against 3.5 Flash-Lite, and Gemini 3 Flash reads pictures first (6 s on a real screenshot, against 18 s for the OpenRouter model it now stands in front of). When the day's 20 are gone the router benches it for an hour at a time and the next model answers. `familyOf` counts `gemini-*` and `gemma-*` as Google's,
  so a 3-team Battle or a 3-round Loop starts on OpenAI, Google and NVIDIA, and a blind check that must avoid Google avoids all of them.
- **O66 — Seen live.** A pinned chat answered from 3.5 Flash-Lite in 3 s with counted tokens; a Standard research chat used Gemini, Groq and NVIDIA in turn; a real 3-team Battle pinned one team to Gemini and its terminal Pal ran on it; a 3-round Loop used both Flash-Lites; 18 calls at once on 3.1 Flash-Lite got 14 answers and 4 real 429s that fell through to GPT-OSS 20B, and the next call skipped the benched model. That Battle also spent Gemini 3 Flash's 20 requests for the day, which is how the daily limit was found.
- **O67 — Company marks in the model menu; menus and the floating browser stay inside the window.** The Custom list shows each model's maker as a mark beside its name and nothing else (no speed or host notes): OpenAI, NVIDIA, Qwen, Gemini and Gemma, one 24×24 path each from the LobeHub icon set (MIT), drawn in the text colour (`components/ui/brand-icons.ts`, `BrandIcon`). `makerOf` reads the maker from the model id, so every provider's copy of a model gets the same mark; a model served by two hosts is listed once (`pickList`, preferring the host that is not the credit-funded gateway).
  The pill shows the mark of a pinned model, and a preset's headline shows its lead's. The model popover used to open upward whatever the room, so from the middle of the home screen a tall list left through the top of the window; `fitPopover` (pure, tested) opens it on the side with room, caps its height to that room, and the list scrolls inside; it re-fits when the window is resized. The floating browser assumed 260 px of controls around its video, but a handoff banner, the address bar and the action list added more:
  it is now a column no taller than the window (`max-h`), the video is the part that gives (never under 120 px), and its position is re-clamped on every resize. Measured at window heights from 700 down to 380 px, expanded: always fully inside, also after being dragged to the corner and the window shrunk.
## 27. D-ATLASSIAN: UltraPals as a Jira remote agent, slash commands on top, standing orders on the work item (authorized 2026-12-06)
The owner entered Atlassian Codegeist 2026 (closes 2026-12-22 12:00 PT) with this repo. Rule 20 defers auth, multi-tenant, webhooks and new top-level folders by default; this entry authorizes exactly these: the `atlassian/` folder (a Forge manifest, no code), the routes `app/api/atlassian/{a2a,lifecycle,tick}`, verifying Forge's tokens, and per-installation isolation. Docs: `docs/ATLASSIAN.md`.
- **O68 — Forge holds no code; the server does everything.** `rovo:agentConnector` points Jira at `/api/atlassian/a2a` (A2A 1.0, JSON-RPC 2.0, streaming). Rejected: a Forge-native agent (no cloud browser, no VM, `@forge/llm` bills the developer) and a second project (the owner asked for this repo only).
- **O69 — Every request is a verified Forge Invocation Token** (`lib/atlassian/fit.ts`, `node:crypto` only, no new dependency): JWKS signature, issuer, audience and `app.id` against `ATLASSIAN_APP_ID` from the environment, 30 s skew, and an `apiBaseUrl` that must be Atlassian's Jira gateway. Tokens go nowhere else, redirects are refused, nothing is stored or logged.
- **O70 — Two layers.** Without a command, UltraPal gets the whole playbook catalogue (the seven ideas and four general skills) and chooses; code picks only chat, Battle or Loop. Slash commands (`commands.ts`) sit on top: one exact instruction, the right Pal first, the wrong ones denied. Rovo's `/` menu lists Rovo skills and an app's skills cannot be called by name during Preview, so the text is parsed by us, the same way for comments, chat and Automation prompts.
- **O71 — The referee is code.** `referee.ts` finds every quote and work item key of an answer in what the team read during the run, or flags it. A model never decides whether its own quote is real.
- **O72 — Standing orders are Standing Promise for Jira.** A condition on a public page, a consequence fixed in advance (a transition, a comment), "could not see" is WAIT. The order is stored on the work item as an issue property, indexed by `jira:entityProperty`, and checked by a Forge `scheduledTrigger` with the app's token. Rejected: a Neon table (a migration on the owner's database for data that belongs to the customer's site) and memory or local files (lost when Render sleeps or deploys).
- **O73 — Permissions follow the person.** Reads use the invoking user's token. An order's consequence runs later with the app's token, so at creation UltraPals checks with the person's token that they could comment and make that exact transition themselves. `/share` posts as the person.
- **O74 — Ceilings.** 3 team runs and 1 contest at once across all sites, a quarter of the daily caps per site, 20 messages a minute per site, 14 minutes per task, 5 active orders per item. Over a ceiling the task is REJECTED with the reason; a refused token is AUTH_REQUIRED.
- **O75 — Checked offline.** `atlassian/manifest.yml` passes `@forge/manifest` 13.9.1's full validation (which caught a duplicate module key). `forge lint` itself needs a login, and the CLI needs Node 24.22.1+ or 26.12.1+; this machine has 26.7.0, so it ran with a portable Node 24 in /tmp.
