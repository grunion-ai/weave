# email

A string checked against a pragmatic address pattern on write, rendered as a `mailto:` link.

## Config

`default`.

`required` set to `true` means weave refuses to create a record without a value for this field, and refuses any write that would empty it. `false` or `null` clears it. See **Required fields** in *Making a workspace your own*.

## Usage

`{"Contact": "ada@example.com"}` — `"not-an-email"` is rejected with a 400.

## Gotchas

Format only: no MX lookup, no deliverability check. Empty clears to null.