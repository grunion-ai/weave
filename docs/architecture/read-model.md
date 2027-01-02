# Read model

This page states what the engine keeps in memory to answer a read, what each
cached answer depends on, and what drops it. Read it before you change a write
path, a query, or anything that remembers a computed value in `src/engine.js`.
`test/read-model-doc.test.mjs` fails when the caches or key parts below differ
from the code. `test/query-sort-cache.test.mjs` runs a series of writes against a
warm engine and compares its sorted and filtered answers with a freshly imported
copy.

## State in memory, SQLite behind it

`weave.state` holds the whole workspace as plain objects: `meta`, `spaces`,
`tables`, `entities` and `automations`. A query filters and sorts those objects
in JavaScript. `src/store.js` loads them when the workspace opens and writes
changes through on `save()`. No read of a record or a table goes to SQLite.

[docs/persistence.md](../persistence.md) owns the write side: marking a changed
record, one save per call, and the reload after another process has written.
Three of its events replace the state object, so they also end every cached
answer: a reload in `maybeRefresh`, a rollback in `#adoptRolledBack`, and an
import.

## The row index

`#rowIndex()` returns one object, `#rows`, that holds the row lookups and the
derived caches together. It is built on first use and rebuilt whenever
`state.entities` is a different object from the one in its `entities` slot.

| Slot | Holds | Kept current by |
| --- | --- | --- |
| `byTable` | Table id to its rows by id, trashed rows included | `#indexRow` and `#unindexRow` |
| `byPublicId` | Table id to its rows by public number, filled on first lookup | Dropped for the table by `#indexRow` and `#unindexRow`, and whole when a save renumbers rows |
| `schema` | The `schemaVersion()` the derived caches were built under | `#derived` |
| `readers` | Table id to the tables that read it through a relation or a space rollup | `#derived`, from `tableReaders` |
| `reach` | Table id to every table its rows can affect, filled on first write | `#forgetDerived`, emptied by `#derived` |
| `cached` | Ids of the tables that have an entry in a keyed cache | `#remember` and `#scaleOf` |

## The derived caches

These are the slots of the same object that `#forgetDerived` clears.

| Slot | Holds | Filled by |
| --- | --- | --- |
| `byKey` | Rows by a field's value, for name references and upsert keys | `#rowsByKey`, then kept current row by row by `#rekeyRow`; also dropped when a save renumbers rows |
| `liveCounts` | Untrashed row count per table, before `#seenRowCounts` narrows the System tables to the rows a viewer can list | `#liveRowCounts` |
| `scales` | The column maximum that a bar, ring or heat display is drawn against | `#scaleOf` |
| `sortKeys` | One value per row for one sort path | `#sortKeys` |
| `sortOrders` | The full sorted row list | `#queryIn`, only for a query with a sort and no filter, search or workspace scope |
| `whereHits` | Ids of the rows that match one filter | `#queryIn` |

`scales`, `sortKeys`, `sortOrders` and `whereHits` hold at most
`DERIVED_CACHE_CAP` (32) entries each. `#remember` drops the oldest entry when a
map is full. A `scales` entry is one number per displayed field, viewer time
zone, day, hidden-space set and role, so a field read from many zones fills the
map like any other.

`#queryIn` reuses these answers before it pages: it takes the rows, applies the
search, the filter and the sort, then cuts the page. Two queries that differ
only in `limit`, `offset` or the fields they ask for share every entry.

`#framed` adds a shorter-lived memo, `#query`, for one read call. It holds
computed values and rollup rows so that a formula shared by many cells runs
once. It ends with the call, so no write has to clear it.

## The history index

`#history()` answers which spaces a space, table, field, view or automation name in the
history has belonged to. It reads the audit log, so it is built once and kept in
`#historyHeld`. It holds names and space ids and nothing about a viewer: each
read asks `#spaceSeen` about the ids for its own viewer.

Two steps make the index. `foldHistory` puts audit entries into a set of facts: the
names, ids and spaces of each entry, with one fact for entries that say the same.
`#historyFrom` then builds the index from all the facts and the current tables,
spaces and workflows, because an old entry without a space is placed by the names
that exist today.

A newer entry of a kind the index reads, which every schema, view, access and
automation change writes, adds only its own fact and runs `#historyFrom` again. A
workflow row that changes runs `#historyFrom` alone. The whole audit log is read
again when the loaded state is replaced (an import, a write from another process, a
write that was taken back) or when an old audit entry is edited.

`historyIndex()` returns the index for the tests, which compare it with a fresh one
after each step of a mixed sequence. No route, command or tool calls it.

## What a cache key holds

`#derivedKey` builds the key for `sortKeys`, `sortOrders`, `whereHits` and
`scales`. Two reads share an entry only when all of these match.

| Part | Why the answer depends on it |
| --- | --- |
| `db.id` | The table. It comes first because `#forgetDerived` reads it back from the key |
| `parts` | The question: the sort path, the filter, the sort list with the trash setting, or the field id |
| `viewerZone` | Dates display in the viewer's time zone |
| `day` | Relative dates such as "yesterday" change at midnight on the server's clock |
| `#today` | Date words in a filter, such as `before today`, turn over at midnight in the reader's zone |
| `#hiddenKey` | The spaces this viewer cannot see, whose records a relation must not reveal |
| `#belowArchitect` | Private user fields read as empty for anyone below architect |
| `#joinedKey` | The other engines of a joined registry: the spaces they hide, the fields they withhold and their schema |

A read that starts to depend on something new, such as the viewer's account,
needs a new part here. Without it the first viewer's answer is served to the
next one. `#hiddenKey` and `#belowArchitect` describe this engine's own spaces
and roles, so `#joinedKey` repeats both for every other engine of a registry
joined through `joinRegistry`, and adds that engine's schema fingerprint. It is
the empty string on an engine that stands alone, which is every engine the
server runs: each workspace keeps its own registry.

## What drops a cached answer

**A record changed.** `#mark(record)` ends in `#forgetDerived(tableId)`. That
call drops `liveCounts`, then every keyed entry for the table and for each table
that can read it. `reach` supplies that list: it starts at the changed table and
follows `readers` until no table is new, so a rollup of a lookup two tables away
is covered. `#mark` also files the record again in `byKey`.

**A record is gone.** After a permanent delete, `#mark(id)` no longer finds a
record or its table, so `#forgetDerived` runs without one and clears everything.

**The schema changed.** `schemaVersion()` fingerprints the settings, spaces,
tables and automations. `save()` discards the old fingerprint. The next
`#derived()` call computes a new one, and when it differs, clears everything and
rebuilds `readers`. Field changes, option order, space access and account names
are all covered this way, with no call of their own. A fingerprint reads one
engine's own state, so a change in another engine of a joined registry, such as
the rename of an account whose name a `Created By` sort reads, moves
`#joinedKey` instead and the next read misses the key (Issue #2030).

**The state was replaced.** `maybeRefresh` and `#adoptRolledBack` call
`#forgetDerived()` with no table. An import swaps `state.entities`, which makes
`#rowIndex` start again.

Two rules follow for a new write path:

1. Call `#mark` after the change, once for each record changed. With the order
   reversed, `byKey` keeps the old value, and a read between the two caches it.
2. Change records through `state.entities` with `#indexRow` or `#unindexRow`
   beside every insert or delete, so that `byTable` agrees.

One rule follows for a new computed field or path: when it reads another table
by some route other than a relation or a space rollup, teach `tableReaders` that
route. `reach` cannot follow a link it does not know.

## Adding a cache

Prefer a cache that proves its own answer. It needs no line in `#mark` and no
entry in the tables above, so a later write path cannot forget it.

- **Check the hit against state.** `#fileHolders` maps a file id to the records
  that held it. `#fileHolder` looks at the live record before it trusts the map,
  and rebuilds the map once on a miss. Use this when a hit is cheap to check.
- **Compare the inputs.** `#wfRules` keeps the compiled workflow rules beside
  the list from `#rulesKey` that they were built from, and compiles again when
  any item differs. Use this when the inputs are few.

Add a slot to `#rows` only when neither works, as with a sort order, where
checking the answer costs as much as computing it. Then:

1. Read the index through `#derived()`, never `#rowIndex()`, so that a schema
   change is noticed first.
2. Build the key with `#derivedKey` and store with `#remember`.
3. Add the slot to the `maps` list in `#forgetDerived` and a row to the table
   above. The gate fails on one without the other.
4. Add the query to `test/query-sort-cache.test.mjs`, so that each write verb is
   checked against a fresh copy.
