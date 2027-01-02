# attachments

Files on a record. Bytes live in the workspace's sibling `files/` directory; the cell holds their ids.

## Config

**Display inline** (`displayInline` set to `true`) renders the content directly in the record body without its field heading or collapse control. Editors open **Field options** beneath the content to reach settings, source and file controls. The field keeps its identity, permissions and place in the schema. Move it using the existing body order to put it above Fields or elsewhere; enabling inline display does not change its position. Turn it off to restore the standard display. Files without a built-in preview remain visible as file links.

HTML keeps its sandbox and expands to fit its content. Empty inline documents have no reader-facing section. The setting is available in the field editor and through the same config in MCP, REST and CLI.

Image covers remain separate: `preview: "cover"` keeps the native header treatment. The earlier `preview: "intro"` remains supported; use Display inline for new fields.

`multiple` — `true` by default; `false` makes the field hold exactly one file.

`preview` — how the record shows the files: `link` (chips), `inline` (a contact sheet of the files, or the one file in its viewer), `auto` (pictures in the sheet, everything else a chip) or `cover` (the picture above the record; single-file fields only). Unset follows the field: `auto` for many, `inline` for one.

`size` — `small`, `medium` (default) or `large`: the sheet's cell and the viewer's height.

`fit` — `trim` (default) shows the whole file and trims the cell to its shape, so a portrait page stands tall beside a wide screenshot; `fill` makes every cell the same box and crops the file to it. Nothing is ever stretched.

Every path takes a file of up to 10 MB: the field in the browser, the REST attach routes, `weave file attach` and MCP. A larger file is refused by name, with the limit in the message. The browser checks the size before it reads the file, so an oversized pick never leaves the machine, and the attach routes answer an oversized body with `413` and a JSON body whose `limit` gives the limit in bytes. The server keeps two uploads in flight per account and answers a third with `429`, code `rate-limited` and `Retry-After: 60`, so a script that sends many files at once holds no more than two file bodies in the server at a time. The browser sends one file at a time, so it never meets that refusal. A deployment can also cap how much one workspace holds in total: when the operator sets `WEAVE_WORKSPACE_FILE_MAX_MB`, an attach that would take this workspace past that figure is refused with `507` and a message naming what the workspace holds and what it may hold, so one workspace cannot fill a shared volume and stop uploads everywhere else.

Each file you pick or drop shows a tile in the field at once, with its name, a progress bar and **Uploading 40%**, then **Saving** once the browser has sent it and the server is writing it. The field is `aria-busy` while any upload runs. Files in one pick or drop go up one at a time, and each is tried on its own, so one failure never stops the rest. One toast sums up a batch: "3 files uploaded." when all landed, or "2 of 3 files uploaded." with the file that was not saved and why.

An upload that fails stays in the field as a red tile carrying the reason (Over 10 MB, Storage full, Still restarting, Error and the request id, Server error, No connection or Timed out), a Retry button that sends the same file again and a Dismiss button that drops it. A file over the limit gets no Retry, since sending it again cannot help; the toast offers **Choose another file** instead. A full disk gets no Retry either: the server answers `507` with code `storage-full`, and the toast asks you to tell whoever runs your weave. When the hosting edge answers `502` or `503`, which usually means weave is restarting after a deploy, the tile reads **Server restarting** and weave sends the file again after about 2, 5 and 10 seconds before it reports a failure, and reads the row before each new try. If that read is refused too, weave does not send the file again on a guess: it waits for the next try and reads the row again first. When a request times out, the connection drops while the file is being sent, or the answer is any `5xx` other than `507`, weave reads the row again before it reports a failure, since the server may have stored the file before its answer was lost. If a new file with the same name and size is there, weave shows it as saved and does not send the file again. Weave waits up to 5 seconds for that read, whatever the failure, then shows the reason on the tile and sends the next file in the batch; after a dropped connection the reason is **No connection**. A request that opens an upload and gets no answer within 30 seconds reads **Timed out**. Retry reads the row first too, and sends the file only if it is not there. Any other server error names the request id the server logged, so a report can be matched to the log. An error that arrives with no request id, such as an error page from the hosting edge, reads **Server error** and asks you to press Retry. The file input empties after every attempt, so the same file can be picked again. The document editor's upload button and the avatar picker check the same limit and say the same things.

```bash
weave field add Task Files attachments
weave field add Person Headshot attachments --config '{"multiple":false,"preview":"cover"}'
weave field add Issue Evidence attachments --config '{"preview":"inline","size":"small","fit":"fill"}'
```

## Usage

```bash
weave file attach Task#5 --path ./spec.pdf --field Files
weave file read <fileId> --out ./spec.pdf
weave file delete Task#5 <fileId>
```

Renders by its `preview`. A click on a file's chip or sheet cell opens it in a panel beside the record: an image, a PDF, plain text, or an HTML upload live under `GET /api/files/:id?view`, never a download. The panel's arrows step through the field's files, its full-screen button opens the same file full-screen (where ← → step too), and its ✕ or Esc closes it. ⌘-click a chip to open the file in a browser tab instead. The grid cell is a chip too: clicking it opens the row's first viewable file in the panel, whose arrows step through the rest. A file of any other kind stays a download link. A single-file field shows its file in place: an image, a PDF or plain text in a frame whose bottom edge drags. Every HTML file renders in place on the record, in a many-file field and on the loose Files card too, one frame per file, unless the field's preview is `link` or `cover`. The page loads live under `GET /api/files/:id?view`, whose sandbox keeps it off the workspace's origin (its scripts run, its links open a new tab, and it can read nothing of weave's), and the frame takes the page's own height: `?view` adds one script after the doctype that posts the page height to weave, and weave sizes a frame only from its own window's messages. A frame starts at three quarters of the window's height, so a page laid out on the viewport height (`100vh`), such as a slide deck, keeps that height instead of growing without end. The stored bytes are unchanged; `weave file read` and the bare route return the file as uploaded.

In the app, drop files from your desktop onto the field's cell in the grid, or onto its files on the record: the cell lights while files hover it, and every file you let go of uploads into the field. **+ file** on the record picks one or more from a dialog. An upload into a single-file field that already holds a file replaces it; the old file stays in the record's file ledger. The Files card, which holds the files that belong to no field, takes a drop, and on a desktop it carries its own **+ file**; both attach to the record. A file let go anywhere else on the record, on the fields, the description or the body, does nothing, where it used to open in a browser tab. Where a table shows its records as cards, drop a picture on a card to set its cover: it uploads into the table's cover field, a file that is no PNG, JPEG, GIF or WebP is refused, and a table with no cover field offers to add a Photo field, whose first upload reports like any other, with the shared message and Retry.

## A page that asks questions

An HTML page on a record can ask for decisions and keep the answers on the record. It works the same for an HTML file in an attachments field and for an HTML document.

The page lists its questions in one block and marks its buttons:

```html
<script type="application/json" id="weave-questions">
[{"id": "tags", "question": "Due date tags on the shelf", "options": ["Build", "Skip"]}]
</script>
<button type="button" data-weave-question="tags" data-weave-option="Build">Build</button>
<button type="button" data-weave-question="tags" data-weave-option="Skip">Skip</button>
```

An `id` is lowercase letters, digits and dashes. A page asks up to 60 questions of up to 160 characters, each with 1 to 8 options of up to 40 characters. Weave sets `aria-pressed` on the buttons, so style `[aria-pressed="true"]`. A block weave cannot read says why in the bar.

What you press is listed as **Not saved yet** in a bar weave draws under the page, outside the page's sandbox. **Save** keeps every listed answer at once; **Clear** drops them. A pick that replaced another names every earlier one, such as "was Skip". If the Save button moved on your screen, or an answer changed, less than 0.7 seconds before your press, that press is refused and the bar asks you to check and press again. The same holds when you came back to the weave window less than 0.7 seconds before, from another window, another tab or full screen, and when a zoomed view slid. A screen that stood still for half a second refuses one press and not the next, so a page that is always busy can still be answered. Holding a key down counts as one press. The 0.7 seconds run from the moment a change is on your screen, and a save sends what the bar listed when you pressed. Picks you have not saved are lost when you reload the record. After a save, **Undo** takes it back until you leave the record; only the person who saved can undo, and not once someone has answered the same question again. When another person answers a question you hold a pick for, your Save stops, shows their answer beside yours and asks you to press again.

Each answer keeps who, what, when and the SHA-256 of the page it answered. The bar and the record both say when the page changed after that; pick again to answer the new page. Weave notes which version it sent to the frame before any script of the page runs, and a page cannot change that note. A page that was replaced while you had it open takes no answer: the bar says that the new picks were not saved and that earlier answers stand, and it offers **Load the new page**. A page that left its own frame takes no answer either.

A page that asks questions cannot open windows, and in Chrome and Edge it cannot put a video in a window of its own. `window.open` answers `null`, and a `mailto:` link or a form that needs a new window does nothing. Links to `http` and `https` addresses still open in a new tab, unless the page sets its own `<base>`. `GET /api/entities/:id` and `weave_get_entity` return the standing answers under `answers`:

```json
{"field": "Introduction", "ask": "tags", "question": "Due date tags on the shelf", "choice": "Build", "by": "Robin", "at": "2026-12-31T20:10:00.000Z", "page": "<SHA-256>", "current": true}
```

Only a person signed in to weave in a browser can save or undo an answer. A page script, an access token, an app connection and a share link are refused, and `weave_undo` never touches one. A weave with no accounts cannot save answers, since it has no name to keep, and the bar says so. The limits: a program that drives your signed-in browser looks like you. A page can describe an option badly, and it can switch a pick well before you press, so read the bar before you save. The file panel and the full-screen viewer show a page without the bar, and a pick made there is not kept.

Activity lists every save and undo. Answers stay with the record through export, import, backup, duplicate and the trash. **Duplicate** in a record's menu copies the page and its answers, and each copied answer names the record it came from. An import replaces the workspace, so it can add, change or remove answers. When an import over the network leaves a record with other answers than it had here, it marks every answer on that record as brought in by an import. A move to another table carries the answers of a document that moved; files stay behind, and so do their answers.

## Gotchas

Files are not documents. A document is written and rendered; an attachment is stored and handed back. Copying the `.db` on its own drops every attachment — back up `files/` beside it, or take a `weave export`, whose JSON carries the bytes inline and lands them in `files/` again on import. The MCP `weave_export_json` leaves the bytes out unless it is called with `blobs: true`; import that dump into another data directory and each file arrives as a name only. The import result counts the files and lists each one without bytes under `missing`.

A CSV export writes the names of the files. CSV import leaves the column out and lists it under `ignored`.

An HTML file's own edits live in its page storage, not in the file. A page that saves to `localStorage` while weave shows it, such as a deck that autosaves, writes to an in-memory store that weave seeds from the file's saved snapshot and saves back, a moment after each change, to `PUT /api/files/:id/storage` (`{"items": {"key": "value"}}`; `GET` reads it). The next `?view` load, on any device, starts from that snapshot. The file's bytes never change: `weave file read`, an agent or a download gets the page as it was uploaded, without the edits. A file keeps at most 5 MB of page storage; a larger write is refused with a message and the last saved snapshot stays. Open the same file in its own browser tab, through **Open in a browser tab** or the `?view` link, and the page reads that snapshot but cannot write it: nothing is there to save the change, so `localStorage.setItem` is refused the way a full or blocked storage refuses it, and a page that checks its writes can say it is not saving. Edit inside the viewer to keep a change. `sessionStorage` lasts only while the page is open, and IndexedDB is still unavailable to the sandboxed page. Deleting the file deletes its storage. A workspace JSON export leaves page storage out; a backup of the `.db` keeps it.

A file whose bytes are gone keeps its name and is marked `(missing)` in the cell and on the record. Metadata outlives the blob, so weave says which file was lost rather than offering a link that cannot open.

A file attached to the record rather than to this field (`POST /api/entities/<id>/files`, or `weave file attach` with no `--field`) lands in the record's file ledger. The record's **Files** card lists everything in that ledger no attachments field already draws, with the same link and `(missing)` treatment, so a record whose table has no attachments field still reaches its files. The card is a body block like the fields: it sits directly below the fields, above the Deck or Slide preview and the documents, until you drag its grip to move it, and its caret folds it.

A file delete is not undoable.

**Duplicate** in a record's menu gives the copy its own copy of every file in the record's fields, so the copies count toward the storage of the workspace. Files that belong to no field stay behind, and so do documents, except a required one. A linked record that can belong to only one record, such as a subtask, stays with the original. Other links come along.

`required` set to `true` works after the record exists, because a file is uploaded to a record that is already there: the record is created without one, counts as missing until a file is attached, and then cannot lose its last file. `false` or `null` clears it. See **Required fields** in *Making a workspace your own*.
