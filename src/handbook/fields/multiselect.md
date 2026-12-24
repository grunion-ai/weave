# multiselect

Several choices from the same option shape as `select`; stored as an array of ids, rendered as a row of chips.

## Config

Same as `select`: `options`, `default`, `shared`.

`required` set to `true` means weave refuses to create a record without a value for this field, and refuses any write that would empty it. `false` or `null` clears it. See **Required fields** in *Making a workspace your own*.

## Usage

`{"Tags": ["alpha", "stable"]}` — a bare string becomes a one-element array. CSV import splits on `;`.

The picker is a token box: chips live inside the cursor box with the text you are typing, so adding a fourth tag never pushes the field out from under you.

## Gotchas

Order is the order you wrote, not the order of the options list.