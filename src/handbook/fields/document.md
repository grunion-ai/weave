# document

A markdown document that belongs to one record. Every table has one — `Description` — and a table may carry as many more as it needs.

The first one is a **role**, not a name. Rename it to `Notes` and it is still the description: the table points at it by id, so `weave doc set Task#5` without a `--field` still finds it, and the schema descriptor carries `role: "description"`. Delete it and it stays deleted — no migration puts it back.

## Config

**Display inline** (`displayInline` set to `true`) renders the content directly in the record body without its field heading or collapse control. Editors open **Field options** beneath the content to reach settings, source and file controls. The field keeps its identity, permissions and place in the schema. Move it using the existing body order to put it above Fields or elsewhere; enabling inline display does not change its position. Turn it off to restore the standard display.

HTML keeps its sandbox and expands to fit its content. Empty inline documents have no reader-facing section. A page can ask questions and keep the answers on the record: see **A page that asks questions** under *attachments*. The setting is available in the field editor and through the same config in MCP, REST and CLI.

`kind` — `markdown` (the unmarked default), `html`, or `code`.

`fill` — a rule for how the document is written, the same as a text field's: `words`, `parts` and `strict`. A replace through `weave_set_doc`, a create or an update is checked against the whole text; an append is checked too but only ever hints. `{ "fill": { "words": 150, "parts": ["Context", "Ask"] } }`

The table's own description (the text under its name, not this field) has a rule of its own, `describe` on the table. Unless a table sets one, it follows the standard: about 120 words in lines that open `Purpose:`, `Ontology:` and `Relevance:`, plus `States:` naming every workflow state or select option once the table has them. `weave_ontology` lists the tables whose description misses its rule, and `{concept}` shows what each one misses.

```bash
weave field add Task Spec document
weave field add Workflow Script document --config '{"kind":"code"}'
weave field update Task Description --name Notes   # still the description
```

`required` set to `true` means weave refuses to create a record without a value for this field, and refuses any write that would empty it. `false` or `null` clears it. See **Required fields** in *Making a workspace your own*.

## Usage

The description takes a column of its own and previews what it says: the first line, formatted — a heading as its words, bold as bold, never a hash or a pair of asterisks — and the first few lines when you hover it. A document that is not prose is named instead of flattened: `HTML page` (or its own <title>), `JSON model`, `graph diagram`.

Every OTHER document is a column of its own in the grid: a named chip wearing the kind it holds — the declared kind when the field declares one, the sniffed kind otherwise. It hides behind the eye, resizes and reorders like any field. All documents open in full on the entity page and in the dock. While you scroll a long one, the entity header stays at the top and the document's section head (its name, history, copy link and menu) stays under it until the document ends; the next document's head takes its place.

```bash
weave doc set Task#5 --field Spec --content '# Spec'
weave doc append Task#5 --field Spec --file notes.md
weave doc export Task#5 --format pdf --out t5.pdf
```

Every document is addressable as MD, HTML, MMD and PDF at `/e/<id>/doc/<Field>.<fmt>`.

A write over HTTP carries its text under `doc` or `markdown`: `PUT /api/entities/<id>/doc` replaces, `POST` appends, and `field` in the body picks a named document. A body with neither key is a 400. Clearing stays explicit, `{"doc": ""}` over HTTP and `weave doc set --content ''` from the CLI, so leaving the text out is a mistake rather than a blank document.

`POST /api/markdown` renders the `md` in its body to HTML and stores nothing. Its request body is 1 MiB (1,048,576 bytes) at most. A larger body gets a 413 with code `too-large` and `limit: 1048576`, so render a longer text in parts. Stored documents and the other routes keep their own limits.

A replace can carry `base`, the SHA-256 of the text it started from. If the document has changed since, the answer is a 412 that writes nothing and carries the current text and base. Through MCP, a replace with `weave_set_doc`, or a document value in `weave_update_entity`, lands only on the text that agent last read with `weave_get_doc` or `weave_get_entity`, or on an empty document, and a refusal names the current base. Over HTTP a read counts for one MCP session: `initialize` answers an `Mcp-Session-Id` header, and only requests that send it back share reads, so two sessions on one token never write over each other. A request with no session id counts only the reads made in that request. The server forgets those reads when it restarts, so read again before writing. An append needs no base.

## History

Every document keeps its own revisions. A revision is one editing session: writes by the same actor to the same field within ten minutes fold into one, so a pause is not a snapshot and a keystroke log never builds up. Identical text records nothing. Two hundred revisions are kept per document, oldest trimmed; the trash keeps them, a purge drops them with the record.

**Activity** opens the record's Activity in the context pane, the next card in the pane row: right of the record on the full page, right of the entity pane in the peek. On a desktop it is the first row of the eye popover in the record's header, under **This record**, and the eye stays lit while the pane is open; on a phone it is a row of the record's ⋮ menu. Drag the gutter before it to resize it (double-click resets it to 340 px); the URL carries `side=activity`, so a reload or a shared link reopens it, and Esc closes it before the entity pane. Clear the row to close it. It lists every document's revisions and every field and state change, newest first under Today, Yesterday and a date. A chip per document narrows the list to that document's versions; the chips stay on one line, and the ones that do not fit wait under **More**. A long value wraps inside its row. Hover a row for its action; select it for **Restore** (a revision) or **Revert** (a field; **Clear value** when the field was empty before the change), and for a revision a picker to compare it with any other version of the same document. The selected change shows read-only where it lives, a document's diff in place of its editor and a field change as a card at the top. A restore is an ordinary edit (undoable) and never overwrites what it replaces: both texts stay in the list. Its record reads "Description restored from" and the time of the version it brought back, and its own activity entry reads "Description restored to the version from …" with who wrote that version; an agent reads the same as `restoredFrom` (the revision's seq) on the revision and `restoredFrom`, `restoredAt`, `restoredBy` on the entry. Every action toasts with **Undo**, which steps back that action only.

Comments are off in the app until their redesign: a record shows no comment card or comment box, and the Activity panel lists no comments. Comments written through the API, MCP or an automation's add-comment action are still stored, returned with the record by `GET /api/entities/:id`, and listed as comment-added entries in the Activity table.

```bash
weave doc-revisions Task#5 --field Spec          # newest first: seq, at, actor, len
weave doc-revisions Task#5 --field Spec --seq 41 # that revision's text
weave doc-restore Task#5 --field Spec --seq 41   # write it back
```

Agents reach the same three through `weave_doc_revisions` / `weave_doc_restore` and `GET /api/entities/<id>/doc/revisions?field=`, `GET …/doc/revisions/<seq>`, `POST …/doc/revisions/<seq>/restore`. Revisions live beside the entity, not inside it: an export carries the current text only.

## What a document can hold

Headings that fold, tables, task lists, code blocks that detect their own language, mermaid diagrams, KaTeX math including chemistry, raw HTML, `[[…]]` chips that link to any entity, table or space, and `:name:` icons drawn from the set. See the **Document formatting** guide for the whole surface.

## Gotchas

The editor renders as you type — there is no edit mode and no save button. A document written by an automation lands the same way a person's typing does.

When a save is refused, or the tab closes before a long document gets out, the typing is written to this browser and offered back the next time you open the record: **Restore draft** puts it in the editor and saves it, **Discard draft** throws it away. The draft sits in that browser alone, so another device sees only what the server took.