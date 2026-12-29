# Retired and relocated elements

The redesign's ledger. Every id frozen in `test/parity.test.js` must either still exist in
`src/ui/app.html` **or** appear here with a decision. An element in neither is a bug, not a
decision — that is what the test says when it fails.

This file exists because the failure mode of a redesign is not "it looks wrong", it is **silent
loss**: a prettier Overzicht that quietly drops the currency chart, the connection check and
Optimism Mode, and nobody notices for two months. `docs/redesign/MIGRATION.md` §3 is the parity table
this ledger answers to.

## Format

One line per id, and the arrow decides which kind it is:

```
- `c-cash` → Posities · Contanten over tijd
- `frown-toggle` → RETIRED: superseded by …, because …
```

**Relocated** — the text after the arrow is where it now lives, section first. The element still
exists under a new id or inside a new panel; say which.

**Retired** — the line starts with `RETIRED:` and carries a reason, not a shrug. "No longer needed"
is not a reason; "the granularity it selected is now the source's own resolution, so the control had
nothing left to choose" is.

A line without an arrow, or a `RETIRED:` line without a reason, fails the test. Both halves are
load-bearing: the arrow is what makes the ledger reviewable, and the reason is what makes a deletion
a decision somebody can disagree with later.

## Relocated

- `products` → Posities · merged into the positions table (US-49, phase 3b). The panel *Winst en
  verlies per product* is gone as a separate card: everything ever traded, closed included, is now
  in `#holdings`, with Dividend and % of bought as columns. Its controls kept their ids and moved to
  that panel's head; `products-note` still carries the unattributed-dividend sentence.

## Retired

- `btn-hide-diag` → RETIRED: superseded by the ✕ top-right of the diagnostics dialog
  (`btn-diag-x`, US-95 variant A — the owner's pick), because the exit belongs where every modal
  puts it and the action row should hold only verbs; *Copy report* stays, and the ✕ closes through
  the same path as Escape and the backdrop, so nothing about how the dialog closes changed — only
  where the reader finds it.

- `products-sort` → RETIRED: superseded by sorting in the column headers themselves (US-87 —
  click a header cycles descending/ascending/natural, with the active column and direction shown
  in the header), because two mechanisms for one question is one too many: the three chips could
  only ever sort on two of the table's thirteen columns, and the header can sort on all of them.
  The default with nothing persisted is unchanged — windowed result, descending — so the view the
  chips showed is the view the table still opens with.

- `ann-view` → RETIRED: superseded by showing both figures at once (US-148 — *My money* and *The
  portfolio* side by side in the same two-figure layout as *Price return vs. total return*, with the
  gap between them stated in the note), because the toggle hid the one fact that makes two return
  figures worth having: how far apart they are. Nothing was removed from the computation —
  `annualisedReturn` has returned both since it was written; the card just stopped choosing for
  the reader.

- `theme-group` → RETIRED: US-167, there is one theme. The app follows the prulwerk.nl house style,
  which has no dark mode and no switch, so the Light / Dark / Auto control has nothing to choose.
