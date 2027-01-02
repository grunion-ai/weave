# Persistence

This page states the rules that carry a workspace to disk and back. Read it
before you change a write path, a read path that skips the engine, `src/store.js` or
`src/backup.js`. `test/persistence-doc.test.mjs` checks that every symbol in
the last table is still in the file it names, with the value stated.

## Memory is the source, the database is written behind

Each workspace is one SQLite file, `<name>.db`, in the data directory. The
store opens it in WAL mode with `synchronous = FULL` and a 5 second busy
timeout, which a server lowers to 1 second (`waitForLock`) because its one
thread serves nobody while it waits (Issue #2134). On open, `Store.load` reads every row into `weave.state`, and from
then on every read is a scan of that object in JavaScript, never a SQLite
query, which makes the `.db` a write-behind copy of `weave.state`.

## A changed record must be marked

`Store.save` writes two kinds of data in different ways.

- Workspace settings, spaces, tables and automations are compared as JSON
  strings against the last strings the store wrote or read. A changed string
  is written and a missing id is deleted. You need do nothing beyond changing
  the object.
- Records (`state.entities`) are written only when their id is in the
  engine's dirty set. A verb that changes a record calls `#mark(record)` and
  then `save()`. A record changed without `#mark` looks right until the
  process restarts or reloads, then reverts. No test fails unless one checks
  the reopened file.

`#dirtyAll` makes the next save rewrite every record. It is set only when a
whole state is swapped in, as when a workspace is detached into its own file.
Do not use it to cover a missing `#mark`.

## One save per call

`save()` inside `#oneSave(fn)` does not write. It records that a save is owed,
and the outermost `#oneSave` writes once when `fn` returns. Opening a
workspace, `addField`, `addRelation`, `duplicateTable`, `build` and
`applySchema` run inside it, on both the member and the hub in hub mode
(Issue #1627). A new verb that saves in a loop belongs inside it too.

A hard delete of a table or a space runs inside `#oneSave` within one
`store.batch`, so every record, document revision and file byte goes or none
does (Issue #2061).

Each save runs in `store.batch`, one `BEGIN IMMEDIATE` transaction: queued
undo entries, file storage rows, document revisions and the state write
commit together. If any of them throws, the transaction rolls back, the store
reloads the file, and the engine adopts what was loaded, so memory never
holds a change the file lost. A write lock another process holds past the
busy timeout ends the same way: the save answers `not-saved` and the change
leaves memory (Issue #2132).

## Another process may have written

The CLI and `weave mcp` can open the same `.db` while a server runs. A
second server on one data directory is not supported: each server runs its own
schedule tick, and neither sees a run the other has in flight, so both can
fire the same rule (Issue #2119).

`changedExternally()` compares SQLite's `PRAGMA data_version` with the value
seen last. `maybeRefresh()` asks it and, when the file moved, reloads. A
trigger on `entities` appends every changed record id to the `changes`
journal, so the reload reads only the records changed since this process last
looked. The journal keeps the last `JOURNAL_CAP` rows; if this process fell
further behind than that, the reload reads the whole file.

An activity entry takes its number from memory, before the save holds the
write lock. When a batch gets the lock, `seqDrift()` compares the counter in
the file with the one this process read or wrote last. If another process
moved it, `#raiseSeqs` adds the difference to every number the file does not
have yet, so a later save always has the higher number (Issue #2189). Those
numbers are on the changed records and on objects passed to `#copiesSeq`. Code
that keeps a second copy of a number until the save has to pass it there.

Opening a workspace takes the write lock first: the constructor runs its
migrate and system-table pass inside `store.batch` and reloads when
`changedExternally()` reports a commit since load, so two processes opening
one new file build one set of system tables between them (Issue #1624). The
switch to WAL mode retries while another connection holds the fresh file,
because SQLite does not run the busy handler for it.

`weave csv import` commits in batches (`CSV_BATCH`): a batch ends after 500
rows or 250 ms, and the command then waits 100 ms so that a server waiting for
the lock gets it. SQLite's busy handler sleeps up to 100 ms between two tries,
so a shorter wait lets the import take the lock back first. Each batch
refreshes under the write lock before it writes its first row. When a batch
fails, the batches before it stay, and the error names the number of records
that landed and the file line to go on from. The one `csv-imported` audit entry
is updated in each batch. An import over REST or MCP stays one transaction
(Issue #2134).

The HTTP handler in `src/routes.js` calls `maybeRefresh()` once per request,
after it picks the workspace, and the MCP server calls it before each tool.
The hub's `list()` and `entries()` refresh every open workspace. A new entry
point that reads `weave.state` without passing through one of these serves
stale data.

## Logs with caps

- Undo keeps the last `UNDO_CAP` entries per actor in `undo_log`.
- Document history keeps the last `DOC_REVISION_CAP` revisions per record and
  document field in `doc_revisions`. Each revision is the full text, not a
  diff, so a long document edited often holds up to that many copies.
- `audit_log` has no cap.

A `Store` with no path (an in-memory workspace, as most tests create) opens a
SQLite `:memory:` database with the same schema on first use of audit, undo,
revisions or file storage, so it runs the same queries and caps as a `.db`.
`test/store.test.mjs` runs one contract suite against both.

## Attachment bytes

File bytes live in `files/<id>` beside the `.db` files, and every workspace in
the data directory shares that folder. `writeFileDurable` writes each one to
`<path>.<uuid>.tmp`, flushes it, renames it into place and syncs the folder,
so a crash leaves either the whole file or a `.tmp` file. An in-memory
workspace keeps bytes as base64 in `state.fileBlobs` instead.

An upload writes its bytes, its record entry and, when it names a field, the
field value inside one `store.batch`, through `#attaching`. If the batch fails,
the engine deletes the bytes it wrote once memory is back to the committed
state (Issue #2034). A new verb that stores a file on a record belongs in
`#attaching` too.

Identical files share one stored copy. When an upload's bytes equal those of a
file already in the workspace, `#shareBlob` gives `files/<id>` a hard link to
that copy (`linkFileDurable`) and writes nothing. Each file keeps its own id,
name, type, date and permissions, and the record holds no trace of the
sharing, so an older release reads the same folder. Deleting a file removes its
own name; the file system frees the bytes when the last name goes. Four rules
follow:

- Never write into a `files/<id>` in place. Another name may lead to the same
  bytes. Write a new file and rename it over the name, as `writeFileDurable`
  does.
- An upload compares whole files (`sameBytes`) and looks only at files the
  uploading account can read in its own workspace, so the time an upload takes
  says nothing about a private space or another workspace.
- Sizes and the workspace file limit count every file in full, shared or not.
- A file system that refuses the link gets a full copy per file, as before.
- A restore lands every file from the archive in full, and so does any copy tool
  that does not keep hard links (`cp -R`, `rsync` without `-H`, a download).
  The new folder needs room for the sum of all file sizes, which is more than
  `du` shows for the old one.

A link is made as `<path>.<uuid>.link.tmp` and renamed into place. A process
killed between the two leaves that name behind.

Before it deletes a file, the engine checks `siblingNames(id)`: if any other
`.db` in the folder mentions the id, or a sibling cannot be read, the file
stays. A change that moves workspaces between folders has to keep this check
true.

## Backup and restore

`weave backup` copies each `.db` with `VACUUM INTO` from its own connection,
which is safe while the server writes. It skips `.tmp` files in `files/`, and
writes a tar archive whose `manifest.json` carries the format
`weave-backup/1`, a sha256 per entry and the workspace counts. The Handbook
guide "Backup and restore" covers the commands and flags.

Two rules for operators:

- Never copy a live `.db` with `cp`. The copy can tear between the file and
  its `-wal`. Use `weave backup`.
- Stop the server before a restore. `restore` refuses a data directory whose
  `.db` a running process holds (`heldOpen`), and `--force` does not override
  that.

## Tables

Each `.db` holds the tables below, made by the `SCHEMA` statement in
`src/store.js`. Most rows keep their object as JSON in a `json` column, which
`json_extract` reads in `sqlite3`. `node scripts/agent-docs.mjs` writes the
table from that statement.

<!-- storage:start -->
| Table | Columns | Indexes and triggers | Holds |
| --- | --- | --- | --- |
| `audit_log` | `seq` INTEGER key, `at` TEXT not null, `actor` TEXT, `action` TEXT, `detail` TEXT |  | Every audited action, uncapped |
| `automations` | `id` TEXT key, `json` TEXT not null |  | One JSON row per automation |
| `changes` | `seq` INTEGER key, `entity_id` TEXT not null |  | Ids of changed records, written by triggers on `entities`, the last `JOURNAL_CAP` rows |
| `doc_revisions` | `seq` INTEGER key, `entity_id` TEXT not null, `field_id` TEXT not null, `at` TEXT not null, `actor` TEXT, `text` TEXT not null, `len` INTEGER not null, `restored_from` INTEGER | index `idx_doc_revisions` | Full text of each document revision, the last `DOC_REVISION_CAP` per record and field |
| `entities` | `id` TEXT key, `db_id` TEXT not null, `public_id` INTEGER, `updated_at` TEXT, `json` TEXT not null | index `idx_entities_db`, index `idx_entities_pid`, trigger `changes_on_delete`, trigger `changes_on_insert`, trigger `changes_on_update` | One JSON row per record, with its table and public number pulled out for the indexes |
| `file_storage` | `file_id` TEXT key, `at` TEXT not null, `json` TEXT not null |  | Page storage an HTML attachment keeps, one JSON object per file |
| `spaces` | `id` TEXT key, `json` TEXT not null |  | One JSON row per space |
| `tables` | `id` TEXT key, `json` TEXT not null |  | One JSON row per table, its fields and views inside |
| `undo_log` | `seq` INTEGER key, `json` TEXT not null, `actor` TEXT |  | Undo entries, the last `UNDO_CAP` per actor |
| `weave_meta` | `id` INTEGER key, `json` TEXT not null |  | Workspace settings (`state.meta`) as one JSON row |
<!-- storage:end -->

## Where each rule lives

| Symbol | File | Value |
| --- | --- | --- |
| `#mark` | `src/engine.js` | |
| `#dirtyAll` | `src/engine.js` | |
| `#oneSave` | `src/engine.js` | |
| `#attaching` | `src/engine.js` | |
| `maybeRefresh` | `src/engine.js` | |
| `changedExternally` | `src/store.js` | |
| `waitForLock` | `src/store.js` | |
| `SERVER_LOCK_WAIT_MS` | `src/server.js` | 1000 |
| `CSV_BATCH` | `src/engine.js` | |
| `PRAGMA data_version` | `src/store.js` | |
| `JOURNAL_CAP` | `src/store.js` | 1000 |
| `UNDO_CAP` | `src/store.js` | 200 |
| `DOC_REVISION_CAP` | `src/store.js` | 200 |
| `writeFileDurable` | `src/store.js` | |
| `siblingNames` | `src/store.js` | |
| `seqDrift` | `src/store.js` | |
| `#raiseSeqs` | `src/engine.js` | |
| `#copiesSeq` | `src/engine.js` | |
| `linkFileDurable` | `src/store.js` | |
| `sameBytes` | `src/store.js` | |
| `#shareBlob` | `src/engine.js` | |
| `VACUUM INTO` | `src/backup.js` | |
| `'weave-backup/1'` | `src/backup.js` | |
| `.endsWith('.tmp')` | `src/backup.js` | |
| `heldOpen` | `src/backup.js` | |
| `maybeRefresh` | `src/routes.js` | |
| `maybeRefresh` | `src/mcp.js` | |
