# text

Free-form single-line string. Every table is born with one: `Name`, the entity's identity and its link text everywhere. It can be renamed (Title, Subject, Invoice #) and it can become a **formula** — a computed name that follows its inputs; it cannot be deleted, because a record needs an identity. The record term (what one record is called) lives on it too.

## Config

`default` — the value a new record starts with. `{ "name": "Title", "type": "text", "config": { "default": "Untitled" } }`

`fill` — a rule for how the value is written, checked on every agent write: `words` (a target such as `40`, read as 75 to 125 percent of it, or a `[min, max]` range), `parts` (labels such as `["Why", "Next step"]`, each opening a line as `Why: ...`) and `strict`. A write that misses the rule lands and answers `hints`; with `strict: true` an agent's write over MCP is refused and names what is missing. `null` clears it, and a retype to another type drops it. `{ "name": "Why", "type": "text", "config": { "fill": { "words": [5, 30], "strict": true } } }`

`literal` — `true` paints the characters as typed. A text cell normally dresses inline markdown (`**bold**` reads bold, `\`code\`` reads as code); a column that HOLDS syntax — a regex, a glob, a format string, the Showcase's Syntax column — opts out with `{ "literal": true }`, from the field dialog's **Literal** box or `--config '{"literal":true}'`.

`required` set to `true` means weave refuses to create a record without a value for this field, and refuses any write that would empty it. `false` or `null` clears it. See **Required fields** in *Making a workspace your own*.

## Usage

```bash
weave create Task "Ship the release"
weave field add Task Owner text --config '{"default":"unassigned"}'
```

Inline-editable in every view. The `Name` field feeds full-text search.

## In formulas

`concat(Name, " — ", Owner)` · `upper(Code)` · `empty(Notes)`

## Migrations

A text column can become `number`, `key`, `url`, `email`, `select`, `multiselect` or `date` in place, values coerced as they move. Anything else means a new column — the engine refuses a migration that would have to invent data.

## Gotchas

Empty string normalizes to null. `Name` cannot be renamed or deleted.