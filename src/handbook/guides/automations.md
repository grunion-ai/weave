# Automations

An automation is a rule bound to one table: something happens, and weave writes. The rule names a trigger and a list of actions, it lives as a row of `System/Workflows`, and it runs inside the engine, so a write from the CLI, the REST API, an MCP client or the grid fires it the same way.

The `webhook` and `http-request` actions call external services. A run with a recipient sends a completion email through the configured mail provider, and a rule with an `email` part writes to people in the workspace about its runs ([Email from a workflow](#email-from-a-workflow)).

## Rules in a build spec

A table in a `weave_build` spec, `POST /api/build` body or `weave build` file takes `automations`, a list of rules written as `{name, trigger, actions, email}` with fields and states by name, `email` only where a rule has one, and `on: false` for a rule that should start Off. The build makes each rule after the table's records. A rule that would read `Setup incomplete` stops the build with the reason at its path, so a dry run shows it before anything is written. The Work starter ships `Stamp the done date`, which sets `Done on` when a task reaches Done.

## The Workflows row is the control panel

Every rule is a row of `System/Workflows`, and the row is the whole interface to it. The Standard view shows `On`, `Name`, `When`, `Then`, `Health` and `Last Run`, so you can read what each rule does without opening its Script:

| Column | What it holds |
| --- | --- |
| `Name` | what you call the rule |
| `On` | the switch. Off means the trigger is ignored |
| `When` | the table and the trigger in words, such as `Status moves to Approved in Ops/Request`, written by the engine. A filtered rule adds `matching records only` |
| `Then` | the actions in words, in order, such as `Set Notes to "approved", then Add a comment`, or `Email Ann` for a rule that only emails, written by the engine |
| `Script` | the rule itself, as JSON: `{"table", "trigger", "actions"}`, and `"email"` when it has one |
| `State` | `Setup incomplete` while the Script does not compile, `Ready` once it does. weave works it out, so a write to it is refused |
| `Health` | `Healthy`, `Warning` while a delivery waits to be sent again or when an email about the run could not be sent, `Failed`, or `No runs` before the first fire |
| `Health Reason` | why the last run failed, what it waits on, or why its email was not sent, in the engine's words. The grid shows it when you hover the Health chip, click it, or tap it on a phone, and the workflow's own page shows it under the switch |
| `Last Run` | when it last fired, to the minute |
| `Tables`, `Spaces` | what the rule touches, filled in by the engine |
| `Diagram` | the rule drawn as mermaid |

Editing the Script runs the same validation the create verb runs, because it is the create verb: a Script weave cannot compile leaves the row `Setup incomplete` and names what is wrong. The engine computes `State` and stamps `Health`, `Health Reason` and `Last Run` on every run, and `weave automation list` and `describe`, `weave_automations` and `GET /api/automations` return them as `health`, `healthReason` and `lastRun`, so an agent reads whether a rule works without querying `System/Workflows`. `When`, `Then` and `Last Run` are the engine's to write on a rule: a write to one of them through the API, MCP or the CLI is refused by name, so a caller never gets a success for a value the next settle would replace. A row whose Script is not a rule yet is ordinary data and takes those values by hand. A key weave does not know, in the Script, a trigger or an action, is refused by name, and so is an action that would fail or do nothing on every run, such as a comment with no text. The same goes for a trigger that could never fire. A rule saved before weave made these checks keeps running until its Script is edited. While a row is `Setup incomplete` and Off, its On toggle is greyed and cannot be switched on, in the grid and on the record page alike; hover it, click it or tap it on a phone and it names what is missing, the same text the `Health Reason` holds. A row whose setup breaks while it is On keeps a live toggle, so you can always switch it off. The row number is the firing order: when several rules answer the same trigger, they run top to bottom.

Renaming a field rewrites every rule that names it: the trigger and action fields, the `where` filter (through a relation path too), `{{Field}}` placeholders in action text and `row.Field` source paths of an `upsert-row` action. The Script shows the new name at once, and rolling the rename back puts the old one back. A new name a rule could not read is refused with the rule named: a `.` while a filter or source path names the field, a `}` while a placeholder does. Renaming a state or an option rewrites that value in every `where` filter that tests the field, through a relation path too, and rolling the change back puts the old name back.

A rule's own writes can fire other rules, three deep at most, so a pair of rules that write to each other stops rather than looping.

## Setting one up on its page

Open a workflow and its page is a form. You pick in words, and weave writes the Script.

- **When** names the table and what starts the rule: a record is created, a field changes, a status moves, a schedule, a post from another tool, or a list elsewhere that changes. A schedule takes days and a time, and shows its next run.
- **Records** narrows it. Tick the values of a date, status, select, toggle or checkbox field, and the footer counts the records that match now.
- **Then** lists the steps in order: set a field, add a comment, append to a document, create or update a record in another table, call an API, or post to a webhook. A step the trigger cannot run is greyed out with the reason. When you pick another trigger, weave removes the steps it cannot run and a message names them.
- **Email** picks who hears about the workflow and when: on every run, when a run fails, or when someone switches it Off. One that emails on every run needs no step, and the card shows the email as it would arrive. A new workflow starts with an email to you when it fails.

Each pick is saved at once. While the workflow is Off, weave keeps an unfinished rule, and the line beside the switch says what is missing. While it is On, weave goes on running the last complete rule until the new one is complete. A saved rule can break while it is On, for example when someone deletes a field it uses. Nothing runs then, and the line reads `On, but not running` with the reason.

**Try it** is a dry run: each part says what it would do, and nothing is saved or sent. **Runs** lists the latest runs with the records they touched, the step that failed and why, and a button to run a failed one again. A workflow that starts from another tool's post or list has no such button, because it runs only on what that tool sends. **Script** shows the rule as JSON, and the button beside its name edits it as text.

A rule an agent wrote can hold more than the form draws, such as a cron that fires every fifteen minutes, request headers or a nested filter. The page shows those parts in words and leaves them as they are.

The page has nothing an agent lacks. It reads and saves through `weave_automations` `get` and `update`, and Try it, Runs and Run again are its `try`, `runs` and `run`, with the same verbs on the CLI and the REST API.

## Triggers

Six trigger types, and a rule has one:

| Trigger | Fires when |
| --- | --- |
| `entity-created` | a row of the table is created |
| `field-updated` | a named field on a row changes |
| `state-changed` | a workflow field moves, optionally only into one named state |
| `schedule` | the clock reaches a cron minute |
| `listener-changed` | an item in a list another tool serves is new or changed |
| `webhook-inbound` | another tool POSTs an event to the rule's own address |

`field-updated` and `state-changed` need `field`; `state-changed` also takes `toState` to narrow it to one landing state. `state-changed` watches a workflow field. `field-updated` watches any other field a person fills in, except a relation or a document. A formula, a lookup or a rollup starts no rule: watch the field it reads.

```json
{ "type": "state-changed", "field": "Status", "toState": "Done" }
```

## Which records a rule runs on

A `where` clause narrows a rule to the records that match it. `entity-created`, `field-updated`, `state-changed` and `schedule` take one, written in the query filter syntax: a list of `[field, operator, value]` conditions that must all hold, or an `{"and": []}` or `{"or": []}` group. This rule runs when a task moves to Review and carries the `agent` tag:

```json
{ "type": "state-changed", "field": "Status", "toState": "Review", "where": [["Tags", "contains", "agent"]] }
```

On the three record triggers the filter reads the record as the write left it, with every value of that write in place. A record that matched before the write and no longer does is left alone. A record added blank in the grid is still blank when an `entity-created` rule looks at it, so filter on a value filled in later with `field-updated`.

On a date or range field, `=`, `!=` and `in` also take six words:

| Word | The date is |
| --- | --- |
| `before today` | any day before today |
| `today` | today |
| `next 7 days` | tomorrow through seven days from today |
| `later` | more than seven days from today |
| `over 30 days ago` | more than thirty days before today |
| `no date` | empty |

One `in` list can mix words with ISO dates, and letter case does not matter. Each weekday at eight, this rule runs on what is due and still open:

```json
{ "table": "Backlog/Tasks",
  "trigger": { "type": "schedule", "cron": "0 8 * * 1-5", "zone": "America/Los_Angeles",
    "where": [["Due", "in", ["before today", "today"]], ["State", "in", ["Open", "In Progress"]]] },
  "actions": [{ "type": "add-comment", "text": "Due {{Due}} and still open." }] }
```

`{{Today}}` and `{{Today:iso}}` work inside a filter too, for an operator the words do not take: `[["Due", "<=", "{{Today:iso}}"]]`. weave fills them when the rule runs, and the Script keeps the placeholder.

A schedule reads the day in its own `zone`. A record trigger reads it in the zone of the person or agent whose write fired it, the `X-Weave-Zone` header on the request. With neither, the day is UTC.

A filter weave cannot read leaves the rule `Setup incomplete` with the reason: a field the table does not have, an operator that does not exist, or text on a date field that is neither a date nor one of the words. `listener-changed` and `webhook-inbound` rules run on what another tool sends, not on a record of the table, so they refuse a `where`. A filter can also fail on one record as the rule runs, when its path follows a relation to a table without that field. The rule then reads `Failed` with the reason, and the write that fired it still lands.

## On a schedule

A `schedule` trigger fires on a timer instead of a row change:

```json
{ "type": "schedule", "cron": "0 9 * * 1-5", "zone": "America/Los_Angeles", "where": [["Status", "!=", "Done"]] }
```

`cron` is the five-field expression: minute, hour, day, month, weekday, with `*`, lists, ranges and `*/n` steps. It is read on the wall clock of `zone`, an IANA name, UTC when you leave it out. At each due minute the rule runs its actions on every live row of its table, or on the rows its `where` clause admits, as in [Which records a rule runs on](#which-records-a-rule-runs-on). `{{Today}}` reads the clock of the run and `event.type` is `schedule`.

The server checks every minute, and a due minute fires once. On the night the clocks go back, a rule that names its hours runs at the first 1:30 and not again an hour later; a rule that runs every hour keeps running through both. Only a running `weave serve` runs the minute tick. `weave mcp` over stdio saves a rule as `Ready`, but the file's schedules, polled sources and delivery retries wait until a `weave serve` runs on it. Run one `weave serve` per data directory, as **Deploy: Fly.io, Render, a VPS, Docker** says: a second one checks the same rules on its own and can send a scheduled webhook twice. A box that slept through several due minutes does one catch-up pass when it wakes, reaching back seven days at most. A run still waiting on a webhook or http-request step, or on a retry of one, holds its rule: no tick starts another run of it, and a minute that came due meanwhile fires once when the run ends. A new rule starts at the moment it is saved, so a rule saved a few seconds before its minute fires on that minute. A rule switched On after its minute waits for the next one, and a never-run rule the server first sees after a restart starts at that tick.

A server restart in the middle of a scheduled run does not end it. weave keeps the run's place in the workspace file, and the first tick after the restart goes on from there: records already done are not done again, and the rest get their turn. A request that was out at that moment has no answer weave knows of, so it is sent again a minute later like any [delivery that failed](#when-a-delivery-fails), with the same `X-Weave-Delivery` id. The receiver may get that one request twice. A run over many records keeps its place once per batch of 200, so a server killed inside a batch may do that batch's records a second time.

A cut-off run goes on even when the rule was switched Off meanwhile, as waiting deliveries do. It ends as `failed` when its Script changed, a rename of its table or a field it uses included, when more than seven days passed, or when the rule has a `start-run` step, because [the job that step launched may be working already](#external-runs-and-completion-emails).

## When a polled source changes

A `listener-changed` trigger watches a tool that sends no webhooks. On the minute tick weave reads a list endpoint with an integration's key, compares the answer with what it saw last time, and runs the rule once for each item that is new or changed:

```json
{ "type": "listener-changed", "integration": "Acme API",
  "url": "https://api.acme.com/v1/tasks", "items": "data", "key": "id",
  "cursor": { "param": "since", "path": "next" }, "maxInterval": 30 }
```

| Key | What it holds |
| --- | --- |
| `integration` | the Name of a `System/Integrations` record; weave adds its key as the Authorization header, as in [Calling an API](#calling-an-api) |
| `url` | the list endpoint, on the integration's Host over https |
| `method` | `GET`, or `POST` for an API that searches with one; `GET` when left out |
| `headers` | an object of header names and text values; never `Authorization`, `Proxy-Authorization` or `Cookie` |
| `items` | the path in the JSON answer that holds the list, such as `data`; leave it out when the answer is the list |
| `key` | the path in each item that names it, such as `id` |
| `cursor` | `{param, path}`: weave reads the next cursor at `path` in the answer and sends it back as the `param` query parameter |
| `maxInterval` | the longest wait between polls, in minutes, from 1 to 1440; 60 when left out |

The first poll records what the source holds and fires nothing, so switching a rule On never replays the whole list. From the second poll on, the rule runs once per new or changed item, and the item is the input: an upsert-row source path reads `trigger.item.id`, and a placeholder reads `{{trigger.item.title}}`. An item that left the list fires nothing. With a `cursor` the answer is taken to hold changes only, so items it leaves out keep their last value. When the source sends an ETag, weave sends it back as `If-None-Match`, and a 304 answer counts as unchanged.

A change that weave itself just sent to the source does not fire. When an `http-request` rule sends a JSON body through the same integration, and within ten minutes the poll sees an item whose changed fields hold exactly the values sent, weave treats that item as its own echo.

A listener rule runs on items, not on a record of the table, so its actions are `upsert-row`, `http-request` (without a `response` map), `start-run` and `update-run`.

A source that answers with changes is polled every minute. Each poll that finds nothing new doubles the wait, up to `maxInterval`, and the first change brings it back to every minute. A laptop that slept polls once when it wakes. Every rule on one integration shares its `Poll Budget`, the number of polls an hour, 60 when the field is blank; a rule that would go over waits for the hour to roll on. A 429 or 503 answer waits for its `Retry-After`, other failures wait 1, 2, 4 and up to 60 minutes, and while it waits the rule reads `Warning`, or `Failed` for a 4xx answer, with the reason and the next poll in Health Reason, as in `GET api.acme.com/v1/tasks answered HTTP 429; next poll 2026-11-09 12:06 UTC`. A rule whose url is not on the integration's Host reads `Setup incomplete` when it is saved, and so does a rule whose `items` path finds no list in an answer; it stops polling until its Script changes.

Between runs Health Reason shows the poll: `Last poll 2026-11-09 12:03 UTC, next 2026-11-09 12:07 UTC, 42 items seen`. What weave saw, the cursor and the ETag are stored in the workspace, so a restart picks up where it stopped. The key is never stored with them.

A worked example: mirror the tasks of a tool with no webhooks into `Ops/Task`, keyed on its id.

```bash
weave automation create Ops/Task --name 'Mirror Acme tasks' \
  --trigger '{"type":"listener-changed","integration":"Acme API",
              "url":"https://api.acme.com/v1/tasks","items":"data","key":"id"}' \
  --actions '[{"type":"upsert-row","table":"Ops/Task","key":"Remote Id",
               "fields":{"Remote Id":"trigger.item.id","Name":"trigger.item.title",
                         "Status":"trigger.item.status"}}]'
```

## When another tool posts an event

A `webhook-inbound` trigger gives the rule its own address. Saving the rule mints it, `POST /w/<workspace>/api/hooks/<id>`, and the rule's When column names it: `A POST arrives at /w/acme/api/hooks/9f2c...`. The body the sender posts is the input to the rule's steps.

```json
{ "type": "webhook-inbound", "key": "id", "items": "data", "record": "issue", "from": "Acme API" }
```

| Key | What it holds |
| --- | --- |
| `key` | the path in the body that names the delivery, such as `id`; without it weave reads the `X-Weave-Delivery` header |
| `items` | the path in the body that holds a list; the rule then runs once per item, as `trigger.item` |
| `record` | the path in the body, or in each item, that names a record of the rule's table by its public id or Name; set-field and add-comment then write to that record |
| `from` | the integration Name or host weave sends to; a change weave wrote there in the last ten minutes is dropped as its echo |
| `secret` | the name of a keystore credential to check deliveries with, in place of the minted secret |

Every key is optional. The secret is shown once: `weave automation secret <automation>` prints the full address and the secret, and a second call refuses until you pass `--rotate`, which mints a new secret and retires the old one. The secret lives in the key store, never in the workspace, a log or a step output, and no MCP tool reveals it.

A sender proves itself one of two ways. A sender that can sign sends `X-Weave-Timestamp` (seconds) and `X-Weave-Signature: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<body>` keyed with the secret. That is the scheme weave's own signed webhooks use, so a `webhook` action with `signWith` on one weave can post straight into a hook on another. A sender that cannot sign sends the secret itself as `X-Weave-Secret`. A timestamp more than five minutes from weave's clock is refused, and so is a body over 64 KB.

| Answer | When |
| --- | --- |
| 200 `{ran, echoes}` | the delivery ran, or every item was weave's own echo |
| 200 `{duplicate: true}` | the `key` was already run in the last 24 hours; nothing runs again |
| 202 `{accepted: false}` | the rule is Off, or its setup is incomplete; nothing runs, and the sender stops retrying |
| 401 | no signature or secret header, a bad signature, a stale timestamp or the wrong secret |
| 404 | no hook at that address in this workspace |
| 413 | the body is over 64 KB |
| 422 | the `items` path finds no list, or the `record` path finds no record |

Every delivery is logged on the rule, newest first, with its time, status, size, outcome and the reason for a refusal: `weave automation describe` shows the last one as `hook.last`, and Health Reason reads `Last delivery 2026-11-09 12:03 UTC: refused: bad signature`. A refused delivery never runs, and it turns Health to Warning until the next one runs.

The actions are `upsert-row`, `http-request` (without a `response` map), `start-run` and `update-run`, plus `set-field` and `add-comment` when the trigger names the record with `record`. Upsert-row source paths and placeholders read the body as `trigger.body.<path>` and each item as `trigger.item.<path>`.

A worked example: a GitHub-style issue event creates or updates a record of `Ops/Task`.

```bash
weave automation create Ops/Task --name 'GitHub issues' \
  --trigger '{"type":"webhook-inbound","key":"delivery"}' \
  --actions '[{"type":"upsert-row","table":"Ops/Task","key":"Remote Id",
               "fields":{"Remote Id":"trigger.body.issue.number","Name":"trigger.body.issue.title",
                         "Status":"trigger.body.action"}}]'
weave automation secret 'GitHub issues'
```

The sender then posts:

```bash
curl -X POST https://weave.example.com/w/acme/api/hooks/9f2c... \
  -H 'Content-Type: application/json' -H "X-Weave-Secret: $HOOK_SECRET" \
  -d '{"delivery":"72d3162e","action":"opened","issue":{"number":42,"title":"Login fails on Safari"}}'
```

and `Ops/Task` holds a record named `Login fails on Safari` with Remote Id `42`. Posting the same body again answers `{"duplicate": true}` and changes nothing.

## Actions

Actions run in order. A rule needs at least one, unless it [emails every run](#email-from-a-workflow).

| Action | What it writes |
| --- | --- |
| `set-field` | a value onto the firing row, a workflow field's state included |
| `append-doc` | text at the end of a document field |
| `add-comment` | a comment on the firing row |
| `webhook` | a POST to an http(s) url, signed when the rule names a credential |
| `upsert-row` | a row of another table, matched on a key |
| `http-request` | a call to an outside API, with its answer mapped onto the firing row |
| `start-run` | a queued external run with a deadline and optional email recipient |
| `update-run` | the status, summary, error or session URL of an external run |

`upsert-row` writes to a chosen table:

```json
{ "type": "upsert-row", "table": "Billing/Account", "key": "Stripe Id",
  "fields": { "Stripe Id": "row.Customer", "Name": "row.Company", "Plan": "row.Tier" } }
```

When a row of the target table already holds that key, the action updates it; otherwise it creates one, so a repeated delivery never makes a duplicate. The key field is a `text`, `number`, `url` or `email` field and must be mapped. Each source path reads the firing row (`row.<Field>`, `row.PublicId`) or the trigger (`event.type`, `event.field`, `event.toState`). A select takes its option name and a relation the target row's Name, as the entities API does. A path that finds nothing leaves its field as it was, and an empty key marks the row `Failed`.

## Placeholders and step outputs

Text in an action reads the firing row through placeholders: `{{Name}}`, `{{PublicId}}`, `{{Today}}` in the workspace date format, `{{Today:iso}}` as 2026-10-06. An empty field reads `(no Field)`. Both forms of `{{Today}}` name the same day, read on the clock of the run: a schedule rule reads it in the rule's own `zone`, and any other rule reads it in the zone of the person or agent whose write fired it, the `X-Weave-Zone` header on the request. With neither, the day is UTC.

Each action also yields an output the later ones can read:

| Action | Output |
| --- | --- |
| `set-field` | `{field, value}` |
| `append-doc` | `{field, text}` |
| `add-comment` | `{id, text}` |
| `upsert-row` | `{id, publicId, name, created}` |
| `webhook` | `{url, sent}` |
| `http-request` | `{status, ok, body}`, the body parsed from JSON |
| `start-run`, `update-run` | the run, including `id`, `status`, timing and mail state |

A later action reads them as `{{steps.1.publicId}}` in its text or in a `set-field` string value, and as `steps.1.name` in an `upsert-row` source path. The number is the action's position, counted from 1. A step that has not run yet, or a path it has not got, reads empty.

Every write a rule makes carries `origin: {workflow}` in its activity entry, naming the rule, so a write weave made is told apart from a person's. Every run leaves an `automation-ran` entry on each row it touched. The entry holds the outputs under `steps`, in action order. A run that stops on a failing action adds `failed: {step, error}` to the entry of the row it stopped on, and the rule's `Health Reason` carries the same message.

## Webhooks

A `webhook` action POSTs to an `http(s)` url. The url is written out in full: it takes no placeholders, and `http-request` is the action for a url that does. The url is validated when the rule compiles; the `url` field type is not, so validate upstream if strictness matters to you.

Before each delivery weave resolves the host and refuses loopback, link-local, the private ranges and the cloud metadata addresses, and it follows no redirect. The write that fired the rule lands first; the steps after the webhook wait for its answer. A refusal or a 4xx answer marks the rule `Failed` with the reason in `Health Reason`, and the later steps do not run. A 5xx, 408 or 429 answer, no answer within 5 seconds, or a connection that cannot be made is retried, as [When a delivery fails](#when-a-delivery-fails) describes.

Set `WEAVE_WEBHOOK_ALLOW_PRIVATE=1` on an instance whose webhooks land on its own network, such as a Railway private service or a VPS sidecar, and the private ranges are allowed. A redirect stays refused either way. A `weave_build` dry run drops webhook actions, so a trial never posts.

## Signed deliveries

Add `signWith` to a `webhook` or `http-request` action and every delivery it sends is signed, so a receiver can tell weave from anyone else:

```json
{ "type": "webhook", "url": "https://hooks.example.com/weave", "signWith": "hooks-example" }
```

`signWith` is the NAME of a credential in the keystore (`weave key set hooks-example`), never the value: the Script, the Workflows row, the export, the backup and a Failed Deliveries record hold the name alone. Three headers ride along:

| Header | Value |
| --- | --- |
| `X-Weave-Timestamp` | the clock of this attempt, unix seconds |
| `X-Weave-Delivery` | a uuid for the delivery, the same on every retry and replay of it |
| `X-Weave-Signature` | `sha256=` and the hex HMAC-SHA256 of `<timestamp>.<raw body>` under the credential |

An `http-request` through an integration always carries `X-Weave-Timestamp` and `X-Weave-Delivery` beside its key; it carries `X-Weave-Signature` too when it also names `signWith`.

The receiver recomputes the signature over the bytes it read, before any JSON parse, and compares in constant time:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

const ts = req.headers['x-weave-timestamp'];
const hex = createHmac('sha256', process.env.WEAVE_HOOK_SECRET).update(ts + '.' + raw).digest('hex');
const mine = Buffer.from('sha256=' + hex);
const theirs = Buffer.from(req.headers['x-weave-signature'] ?? '');
const ok = mine.length === theirs.length && timingSafeEqual(mine, theirs);
if (!ok || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return reject();
```

Replay protection takes two checks on the receiver's side. Refuse a timestamp more than five minutes from your clock, so a captured request cannot be sent again later; each retry is signed afresh, so a late retry still passes. Remember each `X-Weave-Delivery` id you have handled for at least that window and answer a repeat with 2xx without acting on it: a retry, or a replay from Failed Deliveries, sends the same `X-Weave-Delivery`, so a delivery you already handled is handled once.

A rule that names no credential sends no `X-Weave-` headers; a webhook then posts with `Content-Type` as its only header. A rule whose credential the keystore does not hold sends nothing and reads `Failed`, and it is not retried: weave never falls back to an unsigned delivery.

## Calling an API

An `http-request` action sends one request and reads the answer back onto the row:

```json
{ "type": "http-request", "method": "POST", "integration": "Slack",
  "url": "https://slack.com/api/chat.postMessage",
  "body": { "channel": "C0123456789", "text": "{{Name}} moved to {{Status}}" },
  "response": { "Slack Ts": "ts" } }
```

| Key | What it holds |
| --- | --- |
| `method` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH` or `DELETE`; `POST` when left out |
| `url` | the address, its scheme and host written out; the path and query take placeholders |
| `headers` | an object of header names and text values, with placeholders |
| `body` | text with placeholders, or a JSON object or list whose text values take them, sent as `application/json` unless a header says otherwise. `GET` and `HEAD` carry none |
| `integration` | the Name of a `System/Integrations` record, whose key weave adds as the Authorization header |
| `signWith` | the name of a keystore credential; the request is signed as in [Signed deliveries](#signed-deliveries) |
| `response` | each field of the firing row mapped to a path in the JSON answer, such as `id` or `data.items.0.id` |

The key never sits in the rule. The Script, the Workflows row, the run's activity entry, the step output and the `key-used` audit entry hold the integration's name alone, and a key the API echoes back is redacted from the answer. weave refuses a Script that sets an `Authorization`, `Proxy-Authorization` or `Cookie` header, because the key belongs on the Integrations record, set there with Replace.

A rule whose url is plain http, or whose host is not the integration's Host, reads `Setup incomplete` with the reason, and so does a rule whose integration later moves to another Host. Before each send weave checks again, along with the integration's On switch and its key, and a refused request never leaves the box. With no `integration` the request goes out with no key, through the webhook address guard: loopback, link-local, the private ranges and the cloud metadata addresses are refused unless `WEAVE_WEBHOOK_ALLOW_PRIVATE=1`.

The write that fires the rule answers first. The request goes out after it, and the steps after the request wait for the answer: the mapped fields land on the row, and a later step reads `{{steps.1.status}}`, `{{steps.1.ok}}` or any path of the parsed answer, such as `{{steps.1.body.ts}}`. A path that finds nothing or null leaves its field as it was, and an object or list lands as JSON text. An answer over 16 KB still maps its fields, but its step output keeps `body: null` and `truncated: true`.

A 4xx answer, a redirect or a refusal marks the rule `Failed`, and `Health Reason` names the method, host and path, as in `POST slack.com/api/chat.postMessage answered HTTP 404`. The later steps of that run do not run. A 5xx, 408 or 429 answer, no answer within 5 seconds (10 with an integration), or a connection that cannot be made is retried, as [When a delivery fails](#when-a-delivery-fails) describes. A `weave_build` dry run sends nothing.

A worked example: a support ticket that moves to Escalated posts to a Slack channel, keeps the message timestamp and says so in a comment. The `Slack` record in `System/Integrations` has Provider `Generic API key`, Host `slack.com` and a bot token as its key, which weave sends as `Authorization: Bearer <key>`.

```bash
weave automation create Support/Ticket --name 'Escalate to Slack' \
  --trigger '{"type":"state-changed","field":"Status","toState":"Escalated"}' \
  --actions '[{"type":"http-request","method":"POST","integration":"Slack",
               "url":"https://slack.com/api/chat.postMessage",
               "body":{"channel":"C0123456789","text":"Escalated: {{Name}} (#{{PublicId}})"},
               "response":{"Slack Ts":"ts"}},
              {"type":"add-comment","text":"Posted to Slack, message {{steps.1.body.ts}}"}]'
```

Slack answers HTTP 200 with `"ok": false` when it refuses a message, so map `ok` to a field, or read `{{steps.1.body.ok}}`, when that matters.

## When a delivery fails

A `webhook` or `http-request` that fails for a reason that may pass is sent again: a network error, no answer in time, or an answer of 408, 429 or 5xx. Any other 4xx answer, a redirect and a refusal are not retried, because sending the same request again gets the same answer.

| Attempt | Waits after it fails |
| --- | --- |
| 1 | 1 minute |
| 2 | 2 minutes |
| 3 | 4 minutes |
| 4 | 8 minutes |
| 5 | 16 minutes |
| 6 | 32 minutes |
| 7 | 1 hour |
| 8 | none: the delivery has failed |

While a delivery waits, the rule reads `Warning` and `Health Reason` names the failure, the attempt and the next try, as in `POST hooks.example.com: HTTP 503; attempt 2 of 8 failed, next try 2026-11-09 14:03 UTC`. The steps after it wait too, and run once a retry lands. A retry that lands returns the rule to `Healthy`. After the eighth attempt the run stops, the rule reads `Failed`, the reason ends `gave up after 8 attempts`, and the delivery becomes a record of `System/Failed Deliveries`.

The waiting delivery is stored in the workspace file, so a restart loses nothing: the minute tick that runs schedules sends each retry that is due, the first tick after a restart included. The stored request holds the url, the method, the headers and the body; a credential is held by name and added at each send. A webhook retry carries the same `X-Weave-Delivery` id as its first attempt and a fresh `X-Weave-Timestamp` and signature, so a receiver that remembers delivery ids handles it once.

A rule switched Off keeps sending the deliveries already waiting. Deleting the rule drops them.

### Failed Deliveries

`System/Failed Deliveries` holds one record per delivery that ran out of attempts:

| Column | What it holds |
| --- | --- |
| `Name` | the method, host and path, such as `POST hooks.example.com/weave` |
| `Status` | `Failed`, `Replay` while weave sends it again, or `Delivered` once a replay lands |
| `Workflow` | the rule that sent it |
| `Record` | the record that fired the rule, as `Ops/Request #12 Acme` |
| `Request` | the method, url, headers and body, with `signWith` or `integration` naming the credential; the credential value is never stored |
| `Attempts` | each attempt's time and outcome, one per line |
| `Last Error`, `Last Attempt` | the most recent failure and when it happened |

Replay a record to send it again: set its `Status` to `Replay` in the grid, or run one of these. weave sends the stored request, with a fresh signature for a signed webhook, and on success runs the steps after it, so the rule reads `Healthy` and the record `Delivered`. A replay that fails again is retried on the same schedule and returns the same record to `Failed`, its new attempts added. A record already `Delivered` is not sent twice. A replay sets the rule's `Health` but never moves `Last Run` back: replaying a delivery from an older run leaves `Last Run` at the newer run, so a schedule slot that already ran does not come due again.

| Door | Call |
| --- | --- |
| CLI | `weave automation replay <record>` |
| REST | `POST /api/automations/deliveries/<record>/replay` |
| MCP | `weave_automations` with `action: replay`, `delivery: <record>` |
| Grid | set `Status` to `Replay` |

`<record>` is the id, the public id or the Name of the Failed Deliveries record. A replay runs against the rule's current Script: if the rule was deleted, or the step that failed is no longer a webhook or http-request, the replay is refused with the reason. A replay needs an editor of the rule's space, as running the rule by hand does: an observer of that space is refused.

## A worked example

Two rules on a Request table. The first opens or updates the billing account when a request lands, writes the account reference back, and says so in a comment:

```bash
weave automation create Request --name 'Open the account' \
  --trigger '{"type":"state-changed","field":"Status","toState":"Approved"}' \
  --actions '[{"type":"upsert-row","table":"Billing/Account","key":"Stripe Id",
               "fields":{"Stripe Id":"row.Customer","Name":"row.Company"}},
              {"type":"set-field","field":"Account Ref","value":"Account#{{steps.1.publicId}}"},
              {"type":"add-comment","text":"Opened {{steps.1.name}} on {{Today}}; ref {{steps.2.value}}"}]'
```

The second sweeps every weekday morning in Los Angeles and nudges whatever is still open:

```bash
weave automation create Request --name 'Weekday nudge' \
  --trigger '{"type":"schedule","cron":"0 9 * * 1-5","zone":"America/Los_Angeles","where":[["Status","!=","Approved"]]}' \
  --actions '[{"type":"append-doc","text":"Still open on {{Today}}."},
              {"type":"webhook","url":"https://hooks.example.com/weave/nudge"}]'
```

Read what you have, then watch the rows:

```bash
weave automation list Request
weave automation describe Request
weave activity --kind automation-ran --limit 20
```

## Reading and changing a rule

`get` answers one workflow whole: its `table`, `trigger` and `actions` by name with every text uncut, its `script`, its `state`, the `problem` while setup is incomplete, and a `base` that names this version of the Script. `describe` is the short read and cuts long text at 200 characters. Name a workflow by its id, its number (`#3`) or its Name.

`update` takes a patch, and each key replaces that part and leaves the rest:

| Key | Sets |
| --- | --- |
| `name`, `enabled` | the record's Name and On |
| `table`, `trigger`, `actions`, `email` | that part of the rule, shaped as `get` answers it. `email: null` switches the email off |
| `script` | the whole rule, as text or as an object, in place of the three above |
| `draft` | `true` keeps an unfinished rule while the workflow is Off |
| `base` | the `base` of your last read: when someone changed the Script since, nothing is written and the refusal (`stale`, HTTP 412) carries the workflow as it stands |

```bash
weave automation get 'Weekday nudge'
weave automation update 'Weekday nudge' --patch '{"trigger":{"type":"schedule","cron":"0 8 * * *","zone":"America/Los_Angeles"}}'
weave automation update 'Weekday nudge' --file rule.json
```

To start one unfinished, create a record in `System/Workflows` with a Name, then send its first parts with `draft: true`. A rule that does not compile is refused with the reason, and nothing in that patch is saved. With `draft: true` an Off workflow keeps it as `Setup incomplete`. A workflow that is On always holds a complete rule, so a draft is refused there too: switch it Off first, or send the finished rule. A patch key weave does not know is refused by name.

Edits to the Script keep a version history. `weave_doc_revisions` and `weave doc-revisions` list the versions of the `Script` field, and `weave_doc_restore` or `weave doc-restore` brings one back.

## Dry runs

`try` answers what a rule would do now and changes nothing. No record is written, no request or email leaves, the run log gains no run, and Health and Last Run keep their values. It takes a saved workflow, or a `spec` of `{table, trigger, actions, email}` that is not saved yet:

```bash
weave automation try 'Weekday nudge'
weave automation try --record 'Request#12' --spec '{"table":"Request",
  "trigger":{"type":"state-changed","field":"Status","toState":"Approved"},
  "actions":[{"type":"set-field","field":"Approved on","value":"{{Today:iso}}"}]}'
```

| Key | What it holds |
| --- | --- |
| `state`, `problem` | `Ready`, or `Setup incomplete` with the reason |
| `trigger` | its type, and for a schedule `next`, the next due minute in UTC |
| `records` | `total`, the live records of the table; `matched`, how many of them the `where` filter admits now, all of them when the rule has none; and `sample`, the records the dry run used: up to 50 for a schedule, one for a rule that a record fires |
| `steps` | one entry per action: `say` puts the step in a sentence, `records` counts the records it ran on, and `writes` lists up to 50 changes as `{id, field, from, to}` |
| `failed` | `{step, type, error}` when a step would fail; nothing after it is tried |
| `email` | the email the run would send, as `{to, subject, heading, summary, lines, count}`, or `null` when it would send none. `to` holds the people who can open the table, and `unsent` names the others as `{name, why}`. `lines` holds the listed records as `{id, publicId, name, detail}`. A `spec` may carry a `name` for the heading |

For a rule that a record fires, `record` names the one to try. Leave it out and `try` picks the newest record that could fire the rule. With a `state-changed` trigger that has a `toState`, that is the newest record outside the state, and both the `where` filter and the steps read it as if it had just moved there.

The values in `writes` are plain: an option, a state or a linked record by name, a date as `2026-12-23`, long text cut at 200 characters. For an appended document or a comment, `to` is the text the step adds. An `id` of `null` marks a record the step would create.

A dry run never learns what an outside service would answer. It names a `webhook`, `http-request`, `start-run` or `update-run` step without running it, and a placeholder that needs the answer, such as `{{steps.1.body.id}}`, stays as you wrote it. It follows the steps of this rule only: another rule that would react to one of its writes is not tried. An unfinished rule answers its `problem` and whatever already compiles, with `steps` empty.

## Runs by hand

`run` fires a saved workflow once, On or Off, as long as its State is `Ready`. The writes land, undo takes them back, and Health, Last Run and each record's activity read as when the rule fires by itself. A schedule runs on the records its `where` filter admits now. A rule that a record fires needs that record, reads it as it stands, and refuses one its `where` filter leaves out:

```bash
weave automation run 'Weekday nudge'
weave automation run 'Open the account' --record 'Request#12'
```

Running takes an Editor of the space the table is in, and an Architect for a system table. A `webhook-inbound` or `listener-changed` rule is refused, because it runs on what another tool sends. The answer is the run as the run log holds it; one that waits on an outside answer reads `waiting`, and the log shows how it ended. A run over 200 records goes through them in batches of 200 and reads `waiting` until the last batch lands, with no request out. A second `run` of that rule sent meanwhile is refused with 409, `still running through the records of its last run`.

## The run log

A workflow keeps its newest 50 runs, and `runs` lists them, newest first:

```bash
weave automation runs 'Weekday nudge' --limit 5
```

```json
{ "id": "5f0c...", "at": "2026-12-23T17:00:04.000Z", "by": "schedule", "outcome": "failed",
  "records": { "count": 12, "sample": [{ "id": "9b1e...", "publicId": 12, "name": "Renew the lease" }] },
  "failed": { "step": 2, "type": "webhook", "error": "POST hooks.example.com: HTTP 404" }, "email": "sent" }
```

| Key | What it holds |
| --- | --- |
| `by` | what started the run: `schedule`, `record`, `delivery` for a posted event, `listener` for a polled change, or `manual` for `run` |
| `outcome` | `succeeded`, `failed` when a step stopped the run or its email could not be sent, or `waiting` while a request is out or waits to be sent again, or while a run over 200 records still goes through them in batches of 200 |
| `records` | the count of records the run reached and up to ten of them. The last record of a failed run is the one it stopped on. A run on a posted or polled item lists the records its `upsert-row` steps wrote |
| `failed` | the step that stopped the run, its type and the reason. `step` is `null` when the `where` filter itself failed, and when only the email did: then `type` is `email` and every step worked |
| `email` | `pending`, `sent` or `failed` for the email about the run, or `null` when it sends none |
| `unsent` | the people who got no email, as `{name, why}`, once the email is done and only when there are any. `why` is `no-access` for a person who cannot open the table, `no-address`, `no-account` for one who left, or `error` when the email could not be sent |

A schedule that matched nothing is a run of 0 records. A delivery that weave sends again, or that you replay, stays one run, and its `outcome` changes when the retry lands. A run cut off by a server restart reads `failed` once the server is back, except a schedule, which [goes on where it stopped](#on-a-schedule). `sample` names only the records the reader may open, and a purged record leaves it.

## Email from a workflow

weave emails people about workflows only where a rule asks for it. The `email` part names who gets it and which events send it:

```json
{ "table": "Ops/Task",
  "trigger": { "type": "schedule", "cron": "0 8 * * 1-5", "zone": "America/Los_Angeles",
               "where": [["Due", "in", ["before today", "today"]], ["Status", "!=", "Done"]] },
  "actions": [],
  "email": { "to": ["Ann", "sam@example.com"], "on": ["every-run", "failed"] } }
```

`to` names people with an account in this workspace, by account name or by the address they sign in with. weave keeps the account name in the Script and follows it when the account is renamed. Any other address is refused by name. An Editor uses the account name, because only Architects see addresses. An account gets its address when the person signs in. In a workspace where no account has one yet, open **Users** under System and invite a person by email.

| `on` | Sends |
| --- | --- |
| `every-run` | one email for the whole run: up to 50 of the records it reached, then the count of the rest. A schedule that matched no record sends nothing. A failed run sends what `failed` sends |
| `failed` | the step that failed and the reason, once for each run that fails, even when you replay its delivery and it fails again |
| `turned-off` | who switched the workflow Off. Switched back On before the email leaves, it is not sent |

A rule with `every-run` needs no action, so a reminder is a schedule, a filter and an `email`. It touches no record. A `listener-changed` rule, or a `webhook-inbound` rule without `record`, needs an action even so: its email says that something arrived and never what, so saving one with no action is refused. With an action, each item it handles counts as reached, whether or not a step wrote a record.

The email opens with the workflow's Name and a line such as `5 tasks matched`, or what happened, such as `Status moves to Done`. Each record follows with one detail: the first date the `where` filter names, or without one the first date field of the table, or else its status. Runs of one workflow in the same minute share an email, so editing 40 records at once sends one. Everyone in `to` who can open the workflow's table gets their own copy. weave checks that as each email leaves, so a person who lost access gets none, and the run says so: `Olive cannot open the table this workflow runs on`. A record in another table that they cannot open is counted in the email and not named.

The server sends within a minute, through the provider that `WEAVE_MAIL_KEY` and `WEAVE_MAIL_FROM` set, with links to `WEAVE_ORIGIN`. A provider that is down gets the same email again later, up to eight times in all. A run whose email could not be sent reads `outcome: "failed"`, though its steps worked: its `email` reads `failed`, `failed` gives the reason as `{"step": null, "type": "email", "error"}`, and Health turns to `Warning`. That is also what a server with no mail provider shows. So look at `failed.type` before you run a failed run again: with `email` there, the steps already ran. While the email waits for another try, the run keeps its `outcome`. A failed run that a replay mends reads `succeeded`, even when the email about the failure was lost. A person who cannot open the table, whose account has no address yet or who has left is skipped, which fails nothing: the run reads `succeeded`, its `email` reads `failed`, and the others in `to` still get theirs. The workflow's page names the people the last email skipped and says why.

## Every door reaches it

| Door | Calls |
| --- | --- |
| CLI | `weave automation create <table> --name N --trigger '{json}' --actions '[json]' --email '{json}'`, `automation list`, `automation describe`, `automation get <workflow>`, `automation update <workflow> --patch '{json}'` or `--file rule.json`, `automation delete <workflow>`, `automation try <workflow>` or `--spec '{json}'`, `automation run <workflow>`, `automation runs <workflow>` |
| REST | `POST /api/automations` with `{db, name, trigger, actions, email, enabled}`, `GET /api/automations?db=<table>` (the rules in prose), `GET /api/automations/list?db=<table>` (the rules as records), `GET /api/automations/:id` (one whole workflow), `PATCH /api/automations/:id`, `DELETE /api/automations/:id`, `POST /api/automations/:id/try` with `{record}`, `POST /api/automations/try` with `{spec, record}`, `POST /api/automations/:id/run` with `{record}`, `GET /api/automations/:id/runs?limit=5` |
| MCP | `weave_create_automation`, and `weave_automations` with `action: list | describe | get | update | delete | try | run | runs | replay` |
| Grid | a new row of `System/Workflows`, its Script written as JSON |

`weave_create_automation`, `weave_automations` and `weave_runs` carry the MCP open-world mark: workflows can call APIs and email people, and runs can send confirmation emails.

Deleting a rule sends its Workflows row to the trash, where restoring it brings the rule back. Switching `On` off is the reversible way to stop one.

## External runs and completion emails

A cloud task can keep working after its launch request succeeds. **System › Runs** tracks that work separately from the workflow that launched it. Each run keeps its status, deadline, summary, error, session URL and email delivery state. Run records are read-only in the grid; the run operations below change them.

Start a run before dispatching external work, then send its id to the worker. A start returns `queued`; the worker or dispatcher reports `running` after launch, and the worker reports `succeeded` or `failed` when finished. A successful launch response alone never completes the run. The server checks deadlines each minute and changes unfinished runs to `timed-out`. Timing is recorded in UTC.

| Door | Start | Update | Read |
| --- | --- | --- | --- |
| REST | `POST /api/runs` | `PATCH /api/runs/:id` | `GET /api/runs` |
| CLI | `weave run start "Daily review" --timeout-minutes 60` | `weave run update <id> --patch '{"status":"succeeded","summary":"Reviewed three items."}'` | `weave run list` |
| MCP | `weave_runs {action:"start", name:"Daily review"}` | `weave_runs {action:"update", run:"<id>", patch:{status:"succeeded"}}` | `weave_runs {action:"list"}` |

REST paths are relative to the workspace, such as `/w/work/api/runs`. Writes require an Editor or Architect in an authenticated workspace. An Observer can read runs. Use authenticated completion updates; a run id is not a credential.

Start accepts `name`, optional `recipient`, `timeoutMinutes` (1 to 10080, default 60), `key`, `workflow` and `record`. A repeated `key` in the same workspace returns the original run, so a dispatcher can retry creating its record without creating another run. Update accepts `status`, `summary`, `error` and `sessionUrl`. An identical terminal callback is harmless; a conflicting outcome is refused. Use a new run for another attempt.

A workflow can start the record with `{ "type": "start-run", "name": "Review {{Name}}", "timeoutMinutes": 60 }`. The output includes `id`, available as `{{steps.1.id}}` to the HTTP request that launches the worker. After that request, an `update-run` step can record its session URL:

```json
{
  "type": "update-run",
  "run": "{{steps.1.id}}",
  "status": "running",
  "sessionUrl": "{{steps.2.body.claude_code_session_url}}"
}
```

Add `recipient` to the start call or `start-run` action to request a confirmation. Omit it to keep email off. When a workflow started the run and the address belongs to an account that cannot open the workflow's table, no email is sent and `Mail Error` says so. An address with no account here still gets it. A terminal outcome queues an HTML email with a plain-text alternative, result, summary and error, start and finish times, duration, and links to the run and external session. No real task or recipient is installed automatically.

The server uses its existing `WEAVE_MAIL_KEY`, `WEAVE_MAIL_FROM` and public origin configuration. The minute sweep sends queued confirmations and retries failed attempts. Email state means provider acceptance, not proof of inbox delivery. Missing mail configuration remains visible on the run. Email uses a stable provider idempotency key and a saved payload across retries; an uncertain delivery beyond the provider's deduplication window is left failed for inspection rather than sent again. An email failure never changes the task's outcome.

A scheduled `start-run` stamps that schedule slot before dispatch. If the
server stops between those steps, the queued run times out instead of silently
launching the same slot again. Starting a replacement is an explicit decision.
