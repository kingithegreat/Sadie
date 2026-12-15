# Project Dashboard

**Where:** Automation Center → **📊 Projects**. Press **↻ Refresh** once. HomeBot reads every source and shows where each project is up to.
**Read-only:** the dashboard never writes to GitHub, Google Drive, aden-hub or any local repo. It makes no `git fetch`, no pushes and no Drive edits. The only non-GET request is the Google OAuth token exchange.

## Sources

| Source | What it reads | Credential |
|---|---|---|
| **aden-hub** (`kingithegreat/aden-hub`) | `projects.yaml` (primary project list) and `WAITING_ON_ADEN.md` via the GitHub contents API | GitHub token |
| **GitHub** | Per repo: default-branch head commit and its date, open PRs (title, draft, CI), CI on the head (check runs + statuses), open issues (PRs excluded). Other repos on the account are listed too. Up to 10 recently-pushed ones are read in detail when a token is set. | GitHub token |
| **Google Drive** | "HomeBot — Current Plan", exported as text/plain. It is found by name, or by the doc id/URL in Settings. | Google OAuth |
| **Local folders** | `git status --porcelain=v2 --branch` + last commit date per configured folder. Ahead/behind is as of the last fetch. | none |
| **Live sites** | One GET per project `live_url` (10 s timeout): up if HTTP < 400 | none |
| **Ollama** (optional, off by default) | One-line summary per card from **local** Ollama at 127.0.0.1:11434. No paid model API is ever called. | none |

Each source fails on its own into a badge (e.g. "GitHub token missing", "Google sign-in missing", "aden-hub not found", "2 sites down"). Hover a badge for the detail.

## Credentials (Automation Center → 🔑 Credentials)

Tokens live only in the encrypted credential store from #516. Settings name a credential; they never hold a value.

- **GitHub:** a credential named **GitHub** (or set the name in Settings). Use type "Other n8n credential type", n8n type `githubApi`, secret field `accessToken` = a fine-grained PAT with **read-only** Contents, Metadata, Pull requests, Checks/Commit statuses and Issues on the kingithegreat repos, including aden-hub. A "API key (header)" credential with `Bearer …` also works. Without a token the dashboard reads public data only (60 requests/hour), and private repos (mission-control, aden-hub) show as not found.
- **Google Drive:** a credential named **Google Drive**. Use type "Other n8n credential type", n8n type `googleDriveOAuth2Api`, fields `clientId` (plain), `clientSecret` (secret) and `refreshToken` (secret) from an OAuth client with the `drive.readonly` scope. A short-lived `accessToken` field also works for testing.

## aden-hub registry

When `projects.yaml` is readable, it decides which projects appear. The badge reads **Projects: aden-hub**. In-app entries with the same `id` still supply machine-specific values the registry leaves empty: `local_folder`, `plan_keywords`, `repo`, `live_url` and `drive_doc`. When the repo is missing, private without a token, or the YAML is invalid, the in-app list is used. The badge reads **Projects: in-app settings**, and the aden-hub badge says why.

```yaml
projects:            # or a top-level list
  - id: nuvu-radio   # required: letters, digits, - _ .
    name: Nuvu Radio
    one_line_goal: Online radio station
    status: active   # active | waiting_on_aden | blocked | paused | done
    next_step: Wire the playlist API
    blocker: ""
    owner: Aden
    repo: kingithegreat/nuvu-radio        # or a github.com URL
    drive_doc: https://docs.google.com/document/d/…
    live_url: https://nuvu-radio.vercel.app
    local_folder: C:\Users\adenk\code\nuvu-radio
    last_checked: 2026-12-15
    evidence: ["PR #12 green"]            # text or a list
    plan_keywords: [Nuvu, Radio Station]  # optional, dashboard-only
```

The parser is a deliberately small YAML subset. It handles mappings, lists, `[a, b]`, quotes, `|`/`>` blocks and comments. Unquoted ` #` starts a comment, as in real YAML, so quote text containing `#`. Bad entries never crash the dashboard:
- An entry without a valid `id` is skipped.
- Invalid fields (unknown status, bad repo, non-http URL) are dropped.
- Unknown fields are ignored.
- Each problem shows on the card ("⚠ n registry problems") and under **Registry problems**.

`WAITING_ON_ADEN.md`: every open bullet (`-`, `*`, `1.`, `- [ ]`) is listed in **Waiting on you**. The `## Heading` above a bullet names its project. Checked `- [x]` and `~~struck~~` items count as done.

## Current Plan parser

The plan doc is a ledger, newest first. Rows are recognised as:
1. **Section headers:** a line that is just `NOW`, `NEXT`, `BLOCKED` or `Waiting on Aden` (optionally `#`, `:` or a short note). The bullets under it become rows. A paragraph after the list ends the section.
2. **Tables:** pipe- or tab-separated rows whose status cell is NOW/NEXT/BLOCKED/WAITING. Columns headed `Owner` and `Blocker` are used.
3. **Inline labels:** `Next:`, `P0 Action:`, `NOW:`, `Blocked:`, `Blocker:`, `Waiting on Aden:`. A `Waiting on Aden:` at the end of a line takes the bullets that follow it.

Owner comes from `(owner: X)`, `Owner: X` or `[X]`. Waiting rows and phrases like "Aden's … test/approval" give owner Aden. Blocker comes from `Blocker:`, `blocked by/on/until …` or `cannot start until …`. Dated headings (`SYNC CHECKPOINT — 15 December 2026`, `## 2026-10-31 NZDT — …`) date the rows below them. Only rows from the last 30 days are used. Rows are tied to a project by its name, id, repo name or `plan_keywords`. Unmatched NOW/NEXT rows appear under "Current Plan — other rows".

## Status rules (first match wins)

1. **Done / Paused:** the registry status says so.
2. **Blocked:** any of these:
   - registry status `blocked`;
   - a BLOCKED plan row for the project;
   - CI failing on the default branch;
   - the live URL is down.
3. **Waiting on Aden:** any of these:
   - registry status `waiting_on_aden`;
   - an item in WAITING_ON_ADEN.md;
   - a recent plan row owned by Aden or under "Waiting on Aden";
   - an open **draft** PR (drafts wait for Aden's review).
4. **Stale:** no activity for more than *Stale after* days (default 14). Activity is the newest of: last commit, last push, last local commit, uncommitted local changes (count as now) and dated plan rows.
5. **On track:** everything else.

Hover a card's status pill to see which rule fired and why.

## Waiting on you

This list collects:
- draft PRs on any read repo;
- plan rows owned by Aden or marked waiting;
- BLOCKED plan rows;
- `WAITING_ON_ADEN.md` items;
- registry projects with status `waiting_on_aden` (their `next_step`).

## Files

- `<userData>/project-dashboard.json`: settings (project list, credential *names*, doc name/id, registry repo, stale days, Ollama toggle). The file is sanitised: unknown keys, such as a pasted token, are dropped.
- `<userData>/project-dashboard-cache.json`: the last snapshot, so the dashboard opens instantly. Before writing, HomeBot checks the JSON against every token used in that refresh, against secret-looking keys and against common token shapes. If anything matches, nothing is written ("fail closed").

## Tests

- `widget/src/main/__tests__/project-dashboard-parsers.test.ts`: YAML subset, registry validation, WAITING_ON_ADEN.md, plan parser, GitHub payloads, CI summary, git porcelain, status rules. All fixtures are synthetic.
- `widget/src/main/__tests__/project-dashboard-refresh.test.ts`: mocked Refresh end to end with dummy tokens. Covers the aden-hub, missing-repo (404), invalid-YAML, no-credential and 401 paths, the cache guard and IPC.
- `widget/src/renderer/__tests__/project-dashboard.test.tsx`: UI, NZ time, tooltips on every control, settings.
- `widget/src/main/__tests__/project-dashboard.github-live.test.ts`: optional live read-only GitHub refresh. Skipped unless `DASHBOARD_LIVE_GITHUB_TOKEN` is set in the environment, e.g. `DASHBOARD_LIVE_GITHUB_TOKEN="$(gh auth token)" npx jest --runInBand --testPathPattern=project-dashboard.github-live`.
