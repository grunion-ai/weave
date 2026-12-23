# decklet, vendored

Pinned copy of [grunion-ai/decklet](https://github.com/grunion-ai/decklet), the slide
engine weave composes decks with. MIT.

| | |
| --- | --- |
| Version | **0.14.0** |
| Commit | **e5da104**: "Deck edits kept across two browsers, restarts and updates (#256)", 2026-12-23 |

The package version moves slower than the build, so **the commit is the pin**. This pin
carries the print fixes weave decks were missing: every PDF page shows its slide fully
built (#232), `bin/pdf.mjs` prints every slide at full size (#234), the PDF button keeps
every row in its stacking order (#235), and save opens a Save dialog named for the deck on
`file://` and none on a web page (#237).

The files keep upstream's layout, verbatim, with no path changes: `bin/create.mjs` and
`bin/validate.mjs`, the `lib/` modules they import, and the files those modules read when
they load (`template.html`, `package.json` for the engine version stamped into each deck,
`SKILL.md` for layout suggestions). `LICENSE` travels with them.

`lib/update/` is the update button both products share (Feature #408). `src/update-check.js`
imports its version check. The page loads `rules.js`, `button.js` and `button.css` from
`public/vendor/update/`, which holds the same bytes: copy the three there with every bump.
`test/update-check.test.mjs` fails when they differ.

Every module imports node builtins only, except `lib/spell.mjs`, which tries `nspell` and
`dictionary-en` by dynamic import and runs without them; weave never asks for spelling, so
vendoring keeps weave's zero-runtime-dependency rule intact. `src/deck.js` and
`src/update-check.js` are the only consumers; nothing here is served to the browser
directly (the composed deck HTML is).

To update: in a decklet checkout at the commit to pin, list the import closure of
`bin/create.mjs` and `bin/validate.mjs`, copy those files and the four above, put the new
commit in the table above, run `node scripts/vendor-lock.mjs --update` after listing any new
file in `security/vendor.lock.json`, and run `node --test test/deck.test.mjs`. The upstream
suite is the engine's own gate, not weave's. Check it (`node --test test/*.test.mjs` in
the decklet checkout) before pinning a commit, and say in the commit message if it is red.
