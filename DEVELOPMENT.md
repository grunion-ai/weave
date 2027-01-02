# Weave development

GitHub is the canonical repository. Agents work in isolated branches and run
targeted checks locally. A ready pull request lands on main once its required
checks pass and deploys to dev.weave.grunion.ai within a minute. The full test
inventory runs on main. The `promote` workflow moves production to the newest
main commit that passed both the `CI gate` and the dev soak.

## The tracker

The canonical tracker (below) keeps the Issue, Feature and Release rows in its
Development space, the guides in its Handbook and Wiki spaces, and a mirror of
the test suites in its Quality space. No work step happens without first
checking, and afterwards updating, the rows it touches:

1. **Before work**, query `Development/Issue` and `Development/Feature` for rows
   about the change, and read the `Handbook/Guide` and `Wiki/Article` pages
   whose documented behaviour it might contradict.
2. **After landing**, mark the Issue Fixed or the Feature Shipped with its
   Milestone, and update every Guide or Article the change contradicts. Guide
   pages are files in `src/handbook/` (AGENTS.md, "Self-documenting workspace").
3. A bug found along the way gets its own Issue row, Severity set, even when the
   same change fixes it.
4. Issue and Feature rows are enriched by default. Every screenshot, file,
   snippet or log given with the work goes in as a copy, attachments through the
   files API and text inline in the Description; a relative path or an outside
   link is not a copy. A screenshot pasted in chat is saved and attached when the
   row is created.
5. Every release is a `Development/Release` row with its notes written
   (Releasing, below).
6. The `Quality/Suite` and `Quality/Case` rows are generated from the test files
   by `src/quality-mirror.js`; never edit them by hand. The main watcher
   re-syncs the live workspace after every landing, `weave quality sync --data
   <weave.db>` does it on demand and `weave quality check` reports drift.

Read and write the canonical tracker over REST with an editor bearer token:

```bash
curl -s -X POST https://weave.grunion.ai/w/weave/api/tables/Issue/query \
  -H "Authorization: Bearer $WEAVE_TRACKER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"where":[["Status","=","Open"]]}'
```

### Canonical tracker

The `weave` docs workspace on production, https://weave.grunion.ai/w/weave, is
the one canonical tracker for Development/Issue, Feature and Release rows. A
server whose docs workspace already holds a read copy, as the main instance on
`:4400` does, refreshes it from `docs/development.json` at boot. A fresh data directory starts
without one, and its boot never reads the file (Issue #1595).

- The canonical server sets `WEAVE_TRACKER_CANONICAL=1`. Boot then skips the
  manifest sync and logs one line saying so, so edits made on the tracker are
  never overwritten by an older build's manifest. A canonical server never
  forwards bug reports.
- Every other Grunion server sets `WEAVE_BUG_FORWARD_URL` to the workspace base
  (`https://weave.grunion.ai/w/weave`) and `WEAVE_BUG_FORWARD_TOKEN` to a bearer
  token for it. `POST /api/bug-report` then posts the report to
  `<url>/api/bug-report` with the instance's origin (`WEAVE_ORIGIN`, or the
  request host) as `instance`, which the canonical report shows as its Instance
  row. A forwarded report answers 201 with the canonical row and `forwardedTo`.
  A network error, a 10 s timeout or a non-2xx answer files the report locally
  as before, notes "Forward to <url> failed: <reason>" in it, and answers with
  `forward: "failed"` and `forwardError`. With either variable unset nothing is
  forwarded.
- Export reads the canonical tracker over HTTP:
  `node scripts/export-development.mjs --from https://weave.grunion.ai/w/weave --token-env WEAVE_TRACKER_TOKEN`.
  The file mode (`node scripts/export-development.mjs [path/to/weave.db]`) reads
  a local copy instead, and `--out <path>` writes somewhere other than
  `docs/development.json`. Authenticated HTTP export requires HTTPS except
  on `localhost`, `127.0.0.1` and `::1`. The base URL cannot contain credentials,
  a query or a fragment. Redirects are refused; each request, including its
  response body, has a thirty-second deadline. Pages must carry an items array,
  unique record IDs and a stable nonnegative integer total. An incomplete or
  inconsistent read fails before replacing the output. A server may return fewer rows than the
  requested page size: the next offset follows the rows actually received.

### Offline reads

`docs/development.json` is the manifest the last release exported, and the
offline read path for an agent with no canonical tracker in reach. It holds
names and states, no write-ups. Search it as it is, or query a read copy built from it (the local main instance keeps one at
`~/.weave/weave.db`):

```bash
node bin/weave.js --data ~/.weave/weave.db query Issue --where '[["Name","contains","<words>"]]'
```

The manifest carries no public ids, so a read copy renumbers its rows, and its
states are only as fresh as the last export. Treat a match there as a lead.
Confirm the row on the canonical tracker and take from there the number that a
commit subject or a changelog fragment names.

## Daily flow

1. Read the tracker before work (The tracker, above), keep one concern per
   worktree and coordinate file ownership, and write the regression test before
   the fix.
2. Push the feature branch to origin early and open a GitHub pull request that
   records the tracker reference, the changes and the test evidence. Never push
   directly to main. Read the complete diff, including lifecycle, undo, CLI, API
   and MCP parity. Check both themes for UI changes and update the Handbook
   where behavior changes.
3. Self-review, list each finding in the pull request body with its mark
   (`- [fixed] …`, `- [skipped] …`, `- [filed #n] …`, `- [after-merge] …`, the
   template's Review findings section), then arm auto-merge: `gh pr merge --auto --squash`.
   [Required checks](#required-checks) has what each one runs and its local
   command.
4. Fix a red check by pushing again; a new push cancels the superseded run. A
   red `security scan` says in its log whether it found something in the code
   or could not fetch a scanner (Verification, below).
5. Every main push swaps dev.weave.grunion.ai to that commit. Roll back a bad
   change by landing its revert. [Dev supervisor](#dev-supervisor) has the swap,
   the health watch and the automatic rollback.

### Required checks

Three checks are required: `Dev gate` (the `dev` workflow: syntax and a
boot health check on the image's own Node, read from `.node-version`, about a
minute; every other job runs the newer Node the suite is developed on, so a
commit that needs it fails a required check instead of production,
Issue #1653), `PR gate` (the `pr` workflow: the planned
unit and browser shards, ten to twenty minutes, longest when the diff touches
a monolith or a `test/lib/` helper) and `security scan` (the `security`
workflow: the secret, workflow, Dockerfile and code scanners, about a minute).
`Dev gate` and `PR gate` fail on a draft pull request in their first step,
naming the draft, and run again when it is marked ready for review; a draft
plans and runs no test shards. GitHub counts a skipped required check as
passing, so a skip let a draft marked ready merge before its gates ran
(Issue #1954). `security scan` runs on drafts as on any pull request. Open a
pull request ready unless the work is unfinished, and expect two red checks on
it while it is a draft. The branch does not have
to be up to date with main. Reproduce each check locally before pushing:

- `Dev gate`: `find bin src scripts \( -name '*.js' -o -name '*.mjs' \) -exec node --check {} \;`,
  then `node bin/weave.js serve --port 4401 --host 127.0.0.1 --data /tmp/dev.db`
  and poll `http://127.0.0.1:4401/api/health` for `"ok": true`.
- `PR gate`: `npm test -- --affected --base=origin/main`.
- `security scan`: `node scripts/security-scan.mjs --require-all`. It needs
  semgrep and zizmor (pip) and the gitleaks, actionlint and hadolint
  binaries on `PATH`, at the versions `security.yml` pins. Without
  `--require-all` a scanner that is missing is skipped instead of failing.

## Running tests

Local runs are targeted. `npm test -- --targeted <file...>` runs the tests for
the behaviour you changed before you commit, and reproduces a red shard.
CI owns full verification: the `PR gate` runs the planned shards on every ready
pull request and the `CI gate` runs the whole inventory on main (Verification,
below). `npm test` with no file runs the whole
inventory too, which a release candidate or a change to the test manager
itself may want. Never invoke bare `node --test`; an empty selection fails
before Node starts. File lists must name existing files; use
`--test-name-pattern='pattern'` or its separate-value form to filter test names.

| Operation | Command |
| --- | --- |
| Batch targeted regressions | `npm test -- --targeted test/formula.test.mjs test/service.test.mjs` |
| Inspect affected selection | `npm test -- --affected --base=origin/main --plan` |
| Run affected selection | `npm test -- --affected --base=origin/main` |
| Queue and browser status | `npm test -- --status` |
| Cancel one queued or active job | `npm test -- --cancel=<id>` |
| Stop owned jobs and browser | `npm test -- --stop` |
| Bound one job, milliseconds | `npm test -- --timeout=120000 test/formula.test.mjs` |

Affected selection includes staged, unstaged and untracked files relative to the
base, plus the commits since it, so `origin/main` keeps committed branch work in
the selection; fetch first, because an origin/main that has moved on adds its
files too (Issue #2010). When only tests changed it runs those tests. Any other
change takes the browser lane the `PR gate` would run (`prSelection` in
`scripts/ci-test.mjs`, Verification, below): the smoke journeys and the
browser suites the diff maps to, or every gating browser suite when shared code
changed (Issue #1641). Its unit lane is narrower than the gate's
([Affected selection](#affected-selection)). The printed plan names both counts,
the `PR gate` still runs every gating unit file, and the `CI gate` still runs
the whole inventory on main.

Every CLI request goes to one per-user manager shared across worktrees. Keep the
selected tests and the code they reach unchanged while they run, and cancel only
your own job. A job that prints `# TEST MANAGER NOT ADMITTED: <reason>` and exits
75 ran no tests. [Shared test manager](#shared-test-manager) has the queue, the
admission limits and their overrides. When a gate fails on a JSON file in
`test/`, find its rule in [Ledgers](#ledgers).

### Browser suites

A suite that launches a browser imports `test/lib/browser.mjs` or ends in
`-browser.test.mjs`; the manager refuses a browser to a unit-only job. Browser
assertions use `styleOf`, `settled` or `atRest` from `test/lib/browser.mjs`,
never fixed sleeps. `settled` reads the animations running right now, so it
answers at once when the interaction has cleared an inline transform and the
transition it starts has not been resolved yet. `atRest(locator)` is the wait
for that: it holds until the element has no running animation, its transform is
identity and its box has stayed put for a frame (Issue #901). A case runs in
both themes only when it reads paint (Theme loops, below), and
`WEAVE_CPU_THROTTLE=4` helps reproduce gate-only browser failures.

Browser suites import `playwright` at the version `.github/test-tools/package.json`
pins. CI installs it with `npm ci --ignore-scripts --prefix .github/test-tools`
and links `node_modules` to `.github/test-tools/node_modules`. A worktree that
runs browser suites locally needs the same link; without one, or when the
playwright it resolves is another version (a stray copy in a parent folder),
the runner refuses the browser lane and prints that install line (Issues #1675,
#2009), so run unit files
with `--targeted` and leave the browser lane to CI.

A screenshot in a browser suite is for a shots run, never for the gate. Its
path is rooted in an environment variable, `WEAVE_SHOTS`,
`WEAVE_DOCS_SCREENSHOTS` or `WEAVE_SHOT_DIR`, so a capture no test reads cannot
run on every shard: Chromium refuses a full-page capture now and then on a
loaded runner, which is how two unread captures flaked the status suite for a
month (Issue #1142). `test/browser-shot-scan.test.mjs` fails on a hardcoded
path. A screenshot the test itself reads takes no path and keeps its buffer.

### Scratch state

A test that needs a scratch directory calls `tempDir(prefix)` from
`test/lib/temp.mjs`, which removes every directory it opened when the process
exits. `test/temp-dirs.test.mjs` refuses a bare `mkdtempSync(join(tmpdir(), ...))`
anywhere under `test/`, because a suite run outside the manager keeps the
caller's own `TMPDIR` and leaves those directories on the disk (Issue #1083).

Each lane is spawned with `WEAVE_KEYSTORE` and `WEAVE_DATA` pinned into that
lane's own temp directory, so a test that builds a `Weave` without a keystore
path or runs the CLI without `--data` lands in the sandbox instead of the
developer's `~/.weave` (Issue #949). `test/test-runner.test.mjs` fails when a
lane resolves either default under the real home directory.

Each lane also pins `WEAVE_KEYCHAIN` to a keychain file in that sandbox and
preloads a guard that sends `spawn` and `spawnSync` calls for
`/usr/bin/security` to the `security` on `PATH`, so a keychain store opened by
mistake never names the login keychain, and a stand-in `security` early on
`PATH` catches every call. CI unit shards add `--test-timeout=240000`, and
`test/spawn-timeout.test.mjs` refuses a
`spawn` or `spawnSync` under `test/` without a `timeout`, so a hung test fails
by name instead of holding its shard to the job cap (Issue #1817).

## Maintainer internals

For work on the dev supervisor, the test manager, the gates or the sheriff. A
routine change skips this section. A gate that names a ledger file is the
exception: read that file's row in [Ledgers](#ledgers).

### What leaves the tracker

The tracker needs a sign-in; this repository, its container image and its docs
site are public. The export carries only this across:

- An Issue leaves as its name, Status, Severity and Symptom, and a Feature as
  its name, Status and Milestone. Their Descriptions stay on the tracker.
- An unfixed Issue in the Security or Auth area, or with no Area yet, leaves as
  its number and Status. So does a fixed one until a release lists it under
  `Fixes`. Set the Area when you file, and link the fix to its release.
- A Release leaves with its notes, which are public on GitHub anyway.
- Text matching the `Private terms` article in the tracker's Wiki is replaced in
  every exported field. The article is the only copy of that list, and an export
  that cannot read it refuses.

`test/security/export-scrub.test.mjs` holds the committed file to that shape.
The `security scan` check runs `node scripts/private-terms.mjs` over every
tracked file except CHANGELOG.md and vendored code. It prints a path, a line and
the number of the term, never the term. A pull request from a fork holds no
tracker token, and a tracker outage must not stop a fix, so in both cases the
step says it did not check and passes; the next export still refuses. A refused
token or an unusable list fails it. Run it by hand with `--terms <file>` or
with the export's `--from` and `--token-env`.

Keep security detail out of branch names, commits, pull requests and changelog
fragments until the fix has shipped. Sample data in tests, mockups and guides is
invented: no real person, account, workspace, host or record ID.

### Dev supervisor

1. After a main push the dev supervisor boots the new commit beside the serving
   one, moves traffic only after its health check passes, and keeps the old
   worker serving when it fails. A failed commit is skipped until main moves.
   The dev service runs `weave supervise` with `WEAVE_AUTO_UPDATE=1`,
   `WEAVE_TRACK=main` (follow main commits into `releases/c<sha>/`; after every
   swap, failed health check and boot the supervisor deletes every folder under
   `releases/` except the serving commit and the most recently served good one,
   kept for rollback, and never touches `releases/state.json`) and
   `WEAVE_DEPLOY_TOKEN` (32+ characters; `POST /_supervisor/check` with that
   bearer token checks main at once, which the `Deploy dev` job calls).
   `WEAVE_GITHUB_TOKEN` (a fine-grained `contents: read` token on
   grunion-ai/weave) keeps the supervisor's `api.github.com` reads off the
   quota GitHub gives one unauthenticated address; without it a throttled
   check answers `{"action":"waiting","until"}` and the `Deploy dev` step
   sleeps to that time instead of failing (Issue #1068).
   `WEAVE_TRACK=branch:<name>` follows another branch, such as a `production`
   promotion branch, with the same `c<sha>` folders and deploy hook.
2. After every switch the supervisor watches the new release for
   `WEAVE_WATCH_MS` (default ten minutes). The serving worker exiting, three
   failed `/api/health` polls in a row, or a 5xx share of proxied responses at
   or above `WEAVE_WATCH_5XX_RATE` (default 0.25, over at least 20 responses)
   marks the release failed and swaps back, through the same health-checked
   path, to the kept rollback folder, or the image when none is kept.
   `lastSwap.rollback` names the trip, and the deploy-token read of
   `/api/health` (an `X-Weave-Deploy-Token` header holding
   `WEAVE_DEPLOY_TOKEN`) shows `supervisor.watch` with `until` and `ok`; an
   anonymous read carries no `supervisor` block. A release is written good
   (`.weave-release-ok`) only when its watch passes, so a restart mid-watch
   boots the last proven release; a boot that fails falls back to the newest
   good `v<version>` or `c<sha>` folder before the image.
   Past the watch the serving worker's exit belongs to the restart owner
   (`onWorkerDied`, `process.exit(1)` under Railway's `ON_FAILURE` policy), so
   the supervisor records it instead of swapping: each death inside
   `WEAVE_CRASH_WINDOW_MS` (default ten minutes) of that worker's start goes to
   `deaths` in `releases/state.json`, and the second in a row marks the release
   failed, so the next boot serves the kept rollback folder rather than starting
   the crashing release again (Issue #1649). A life longer than the window
   clears the count.
   Migration rule: a release whose deferred migration wrote to any workspace in
   the data directory (`PRAGMA data_version` moved across the migrate step) is
   never rolled back automatically, and never marked failed by a recorded
   death. It is written good at once, and a later
   trip logs an `ALERT` and sets `watch.alert` for a person to act on; old code
   never runs on a schema a newer release migrated.
3. Before it downloads a release the supervisor reads the free space on the
   releases volume. Under `WEAVE_RELEASE_FREE_MB` (default 128) it fetches
   nothing, records `lastSwap.ok: false` with the free space in the reason, and
   tries again on the next check; the deploy-token read shows `supervisor.disk` with
   `freeMB` and `totalMB`. Grow the Railway volume when that number runs low.
4. `railway.json` sets `build.watchPatterns` to `/Dockerfile`, `/railway.json`
   and the files the supervisor process runs from the image: `/bin/weave.js`,
   `/src/supervisor.js` and every file it imports, at any depth. A push to main
   that touches none of them builds nothing on Railway, so the one-volume
   container restarts only for an image or supervisor change; workers move
   through the supervisor swap. `test/deploy-artifacts.test.mjs` walks the
   imports and fails until a new one is listed. The list does not deploy
   anything while automatic deploys are off: a change to a listed file reaches
   the supervisor with the next redeploy by hand.

### Ledgers

Twenty-one JSON files in `test/` hold what a gate tolerates or expects today, and
each one moves only in the change that earns the move.

| Ledger | Gate | Rule |
| --- | --- | --- |
| `test/a11y-baseline.json` | `test/a11y-browser.test.mjs` | Axe violations tolerated today, each naming the Issue that tracks it. It only shrinks: a new violation fails, and so does an entry that no longer reproduces |
| `test/button-baseline.json` | `test/button-sizes.test.mjs` | Raw padding, height, min-height and width declarations on button selectors in `public/style.css` (DESIGN.md, Buttons). A count above its entry fails, and so does one below it until the entry is lowered (Feature #387) |
| `test/button-held.json` | `test/button-sizes-browser.test.mjs` | Visible buttons on the main screens whose height and padding match no row of the button table, each naming its Issue. A button no entry names fails, and an entry that now matches a row fails until it is dropped (Feature #387) |
| `test/byte-budget.json` | `test/byte-budget.test.mjs` | Bytes each served file costs, gzip and brotli. Over budget fails, a budget more than a tenth above the size fails until it is lowered, and a raise writes its reason under `raised[...]`. `node scripts/byte-budget.mjs` measures every asset and prints the edit; `--write` applies it, and a raise needs `--why "<reason>"`, which lands under `raised[...]` (Issue #1680) |
| `test/click-budget.json` | `test/click-budget-browser.test.mjs` | Clicks per journey, ratcheting down (Click budget) |
| `test/cutoff-baseline.json` | `test/cutoff-gate-browser.test.mjs` | Cut-off counts per platform, a ceiling that only comes down (Cut-off loop) |
| `test/collision-held.json` | `test/collision-gate-browser.test.mjs` | Overlap, protrusion and page-width findings held out of the gate today, each naming the Issue rows that track it. Zero tolerance: there is no count, a fingerprint no hold names fails, and a hold that no longer reproduces fails until it is dropped (Collision loop) |
| `test/edge-collision-baseline.json` | `test/edge-collision-browser.test.mjs` | Controls that cover another control, are cut by their box or sit off the screen today, per platform, screen, width and theme, each naming the Issue that tracks it. An entry with no Issue is refused, a collision it does not name fails, and an entry that no longer reproduces fails until it is dropped (Edge collision ratchet) |
| `test/feedback-budget.json` | `test/feedback-budget-browser.test.mjs` | Time to the first visible answer, read on the trend lane (Feedback budget) |
| `test/flicker-fixed.json` | `test/flicker-gate-browser.test.mjs` | Fixed flicker fingerprints that must stay gone (Flicker loop) |
| `test/onboarding-steps.json` | `test/onboarding-gate-browser.test.mjs` | Pages, sign-ins, consents and clicks per profile. It never goes up, and a run that got shorter lowers it in the same change |
| `test/radius-baseline.json` | `test/radius-scale.test.mjs` | Raw `border-radius` values per stylesheet that are not a `--wv-radius-*` step, `0`, `inherit` or `50%` (DESIGN.md, Corners). A count above its entry fails, and so does one below it until the entry is lowered (Feature #385) |
| `test/render-budget.json` | `test/render-budget-browser.test.mjs` | Renders per journey, read on the trend lane, with a `platform[...]` entry where one platform's frames split differently (Render budget) |
| `test/shadow-baseline.json` | `test/shadow-scale.test.mjs` | Hand-set drop shadows left per stylesheet, the ones that take neither a `--wv-shadow-*` step nor a ring's own value (DESIGN.md, Elevation & Depth). A count above its entry fails, and so does one below it until the entry is lowered (Issue #1864) |
| `test/z-baseline.json` | `test/z-layer-scale.test.mjs` | Raw `z-index` values per stylesheet, zero in every sheet, and the depth of the `--wv-z-*` ladder (DESIGN.md, Elevation & Depth). A raw value fails, and a ladder deeper than its entry fails, so layers only merge (Issue #1864) |
| `test/space-baseline.json` | `test/space-scale.test.mjs` | Per stylesheet, the padding, margin, gap and inset declarations with an odd pixel value and the raw pixel values off the spacing scale (DESIGN.md, Spacing). Odd values are 0 in the app stylesheets. A count above its entry fails, and so does one below it until the entry is lowered (Feature #386) |
| `test/touch-baseline.json` | `test/phone-touch-baseline-browser.test.mjs` | Phone hit areas under 44 px per platform. A recorded one may not shrink, and a new one is held to 44 px (Issue #1712) |
| `test/touch-held.json` | `test/phone-touch-targets-browser.test.mjs` | Offenders of the held touch states, one entry per hold in `test/lib/states.mjs` (State catalog) |
| `test/ui-surface-baseline.json` | `test/ui-catalog.test.mjs` | Routes and overlay triggers the UI catalog harvests that no state in `test/lib/states.mjs` names. A surface with no entry fails by name, and an entry a state now covers fails until it is dropped (State catalog) |
| `test/view-pane-click-budget.json` | `test/view-pane-clicks-browser.test.mjs` | Real mouse clicks from a closed View pane per goal in `test/lib/view-pane-goals.mjs`, one entry per goal and nothing else. A count above its budget fails, a count below fails until the entry is lowered, and `test/view-pane-click-budget.test.mjs` refuses a raised number unless the same change writes why under `raised["<goal>"]` (Click budget) |
| `test/vitals-budget.json` | `test/vitals-budget-browser.test.mjs` | LCP, CLS and INP per journey, read on the trend lane (Vitals budget) |

### Shared test manager

Pass several filenames to batch related regression checks. Every CLI request
goes to one per-user manager shared across worktrees. Selections of unit suites
only run at once and in parallel, within the admission limits below; a
selection with any browser suite waits for the one browser slot, which runs one
job at a time. Each job runs `scripts/test.mjs`'s two lanes (unit suites at
node's default, browser suites at half the cores). A persistent browser server
supplies fresh Playwright connections and contexts to each browser suite;
closing one suite cannot close another suite's contexts. Direct browser-harness
callers also lease the slot. `npm test -- --status` lists the slot holder under
`active`, the unit-only jobs under `unit` and waiting jobs, with their reason,
under `queued`. Use the CLI for predictable whole-job admission, and cancel
only your own job.

The manager hashes the paths a selection reaches at enqueue, start and finish: the
selected tests, the code and config paths the sheriff counts as reaching (`src/`,
`public/`, `bin/`, `test/`, `scripts/`, `agents/`, `tools/`, the workflows, the
Dockerfile and root config files), and any other top-level path that a selected
test, a module it loads or a script it names mentions. A changed file invalidates a
result only when it sits on one of those paths. Results are never cached, and duplicate
requests remain separate jobs. Keep those paths unchanged while tests run. An
agent may assess scope or propose redundant-test removal, but cannot omit required
verification. Existing `run()` imports are the low-level synchronous fixture API;
agents submit work through the CLI.

The browser recycles between jobs after 20 browser jobs or 15 minutes, after a
browser-slot job fails or is cancelled, and when resource pressure blocks admission
while the slot is free. The
manager exits after five idle minutes. It starts automatically on the next request.
Browser versions and browser kinds use separate lifetimes. `WEAVE_BROWSER=webkit`
uses the same queue. No npm dependency or launchd job is installed.

Admission waits below 10 GB available disk, below 10% available memory, or above a
one-minute load average of twice the CPU count. Status and waiting messages name
the reason. An admitted job times out after one hour by default, the gate's 3600 s
cap, which is also the maximum `--timeout`. Queue waiting expires after
`WEAVE_TEST_QUEUE_WAIT_MS` (default 30 minutes). A job that is never admitted, because
its wait ran out or the manager stopped first, prints
`# TEST MANAGER NOT ADMITTED: <reason>` and exits 75: its tests did not run, so a gate
skips its vote rather than rejecting. A disconnect cancels its job. A responsive
supervisor reaps the owned process group if the manager dies. Job temp directories
are removed after process cleanup; stale manager-owned temp directories older than
24 hours are pruned on startup. Other agents' files and processes are untouched.

`WEAVE_TEST_MIN_FREE_GB`, `WEAVE_TEST_MIN_MEMORY_PERCENT`, `WEAVE_TEST_MAX_LOAD` and
`WEAVE_TEST_QUEUE_WAIT_MS` override admission for a deliberately sized CI machine, or
for a caller that is already serial, such as a hosted CI runner. A raw `node --test`
browser suite sends them with its lease. Keep the defaults for ad hoc runs on this
shared workstation. One process holds one browser lease however many times its suites
call `launch()`, and releases it when the last connection closes.
`WEAVE_TEST_MANAGER_DIR` selects a private socket directory for isolated manager
integration tests; ordinary jobs use the shared default, which is keyed on a hash of
`scripts/test-manager.mjs`. Worktrees on the same manager code share one queue; a
worktree with changed manager code gets its own manager, and the old one exits after
five idle minutes. `--stop` cancels active work, so inspect `--status` first.

### Affected selection

The unit lane of an affected run is narrower than the gate's: `unitReach` keeps
the unit files that reach a changed `src/`, `bin/` or `scripts/` file through
the relative-import graph, name it, or read the directory it sits in, which was
33 of 620 for a leaf script and 468 for a module the engine imports when Issue
#1676 measured it. A unit file that names no `src/`, `bin/`, `scripts/` or
`public/` path at all is kept whatever changed, since nothing says what it
covers. A change anywhere else, a `package.json` or a `public/` asset among
them, maps to nothing and so keeps every gating unit file.

### Verification

The `pr` workflow runs on every ready pull request. Its plan, `node
scripts/ci-test.mjs pr-plan`, reuses the full-suite planner: every unit file in
four shards, plus the browser tests the diff maps to. Its plan job reads the
same durations as the `tests` plan job, from the newest green main run, and
publishes them as the run's `plan-history` artifact for the shards and the
`PR gate`, so the PR shards balance on measured runtime too and fall back to
byte size only where a file has no recorded duration (Issue #1673).

- A diff that touches shared code maps to every gating browser test, spread
  over eight shards as on main and weighed the same way (Feature #368). Shared
  code is `src/engine.js`, `src/routes.js`, `src/commands.js`, every script and
  stylesheet `public/index.html` loads outside a `<template>` (`eagerAssets` in
  `scripts/ci-test.mjs`), and any `test/lib/` file a browser test imports,
  directly or through another helper. Both sets are read at plan time, from the
  markup and from each browser test's import statements, so there is no list to
  keep up to date. An asset the page loads on every route is exercised by every
  journey, so stem matching cannot place a change to it: that is what let a
  `public/menu-core.js` diff merge green and take main red (Issue #1550). A
  module the page loads from a `<template>`, such as `public/board-view.js`, is
  not shared and keeps the selection below.
- Any other diff keeps the name and reach selection, sharded at about twenty
  files each. A changed browser test runs itself. Any other changed file maps to
  browser tests named for its module (`public/chip-core.js` maps to
  `test/chip-*-browser.test.mjs`) or whose source cites its file name.
- The diff also maps by what it names. The plan reads the changed blocks with
  `git diff -W`, takes every dashed or slashed literal of six characters or more
  out of them (`sheet-grip`, `/api/tables/subtotals`), and adds each browser
  test whose source names one, so a change to a public or server module runs
  the journeys that name the DOM classes and routes it touches (Issue #1075). A
  literal more than `REACH_SPREAD` browser tests name is too common to place a
  change and is dropped, and the reached tier stops at `REACH_CAP` files beyond
  the name matches, which holds the gate inside its twenty-minute job timeout.
  The cap is spent on the literals the edit itself names first (`reachNamed`,
  the added and removed lines), then on the rest of the `-W` block, rarest
  first, so the enclosing function's vocabulary never crowds out the suites that
  name the changed line: 49 of the last 80 commits to `public`, `src` and `bin`
  filled the cap, and 22 of them selected a different set under this order
  (Issue #1679).
- A fixed smoke set (`SMOKE` in `scripts/ci-test.mjs`) and the onboarding
  inventory (`ONBOARDING`) always run, so a diff nothing maps to still boots the
  app in a browser.

The plan step prints the size of the browser lane it chose and names the
suites it left out, up to `OMITTED_NAMED` of them, so a narrow lane is visible
in the log and a worker can run the rest before pushing (Issue #1550).

`PR gate` succeeds only when every shard succeeded and `pr-aggregate` finds
executed evidence for every planned file at the exact commit. A newer push to
the same pull request cancels the running one.

The browser shards of the `pr` and `tests` workflows start from the Playwright
image, `mcr.microsoft.com/playwright:v1.62.1-noble` pinned by its `@sha256`
digest, which carries the engines and every system package the driver in
`.github/test-tools` needs, so no shard installs a browser at test time
(Feature #368). The container runs as uid 1001, the runner user that owns the
checkout, because git refuses a repository another user owns, and it takes
`--ipc=host` and `--init`. The image has no resolver for `*.localhost` names,
so the container lists each host the journeys name with `--add-host`. The
layout probes were measured on the runner's fonts, so it also mounts the
runner's `/usr/share/fonts` read-only beside its own. A Playwright bump moves
`.github/test-tools`, the image tag and its digest together.
`test/security/workflow-images.test.mjs` refuses a workflow image not pinned by
digest, and `test/ci-browser-image.test.mjs` holds the rest.

The `budgets` and dev soak workflows still install on the runner, through
`node scripts/ci/install-browsers.mjs <browser...>`, the one copy they share.
It writes an apt drop-in (twenty-second acquire timeout, three retries, a
300-second `DPkg::Lock::Timeout` so an attempt outlasts the runner's own
boot-time `apt-get`, Issues #1230, #1141, #1107), installs the browsers from the
`~/.cache/ms-playwright` cache, and then asks Playwright's own
`install-deps --dry-run` whether every system package is present. When one is
missing it installs the `.deb` files kept in `~/.cache/weave-apt` with one
`dpkg -i --auto-deconfigure`, which never reaches an Ubuntu mirror and waits up
to 300 seconds for a dpkg lock the runner's own `apt-get` holds (Issue #1438).
The flag lets dpkg upgrade a package that breaks the installed version of
another package in the same set (Issue #2042). `apt-get install
--no-download` of the same files is the wrong tool: it re-resolves them against
the image's package lists and asks to fetch. That
cache is keyed on the runner image (`ImageOS` and `ImageVersion`), the pinned
`PLAYWRIGHT_VERSION` and the browser set, so a new runner image never installs
another image's packages. The dev soak key starts with `apt-soak-` because
`actions/cache` falls back to any key the asked key is a prefix of, and the soak
once restored the budgets set and saved only the packages that set lacked
(Issue #2042). Only when the cache is empty, or leaves a dependency
missing, does the script run `playwright install --with-deps` against the
mirror: three attempts with `dpkg --configure -a` between them, reading its
result, after which it copies the downloaded packages into the cache for the
next run. Every path ends on the `install-deps --dry-run`
check, so a browser or system package that is still absent fails the step
loudly, and the log line says no test ran. The only deadline is the step's own
`timeout-minutes`, 14 in both, with no inner per-attempt `timeout`
(Issue #1347). `test/ci-install-browsers.test.mjs` and
`test/ci-test.test.mjs` hold these rules.

A shard that dies before any test records a result leaves the sheriff no file
to name, so it opens or appends to a row named after the shard. That line names
the step the job died in, read off the `steps` the jobs API already returns with
each job, so an install timeout and a shard that crashed in its test step read
differently, and an install failure never adds a line to a per-file flake row
(Issue #1353).

The `security scan` check downloads gitleaks, actionlint and hadolint from the
GitHub release CDN, and the release workflow downloads the MCP publisher the
same way. Each download retries across 120 seconds (`--retry 6 --retry-delay
20`), long enough to outlast one CDN error burst, because a failed download of a
required check stops every pull request in the repository (Issue #1490). The
three scanner downloads run before the first checksum under an ERR trap, so a
scanner that cannot be fetched is annotated as a network failure instead of
reading as a finding in the code, and a bad SHA256 pin is still reported as
itself. `test/security/workflows.test.mjs` holds that floor for every
release-asset download in every workflow.

The `tests` workflow runs the full inventory on every main push. Its `plan` job
downloads the `ci-results` artifacts of the most recent successful main run and
weights each test file by the `duration_ms` the reporter recorded for it, so the
eight browser shards balance on measured runtime and all ten shards start at
once (`max-parallel: 10`; Issues #1351, #966). A file with no recorded duration
keeps the byte-size weight, and a run with no usable history (expired
artifacts, a first run, a download failure) plans entirely by byte size, which
balances poorly because the slowest browser files are small files that loop.
The shards and the `CI gate` rebuild the same manifest from the same weights:
the plan job publishes what it downloaded as the run's `plan-history` artifact
and both take their copy from there, so a divergence can only come from a failed
download, and `aggregate` then refuses the shard whose `manifest` digest does
not match rather than passing a plan nobody ran. Every step that reaches for the
durations tolerates their absence in the shell rather than through
`continue-on-error`, which a killed step never reaches. The final `CI gate`
succeeds only after every required job succeeds, and a release can only publish
a main commit whose `CI gate` succeeded.

The `compatibility` jobs of the scheduled `tests` run take the same shards and
run them one after another on one bare runner per Node version and system. The
test manager ends any one run after 60 minutes, and the whole suite in one run
needs longer than that, so a single `npm test` there never returned a result
(Issue #2039). A red shard is named in an annotation and leaves the later shards
running. The trend suites stay out, as they do in every other shard plan.

Only the browser lanes start from the browser image, in both workflows, since a
unit shard opens no browser (Issue #967). The container expression yields no
image for a unit shard, which then runs on the bare runner.
`test/ci-test.test.mjs` holds the lane condition and refuses a unit-lane test
that reaches a browser at load.
A missing browser or skipped required browser suite fails the gate. Parallel CI
jobs have isolated runners and test data, and superseded branch runs are
cancelled. Concurrency lanes are keyed by the commit under test, one per main
push: the next merge never cancels the gate queued behind it, and merging faster
than the gate runs costs parallel runs instead of a stalled deploy
(Issue #1181).

A file that fails and then passes on its in-shard retry is recorded, not only
printed. `scripts/test.mjs` writes it to the shard result's `retried` list, the
CI and PR gates name it in their aggregate and annotate the run, and after every
main run the sheriff workflow's `flakes` job appends a line to that file's
`Error: <test file> flakes on main` row (Issue #1671). A row that keeps growing
is a test to fix.
Each `retried` entry carries what the first run failed on: the case name, the
error, the deepest frame inside `test/` and the call site above it, read off the
reporter events by `scripts/failed-files.mjs`. The sheriff writes all four onto
the row with `job=<id>` for the shard's own job, so a session reads the failure
off the line and fetches one job log instead of searching the run for its shard
(Issue #1953). A failure that named no case, a teardown among them, writes
`(no case named)` rather than a silent line.
A file still red after its retry goes to the `stillRed` list beside it, so a
file whose process crashed on both runs, and so wrote no `test:summary`, still
reaches the sheriff as a failing file (Issue #1748).
A file on the `QUARANTINE` list in `scripts/ci-test.mjs` still runs in its
shard and still writes its `retried` and `stillRed` records, but its red does
not gate (Issue #1761). Each entry names the file and its
`Error: <test file> flakes on main` Issue. A shard whose only still-red files
are quarantined exits green, the CI and PR gates list each one under
`quarantined` in the aggregate with a `Quarantined, red, not gating`
annotation, the sheriff's `flakes` job appends a line to its flake row, and the
sheriff never weighs it as a failing file. A timed out shard, or a red that
names no still-red file, stays red. Take a file off the list when its flake row
is Fixed.

#### Sheriff

`.github/workflows/sheriff.yml` owns a red main (Feature #320). A failed main
push `tests` run gets its failed jobs rerun by `scripts/sheriff.mjs`. Only
the rerun's `CI gate` conclusion decides guilt, and only `success` and `failure`
count: a rerun that ends `cancelled`, `timed_out` or `skipped`, or whose
`CI gate` job never ran, carries no verdict (Issue #1139). The sheriff reruns
the failed jobs once more and, with still no verdict, skips the run and leaves
the next red main run to judge that commit, since the `tests` concurrency
group cancels a rerun whenever a newer main commit pushes and a cancelled
rerun is no second red.

A green rerun is a flake: it appends a line to the Issue row
`Error: <test file> flakes on main` and stops. Each file keeps one flake row: an
Open or In Progress row takes the line, a Fixed one reopens with it, and only a
file with no row gets a new one. An In Progress row still counts as a tracked
flake. A second red finds the commits since the last main run whose `CI gate` succeeded
and bisects them by dispatching `tests` with its `ref` input, at most four
runs. Completed runs for a commit are reused for free. A probe that goes red on
a test file other than the one holding main red says nothing about this red, so
the sheriff escalates with both file lists instead of narrowing to that commit.
It checks once more that
main has not gone green on its own, then opens a `sheriff/revert-<sha>` PR with
squash auto-merge, comments on the original PR, files the run links on the
test's standing row `Error: <test> fails on main`, and writes
one alert line to the job summary and `SHERIFF_ALERT_URL`. Each detector keeps
one standing row whatever the PR: an Open or In Progress row takes the evidence,
a Fixed one reopens with it, and only a detector with no row gets a new one,
created with `dedupe` so a racing run lands on the same row. A new row carries
Symptom Error and an Area read off the paths the convicted commits changed, or
off the failing test files when those name none; a red that no commit explains
is filed under Gate, like every flake row. Then it reads the
`Issue #<n>` and `Feature #<n>` references off each reverted commit's subject
and sets each of those rows back from `Fixed` to `Open`, or from `Shipped` to
`Building`, with a dated line naming the revert PR, so the reland is queued
instead of the row reading done while its fix is off main. A row in any other
state is left alone. The test it names is
a file still red after the in-run retry; a file whose shard ended before its
retry answered is listed under its own heading in the evidence instead. When the
run reached no retry verdict on any file and at least one file was red without
one, as a shard killed by its own timeout leaves it, the sheriff convicts
nothing: it escalates with that list and logs a `no-verdict` line on each of
those files' flake rows, because a shard that ended before its retry answered
says nothing about the commits under it (Issue #1322). A timed-out shard can
also leave no red file at all, when the manager killed it before any of its
files answered: `scripts/ci-test.mjs` records `timedOut` in a shard's evidence
when the manager exits 124, and a red held only by timed-out shards, with no
file red and none unverdicted, escalates the same way on the standing row
`Error: tests shards time out on main`, since the gate conclusion alone
names no culprit. Past the cap it reverts what is still suspect. Before any
revert, a range whose lower bound rests on the last green run alone gets one
more `tests` dispatch at that green commit, inside the same four runs; the
single-commit range is the usual case (Issue #1671). A parent that goes red on
the same test file clears every commit in the range, and the sheriff
escalates. Red on other files is no evidence: escalate. A green parent, or a
probe that reaches no verdict, leaves the revert to the rerun's evidence. A revert that took no probe,
as a dry run plans it, says so in its subject, so main's history shows how much
evidence the revert carried. It never reverts a revert, never acts on a
culprit that already has a revert branch, never pushes to main and never
forces a push. Replay a run without writing anything:
`gh workflow run sheriff -f run_id=<id> -f dry_run=true`, or locally
`node scripts/sheriff.mjs <id> --dry-run`. The `flakes` job replays locally as
`node scripts/sheriff.mjs <id> --retries --dry-run`, reading the attempt
`SHERIFF_RUN_ATTEMPT` names or else the newest one.

Secrets: `SHERIFF_TOKEN` (fine-grained token with contents, pull requests,
actions and workflows write, so the revert PR starts `Dev gate` and its merge
starts `tests`; without it the PR opens unarmed and the sheriff job fails), `WEAVE_TRACKER_TOKEN`
(a dedicated editor bearer for the canonical tracker; a missing token fails incident and flake recording) and the
optional `SHERIFF_ALERT_URL`, which receives the alert line as a POST body. When
`SHERIFF_ALERT_TOKEN` is also set, the POST carries `Authorization: Bearer <token>`;
the `weave-alerts` Worker refuses a request without it. The repository's
Actions setting must allow GitHub Actions to create pull requests when using
the built-in token. Keep the default workflow permission read-only; the sheriff
job declares its required write permissions. Scope `SHERIFF_TOKEN` to this
repository only. An escalation or unarmed revert fails the sheriff job after
writing its evidence. Read-only dry runs still succeed.

#### Dev smoke and soak

`.github/workflows/dev-soak.yml` runs after the `dev` workflow's `Deploy dev`
job confirms a main commit is serving on dev.weave.grunion.ai. It runs
`scripts/dev-soak.mjs`: a Playwright smoke (load the app, open the `/w/weave`
workspace, open a table, open a document) every three minutes for fifteen
minutes, and dev's `/api/health` every thirty seconds. A failed smoke runs
again at once; a second failure in a row fails the soak. The soak passes when
the supervisor's `watch` for `c<sha>` reports `ok: true`, no rollback
happened, the worker's pid never changed and dev answered no 5xx. It then
posts the commit status `dev-soak` (success) on that SHA; promotion reads that
context. A failure posts `dev-soak` failure linking the run and sends one line
to `SHERIFF_ALERT_URL` and the job summary.

A new main merge never ends or restarts a window, because the soak exists to
review a batch. The job's concurrency keeps one running soak and one pending
run, and a newer pending run replaces the older one (it shows as cancelled), so
merges queue and the next window takes the newest commit. When dev moves to a
newer commit and main's head differs from the soak's SHA, the run keeps its
clock and its smoke schedule to the end of the window. Main is linear, so every
later commit dev serves contains the soak's SHA. From then on the pid check and
the SHA's own watch no longer apply. Each poll instead checks whatever release
dev serves now for a rollback, a watch alert or `watch.ok === false`, and a
release with no watch yet is fine. The run passes when the window has elapsed,
at least one smoke ran, 5xx stayed within `DEV_SOAK_MAX_5XX` and none of those
checks tripped, and it never waits for a watch. Its `dev-soak` success names
the commit dev moved to. Dev serving another commit while main's head still
equals the SHA stays a failure.

A failure after a move cannot be pinned on the SHA, so it posts `dev-soak`
pending described as superseded, with no alert, and promotion skips it. The
queued soak on the newest commit catches a real break and alerts. A smoke, 5xx
or health failure polls health once more first, so a swap the last poll missed
counts as a move. A rollback of a later release counts as a move even when dev
lands back on the soak's SHA. A rollback of the SHA itself is a failure.

With the `DEV_SMOKE_TOKEN` secret (an editor `wv_` token on dev) the smoke
also creates a row through the API, sees it in the grid, and hard-deletes it,
in the workspace named by the `DEV_SMOKE_WORKSPACE` variable (default
`/w/smoke`, which needs at least one table). The token goes only to that
workspace, since a token from another workspace answers 401 even on a public
page. Without it the smoke covers the anonymous read surface only. Run one smoke locally with
`node scripts/dev-soak.mjs smoke`, or soak a commit dev serves with
`gh workflow run dev-soak -f sha=<sha>`.

## Releasing

A release lands in this order:

1. Write the notes-bearing `Development/Release` row on the canonical tracker:
   name `v<version>`, Date, Commit, `Fixes` relations to Issues, `Ships`
   relations to Features, and the release notes as its Description. The export
   refuses a package version with no such row, and
   `test/development-sync.test.mjs` refuses the build.
2. Bump `package.json`.
3. Export the tracker into `docs/development.json`:
   `node scripts/export-development.mjs --from https://weave.grunion.ai/w/weave --token-env WEAVE_TRACKER_TOKEN`.
4. Run `node scripts/changelog-fold.mjs`. It moves every `changelog.d/` fragment
   under `## v<version>` in CHANGELOG.md, deletes the fragments and stamps the
   version into `server.json`.
5. Run `node scripts/architecture.mjs` to re-pin the architecture map.
6. Land the version, the exported manifest, the folded changelog and the map in
   one pull request.
7. The successful main `tests` run publishes the immutable `v<version>` tag and
   the GitHub Release carrying that CHANGELOG section, through the
   `release` workflow (below).
8. The `commit` job writes the published commit onto the Release row (below).
9. Whoever landed the bump confirms that
   `gh release list -R grunion-ai/weave --limit 1` names it as Latest.

The fragments come from each change (CONTRIBUTING.md, "The rules"); only a
version bump edits CHANGELOG.md, and the changelog and development-sync tests
enforce both contracts.

After the `publish` job tags the release, `release.yml` pushes
`ghcr.io/grunion-ai/weave:<version>` and `:latest`, then publishes `server.json` to the Official MCP Registry with a pinned
`mcp-publisher` signed in through GitHub OIDC.

The `commit` job writes the published commit onto the Release row, so no release
depends on a hand-run command after the merge (Issue #1654). It runs only for a
release that published, and the image and registry jobs do not wait on it, so a
tracker outage costs the row's commit and nothing else:

```bash
node scripts/release-commit.mjs --from https://weave.grunion.ai/w/weave \
  --token-env WEAVE_TRACKER_TOKEN --release v<version> --sha <merged sha>
```

Run that command by hand only to backfill a row the job never reached. It
appends one line to the notes rather than replacing the document, skips the
append when the notes already carry that commit, then reads the row back and
refuses when the notes came back empty or without the commit. A release whose
notes are lost by its own run is caught by that run (Issue #1329). An older row that has lost its notes stops nothing: the export
names it, keeps the notes `docs/development.json` already carries, and carries
on.

Releases publish automatically after successful same-repository main push `tests`
runs and never move production. Retry publication by dispatching the
`release` workflow with that tests run ID.
Its read-only guard validates the same-repository event, run ID and completed
`CI gate`. Its publishing job checks out the exact tested SHA and checks GitHub
main again; a superseded run skips publication. The publisher validates the
version, matching tracker manifest and nonempty `## v<version>` changelog
section before creating an immutable `v<version>` tag and GitHub Release.
Existing published ancestor versions stay unchanged. A partial publication
resumes only if its tag names the tested commit; a conflicting tag fails and is
never moved. To revert a release, land a tested revert PR and cut a new version.
Historical recovery uses `gh workflow run release -f run_id=<id> -f historical=true`.
It requires a successful main push tests run for a commit still on main history.
It publishes that exact commit, leaves GitHub Latest and the image `:latest` alone,
and never moves an existing tag. Recover versions oldest first. A later ordinary
run uses the existing immutable tag for image and registry retries. Automatic
runs skip image and registry publication for an already published ancestor version.
Confirm the publication with `gh release list -R grunion-ai/weave --limit 1`.

### Production promotion

Production follows the `production` branch. The hosted supervisor at
https://weave.grunion.ai runs with `WEAVE_TRACK=branch:production` and a
`WEAVE_DEPLOY_TOKEN`, so it serves `releases/c<sha>/` folders and swaps, watches
and rolls back exactly as dev does (Dev supervisor, above).

`.github/workflows/promote.yml` (Feature #322) moves the branch. It runs when a
`tests` or `dev-soak` run on main completes with success, so a commit promotes
as soon as the later of its two checks passes (Issues #1535, #965). The chain
`dev` (push) → `dev-soak` → `promote` is three `workflow_run` levels, the most
GitHub fires. A completion run acts at once, like `workflow_dispatch`, and
reads main itself instead of the event's SHA. The hourly schedule stays as the
recovery path: a scheduled run acts when the newest `production` deployment is
at least the repository variable `PROMOTION_EVERY_HOURS` (default 2) less half
an hour old. GitHub delivers scheduled runs late or drops them under load, so
that gate counts from the last promotion and never from the clock hour
(Issue #1493). When the pick was committed to main more than `PROMOTION_EVERY_HOURS`
ago, the promote job writes one alert line naming the lag before it moves
production, since the completion triggers should have taken it sooner. The
`promotion` concurrency group keeps one run at a time. `workflow_dispatch` acts
at once, and its `dry_run` input only prints the pick. `scripts/promote.mjs select` picks the
newest main commit that has a push `tests` run whose `CI gate` succeeded and a
`dev-soak` commit status of success, and that descends from the `production`
head. With none it exits quietly. The `promote` job then, in the `production`
environment:

1. reads `/api/health` with `PROD_DEPLOY_TOKEN` in the `X-Weave-Deploy-Token`
   header; when prod no longer serves the `production` head, it holds a pick
   whose range carries no commit reverting that head and ends the run green;
2. pushes `<sha>:refs/heads/production` through the promotion deploy key
   (`PROMOTION_DEPLOY_KEY`), a fast-forward that is never forced;
3. calls `POST /_supervisor/check` with `PROD_DEPLOY_TOKEN`;
4. waits up to 25 minutes for that read to show `supervisor.commit` at the
   SHA, `lastSwap.ok` true and `supervisor.watch` for `c<sha>` with `ok` true.

A failed watch or a rollback fails the run, files the Issue row
`Error: production rolled back the promotion of <sha>`, writes one alert line
and opens a `promote/revert-<sha>` PR on main for the promoted range (armed when
`SHERIFF_TOKEN` is set). `production` is never rewound: it stays on the failed
commit while prod serves its rollback, and the next promotion waits for a main
commit that reverts it. A timeout files and alerts without a revert.

A promotion that passes while `/api/health` reads `auth.ok: false` stays
promoted and writes one alert line. A broken sign-in comes from provider
configuration, such as a rotated client secret, so holding the promotion
would only hold back a fix.

Set the repository variable `PROMOTION_PAUSED=true` to stop promotion; delete it
or set it to anything else to resume. Two rulesets guard the branch: nobody
deletes it or pushes a non-fast-forward, and only the promotion deploy key
updates it. Both secrets live in the `production` environment, which has no
required reviewer and admits main only.

After a promotion passes its watch, the job runs `node scripts/exposure.mjs`
(Issue #879). It reads every workspace name from `GET /_supervisor/workspaces`,
which the worker answers only to `Bearer <WEAVE_DEPLOY_TOKEN>`, then asks each
one for `GET /api/tables` with no credentials, by `/w/<name>/` and by
`<name>.weave.grunion.ai`. Any 200 fails the run, unless the workspace is named
in the repository variable `PUBLIC_WORKSPACES` (comma-separated). Run it by hand
with `WEAVE_DEPLOY_TOKEN` set to the production token.

Check a promotion:

```bash
gh run list -R grunion-ai/weave --workflow promote --limit 3
gh api repos/grunion-ai/weave/branches/production --jq .commit.sha
curl -fsS https://weave.grunion.ai/api/health
```

Never hand-deploy Railway after a routine landing, and never wait for a release
to reach production: releases publish tags, images and the registry entry and
never move it. Redeploy the container only for a
Node, `Dockerfile` or `src/supervisor.js` change, which takes in the files the
supervisor imports and the `supervise` branch of `bin/weave.js`. A platform
redeploy restarts the container, drops requests for up to a minute and resets the supervisor.

## Local instance

The main instance on `:4400` serves landed code from `~/.weave-serve`, which
follows main once main's `CI gate` succeeds, and keeps every workspace in
`~/.weave/`, one `.db` per workspace at `/w/<name>/`. Its `weave` workspace is
a read copy of the tracker (The tracker, above), and its REST routes ask for a
sign-in.

A demo, showcase or example space for shipped behaviour goes there. Build it in
a scratch `.db`, checkpoint its WAL, then drop the file into `~/.weave/`; the
hub adopts it on the first `/w/<name>/` request, with no restart. Never start a
second `weave serve` on another port for a demo. A scratch instance on its own
port exists only to verify unlanded working-tree code, which `:4400` cannot
show, and stops when that verification ends.

## Architecture map

`docs/architecture/` holds an interactive map of the runtime rendered by
[archify](https://github.com/tt-a1i/archify): `weave.architecture.json` is the source,
`weave.architecture.html` the rendered page, and every node links to its code at the
commit named in `meta.repository.revision`. `test/architecture-map.test.mjs` goes red
when a cited file moves or is deleted, when a cited line sits past the end of its file,
when a new `src/` or `bin/` module is not named on the map, or when the HTML no longer
matches the JSON. The line check reads the working tree rather than the pinned revision,
so a commit that shrinks a file reddens its own pull request instead of stopping the next
release (Issue #1548). The change that trips it
updates the JSON and runs `node scripts/architecture.mjs`, which re-pins HEAD,
re-renders, and rewrites the region index `docs/regions.md` at the same commit.
Releasing step 5 re-pins it too, so every tagged version carries a map of the
code it shipped. archify is a dev tool, found at `$ARCHIFY` or
`~/.claude/skills/archify/bin/archify.mjs`; weave never depends on it.
`docs/architecture/archify.json` pins the archify version: the script refuses any
other, `test/architecture-map.test.mjs` checks the HTML names that version, and an
upgrade moves the pin in the same change that re-renders the map (Issue #1936).

The map shows where the store sits. The rules a write path must keep (mark every
changed record, one save per call, refresh before a read, the log caps, shared
`files/`, backup) are in [docs/persistence.md](docs/persistence.md). What the engine
caches for reads, what each key holds and what drops it are in
[docs/architecture/read-model.md](docs/architecture/read-model.md).

### Document editors

A document field mounts one of three editors, chosen per browser by the
`weave.editor` preference that `docEditorKind()` in `public/app.js` reads
through `WeavePrefs`. Vditor is the default: any value other than `crepe` or
`tiptap`, or none, mounts it. All three mounts live in `public/doc-editor.js`.

| `weave.editor` | Editor | Mount | Loader | Browser tests |
| --- | --- | --- | --- | --- |
| unset (default) | Vditor, IR mode | `mountDocEditor` | `loadVditor` (`/vendor/vditor/`) | `test/doc-*-browser.test.mjs` |
| `crepe` | Milkdown Crepe | `mountCrepeEditor` | `loadCrepe` (`/vendor/crepe/`) | `test/crepe-*-browser.test.mjs` |
| `tiptap` | Tiptap | `mountTiptapEditor` | `loadTiptap` (`/vendor/tiptap/`) | `test/tiptap-*-browser.test.mjs` |

To try another editor, run `localStorage.setItem('weave.editor', 'tiptap')`
(or `'crepe'`) in the browser console and reload; `localStorage.removeItem('weave.editor')`
goes back to Vditor. A browser test picks one the same way, with
`page.addInitScript(() => localStorage.setItem('weave.editor', 'crepe'))`
before the page loads. A test with no init script runs against Vditor, so a fix
to the default editor goes in a `doc-*-browser` suite, and a fix to Crepe or
Tiptap goes in that editor's own suites. `test/doc-owners.test.mjs` reads the
values `docEditorKind()` accepts and fails when this section stops naming one.

## Theme loops

A browser case runs in both themes only when it reads paint: a computed colour, a
contrast, a screenshot, a border or shadow, an icon or image. A theme cannot change a
geometry, a count, a class name or a text value, so a case that reads only those runs
once, in light. `test/theme-loop-guard.test.mjs` fails each case under a `for (const
theme of ['light', 'dark'])`, `THEMES` or `themesOn(engine)` loop when neither its body
nor a helper it calls reads paint (Issue #667).

## State catalog

`test/lib/states.mjs` is the one list of app states the runtime probes walk
(Issue #1119). A state names a route, a layout (`table`, `list`, `board`), an
open state (`journey`, `rest`, `overlay`, `hover`, `drag`), the seeds it
renders on, its cells and its themes. `PROBES` says which open states, cells
and themes each probe measures, and which seed it boots: one `seed`, or `seeds`
when a probe reaches states that render on more than one, as the touch probe
reaches every phone-cell state across the `touch` and `prose` seeds (Issue
#1462). `plan(probe)` is the list it walks: the cut-off sweep, the flicker
gate, the budgets, the a11y gate and the touch gate all read it.
`test/lib/journeys.mjs` and `test/lib/overlays.mjs` are filtered views of it. A
state that names no seed renders on every seed, so a surface added that way
falls under every probe at once.

The touch probe is read by two gates, and each takes the part it can drive.
`test/phone-touch-baseline-browser.test.mjs` measures every phone-cell state,
walking a journey state to its end before it sweeps, and holds each hit area to
`test/touch-baseline.json`. `test/phone-touch-targets-browser.test.mjs` opens a
state by its route on the `touch` seed, so it takes the touch-seeded states
that open at rest or as an overlay and leaves the journeys to the baseline gate;
its own case says which states it drops and why, so the split cannot drift into
a silent gap.

`test/ui-catalog.test.mjs` holds the catalogue to the app. It crawls the route
list `tools/ui-catalog/run.mjs` harvests and reads the overlay triggers out of
the committed `docs/ui-catalog/index.html`, then fails when a route resolves to
a hash shape no state walks, or when an overlay trigger's classes and label
appear nowhere in `test/lib/states.mjs` (Issue #1466). A surface added to the
app enters the catalogue, and so every probe, or fails by name.
`test/ui-surface-baseline.json` records today's gaps and only shrinks: the gate
fails on an entry a state now covers.

Each journey state names the route `path` it walks, ids written as `:id`.
`node scripts/journey-gaps.mjs <paths.json>` reads a list of real route
sequences with counts (`[{ "steps": [url, ...], "count": n }]`, a PostHog paths
export), strips origins, the `/w/<slug>` prefix and ids, and prints each
sequence no journey path or state route contains, ranked by count (Issue
#1465). Pulling the export and filing the top gaps as journey additions is a
routine step outside weave. `test/journey-gaps.test.mjs` fails a journey with no
path.

Every seed also carries the kitchen sink: a Lab/Sample table with all 22
field types and adversarial values (a 112-character unbroken word as name,
text, key, URL, email and file name, an eleven-digit currency, a 55-character
option, a 48-character workflow state, a century-long date range, and a
one-letter name beside them). The shared states `sink-table`, `sink-list`,
`sink-board` and `sink-row` walk it on the table, list and board layouts and
the record page, so every probe sees every field type.

A state that fails a probe it newly joins carries a `hold` naming the Issue
rows that track the failure, keyed by probe (`touch`), probe and cell
(`cutoff|desktop`), or probe, cell and platform (`touch|phone|darwin`), which
holds that platform alone while the others read the plain key. The touch gate's
offender ledger `test/touch-held.json` carries the same platform last in its
own key, so one platform's font metrics can be held without reddening the other,
as `test/cutoff-baseline.json` already does per platform (Issue #1542). A held
state stays out of that gate and is still walked: the gate asserts it still
shows what its rows track and prints the counts.
**Fixing one:** fix the rows, watch the held test fail because the state is
clean, and drop the hold in the same change so the gate walks it. A hold never
stands in for a baseline: `test/cutoff-baseline.json` and the touch gate's
zero tolerance are unchanged.

## Quality scorecard

`scripts/quality-scorecard.mjs` prints one JSON row of quality numbers for the
current ISO week, computed from the repo at HEAD and the last 7 days of main
(Issue #1120). The nightly flicker routine writes it to the `Development/Scorecard`
table on the canonical tracker, one row per week, so the trend sits beside the
Issue rows it explains.

```bash
node scripts/quality-scorecard.mjs                         # this week's row
node scripts/quality-scorecard.mjs --issues issues.json    # plus the probe answers on those Issue rows
node scripts/quality-scorecard.mjs --prs prs.json          # plus the review resolution of those pull requests
```

| Field | Read from | Direction |
| --- | --- | --- |
| UI fixes, Class-wide fixes, Generalization rate | Commits naming an Issue that touch `public/`. Class-wide means the commit touched a baseline or budget file (the byte budget excepted), a probe module in `test/lib/` or a static source gate | Rate rises |
| Touch, Cut-off and Alignment repeats | Subjects of those UI fixes | Falls |
| Reverts | `Revert "…"` and sheriff reverts on main | Falls |
| Coverage per probe | States each probe walks over every state in `test/lib/states.mjs` | Rises |
| Field types seeded | Types the catalog seeds create, out of 22 | Rises |
| Width bands covered | Probe viewports across the bands cut at 480, 600, 700 and 900 px, out of 5 | Rises |
| Cut-off instances and fingerprints, A11y entries, Touch holds, Touch baseline entries, Held states | `test/cutoff-baseline.json` (linux), `test/a11y-baseline.json`, the catalog's holds | Falls |
| Spacing and Z-index on tokens | Declarations in `public/*.css` whose value reads a `var(--…)`, comments stripped | Rises |
| Probe answers, Probe answers none | The bug report's "Which probe would have caught this?" section on Issue rows updated in the window | None falls |
| Probe answers none extended | None answers whose text after `none` names the probe the fix extended: a `test/lib/` module, a `*-baseline.json` or `*-budget.json`, `test/flicker-fixed.json` or a static source gate (Issue #1463) | Rises |
| Escapes | Issue rows created in the window by the in-app bug report (`createdBy` is `bug-report` or `reporter: <name>`): defects a person met after merge that no gate caught | Falls |
| Reopens | Issue rows whose activity moves Status from Fixed to Open in the window | Falls |
| Review findings, Review resolution rate, Review findings after merge, Review unmeasured PRs | Marked finding lines in the bodies of pull requests merged in the window. The rate is fixed over fixed plus skipped; filed and after-merge findings stay out of it, and a body with no marks counts as unmeasured, never as zero findings (Issue #1468) | Rate rises; after merge and unmeasured fall |

The class-wide test reads file paths, and the repeat classes read subject
keywords, so small counts are approximate.

`node scripts/review-findings.mjs <prs.json>` reads merged pull requests
(`[{ "number": n, "body": "…", "comments": [{ "body": "…" }] }]`, a `gh api`
export) and prints each repeat class from the scorecard's `RULE_CLASSES` that
two or more of them name in the body or a review comment, with the PR numbers,
ranked by PR count (Issue #1467). Once any body carries marked findings it adds
a `resolution` line: the share fixed, the counts per mark, the Issues the filed
findings name and the PRs with no marks (Issue #1468). Fetching the export and
filing a probe or lint row for a class that repeats is a routine step outside weave.

## Flicker loop

A flicker is something the reader saw that should not have been there: a node
painted for a beat and gone, a list painted empty and refilled, a class that
flipped and flipped back, content that jumped with no input, a screencast
frame that differs from both neighbours while they match. `test/lib/flicker.mjs`
is the probe; it walks the journeys and the rest states the state catalog plans
for it (load, open a table, scroll, edit a cell, open a row, switch view, type
in a document, trash and undo, flip the theme, switch workspaces, the phone
journeys, and loading the board and list views). Each journey opens a fresh
page, so storage starts empty; `switch-workspace` loads one workspace to warm
the rail cache and then opens the second workspace the grid seed mounts, and
fails by name when the first paint after the switch draws no rail from that
cache (Issue #1849).

```bash
node scripts/flicker-sweep.mjs                         # 3 runs, keeps what 2 saw
node scripts/flicker-sweep.mjs --journey open-row --runs 1 --min 1   # reproduce one
```

The harness routine `weave-flicker` runs the sweep nightly against GitHub main
and files each confirmed finding as an Issue row carrying its fingerprint
(`journey|kind|selector`) and the frames around it. The overnight fixer picks
those rows up like any other. **Fixing one:** reproduce with the sweep, fix,
and add the fingerprint to `test/flicker-fixed.json` with the Issue number in
the same change. `test/flicker-gate-browser.test.mjs` walks every journey in
the gate and fails when a listed fingerprint comes back, so a fixed flicker
stays fixed. A journey whose selectors rot fails the gate too.

The gate reads the DOM probe only, so it reads the kinds in `GATED`
(`transient`, `blank`, `revert`, `shift`, `cut`). A `frame` finding comes from
the sweep's screencast, which the gate does not run: taking it would put the
gate's own paint timing into the result. `fixedFault` refuses a `frame`,
`jank` or `rerender` key in `test/flicker-fixed.json` for that reason
(`test/flicker-core.test.mjs`, Issue #702), because such an entry would sit
there unchecked. Hold a frame finding with a `frameFlashes` case in
`test/flicker-core.test.mjs` built from the frames on the Issue row, and mark
the row Fixed naming that case.

## Click budget

Every journey in `test/lib/journeys.mjs` is an action a person takes, and
`walk` counts the clicks it takes: trusted primary pointer presses (mouse
clicks and taps) during the run phase. Setup clicks, keys and scripted
`element.click()` calls count nothing. `test/click-budget.json` holds the
budget per `journey|cell`.

`test/click-budget-browser.test.mjs` walks every journey on every PR (it is in
`SMOKE`) and logs `clicks <journey|cell> <count> budget <n>` as a test
diagnostic. Budgets only ratchet down:

- a count above its budget fails: remove the extra click;
- a count below its budget fails until the same change lowers the budget, so
  the saving holds;
- a new journey adds its own `journey|cell` entry with its measured count.

Raising a budget is the one way to merge an action that takes more clicks.
`test/click-budget.test.mjs` compares the file with `HEAD^1` and refuses a
raised number unless the same change writes a new reason under
`raised["<journey|cell>"]`. The reason names the Issue or Feature that needs
the click.

## Vitals budget

`test/vitals-budget-browser.test.mjs` loads home (`#/`) and a table
(`#/table/<id>`) cold, once to warm up and then seven times, on desktop and on the phone, and reads
LCP, CLS and INP from PerformanceObserver (`test/lib/vitals.mjs`). After the
page is ready it makes one real interaction for INP: desktop opens the Task
table from the sidebar or a row's dock, the phone opens the menu or taps a row.
The browser remembers every space as open, so the sidebar press is one press.
CLS is the largest session window of shifts without recent input. The medians
are judged against `test/vitals-budget.json`
(`vitals["<journey|cell|metric>"]`) and logged as
`vitals <journey|cell|metric> <value> runs <...> budget <n>`. The phone cell runs
Chromium with the iPhone 15 profile, because WebKit reports no `layout-shift`
entries. Budgets hold the Linux runner's medians with headroom; a raise needs a
new reason under `raised[...]`, checked against `HEAD^1` by
`test/vitals-budget.test.mjs`.

### Trend lane

The vitals, feedback, render and query-volume suites (`TREND` in
`scripts/ci-test.mjs`) read how fast a page or a query runs on a shared GitHub
runner, where runner noise moves one commit's readings by more than a
budget's headroom and network timing splits a journey's writes across frames.
As gates they turned main red on noise (Issues #1215, #1237). They sit outside
every gating plan: the `pr` and `tests` workflows never plan them, so the
sheriff, release and promotion never read them.

`.github/workflows/budgets.yml` runs them on every main push through
`scripts/ci-trend.mjs`. It reads the reading line each suite logs and keeps,
per suite and key, the fastest reading of the run's attempts with its budget
and every walk. That point is the run's `trend-series` artifact, and each run
downloads the points of the six main pushes before it. A run that fails
before its readings writes a gap point under `if: failure()` (`node
scripts/ci-trend.mjs --gap <reason>`), and an earlier run with no artifact is
stubbed as one. A gap neither counts toward nor breaks a streak; each run warns
how many of its six were gaps, and a miss note names the gaps its streak
crossed (Issue #1848).

A reading over its budget is a trend note, not a red run: a warning on the run
and one standing tracker row per suite and key, named `Slow: <suite> <key> over
its budget on main` (`Looks broken:` for a layout shift or a render count). The
row gets a line when a run of misses starts and again when it lasts
`SUSTAINED` (three) main pushes, which also posts one alert line to
`SHERIFF_ALERT_URL`; a Fixed row that misses again reopens. The streak judges
earlier readings against today's budget. The run goes red only when the lane
breaks: a suite that read nothing, a failing test that no miss explains, or a
failed exit with no failing test. The budget files, their `raised[...]` reasons
and the `HEAD^1` checks in `test/vitals-budget.test.mjs`,
`test/feedback-budget.test.mjs` and `test/render-budget.test.mjs` still gate
every PR. The click budget counts presses, not time, and stays on the gate.

## Edge first byte

The same lane measures what a caller outside the box waits for. `scripts/edge-probe.mjs`
opens three fresh TLS connections to `weave.grunion.ai` and three to
`dev.weave.grunion.ai`, asks each for `/api/health`, and records two readings
per host: `<host>|first-byte`, the median wait for the first byte, and
`<host>|after-tls`, the part of it that follows the TLS handshake. `BUDGET` in
that file holds 350 ms and 250 ms, both between the 507 to 518 ms Issue #1268
recorded and the 124 to 126 ms the same host answers when the wait is gone, so a
return of that wait reads as a trend note on the first push and alerts on the
third. The readings join the run's `trend-series` point, the run log and the step
summary. A host that refuses the connection or answers anything but 200 records
nothing and logs a warning naming the host and the reason, which is neither a
reading nor a fault of the lane. The probe reaches the public internet, so it
runs only on main pushes and never on a gate.

`/api/health` answers with `Server-Timing: app;dur=<ms>`, the time weave spent
from the first byte of the request to the first byte of the answer, so the share
of any such wait that belongs to the edge is the rest of it. Only that route
reports its handling time; `test/health.test.mjs` holds both.

## Feedback budget

An action answers on screen before the server does. `test/feedback-budget-browser.test.mjs`
walks every journey three times with each `/api/` request held 1000 ms by a
Playwright route, and times each trusted press or commit key (Enter, Tab,
Escape) to the first animation frame after a visible DOM change. A skeleton, a
loader or `aria-busy` is not an answer. The journey's time is its slowest
action; the gate reads the median of the three walks against
`test/feedback-budget.json` (`ms["<journey|cell>"]`) and logs
`feedback <journey|cell> <ms> runs <a,b,c> budget <n> acts <kind:ms ...>`.

A fourth walk runs against the unheld server and refuses any loading state
shown for an action that settles inside the skeleton delay: a skeleton or
loader visible sooner than `SKELETON_SHOW_AFTER_MS` after an action, or
`aria-busy` that sets and clears inside it. `busy["<journey|cell>"]` lets a
journey off that check only while it names the Issue that will fix it.

Budgets hold the Linux runner's times with headroom, since a timing gate cannot
ratchet down on every run the way clicks do. A time over its budget is a trend
note (Trend lane, above), not a red gate.
Raising a budget needs a new reason under `raised["<journey|cell>"]`, checked
against `HEAD^1` by `test/feedback-budget.test.mjs`, the same rule as the click
budget. Journeys that wait on the server today carry their measured time and the
`Slow:` Issue that tracks them; lower the budget in the change that fixes one.

## Render budget

`test/render-budget-browser.test.mjs` walks every journey three times with the
flicker probe and counts its renders: animation frames in which the app wrote to
the DOM under `<body>` (child lists, `class`, `hidden` or `style`). The median
of three walks is judged against `test/render-budget.json`
(`renders["<journey|cell>"]`) and logged as
`renders <journey|cell> <n> runs <a,b,c> budget <n>`. Budgets hold the Linux
runner's largest median plus a quarter and one frame, since network timing
splits writes across frames from run to run. A count over its budget is a
trend note in the trend lane, not a red gate.
Batch the writes, or raise the budget with a new reason under
`raised["<journey|cell>"]`, which `test/render-budget.test.mjs` checks against
`HEAD^1`.

A journey whose frames split differently on one platform takes its own entry in
`platform["<platform>|<journey|cell>"]`, which that platform judges instead of
the Linux number while every other platform keeps it. Each entry carries its
reason under `raised["<platform>|<journey|cell>"]`, holding the readings on both
platforms, and the reading line names the engine and platform it measured so a
count far from the gate's says where it came from. `type-doc|phone` is the one
entry today: macOS WebKit paints a frame per keystroke where the Linux runner
coalesces them, so the journey reads 41 to 44 frames on a Mac against 9 to 11 on
the gate (Issue #1089).

## Cut-off loop

Weave never shows cut-off text. Cut-off text is glyphs sliced by a box edge: a
line cut through its middle, a letter cut in half, a chip cut at its cell's
edge. An ellipsis is not a cut-off: a `text-overflow:
ellipsis` box or a `-webkit-line-clamp` box that ends on a whole line shows
every glyph it draws, and its three dots say there is more. `test/lib/cutoff.mjs`
is the probe: a page function that reports text cut by an overflow hidden or
clip box, an ellipsis or line-clamp box that an ancestor box cuts, and a
line-clamp box whose height falls short of its whole lines (all `clipped`), and
an input or textarea whose value or placeholder runs past its box
(`field-value`, `field-placeholder`). Text inside an overflow auto or scroll
container, visually hidden text and invisible elements are not cut-offs. The
current breadcrumb's name is skipped by design (Issue #1159): the title row
under every crumb row shows the full name, so the crumb keeps a fixed share and
gives way before any other crumb shrinks. A finding's fingerprint is its kind plus its
selector with every number folded to `#`, and `|phone` for the phone cell.

```bash
node scripts/cutoff-sweep.mjs                       # both cells, writes cutoff-out/findings.json
node scripts/cutoff-sweep.mjs --cell phone --overlay field-editor,new-field   # reproduce one
node scripts/cutoff-sweep.mjs --lower               # after a fix: lower this platform's baseline
```

The sweep walks the journeys and rest states the state catalog plans for it and
opens every dialog and popover listed in `test/lib/overlays.mjs`, at desktop 1440x900 in Chromium and phone 390x844 in
WebKit, on the messy seed. `test/cutoff-gate-browser.test.mjs` runs the same
sweep in the gate against `test/cutoff-baseline.json`, which holds today's counts
per platform, since system fonts differ between macOS and the Linux CI runner.
The baseline is a ceiling. The gate fails on a fingerprint the baseline does not
hold, or more instances than it holds. A count under the ceiling is a stale
baseline: the gate prints it as `stale:` and passes, since one commit can
measure a fingerprint a different number of times on a loaded runner
(Issue #1103). `test/cutoff-core.test.mjs` refuses a baseline that grows past its
committed version or past the base a pull request merges into, so the ceiling
only ever comes down. **Fixing one:** fix the cut-off, run the sweep until the
lower count holds, run it once with `--lower`, and commit the lowered counts in
the same change. A red gate prints the Linux counts it measured; copy them into
the `linux` section.

### Width cells

The pull request gate walks two cells, desktop 1440x900 in Chromium and phone
390x844 in WebKit, and its time stays flat as cells are added. Every other cell
in `CELLS` carries `gate: false` and runs on the `Width cells` job of the
scheduled `tests` run. A width cell names the gate cell whose states it borrows
with `like`, so the state catalog needs no second entry per state: `small-phone`
is 320x568 in WebKit and walks the phone states, the width where the 25 October
audit found two cut-off fingerprints that the 390 px cell misses (Issue #1461).

```bash
node scripts/cutoff-sweep.mjs --cell small-phone
node scripts/line-endings.mjs --cell small-phone
node scripts/collision-sweep.mjs --cell small-phone
```

The first run of the 320 px cell found six cut-off fingerprints the gate's cells
do not see, filed as Issues #1852, #1853 and #1854, and no collision and no line
ending.

The lane fails on a state that could not open and on a collision fingerprint
`test/collision-held.json` does not name, since that ledger is a hold list and
takes a width cell's row like any other. It cannot fail on a cut-off or a line
ending, because `test/cutoff-baseline.json` is a ceiling that only ever comes
down and has no room for a cell the gate does not walk. Those findings are read
from the job's `findings.json` artifact and filed one row each.

### Collision loop

Weave never lays one thing over another, never pushes a control off the screen
and never draws a page wider than the viewport. `test/lib/collision.mjs` is the
probe. It reads every atom on the page: an element with its own text, an icon,
or a control with no text of its own. A text atom is measured by the glyph
rects it draws, a control or icon by its box, and both are clipped to every
clipping and scrolling ancestor, the element's own included. A clamped or
ellipsised label therefore draws only the lines inside its own box, and the text
it hides lands on nothing.

| Kind | What it found |
| --- | --- |
| `overlap` | Two atoms in one stacking layer whose boxes meet by more than 2 px on both axes, neither one inside the other |
| `protrusion` | An atom whose box runs past the left or right edge of the viewport by more than 2 px, where scrolling its own container cannot reach it |
| `page-wide` | A page whose `scrollWidth` runs past the viewport |

A control with no text and no paint of its own, a bare drag grip whose negative
margins widen its touch target, is measured for protrusion and not for overlap:
its visible mark is the icon inside it, which the probe already reads as an atom
of its own. A control with a background, a border or a shadow paints over what
it covers and is measured for both.

A new stacking layer is an ancestor that paints above its siblings: a fixed or
sticky box, a positioned box with a `z-index`, a dialog, a popover, or a drag
ghost. Two atoms in different layers are intentional, which is how a popover
covers the row it opened from without a finding. An atom parked off the left
edge, the visually hidden pattern, draws nothing in the viewport and is no
protrusion.

```bash
node scripts/collision-sweep.mjs                              # both cells, writes collision-out/findings.json
node scripts/collision-sweep.mjs --cell phone --overlay field-editor   # reproduce one
```

`PROBES.collision` in the state catalog walks the same journeys, rest states and
overlays as the cut-off probe, on the messy seed.
`test/collision-gate-browser.test.mjs` runs each cell on its own at zero
tolerance: there is no baseline, so a fingerprint `test/collision-held.json`
does not name fails on its first appearance, and a hold that no longer
reproduces fails until the change that fixed it drops it. The gate also asserts
that the probe ran on at least as many states as the catalog plans, because a
probe that cannot run reports zero findings, which is not a pass (Issue #1675).
`test/collision-probe-browser.test.mjs` holds the probe to the defects the 25
October audit injected, a toolbar dropped onto a breadcrumb, tile fields pulled
onto a tile title and a page wider than the phone, so a quiet gate means a clean
page.

### Edge collision ratchet

The collision probe above reads atoms in one stacking layer, so a fixed control
drawn over another one goes unseen. `test/lib/edge-collision.mjs` reads the
controls themselves: every visible `button`, `a[href]`, `input`, `select`,
`textarea`, `[role=button]` and focusable `[tabindex]` (Feature #388).

| Kind | What it found |
| --- | --- |
| `overlap` | Two controls whose visible boxes meet by more than 2 x 2 px, neither inside the other, where `elementFromPoint` at the centre of the overlap returns one of them over the other, or neither |
| `clipped` | A control cut by more than 2 px by an overflow hidden or clip box, or past the start of a scroll container scrolling cannot reach |
| `off-screen` | A control past the left or right edge of the viewport, or past its bottom on a page that does not scroll |

A control under a modal is inert and not measured. A control inside a dialog,
menu, listbox or picker covering one outside it is the overlay doing its job,
never an overlap. A hidden, transparent or click-through control is not a hit
area. When the record, the View panel and the table cannot fit, the table
yields (`table-yield`) by design; a hidden table has no controls to collide.

`test/edge-collision-browser.test.mjs` opens ten screens on the messy seed:
workspace home, a space, the table, the board, the table with the View panel,
the table with the Share panel, a record beside the table, a record page, a
document and the command menu. It measures each in Chromium at 1920, 1440,
1280, 1024, 960 and 768 px wide and 900 tall, and in WebKit as the phone format
at 390 x 844, in light only, since a theme moves no box (Theme loops, above).
`test/edge-collision-baseline.json` holds today's findings per platform, each
naming its Issue row. A finding no entry names fails, and so does an entry that
no longer reproduces. **Holding one:** file the Issue row first, then add the
entry with its number; `test/edge-collision-core.test.mjs` refuses an entry with
none. **Fixing one:** fix it, watch the gate fail on the stale entry, and drop
the entry in the same change.

### Line endings

`DESIGN.md` under Text gives every text one role. The same page function checks
line endings when it is called as `probe({ root, endings: true })`, and reports
two kinds with no baseline, since each is a defect on its first appearance
(Issue #1306):

| Kind | What it found |
| --- | --- |
| `sliced-line` | A line partly inside and partly outside the box that clips it by more than 2 px, or a line clamp shorter than its whole lines |
| `lone-word` | A single word on the last line of a paragraph, when the word before it would fit beside it |

```bash
node scripts/line-endings.mjs                                  # both cells, all three densities
node scripts/line-endings.mjs --cell phone --density spacious  # reproduce one
```

`PROBES.endings` in the state catalog walks the journeys, rest states and
overlays of the `prose` seed: the messy seed, plus a description whose paragraph
gaps fall inside the fold and a long guide. A state with a grid, list or board
runs at `compact`, `comfortable` and `spacious`; one without runs once.
`test/line-endings-gate-browser.test.mjs` runs each of the six cells on its own
and fails on any finding.

### Mandatory onboarding verification

[The onboarding verification contract](docs/onboarding-verification.md) maps the
required journeys, permutations and remaining coverage gaps to executable tests.
`ONBOARDING` in `scripts/ci-test.mjs` runs on every ready PR, alongside `SMOKE`,
regardless of diff selection. Missing mandatory suites fail planning. Keep the
contract and regression assertions current in the same PR as a flow change.
