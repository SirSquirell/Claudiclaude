# What is vendored here, and how to tell it is untouched

MV3's content security policy forbids remote scripts, so the one library this extension uses
is committed rather than fetched. That is the right place for it and also the one place a
modified copy would go unnoticed: a change to `chart.umd.js` is a change to every chart, and
nothing in `src/` would see it. `tools/check-vendor.mjs` runs before the tests and refuses a
file whose sha256 is not the one recorded below (US-141, finding 4).

| File | sha256 |
|---|---|
| `chart.umd.js` | `2812cb8825fdc57469eb2f7bb055e9429244e599920511ee477e828499b632cb` |
| `fonts/plus-jakarta-sans.woff2` | `153fc85b70298beeb1d61a5f723331649e7f23bb77302a66e61cb3e2fbdb5e79` |

The check reads this table, so a new vendored file needs a row here and a row here needs the
file. The licence texts beside them (`chart.js-LICENSE.md`, `fonts/OFL-*.txt`) are not hashed.

## Chart.js 4.4.7 (`chart.umd.js`, MIT)

The hash above is the upstream build's, not merely the committed file's. On 2026-09-06 the
`dist/chart.umd.js` inside two independent copies of the 4.4.7 publication hashed to exactly
that value, and so did the committed file:

- <https://registry.npmjs.org/chart.js/-/chart.js-4.4.7.tgz> (the npm publication)
- <https://github.com/chartjs/Chart.js/releases/download/v4.4.7/chart.js-4.4.7.tgz> (the
  GitHub release asset)

The CDN copies at <https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.7/chart.umd.js> and
<https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.js> serve the same npm publication;
they could not be reached from the session that recorded this, so they are listed as where to
look, not as what was checked.

Upgrading: replace the file, fetch the new version from one of the sources above, hash both,
and put the matching value in the table in the same commit. A row that is updated without a
fetch is a hash of whatever is on disk, which checks nothing.

## Fonts (`fonts/*.woff2`, SIL Open Font License 1.1)

One variable face, latin subset: Plus Jakarta Sans (weights 200 to 800), the same file
prulwerk.nl serves. The hash is of the committed file; there is no stable upstream per-file
digest to compare it with. What the row buys is that a later change to the file is a
deliberate one, made in the same commit as this table.
