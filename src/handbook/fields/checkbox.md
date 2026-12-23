# checkbox

Boolean. Null normalizes to `false`, so a checkbox is never empty.

## Config

`default` — `{ "name": "Done", "type": "checkbox", "config": { "default": false } }`

## Usage

`{"Done": true}`. CSV import accepts `true`, `1`, `yes`, `✓`, `x`.

## In formulas

`if(Done, "✔", "…")`

## Gotchas

`is-empty` never matches a checkbox — `false` is a value, not a hole.

`required` set to `true` means the box must be ticked: weave refuses to create a record with it off, and refuses any write that would untick it. Off is what an untouched box holds, so only a ticked box counts as filled. `false` or `null` clears it. See **Required fields** in *Making a workspace your own*.
