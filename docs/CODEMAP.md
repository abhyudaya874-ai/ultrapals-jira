# CODEMAP: every file, its exports, exact signatures

**Look names up here before you import or call anything. If it is not here, grep. If grep finds nothing, it does not exist.**
(Paths are the project paths after `bash scripts/install-reference.sh`; the files live under `reference/` in this pack.)
Generated from the real code, then annotated. If you add an export, add it here in the same commit.

## Pure core

| File | Exports | Notes |
|---|---|---|
| `lib/verdict.ts` **(protected)** | `REASON_CODES`, `ReasonCode`, `VerdictKind`, `Consequence`, `Condition`, `Terms`, `Fact`, `ConditionFact`, `VerdictInput`, `Verdict`, `computeVerdict(input: VerdictInput): Verdict` | imports NOTHING. `Condition = none \| price_at_most{query,ceilingMinor,currency} \| page_contains{url,needle}`. `Fact = observed{observedMinor,currency} \| none \| unavailable`. `ConditionFact = not_checked \| product{priceMinor,currency,inStock} \| page{text} \| unavailable`. `VerdictInput = {terms, fact, world, nowMs}` |
| `lib/money.ts` | `SUPPORTED_CURRENCIES` (PAYABLE only: no INR), `Currency`, `exponentOf(c)`, `parseMinor(value: string, currency): number`, `formatMajor(minor, currency): string`, `minorFromJson(value: number\|string, currency): number` | the ONLY place money changes representation |
| `lib/sse.ts` | `encodeSse(e: TraceEvent): string`, `parseSse(buffer): {events, rest}`, `upsertEvent(list, e)` | server encodes, client parses, panel upserts |

## Data

| File | Exports | Notes |
|---|---|---|
| `db/schema.ts` **(protected)** | `PROMISE_STATES`, `PromiseState`, `CAPTURE_STATUSES`, `CaptureStatus`, tables `promise`, `promiseEvent`, `capture`, `conditionSnapshot` | `promise` has `payerName`, `payerEmail`, `condition` (jsonb `Condition`), `state` |
| `db/index.ts` | `getDb()` | lazy; always call `getDb()`, never import a `db` constant |
| `lib/env.ts` | `getEnv(): Env`, `Env` | the only reader of `process.env` (plus `NEXT_PUBLIC_*` in components) |
| `lib/events.ts` | `EVENT_KINDS`, `EventKind`, `logEvent(promiseId, attempt, kind, payload?)`, `setState(promiseId, state)` | log FIRST, then `setState` |
| `lib/studio/rows.ts` | `VerdictRow`, `queryVerdictRows(limit)` | one query behind the dashboard, scoreboard and timeline |

## Money movement

| File | Exports | Notes |
|---|---|---|
| `lib/paypal.ts` | `createOrder`, `getOrder`, `captureOrder`, `normalizeCapture(status, body): CaptureOutcome`, `approveUrlFor(orderId)`, `paypal` (object of the three calls), types `CaptureOutcome`, `OrderResult`, `CreateResult` | sandbox host only. `getOrder` ok-result fields: `orderStatus, amountMinor, currency` |
| `lib/capture.ts` | `SettleCtx`, `Outcome`, `capturePromise(c)`, `releasePromise(c)`, `waitPromise(c)`, `resume(c, {existingCapture, state})` | claim-then-act. The three consequence handlers the route looks up |
| `app/api/promise/route.ts` **(protected)** | `POST` (ops `create`, `settle`, `manual_fact`, `reschedule`), `runtime`, `dynamic` | the ONLY write endpoint. `settle` streams SSE |
| `app/p/page.tsx` **(protected)** | default `Page` | server component, reads the local DB only |
| `app/api/verdict/replay/route.ts` | `GET ?promiseId=` | recomputes the stored verdict from its stored input |
| `app/api/studio/query/route.ts` | `GET ?limit=` | rows for Studio / Bryntum |
| `app/api/studio/llm/[...path]/route.ts` | `POST` | key-safe proxy: forwards ONLY `chat/completions` to an OpenAI-compatible provider |
| `app/api/promises/open/route.ts` | `GET` | open promise ids (for the Render sweep) |
| `app/api/promises/recent/route.ts` | `GET ?limit=` | latest promises for the sidebar (id, title, state, amountMinor, currency, createdAt) |
| `app/api/render/sweep/route.ts` | `POST` | starts the Render workflow task |
| `app/api/capabilities/route.ts` | `GET` | `capabilityReport()` |

## Runtime agents (`lib/agent/`)

| File | Exports | Notes |
|---|---|---|
| `types.ts` | `SubagentId`, `SubagentState`, `Emit`, `TraceEvent`, `SubagentResult<T>`, `AgentCtx`, `OnFailure`, `AgentProfile`, `GuardFacts`, `ObserverResult`, `ResolverResult`, `Reconciliation`, `Gathered` | `AgentCtx = {promiseId, attempt, nowMs, signal, emit}` |
| `registry.ts` | `PROFILES`, `GRAPH` | caps and `onFailure` per agent |
| `budget.ts` | `CYCLE_BUDGET_MS`, `Budget`, `withTimeout(profile, budget, parentSignal, run)` | deadline rejects even if the agent ignores the signal |
| `trace.ts` | `nextId(prefix)`, `traced(emit, name, args, fn)`, `streamVerdictSource(emit)` | wrap EVERY external call in `traced` |
| `orchestrator.ts` | `Cycle` (`gather()`, `decorate(verdict, guard)`), `CycleError` | gather = guard→observer→resolver→reconciler |
| `agents/guard.ts` | `runGuard(ctx, signal): GuardFacts` | abort on failure |
| `agents/observer.ts` | `runObserver(ctx, orderId, signal): ObserverResult` | PayPal evidence |
| `agents/resolver.ts` | `runResolver(ctx, guardFacts, signal): ResolverResult` | world evidence + snapshot row |
| `agents/reconciler.ts` | `runReconciler(ctx, orderStatus, signal)` | local only |
| `agents/explainer.ts` | `FALLBACK`, `runExplainer(ctx, signal, verdict, condition)` | template, optional LLM, optional Elastic precedent |
| `agents/nudger.ts` | `runNudger(ctx, guardFacts, verdict, signal)` | Zapier or in-app banner |
| `agents/archivist.ts` | `runArchivist(ctx, signal, verdict, condition)` | summary row + Elastic index |

## Integrations (`lib/integrations/`)

| File | Exports | Notes |
|---|---|---|
| `types.ts` | `AdapterResult<T>`, `ProductFact`, `PageFact`, `NudgeInput` | |
| `registry.ts` | `CAPABILITY_IDS`, `CapabilityId`, `isOn(id)`, `degrade(reason)`, `guard(id, fn)`, `capabilityReport()` | |
| `url-guard.ts` | `assertPublicHttpUrl(url): string` | SSRF guard. Use on every user URL |
| `channel3.ts` | `parseChannel3(body): ProductFact\|null` (pure), `searchProduct(query, signal?)` | |
| `kernel.ts` | `observePage(url, signal?)`, `fetchPage(url, signal?)` | fetchPage = degrade target |
| `elastic.ts` | `INDEX`, `INFERENCE_ID`, `conditionText(c)`, `precedentLine(rows)`, `indexVerdict`, `findPrecedent`, `esql` | |
| `zapier.ts` | `buildNudge(n)` (pure), `buildToolArgs(schemaProps, n)` (pure), `needsFollowUp(text)` (pure), `sendNudge(n)` | reads the tool's input schema at call time |
| `render.ts` | `startSweep()` | |
| `bryntum.ts` | `TimelineRow`, `SchedulerData`, `toScheduler(rows)` (pure) | |
| `tavily.ts` | `parseTavily(body): WebSource[]` (pure), `tavilySearch(query, signal?, maxResults?)` | `POST api.tavily.com/search` |
| `exa.ts` | `parseExa(body): WebSource[]` (pure), `exaSearch(query, signal?, numResults?)` | `POST api.exa.ai/search`, `contents.highlights` |
| `chat.ts` | `GROQ_FREE_MODELS`, `OPENROUTER_FREE_MODELS`, `isFreeModel`, `parseChatSse`, `openChat`, `readDeltas` | OpenAI-compatible stream; `:free` suffix enforced for OpenRouter |
| `kbrowser.ts` | `LiveBrowser`, `VIEWPORT`, `parseSnapshot`, `toScreen`, `openBrowser`, `closeBrowser`, `snapshotPage`, `gotoUrl`, `clickElement`, `typeInto`, `scrollPage`, `pressKey` | KERNEL cloud Chromium; calibrated coords; cursor is real |
| `kterm.ts` | `WORKDIR`, `ExecResult`, `clipOutput`, `workPath`, `lineDiffStats`, `execInVm`, `serveInVm`, `writeFileInVm`, `readFileInVm` | same KERNEL VM as kbrowser; paths jailed to `/workspace` |
| `paypal-activity.ts` | PayPal activity rows for Studio (uniform fields) | read-only |

## Research (`lib/research/`)

| File | Exports | Notes |
|---|---|---|
| `sources.ts` | `Source`, `hostOf`, `canonicalUrl`, `mergeSources`, `trimSources`, `SYSTEM_PROMPT`, `buildMessages` | dedupe + ranking across providers |
| `run.ts` | `ResearchEvent`, `Deps`, `defaultDeps`, `research(question, signal?, deps?)` | Tavily + Exa in parallel, then free-model answer with `[n]` cites |
| `citations.ts` | `Segment`, `segmentCitations`, `usedSources` | `【n】`/`[n]` → inline chips; pure |
| `rate-limit.ts` | `allow(key, nowMs, limit?, windowMs?)`, `resetRateLimit` | shared free-tier protection |

## Computer agent (`lib/computer/`)

The unified agent behind `POST /api/agent` (SSE `CEvent`s). One main agent delegates to research/browser/terminal
subagents that share one KERNEL VM. It gathers and acts; it never sees `computeVerdict` and never touches money —
promise data arrives as read-only `pageContext` (`context.ts`).

| File | Exports | Notes |
|---|---|---|
| `events.ts` | `AgentRole`, `RunState`, `Attachment`, `CEvent` | the whole UI contract |
| `run.ts` | `Run`, `AgentRow`, `Step`, `TermBlock`, `FileEdit`, `Message`, `TimelineItem`, `newRun`, `applyCEvent`, `parseCStream`, `subagents` | pure reducer for the client |
| `model.ts` | `ModelRef`, `ModelDeps`, `defaultModelDeps`, `orderModels`, `callModel`, `resetCooldowns` | free-model rotation + 429 cooldown |
| `session.ts` | `Session`, `HistoryTurn`, `getSession`, `endSession`, `hasSession`, `mergeInto`, `remapCitations`, `pushHistory` | per-VM session, history, shared sources |
| `ctx.ts` | `Deps`, `SubCtx`, `defaultDeps`, `ensureVm` | one VM opened lazily, shared by browser+terminal |
| `main-actions.ts` | `MainAction`, `parseMainAction`, `MAIN_SYSTEM`, `mainPrompt` | delegate / answer JSON loop |
| `main-agent.ts` | `runMain(session, input, deps, signal?)` | orchestrator; only voice the user hears |
| `research-agent.ts` | `runResearchAgent(ctx, task)` | wraps `lib/research/run` |
| `browser-agent.ts` | `runBrowserAgent(ctx, task)` | snapshot → action loop on the live VM browser |
| `terminal-agent.ts` | `runTerminalAgent(ctx, task)` | run/write/read/serve loop in `/workspace` |
| `term-actions.ts` | `TermAction`, `parseTermAction`, `describeTerm`, `TERM_SYSTEM`, `buildTermMessages` | |
| `repeat.ts` | `Repeat`, `repeatState`, `REPEAT_NOTE` | loop guard for all action loops |
| `context.ts` | `PromiseFacts`, `promiseIdFromPath`, `formatPromiseContext`, `loadPageContext` | read-only `/p?id=` context |
| `promise-agent.ts` | `runPromiseAgent(ctx, task)` | unlocks premium Newsroom articles: match → create promise → approve order on live VM → settle → return unlock URL |
| `promise-ops.ts` | `createPromise`, `settlePromise`, `promiseInfo`, `findPromises` | self-calls `/api/promise` ops over HTTP (never `computeVerdict`) |
| `browse/` (`lib/browse/`) | `actions.ts` (`Action`, `parseAction`, `extractJson`, `describeAction`), `snapshot.ts` (`El`, `Snapshot`, `renderElements`, `BROWSE_SYSTEM`, `buildBrowseMessages`), `live-view.ts` (`safeLiveViewUrl`, `liveViewSrc`) | browser-agent prompt + iframe URL guard |

## Newsroom paywall (`lib/newsroom*.ts`, `app/api/newsroom/`, `app/newsroom/`)

CrawlerPal-style: premium articles answer HTTP 402 with a `standing-promise` offer to programmatic clients;
a captured Standing Promise unlocks them (`token=<promiseId>`). Proof marker: `/api/newsroom/proof` returns
`locked:<slug>` / `unlocked:<slug>` — that URL is the `page_contains` condition the promise settles against.

| File | Exports | Notes |
|---|---|---|
| `newsroom.ts` | `ARTICLES`, `Article`, `getArticle`, `listArticles`, `premiumOffer` | 5 deterministic articles, 2 premium ($0.01) |
| `newsroom-access.ts` | `articleAccess`, `isUnlockedFor`, `proofMarker` | pure unlock decision (promise captured + needle match) |
| `api/newsroom/articles` | GET list | free + premium metadata |
| `api/newsroom/article` | GET `?slug=&token=` | 402 + offer, or 200 article HTML when unlocked |
| `api/newsroom/proof` | GET `?article=` | `locked:`/`unlocked:` text for `page_contains` |
| `integrations/paypal-approve.ts` | `approveOrderOnBrowser(vm, orderId)` | scripted sandbox-buyer login on the session VM; best-effort, degrades to manual approve URL |

## UI (`components/`, `app/`)

`Composer` (create form) · `PromiseSurface` (settle, replay, manual entry, pane/outline state; dispatches `promises:changed`) ·
`shell/AppShell` + `shell/Sidebar` (global dark shell, recents, drawer) + `shell/TopBar` ·
`thread/Thread` (terms bubble, process disclosure, artifact cards, serif answer, action row, follow-ups; exports `ThreadProps`, `ThreadPromise`, `ThreadLogRow`, `PaneState`) ·
`thread/Pane` (agent/artifact detail pane, toolbar: copy, download, share, expand, close) · `thread/Outline` (Agents/Artifacts/Plugins/Sources popover) ·
`thread/Dock` (composer dock + `useDismiss`, `useStickToBottom`) · `thread/group-trace` (`groupTrace`, `processCounts`, `stepSummary`, `durationFromLog`, `isDegraded`) ·
`thread/format` (`formatDuration`) · `thread/reason-copy` (`REASON_SENTENCE`) · `thread/describe-condition` · `thread/safe-url` (`safeHttpUrl`, `hostLabel`, `sourcesFromTrace`) ·
`TracePanel` (`TraceRow` single row switch + `TracePanel` fallback aside) · `ui/Disclosure` · `ui/icons` (24 inline SVGs) ·
`PromiseTimeline` (Bryntum `svalbard-dark`, client only) · `studio/StudioBoard` (AG Studio in paper frame), `studio/registry` (`widgets`), `studio/agent` (`buildAi(adapter)`), `studio/chat-adapter` (`chatAdapter`, `toChatMessages`, `toChatTools`, `toToolChoice`, `parseDataLines`, `ChatStreamAccumulator`),
`studio/widgets/{verdict-pill,scoreboard}` ·
`agent/AgentProvider` (client state: runs, SSE consume, session id, workspace tabs, attachments) ·
`agent/AgentPanel` (the one chat, Ctrl+L, dock) · `agent/RunView` (prompt card, process disclosure, thinking, agent rows, files card, cited answer, chips) ·
`agent/Workspace` (big pane: live browser iframe + Take over, terminal blocks, files, sources, agent detail) ·
`agent/SelectionPopover` ("Add to chat" on text selection) · `agent/{AnswerText,SourcePane}` ·
pages: `/` `/p` `/board` `/timeline`. The standalone `/ask` surface was folded into this agent.

## Other

`workflows/index.ts` (Render tasks `settleOne`, `sweep`) · `astropods/*` (`agent.mjs`: `runAgent`, `runTool`, `TOOLS`; `server.mjs`: `createAppServer`; tests: `node --test astropods/agent.test.mjs`) · `postman/*` · `scripts/{check-invariants,verify,elastic-setup,zapier-tools}.mjs`.

## Import rules (the graph)

```
lib/verdict.ts         -> (nothing)
lib/money.ts, sse.ts   -> types only
lib/integrations/*     -> lib/env, lib/money, lib/verdict (TYPES), registry/types. Never db, never lib/agent
lib/agent/*            -> lib/integrations, lib/events, lib/llm, db, lib/verdict (TYPES ONLY, never computeVerdict)
lib/computer/*         -> lib/integrations (kbrowser/kterm/chat/tavily/exa), lib/research, lib/browse, db (read-only context). Never lib/verdict, never a write endpoint
lib/research/*         -> lib/integrations (tavily/exa/chat), lib/computer/model is NOT used here (own loop)
lib/capture.ts         -> db, lib/events, lib/paypal, lib/agent/trace
app/api/promise/route  -> everything above; it is the only caller of computeVerdict
components/*           -> lib/sse, lib/money, types. Never db, never lib/integrations (except pure bryntum.ts)
```

## lib/pals (D-EXAM)

| File | Exports |
|---|---|
| `lib/pals/rival.ts` | `ARCHETYPES`, `PAYPAL_CAPS`, `MUTATIONS`, `Rival` (zod), `verifyRival(input, fetched, nowMs)`, `dedupeRivals`, `FetchedPage` |
| `lib/pals/ladder.ts` | `ARCHETYPE_TABLE`, `scoreLadder(measurements, archetypes?)`, `tally`, `LadderRow`, `RowStatus` |
| `lib/pals/seal.ts` | `decideSeal(rows)` -> `SEALED \| CONDITIONAL \| REFUSED`, `MAX_LIVE_CONDITIONS` |
| `lib/pals/attacks.ts` | `runAttacks(mutations)` (real `computeVerdict`), `NOT_AT_VERDICT_LEVEL` |
| `lib/pals/exam.ts` | `runExam(rivals, observed?)` |
| `lib/pals/generate.ts` | `generateRivals(contract, deps, signal)` (async generator of steps), `pagesFrom`, `parsePlan`, `parseRivals`, `rivalMessages` |
| `lib/pals/card.ts` | `ExamCard`, `buildCard`, `summarizeCard` |
| `lib/computer/rival-agent.ts` | `runRivalAgent(ctx, task)` (RivalPal), emits `{kind:"ladder"}` |
| `lib/computer/pals.ts` | `APP_NAME`, `PAL_NAMES`, `palName` |
| `components/agent/ExamPanel.tsx` | `ExamPanel({ card })` |
| `lib/pals/measure.ts` | `PromiseRunLog`, `measureRun(log)` -> `{ values, notApplicable, from }` |
| `lib/pals/superpals.ts` | `SUPER_PALS` (frozen roster), `scoreSuperPals({ values, keysPresent })` |


## lib/swarm/tree (D-CHAIN, pure)
- `types.ts`: `Kind`, `Mode`, `Tool`, `Caps`, `SPAWNS`, `POLICY`, `SpawnRequest`, `TreeNode`, `TreeView`, `attenuate(parent, want)`, `jobKey(req)`
- `policy.ts`: `admitSpawn(tree, parentId, req, nowMs) -> Decision`, `ancestors(tree, id)`
- `budget.ts`: `BudgetNode` (`child`, `tryTake`, `release`, `left`, `spent`)
- `merge.ts`: `mergeStreams(tasks, n)` streams events as they arrive, results in input order

## lib/computer additions
- `model.ts`: `callModelHedged(agent, messages, deps, o)`; `ModelDeps.hedge`
- `process.ts`: `processLabel(run)`, `disclosureRows(run)`
- `superpal-agent.ts`: `runSuperPals(ctx, rows, now?)` -> rows with `evidence`
- `lib/pals/evidence.ts`: `pickEvidence(company, pages)`; `lib/pals/generate.ts`: `GenDeps.cache`, `CACHE_TTL_MS`

## SituationPal (D-SITUATION)
- `lib/pals/situation.ts`: `RAILS`, `NEEDS`, `parseNeeds`, `verifyCells`, `parseCells`, `mergeCells`, `unknownCells`, `queriesFor`, `scoreRails`, `buildSituationCard`, `summarizeSituation`, `classifierMessages`, `needsMessages`
- `lib/pals/probe.ts`: `CHECKS`, `stripeRows`, `squareRows`, `paypalRows`, typed-error readers
- `lib/integrations/rails.ts`: `probeStripe(runId)`, `probeSquare(runId)`, `probePayPal(run)` (capabilities `stripe`, `square`)
- `lib/computer/situation-agent.ts`: `runSituationAgent(ctx, idea)`; `components/agent/SituationPanel.tsx`; `components/ui/Pill.tsx`
- `lib/computer/model.ts`: `callModel`/`callModelHedged` take `accept(text)` so an unusable reply moves on to the next model

## Case Desk inside SituationPal (D-DESK) and Proctor (D-PROCTOR)
- `lib/pals/recommend.ts`: `judgeRecommendation(card, blind)`, `contenders`, `separated`, `blindMessages`, `parseBlind`, `REASON_TEXT`, `OUTCOMES`, `REASONS`
- `lib/pals/situation.ts`: `RailDef`, `RAILS` (seeds), `verifyRails`, `parseRails`, `scoutMessages`, `scoutPlanMessages`, `scoutQueries`, `mergeCellsDetail`
- `lib/pals/family.ts`: `familyOf`, `familyOfBare`, `excludeFamilies`; `lib/pals/receipt.ts`: `cardHash`, `receiptId`, `canon`, `sha256` (server only)
- `lib/proctor/core.ts`: `dueJobs`, `changed`, `allowEscalation`, `escalationStep`, `diffRows`, `fingerprint`; `run.ts`: `runDue(deps, schedules)`; `store.ts`: `proctorStore`
- `app/api/proctor/route.ts`; `components/ProctorPanel.tsx` (on /board)

## Streaming, visits, artifacts, reader (D-STREAM)
- `lib/computer/pump.ts` `pump(...)`: forwards model events as steps while a call runs.
- `lib/computer/json-text.ts` `answerTextSoFar(partial)`: the answer string so far from partial JSON.
- `lib/computer/visits.ts` `hostOfUrl`, `avatarOf`, `searchVisit`, `readVisit`, `groupVisits`.
- `lib/computer/artifacts.ts` `csvOf`, `parseCsv`, `artifactPath`, `putFile`, `writeArtifact`, `workspaceDigest`.
- `lib/computer/reader.ts` `readPage`, `MAX_BROWSER_READS`, `MIN_CHARS` (fetch -> browser -> terminal). 5th file: guarded fetch is `lib/integrations/webpage.ts`.
- `lib/integrations/webpage.ts` `fetchPageText` (SSRF-guarded per hop, capability `webfetch`); `lib/research/htmltext.ts` `htmlToText`.
- `components/ui/SiteChip.tsx` `SiteAvatar`, `SiteChip`, `SourceStack`; `components/agent/SearchedSites.tsx`.

## Workspace UI, model choice, images, app artifacts (D-WORKSPACE)
- `components/agent/`: `AgentHome` (main screen), `AgentPanel` (dock on other pages), `PromptBox` (input: images, selections, model pill), `ModelPill`, `ArtifactPanel` (tabs), `FileArtifact`, `FileChanges`, `DiffView`, `Markdown`, `AppArtifacts`, `ArtifactsGallery`.
  Pure helpers with tests: `panel-model.ts` (tab ids, `collectFiles`, `withTab/withoutTab`), `markdown.ts`, `image-prep.ts`, `artifact-store.ts` (localStorage list, `byMonth`).
- `lib/computer/diff.ts` `diffLines`, `readRows`; `models.ts` `LEVELS`, `modelDepsFor`, `roundsFor`, `parseChoice`; `images.ts` `ImageIn`, `sniffMime`; `request.ts` `AgentBody`; `app-data.ts` + `app-open.ts` (`open` action).
- `lib/integrations/vision.ts` `describeImages`. `ModelDeps.rotate` keeps a chosen order fixed.
- `lib/automations/`: `core` (schedule, limits, `nextRunAfter`, `canStart`, `asksForSchedule`, `parseSchedule`), `store` (file, atomic), `run` (`runAutomation`, `summarizeRun`), `tick` (`execute`, `tickDue`, `startNow`),
  `scheduler` (timer + live deps), `public`, `presets`, `token`. Routes: `app/api/automations` (GET/POST/PATCH/DELETE), `/run`, `/tick`. UI: `components/automations/AutomationsView.tsx`, `app/automations`, `app/artifacts`, `app/new`.

## Charts, palette, panels, player (D-LAYOUT)
- `lib/charts/`: `spec` (22 chart types, `profileData`, `problems`, `suggestSpec`, `resolveSpec`), `choose` (model prompt, `specFromChoice`), `prepare` (data shaping per type), `flow` (money flow, activity grid). `lib/computer/chart-action.ts` (the `chart` action).
- `components/charts/`: `geometry` (pure), `Charts` (SVG: radar, candlestick, waterfall, heatmap, donut, bars, box plot, swimlane timeline), `ChartView` (Recharts, lazy via `LazyChart`).
- `components/shell/`: `layout` (resize maths), `Resizable` (hook, handle, rail), `recents` + `SidebarMenus` + `useRecents`, `palette` + `CommandPalette`.
- `components/agent/`: `pace` (event pacing), `BrowserPip` + `pip-model`, `ChartBlock`, `AppArtifacts` (Newsroom, Dashboard, Timeline, Proctor).
- `lib/automations/stats.ts` (run grid, kpis, upcoming runs); `lib/pals/situation-charts.ts` (radar, heatmap, fit waterfall for the SituationPanel).

## Battle and Loop (D-ARENA)
- `lib/arena/` (pure, tested): `types` (`ContenderInfo`, `Outcome`, `Facts`, `Score`, `MatchResult`, `ArenaFinal`), `personas` (`PERSONAS`, `STANCES`, `lineup`), `plan` (`Plan`, `Slot`, `planProblems`, `defaultPlan`, `planMessages`, `planFromDraft`, `readPlan`, `PLAN_LABEL`),
  `plan-edit` (`updateSlot`, `addSlot`, `removeSlot`, `problemsOf`), `mode` (`parseMode`, `MODE_INFO`, `countHint`), `frame` (prompts, `parseOutcome`, `loopStop`, scenario lenses), `judge` (`detScore`, `judgeMessages`, `scrub`, `parseJudge`, `scoreAll`, `meanScores`, `judgeOrder`),
  `bracket` (`buildBracket`, `resolve`, `nextMatch`, `standings`), `duel` (`duel`, `recover`, `whyResult`), `replay` (`replay`: frames for the hit animation), `explain` (`whyBullets`, `winnerEdge`, `dimGrid`, `evidenceMatrix`, `calibrationPoints`, `loopCurve`, `unjudgedNote`),
  `diff` (`roundDiff`, `stability`, `tokens`, `overlap`), `view` (`entriesOf`, `roundViews`, `progressOf`, `placeOf`, `statusText`, `splitFinal`, `evidenceLines`, `pathOf`), `report` (markdown and CSV), `run` (`runArena`, `proposePlan`, `pinsFor`, `factsOf`),
  `preview` (the home-screen mode preview as pure data: `clampCount`, `standIn`, `battlePreview` (with the bracket as a `tree`), `battleTape` (each beat knows which matches are `decided` and which is `live`), `loopPreview`, `loopTape`, `tapeMs`; real bracket, duel and replay with fixed stand-in scores).
- Routes: `app/api/agent/route.ts` (body `mode`, `approved`; limits 2 a minute per IP and 2 at once), `app/api/arena/plan/route.ts` (POST draft a plan; writes nothing). Events: `arena`, `contender`, `contender_add`, `contender_done`, `arena_phase`, `arena_scores`, `arena_match`, `arena_final`; `Run.arena` is built by `applyCEvent`.
- `components/arena/`: `board` (pure grid maths), `PanelBoard`, `ContenderPanel`, `Stage` + `StageBits`, `BattleStage`, `Bracket` (+ `MatchWhy`), `Duel` (the hit playback), `LoopStage` (rail, flight, popover), `Diff` (`RoundBrief`, `DiffView`), `Results` + `LoopResults` + `ResultsParts` + `ArenaCharts`, `PlanDialog`, `ArenaSummary` (thread card),
  and the home-screen preview: `cast` (pure geometry: `battleLayout`, `fighterPlace`, `contactLeft`, `teamLook`, `loopLayout`, `roundLook`, `baton`, `segments`, `heroTitle`, `heroLine`, `castHeight`), `treeGeometry` + `lineState` (the knockout tree under the orbs), `useTape` + `useStagger` (play timed beats; mount orbs one at a time), `ModeCast` (UltraPal plus the preview, folds away in chat), `BattleCast`, `LoopCast`, `CastParts` (`Fit`, `CastCaption`).
- `components/orbs/`: `palette`, `gaze`, `mood`, `budget`, `Eyes`, `Orbs` (`FlatOrb`, `AgentOrb`, `BattleOrb`, `UltraOrb`, all memoized). `components/ui/`: `Menu`, `HoverCard` + `hover-place`, `live-orb`, icons.
- `components/agent/`: `ModeBar`, `prompt-model`, `pump` (the display queue), `CiteCard` + `excerpt`. `AgentProvider` holds `mode`, `drafts`, `pendingPlan`, `stage`.


## Browser window and handoff (D-HANDOFF)
- `lib/browse/`: `address` (`normalizeAddress`, `SEARCH_URL`), `actions` (`Action`, `BROWSER_KEYS`, `parseAction` incl. optional `note`, `describeAction`), `snapshot` (`BROWSE_SYSTEM`, `buildBrowseMessages`, `changeNote`, `scrollLine`, `textChange`, `memoryText`),
  `handoff` (`needsHuman`, `noticeFor`, `Handoff`, `freshHandoff`, `parseResume`, `resumeTask`, `handoffMessage`, `pendingNote`, `sameAsk`, `sameSpot`, `HANDOFF_TTL_MS`).
- `lib/integrations/kbrowser.ts` (Kernel adapter, `kiosk_mode`): `openBrowser`, `snapshotPage`, `gotoUrl`, `clickElement`, `typeInto`, `selectOption`, `scrollPage`, `pressKey`, `findText`, `waitSeconds`, `navigate` (back, forward, reload through CDP history), `browserState`, `vmAlive`, `plainError`.
- `lib/computer/`: `browser-agent` (the loop: look, auto-wait, `needsHuman`, hedged call with `accept`, notes, handoff, resume guards), `ctx` (`SubCtx.interactive`, `SubCtx.resumed`, `ensureVm` health check), `main-agent` (`firstDelegate`, `waitForPerson`, `NO_FINAL_ANSWER`, `WAITING_FOR_YOU`),
  `models` (`BROWSING_FIRST`, `browsingDeps`), `model` (`callModel` `accept`; `ModelResult.rejected`), `reader` (walls are blocked, not content).
- `app/api/browser/route.ts` (5th file: a new route): GET state; POST `goto`, `back`, `forward`, `reload`, `open`. Rate limited (90 state reads, 40 actions, 4 new browsers per 5 minutes per IP).
- `components/agent/`: `BrowserPip` + `pip-model` (connection state machine), `BrowserBar` (`AddressBar`, `AgentBox`), `browser-client` (calls the route), `HandoffCard` (the thread card). `lib/computer/events.ts` has the `handoff` event.

## History, saved conversations and automation kinds (D-HISTORY)
- `components/shell/`: `history` (pure: `HItem`, `fromPromise`, `fromAutomation`, `fromConvo`, `filterItems`, `toggleKind`, `countsByKind`, `sortItems`, `groupItems`, `splitPinned`, `togglePin`, `toggleKey`, `bulkPlan`, `pinBulk`, `parsePrefs`, `ago`), `useHistory` (the three sources merged), `useRecents` (`useRecents`, `useHistoryPrefs`),
  `Sidebar`, `SidebarMenus` (`SortGroupMenu`, `KindChips`, `RowMenu`), `recents` (`Item`, `stateLabel`).
- `components/agent/convos.ts` (pure apart from the storage it is handed): `titleOf`, `kindsOf`, `statusOf`, `trimRun`, `sigOf`, `bodyOf`, `saveConvo`, `loadConvo`, `readIndex`, `renameConvo`, `removeConvos`. `AgentProvider` adds `convoId`, `openConvo`, `deleteConvos`, `renameConvo` and `send(message, { chat })`.
- `lib/automations/`: `kinds` (`KINDS`, `KIND_INFO`, `IDEAS`, `TEAM_OF`, `MAX_HEAVY_ON`, `kindOf`, `countFor`, `dailyCapFor`, `timeoutFor`, `staleFor`), `core` (`Spec` with `kind` and `count`, `heavyOn`, `heavyRoom`, `asksForSchedule`), `run` (`framePrompt` by kind, `previousReport`, `parseWatch`, `watchTask`, `RunDeps.arena`),
  `public` (`toBrief`, `PublicBrief`), `presets` (`presetsFor`, the weekly preset), `store` (the heavy cap). `app/api/automations` takes `?brief=1`.
- `components/automations/`: `AutomationsView` (centered form, `KindMenu`, ideas, the list below), `PalStack` (`memberName`).

## Effort, orbs, context and suggestions (D-HISTORY)
- `components/orbs/`: `effort` (`EFFORT_THEME`, `effortOf`, `growStyle`), `EffortContext` (`EffortProvider`, `useEffort`); `Orbs` takes an optional `level`. `components/ui/live-orb.tsx` takes `style`.
- `lib/usage/`: `tokens` (`estimateTokens`, `messagesTokens`, `usageFor`, `WINDOWS`, `contextWindow`, `formatTokens`, `percentLabel`, `fillOf`, `MAIN_BASELINE_TOKENS`), `rings` (`ringsFor`, `Ring`). `lib/computer/model.ts` yields the `usage` event (`usageEvent`) and `ModelResult.usage`; `run.ts` folds it into `Run.usage`.
- `components/agent/`: `ContextRings` (the wording lives in `lib/usage/describe.ts`), `suggestions` (`SUGGESTIONS_BY_MODE`, `suggestionsFor`, `startsAtOnce`, `SUGGESTION_CAPTION`), `prompt-model` (`FILL_EVENT`, `fillPrompt`).
## Collective context, agent panels and auto-scroll (D-COLLECTIVE)
- `lib/computer/events.ts`: the `usage_live` CEvent (a running model call's prompt and reply so far, estimated). `lib/computer/model.ts`: `ModelDeps.live` (true only in `defaultModelDeps`, so tests see no extra events), `LIVE_MS`, `liveEvent`, `FIRST_WORD_MS`. `callModel` tells the ring the prompt **before** it asks the model (a slow connection shows as "waiting", not as silence) and gives up on a model that sends no thinking and no word for `firstWordMs` (15s), benching it for 60s, instead of waiting out `MODEL_TIMEOUT_MS`. `callModelHedged` tells once that the race began, then forwards only the first racer that streams. `lib/research/run.ts` yields `{kind:"model"}` once a model stream opens; `lib/computer/research-agent.ts` turns it into `usage` and `usage_live`.
- `lib/computer/run.ts`: `UsageNote.live`, `ModelUse`, `RunUsage.models` and `RunUsage.floor` (the smallest window among the models an agent has been on). The reducer handles `usage_live`; a call that never reported an end stops being live when its agent finishes (`agent` event) or the run ends (`done`, `error`).
- `lib/computer/agent-report.ts` (pure): `reportFor(run, id)` (`AgentReport`: task, result, models, commands, files, searches, `pageRows` with citation numbers), `findRun`, `tally`, `modelName`, `noModelsNote`.
- `lib/usage/context.ts` (pure): `collectiveFor(run, nameOf)` returns `Collective` (every agent, UltraPal first; `used` is the latest call, `window` the steady per-agent floor, `worst` the fullest single agent), `AgentLoad` (adds `doing`: waiting, writing, working, and `step`), `ToolTally` (steps, commands, files, searches, pages, spawned, messages), `toolTotal`. An agent that has made no model call yet is listed at once with nothing in use and no window.
- `lib/usage/describe.ts` (pure): `ringHeadline`, `ringSource`, `toolLine`, `doingLine`: the sentences the card says.
- `lib/usage/rings.ts`: `Ring` carries `agents`, `worst`, `working`, `live`. Chat: one collective ring. Battle and Loop: one ring per team or round, plus a `contest` ring ("Judge and writer") for the judge and the writer.
- `components/agent/`: `ContextRings` (the ring with a spinning arc while anything works and the live token count beside it; the card with per-agent bars and an animated "Show all tool calls"), `AgentDetail` (one agent's own panel), `Thought` and `Tail` (reasoning text that follows its end). `AgentProvider.push` lets token events skip the paced display queue.
- `components/thread/stick.ts` (pure): `pixelsToEnd`, `awayFromEnd`, `nextAway`, `needsJump`, `NEAR_END`. `Dock.tsx` `useStickToBottom(ref, dep, slack)` follows new text until the person scrolls up, and follows again when they return to the end.
- `components/ui/Collapse.tsx` (height animation), `components/ui/HoverCard.tsx` (a scroll inside the card does not close it).

## Google AI Studio models (D-GEMINI)
- `lib/integrations/chat.ts`: provider `gemini`, `GEMINI_FREE_MODELS` (free tier only), `chatBody` (the per-provider request body), `splitThought` (Gemini's `<thought>` summary as thinking); `parseChatSse` reads `extra_content.google.thought` and `total_tokens`; `failureReason` reads Google's `retryDelay` and PerDay quota ids.
- `lib/integrations/vision.ts`: `VISION_MODELS` is `{ provider, model }[]`, Gemini 3 Flash first, then OpenRouter's two; `visionBody(model, instruction, images, provider)`.
- `lib/computer/model.ts`: roster and `spread: 6` with Gemini 3.5 Flash-Lite leading, 3.1 Flash-Lite and 3 Flash as fallbacks; `THINKING_HEADROOM` for Gemini. `lib/computer/models.ts`: Light, High and Ultra name Gemini models; three in `PICKABLE`; `PROVIDERS` has `gemini`.
- `lib/pals/family.ts`: `familyOf` maps `gemini-*` and `gemma-*` to `google`. `lib/usage/tokens.ts`: windows from Google's model list. `lib/env.ts` + `env.example`: `CAP_GEMINI`, `GEMINI_API_KEY`. `lib/integrations/registry.ts`: capability `gemini`.
- Model menu (D-GEMINI): `components/ui/popover-fit.ts` (`fitPopover`: side and height of a popover from the room it has), `components/ui/BrandIcon.tsx` + `brand-icons.ts` (`BRAND_PATHS`), `lib/computer/models.ts` (`Maker`, `makerOf`, `pickList`, `isPicked`; `describeChoice` returns `maker`). `components/agent/BrowserPip.tsx` is a column bounded by the window height and re-clamps on resize.

## Jira agent (D-ATLASSIAN)
- `lib/atlassian/a2a.ts` (pure): `TASK_STATES`, `isTerminal`, `INVOCATION_TYPES`, `RPC` codes, `parseRpc(body): ParsedRpc`, `readInvocation(message): Invocation`, `taskObject`, `statusUpdate`, `rpcResult`, `rpcError(id, code, message, metadata?)`, `sseData`, `MAX_MESSAGE_CHARS`.
- `lib/atlassian/fit.ts`: `FIT_ISSUER`, `FORGE_JWKS_URL`, `LEEWAY_S`, `FIT_REASONS`, `isJiraApiBase`, `bearer(header)`, `normalizeAppId(raw)`, `parseJwks(body)`, `splitJwt`, `verifySignature`, `checkClaims(payload, appId, nowMs)`, `verifyFit(token, keys, appId, nowMs): FitCheck`, `createKeyCache(load, ttlMs?, minRefetchMs?)`.
- `lib/atlassian/commands.ts` (pure): `COMMANDS` (32 specs: team, contest, control, order), `SOON`, `readCommand(text): CommandRead`, `readOptions(line)`, `suggest`, `distance`, `firstUrl`, `firstTask(spec, arg, url)`, `helpText(about?)`, `LEVEL_NAMES`.
- `lib/atlassian/playbooks.ts` (pure): `PLAYBOOKS`, `pickPlaybooks`, `chooseMode(texts): JiraMode`, `CONTEST_DEFAULT` 3, `CONTEST_CAP` 4, `requestText(inv)`, `issueKeysIn(text, max?)`, `JiraContext` (primary, others, related, similar, notes), `formatJiraContext(ctx, inv, maxChars?)`, `framePrompt({ inv, request, key, picked, command? })`, `contestScenario({ request, ctx, inv })`.
- `lib/atlassian/orders.ts` (pure): `ORDERS_PROPERTY` "ultrapals-orders", `ORDERS_JQL`, `parseWaitfor(arg, nowMs, everyMin?)`, `parseWatch`, `readUrl`, `describeDraft`, `parseDoc`, `emptyDoc`, `addOrder`, `stopOrder`, `putOrder`, `isDue`, `checkOrder(order, snapshot, nowMs): CheckResult` (MET, WAIT, EXPIRED; `ORDER_REASONS`), `orderComment`, `describeOrders`, `digest`, `lineChanges`.
- `lib/atlassian/referee.ts` (pure): `REFEREE_CODES`, `normalize`, `extractQuotes(answer)`, `referee(answer, evidence, allowedKeys?): RefereeReport` (VERIFIED, FLAGGED, UNCHECKED), `refereeLine`, `refereeDetail`.
- `lib/atlassian/render.ts` (pure): `newLog(startedMs)`, `applyEvent(log, e, team?)`, `progressLine(log, nowMs)`, `evidenceOf(log)`, `linkCitations(text, sources)`, `finalMarkdown({ log, referee, heading? })`.
- `lib/atlassian/tasks.ts`: `createTaskStore(now, newId, ttlMs?, stuckMs?): TaskStore` (openContext, active, start, get, contextOf, update, subscribe, task, running, startsSince, sweep), `remember(history, request, answer)`.
- `lib/atlassian/run.ts`: `runJob(job, deps, store)`, `runTick(fit, systemToken, deps, signal)`, `checkItem`, `kindFor(inv)`, `shareText(last)`; `JobDeps` (now, jira, team, contest, snapshot, admit, limits).
- `lib/atlassian/handler.ts`: `handleA2A(req, deps)`, `handleLifecycle(req, deps)`, `handleTick(req, deps, tick, running)`, `authenticate(req, deps)`; `HandlerDeps`.
- `lib/atlassian/live.ts`: `liveHandlerDeps()`, `liveJobDeps()`, `liveTick(fit, token)`, `tickRunning()`, `MAX_TEAM_RUNS` 3, `MAX_CONTESTS` 1.
- `lib/integrations/atlassian.ts`: reads `getIssue`, `searchIssues`, `forgeJwks`; writes `addComment`, `getTransitions`, `doTransition`, `getIssueProperty`, `setIssueProperty`, `myPermissions`; pure `adfToText`, `parseIssue`, `parseSearch`, `textToAdf`, `parseTransitions`, `transitionTo`, `parsePermissions`, `isIssueKey`, `isAuthFailure`, `recentInProjectJql`, `similarJql`, `MAX_PROPERTY_BYTES`.
- Routes: `app/api/atlassian/a2a/route.ts`, `lifecycle/route.ts`, `tick/route.ts`. Forge app: `atlassian/manifest.yml`, `atlassian/README.md`. `lib/env.ts` + `env.example`: `CAP_ATLASSIAN`, `ATLASSIAN_APP_ID`; `lib/integrations/registry.ts`: capability `atlassian`.
