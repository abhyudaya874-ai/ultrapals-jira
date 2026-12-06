# UltraPals for Jira (Forge app)

This folder is the Forge side of the Jira agent: a manifest, an icon and nothing else. Jira sends every message to the UltraPals server (`/api/atlassian/*` in the parent folder), which does all the work. How it works, the commands and the limits: [docs/ATLASSIAN.md](../docs/ATLASSIAN.md).

## What you need

- An Atlassian developer site (free at go.atlassian.com/cloud-dev) and an API token from id.atlassian.com/manage/api-tokens.
- The Forge CLI. On this machine `forge` on the PATH is Foundry's, so run Atlassian's through npx: `npx @forge/cli@latest <command>`. It needs Node 22.23.4 or later, or 24.22.1 or later.
- The UltraPals server reachable over HTTPS (Render, or a quick tunnel while developing).
- A second Atlassian account to test as someone else: an app that is not in production only works for its contributors.

## First deploy

```bash
cd atlassian
npx @forge/cli@latest login                 # once, with your email and API token
npx @forge/cli@latest register              # writes the real app id into manifest.yml
```

On the server (Render environment, or `.env.local`), set and redeploy:

```bash
CAP_ATLASSIAN=1
ATLASSIAN_APP_ID=<the id from manifest.yml>   # ari:cloud:ecosystem::app/<uuid>, or the bare uuid
```

Then deploy the Forge app and install it on your site:

```bash
npx @forge/cli@latest deploy --environment development
npx @forge/cli@latest install --site <you>.atlassian.net --product jira --environment development
```

Check the server answers: `curl -X POST https://ultrapals-jira.onrender.com/api/atlassian/a2a` should print `{"error":"NO_TOKEN"}` with status 401. A 404 means `CAP_ATLASSIAN` or `ATLASSIAN_APP_ID` is not set.

## Try it in Jira

1. Open a work item, assign it to **UltraPals**, or comment `@UltraPals /help`.
2. `@UltraPals /dupes`, `@UltraPals /look status.stripe.com is the API degraded?`, `@UltraPals /jury should we ship on Friday?`
3. A standing order: `@UltraPals /waitfor github.com/<org>/<repo>/releases shows "v2.3.0" then to To Do`, reply `/confirm` in the chat, then `/check` to run it at once instead of waiting for the five-minute tick.
4. A Jira Automation rule whose "Use agent" prompt is a command, such as `/status stripe, github`. The reply is in `{{agentResponse}}`.

## For the judges (production)

```bash
npx @forge/cli@latest deploy --environment production
npx @forge/cli@latest install --site <you>.atlassian.net --product jira --environment production
```

Share the production install link from the developer console (developer.atlassian.com/console, your app, Distribution). Deploy again after any change to `manifest.yml` scopes; each site must then accept the upgrade before the new permissions work, and until it does UltraPals answers with an auth-required task.
