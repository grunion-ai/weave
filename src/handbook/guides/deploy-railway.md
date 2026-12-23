# Deploy: Railway

One service, one volume, one replica. The repo carries `railway.json` for the Dockerfile build, and its deploy section lists `/api/health`, restart on failure, `numReplicas: 1` and `requiredMountPath: /data`. Railway has been seen ignoring that deploy section, so step 5 sets the readiness check on the service itself.

## 1. Project from GitHub

New Project → **Deploy from GitHub repo** → your fork of `grunion-ai/weave` (or the repo itself). Railway reads `railway.json`, builds the `Dockerfile`, and deploys on every push to the branch you pick. Nothing to build, nothing from npm.

## 2. Volume at /data

Right-click the service → **Add Volume** → mount path `/data`. Everything worth keeping lives there: `workspace.db`, the `weave.db` docs workspace beside it, `files/` for attachments, and the keystore. A volume attaches to one service, and replicas cannot be used with a volume, so the count stays at `1`, which is also what a single SQLite writer needs.

Railway mounts the volume owned by root, and the image runs as the unprivileged `node` user, so the first deploy log reads:

```
weave: error: the data directory '/data' is not writable as uid 1000, so weave cannot open '/data/workspace.db' (unable to open database file). Give it to the user weave runs as, or on Railway set RAILWAY_RUN_UID=0 on the service and redeploy.
```

Set `RAILWAY_RUN_UID=0` on the service and redeploy; the process then runs as root inside its own container, which is the platform's documented answer.

## 3. Variables

Service → **Variables**. Railway sets `PORT` itself; the Dockerfile sets `WEAVE_HOST`, `WEAVE_DATA` and `WEAVE_KEYSTORE`; set the rest here.

```
WEAVE_DATA=/data/workspace.db
WEAVE_KEYSTORE_PASSPHRASE=<a long random string, kept in your password manager>
```

`WEAVE_KEYSTORE_PASSPHRASE` is what keeps the keystore key off the volume; lose it and the secrets in the keystore are unreadable (the data is untouched). `WEAVE_ORIGIN=https://weave.example.com` (the custom domain from step 4) and `WEAVE_TRUST_PROXY=1` join the list once `requireAuth` is on and you use **Door C: sign in with a provider**; `WEAVE_BACKUP_DEST` (with the bucket credentials) switches on the nightly backup — the **Backup and restore** guide. The **Environment reference** guide has every variable and what breaks when each is wrong.

## 4. Custom domain

Service → **Settings → Networking → Custom Domain** → `weave.example.com`. Railway shows the target; at your DNS add a **CNAME** record for `weave` pointing at it. At Cloudflare keep the proxy **off** (DNS only) so Railway's certificate check sees the record. TLS is Railway's.

## 5. Health check and restarts

Set these on the service, not only in the file. `railway.json` lists `healthcheckPath: /api/health`, `healthcheckTimeout: 120` and ten restarts, but the deployment manifests Railway recorded for this repo read `healthcheckPath: null` and `healthcheckTimeout: null`, and one deploy was marked a success while its log said the database would not open. Service → **Settings → Deploy → Healthcheck Path** `/api/health`, **Healthcheck Timeout** `120`, **Restart Policy** on failure with `10` retries. After the next deploy, open it on the **Deployments** tab and confirm the health check step ran and passed. With that set, a deploy is live only once `/api/health` answers `2xx`, and a crash restarts the container up to ten times. Health checks run at deploy time, not continuously; for an alert when the instance is down, point a free uptime monitor at `/api/health`. For the signals a monitor cannot see, set `WEAVE_ALERT_URL` (and `WEAVE_ALERT_TOKEN` if the sink wants a bearer) to a URL that takes a POST: the instance sends one line there for a tripped watch that was not rolled back, a rollback, the death of the serving worker, a release refused on a full volume and a failed nightly backup.

## 6. The door

The custom domain is public. Turn `requireAuth` on (`weave workspace require-auth` from a shell on the service, or `PATCH /api/workspace` with `{"requireAuth": true}` and an architect token) and put a door in front: **Door C: sign in with a provider** (set `WEAVE_ORIGIN` to the custom domain, `WEAVE_TRUST_PROXY=1` and the `WEAVE_OIDC_*` variables, then `weave account link` from a shell on the service) or **Door A: an edge gate**. Once `WEAVE_ORIGIN` is set, or the default workspace requires sign-in, every workspace the instance creates starts with `requireAuth` on: with a base domain each one answers at a guessable `<slug>.<domain>` host. Turn it off only on a workspace you mean to publish.

## 7. Updates in place

A volume-backed service runs one deployment at a time, so every Railway redeploy stops the old container before the new one answers: a minute or more of failed requests. weave updates itself instead. Service → **Settings → Deploy → Custom Start Command** `node bin/weave.js supervise`, and under **Variables** `WEAVE_AUTO_UPDATE=1`. Redeploy once to install the supervisor; that deploy has the usual short gap, and it is the last one a release needs.

The supervisor holds `PORT` and runs `weave serve` as a worker behind it. Every ten minutes it asks GitHub for the latest release. A newer one is taken only when its tag's commit is on `grunion-ai/weave` main; it is unpacked to `/data/releases/v<version>/`, started as a second worker on the same workspace files, and checked on its own `/api/health`. Healthy, it takes new requests; the old worker finishes the ones it holds and exits; then the new one writes its migrations, and writes that arrive in that moment wait in the supervisor instead of failing. A release that fails any step stays off, the old worker keeps serving, and that version is not tried again unless an architect presses **Update** in the account row, which asks for the newest release at once. A restart boots the newest release on the volume that finished a swap. The supervisor opens `PORT` before it starts that worker, so a request that lands while weave is booting gets weave's own `503` with `Retry-After`: a plain downtime page in a browser, `{"code":"unavailable"}` for an API client. Railway's generic error page is left to the seconds before the container runs at all. Railway still has to rebuild for a change to the Node version, the `Dockerfile` or the supervisor itself, and only then: with the supervisor in place, a redeploy to ship a landed change restarts the container, answers that `503` while it boots and resets the supervisor. The release tag is the deploy. If the service is connected to GitHub with automatic deploys, turn them off under **Settings → Source** so a push to main does not restart it.

## Backups

Railway's cron is a separate service and cannot share the volume, so backup runs inside the weave process, not as a Railway cron: phase 3 adds `weave backup` and the in-process nightly switch (`WEAVE_BACKUP_DEST`). Until then the **Backup and restore** page has the manual copy, and paid Railway plans snapshot the volume.

## How you know it worked

1. `curl -s https://weave.example.com/api/health` answers `{"ok":true,"name":"weave"}` (the same call with an architect token adds the version, build, sizes and backup state) and the Deployments tab shows the health check passed.
2. Create a record, then **Redeploy** from the dashboard. The record is still there: the volume, not the container, holds it.
3. The service shows **1 replica** and one volume at `/data`; the log has no `not writable` line for the data directory.
4. With step 7 in place and `WEAVE_DEPLOY_TOKEN` set to 32 characters or more, `/api/health` sent with the header `X-Weave-Deploy-Token: <that token>` carries a `supervisor` object; without the header it carries none. After the next release it reads `"release":"v<that version>"` with `lastSwap.ok: true`, the architect call from step 1 shows the new `version`, and the Deployments tab shows no new deployment.