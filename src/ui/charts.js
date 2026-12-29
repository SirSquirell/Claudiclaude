/**
 * Chart builders. Chart.js is loaded as a UMD global from vendor/ (SPEC §3:
 * "bundled locally, MV3 CSP forbids remote scripts").
 *
 * Design rules applied throughout:
 *  - one y-axis per chart, always. Where a period figure and a running total
 *    both matter they get two charts, never two scales on one plot.
 *  - hairline grid, no dashes, no point markers on dense series.
 *  - a legend whenever there are two or more series; single-series charts are
 *    named by their title instead.
 *  - gains and losses use the blue/red diverging pair, and the zero baseline
 *    already carries the sign, so colour is never the only channel.
 */

import { t as tr } from './i18n.js';
import { describeBars, describeParts, describeSeries } from '../lib/describe.js';
import { alpha, fmtEur, fmtEurCents, fmtSigned, getAnonymize } from './theme.js';
import { drawMark } from './brand.js';
import { WATERMARK } from '../lib/config.js';
import { daysBetween, formatDay } from '../lib/dates.js';

const { Chart } = globalThis;

/**
 * Axis labels for a daily series. The labels themselves stay ISO so tooltips
 * and lookups are unambiguous; only the *tick* is abbreviated, and how far it
 * abbreviates depends on how much time is on screen. Without this, a five-year
 * range renders "17 sep 2021" nine times and they collide.
 */
function dayTickFormatter(days) {
  const span = days.length > 1 ? daysBetween(days[0], days.at(-1)) : 1;
  const style = span > 400 ? { month: 'short', year: '2-digit' } : { day: 'numeric', month: 'short' };
  const fmt = new Intl.DateTimeFormat('nl-NL', { ...style, timeZone: 'UTC' });
  return (_value, index) => {
    const iso = days[index];
    return iso ? fmt.format(new Date(`${iso}T00:00:00Z`)) : '';
  };
}

/** Shared axis/tooltip chrome. */
function baseOptions(t) {
  // Canvas text is not reached by the stylesheet, so the face is handed over.
  Chart.defaults.font.family = t.font;
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    // The top padding carries the watermark. Reserved rather than borrowed:
    // the mark is drawn above the plot precisely so it never sits on the data,
    // and that only holds if the space is really there.
    layout: { padding: { top: WATERMARK.height + 6, right: 4 } },
    plugins: {
      asteriaWatermark: { ink: t.brandInk, accent: t.brandAccent },
      legend: {
        display: false,
        position: 'bottom',
        align: 'start',
        labels: {
          color: t.textSecondary,
          boxWidth: 10,
          boxHeight: 10,
          usePointStyle: true,
          pointStyle: 'rectRounded',
          padding: 14,
          font: { size: 12 },
        },
      },
      tooltip: {
        backgroundColor: t.surface,
        titleColor: t.text,
        bodyColor: t.textSecondary,
        borderColor: t.axis,
        borderWidth: 1,
        padding: 10,
        cornerRadius: 10,
        displayColors: true,
        boxWidth: 8,
        boxHeight: 8,
        usePointStyle: true,
      },
    },
    scales: {
      x: {
        grid: { display: false },
        border: { color: t.axis },
        ticks: {
          color: t.muted,
          maxRotation: 0,
          autoSkip: true,
          autoSkipPadding: 10,
          maxTicksLimit: 7,
          font: { size: 11 },
        },
      },
      y: {
        grid: { color: t.grid, drawTicks: false },
        border: { display: false },
        ticks: {
          color: t.muted,
          padding: 8,
          font: { size: 11 },
          callback: (v) => fmtEur(v),
          /**
           * The money axis goes away entirely while amounts are hidden.
           *
           * `fmtEur` already masks, so leaving it on would draw `€ •••` five
           * times down the side of every chart — a column of identical
           * placeholders that costs width and says nothing. The shape of the
           * series is what the reader is looking at in that mode, and the shape
           * does not need the scale. Axes measured in percent or in months keep
           * their labels; they are not amounts (`monthCompareChart` restores
           * this flag for its `returnPct` metric).
           */
          display: !getAnonymize(),
        },
      },
    },
  };
}

/**
 * Vertical crosshair on hover. Chart.js draws a tooltip but no rule; on a
 * five-year daily series the rule is what lets you line a date up with the axis.
 */
const crosshair = {
  id: 'crosshair',
  afterDatasetsDraw(chart, _args, opts) {
    const active = chart.tooltip?.getActiveElements?.() ?? [];
    if (!active.length) return;
    const x = active[0].element.x;
    const { top, bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = opts.color ?? '#888';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, bottom);
    ctx.stroke();
    ctx.restore();
  },
};

/**
 * Little ticks along the baseline on days money moved in or out of the account.
 * SPEC §3.2: "a marker on days with an external cashflow" — without them the
 * value chart's jumps look like performance.
 */
const cashflowMarkers = {
  id: 'cashflowMarkers',
  afterDatasetsDraw(chart, _args, opts) {
    const marks = opts?.marks;
    if (!marks?.length) return;
    const xScale = chart.scales.x;
    const { bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    for (const m of marks) {
      const x = xScale.getPixelForValue(m.index);
      if (!Number.isFinite(x) || x < chart.chartArea.left || x > chart.chartArea.right) continue;
      ctx.fillStyle = m.amount >= 0 ? opts.inColor : opts.outColor;
      ctx.beginPath();
      // Up triangle for money in, down triangle for money out.
      if (m.amount >= 0) {
        ctx.moveTo(x, bottom - 7);
        ctx.lineTo(x - 3.5, bottom - 1);
        ctx.lineTo(x + 3.5, bottom - 1);
      } else {
        ctx.moveTo(x, bottom - 1);
        ctx.lineTo(x - 3.5, bottom - 7);
        ctx.lineTo(x + 3.5, bottom - 7);
      }
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  },
};

/**
 * What a drag across the value chart is currently selecting.
 *
 * Without this the drag worked and showed nothing: `pointerdown` recorded an
 * anchor, `pointerup` applied a range, and in between there was no
 * `pointermove` at all — so you picked the two ends of a fortnight by guessing
 * where they were. Every stock chart people have used draws the selection while
 * the mouse is down, and its absence read as the feature being broken.
 *
 * The readout deliberately reports the **result** over the span and not the
 * change in value, and says which it is. This is the value chart: a deposit
 * inside the selection raises its end without anything being earned, so
 * "+€10 000" across a fortnight you paid €10 000 into is the exact error this
 * project exists to avoid, printed in a tooltip.
 */
const dragSelection = {
  id: 'dragSelection',
  afterDatasetsDraw(chart, _args, opts) {
    // Read off the chart instance, not out of plugin options. Chart.js resolves
    // and **caches** plugin options, so mutating a nested field between renders
    // does not reach the hook — it fired on every frame of a drag and read a
    // stale `null`, which looks exactly like a plugin that was never registered.
    // Everything that does not change per frame still comes from `opts`.
    const sel = chart.$dragSelection;
    if (!sel || sel.a == null || sel.b == null) return;
    const days = opts.days ?? [];
    /**
     * US-55/US-63: the edges arrive as **fractional** day indices while a spring
     * is settling, so the band is drawn at the exact position and the readout is
     * rounded to the day it will land on. Two different roundings on purpose —
     * quantising the band to whole days would make a smooth settle visibly step,
     * and interpolating the readout would print a value between two days, which
     * is the thing this project does not do.
     */
    const [rawLo, rawHi] = sel.a <= sel.b ? [sel.a, sel.b] : [sel.b, sel.a];
    const clampIdx = (v) => Math.min(days.length - 1, Math.max(0, Math.round(v)));
    const lo = clampIdx(rawLo);
    const hi = clampIdx(rawHi);
    if (!days[lo] || !days[hi]) return;

    const scale = chart.scales.x;
    const { top, bottom, left, right } = chart.chartArea;
    const x1 = Math.min(Math.max(left, scale.getPixelForValue(rawLo)), right);
    const x2 = Math.min(Math.max(left, scale.getPixelForValue(rawHi)), right);
    const ctx = chart.ctx;

    ctx.save();
    ctx.fillStyle = opts.fill;
    ctx.fillRect(x1, top, Math.max(1, x2 - x1), bottom - top);
    ctx.strokeStyle = opts.edge;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 3]);
    for (const px of [x1, x2]) {
      ctx.beginPath();
      ctx.moveTo(Math.round(px) + 0.5, top);
      ctx.lineTo(Math.round(px) + 0.5, bottom);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const span = daysBetween(days[lo], days[hi]) + 1;
    let result = 0;
    for (let i = lo; i <= hi; i++) result += opts.pnl?.[i] ?? 0;
    const lines = [
      `${formatDay(days[lo])} — ${formatDay(days[hi])}`,
      `${span} day${span === 1 ? '' : 's'} · result ${fmtSigned(result)} · deposits excluded`,
    ];

    ctx.font = `12px ${Chart.defaults.font.family}`;
    const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 16;
    const height = 38;
    // Anchored to the band, then clamped inside the plot so it never runs off
    // the edge when you drag to the very start or the very end.
    const bx = Math.min(Math.max(left, (x1 + x2) / 2 - width / 2), right - width);
    ctx.fillStyle = opts.labelFill;
    ctx.strokeStyle = opts.muted;
    ctx.beginPath();
    ctx.rect(bx, top + 6, width, height);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = opts.text;
    ctx.textBaseline = 'top';
    ctx.fillText(lines[0], bx + 8, top + 12);
    ctx.fillStyle = opts.muted;
    ctx.fillText(lines[1], bx + 8, top + 26);
    ctx.restore();
  },
};

/**
 * Small ticks along the top of the plot on days the account traded.
 *
 * The chart already marks the days money went **in or out** and marks nothing
 * for the days a decision was made — which is the question people actually ask
 * of this line: where did I buy this. Drawn at the top rather than the baseline
 * so it cannot be confused with the deposit triangles, which mean something
 * else entirely and live at the bottom.
 *
 * Deliberately not coloured by profit. A buy is not good or bad on the day it
 * happens, and tinting it green or red would be the chart claiming to know
 * something it does not.
 */
const tradeMarkers = {
  id: 'tradeMarkers',
  afterDatasetsDraw(chart, _args, opts) {
    const marks = opts?.marks;
    if (!marks?.length) return;
    const xScale = chart.scales.x;
    const { top, left, right } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.strokeStyle = opts.color;
    ctx.lineWidth = 2;
    for (const m of marks) {
      const x = xScale.getPixelForValue(m.index);
      if (!Number.isFinite(x) || x < left || x > right) continue;
      ctx.beginPath();
      ctx.moveTo(x, top + 1);
      ctx.lineTo(x, top + (m.sells && !m.buys ? 5 : 8));
      ctx.stroke();
    }
    ctx.restore();
  },
};

/**
 * US-48 — the Asteria mark, behind every chart.
 *
 * Registered globally rather than per chart, so a chart added later carries it
 * without anyone remembering to opt in — the same reasoning as US-46's masking
 * living in the formatters: the default has to be the safe one.
 *
 * ## Two decisions, both measured rather than chosen by eye
 *
 * **It is drawn in the padding, never under the plot area.** CLAUDE.md's chart
 * rules describe a palette validated against a specific surface, and note that
 * slots 3–5 are already below 3:1 on the light one. A tint laid under the series
 * changes that surface and the validation stops being a validation. And a
 * spark drawn inside the plot beside a series line does not read as a
 * watermark; it reads as a data point.
 *
 * Drawing it in the top-left padding is where the request put it anyway, and it
 * removes the problem instead of managing it.
 *
 * **`beforeDraw`, into the canvas, not a CSS background.** A CSS layer behind a
 * transparent canvas looks identical on screen and is absent from every image
 * the canvas produces — which is the whole point of a watermark on something
 * shared (US-47).
 *
 * The mark, not the lockup: the brand floor for the lockup is 24 px and the
 * wordmark comes off below it, so no text is rasterised and nothing here needs
 * a font.
 */
const watermark = {
  id: 'asteriaWatermark',
  beforeDraw(chart, _args, opts) {
    if (opts?.enabled === false) return;
    const { ink, accent } = opts ?? {};
    if (!ink || !accent) return;

    const area = chart.chartArea;
    if (!area) return;
    const height = opts.height ?? WATERMARK.height;
    // A chart too small or with no padding gets none: half a mark is worse
    // than no mark.
    if (area.top < height || chart.width < height * 6) return;

    drawMark(chart.ctx, {
      // Left edge of the *plot*, not of the canvas. At the canvas edge the mark
      // lands on top of the highest y-axis tick label, which is the one place
      // in the padding that is not actually empty.
      x: area.left + WATERMARK.inset,
      y: Math.max(0, area.top - height - 1),
      height,
      ink,
      accent,
      opacity: opts.opacity ?? WATERMARK.opacity,
    });
  },
};

/**
 * US-71 — the canvas says what it is, to whoever cannot see it.
 *
 * A plugin rather than thirteen lines in `app.js`, because the description has
 * to be written by whoever holds the data, and that is the builder. It runs
 * after the chart initialises and after every update, so a summary follows a
 * range change without anything having to remember to refresh it.
 *
 * `role="img"` and a plain label: a canvas with no role is an unlabelled
 * graphic, which is why a screen reader announced nothing at all. Deliberately
 * **not** `aria-live` — this is a description of a static picture, not an
 * announcement, and making it live means it shouts on every range change.
 *
 * A builder that supplies no text still gets the role and a generic label, so a
 * chart is never silently unlabelled; a test names the builder that did it.
 */
const a11yLabel = {
  id: 'a11yLabel',
  afterRender(chart, _args, opts) {
    const el = chart.canvas;
    if (!el) return;
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', opts?.text || 'Chart');
  },
};

/**
 * US-72 — where the line ends, without hovering for it.
 *
 * *Where does it end* is the question most people ask a line, and on three
 * charts it lived only in the tooltip — which means it lived nowhere for anyone
 * on a touch screen, and nowhere at all for anyone reading a screenshot.
 *
 * **One label, not a series of them.** A number beside every point is the
 * anti-pattern this replaces; the endpoint is the one point that earns a direct
 * label. The value chart is deliberately not in the list — the KPI tile directly
 * above it already carries that figure, and saying it twice is noise.
 *
 * The text wears the text token rather than the series colour: the dot beside it
 * carries the identity, and coloured text on a chart surface is a contrast
 * problem the palette check would have to re-answer for every series.
 */
const endLabel = {
  id: 'endLabel',
  afterDatasetsDraw(chart, _args, opts) {
    if (!opts?.format) return;
    const meta = chart.getDatasetMeta(opts.dataset ?? 0);
    const points = meta?.data ?? [];
    if (points.length < 2) return;
    const last = points[points.length - 1];
    const raw = chart.data.datasets[opts.dataset ?? 0]?.data?.[points.length - 1];
    if (!Number.isFinite(typeof raw === 'object' ? raw?.y : raw)) return;

    const text = opts.format(typeof raw === 'object' ? raw.y : raw);
    const { left, right, top, bottom } = chart.chartArea;
    const ctx = chart.ctx;
    ctx.save();
    ctx.fillStyle = opts.dot ?? '#888';
    ctx.beginPath();
    ctx.arc(last.x, last.y, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = `600 12px ${Chart.defaults.font.family}`;
    ctx.fillStyle = opts.text ?? '#000';
    ctx.textBaseline = 'middle';
    /**
     * Clamped inside the plot, the way the drag readout already is. A label that
     * runs off the right edge is the failure this shape has by default: the
     * point it belongs to is *at* that edge.
     */
    const width = ctx.measureText(text).width;
    const x = Math.min(last.x + 8, right - width - 2);
    const y = Math.min(Math.max(top + 8, last.y), bottom - 8);
    // A backing plate, because the label lands on top of the line it describes.
    ctx.globalAlpha = 0.82;
    ctx.fillStyle = opts.plate ?? '#fff';
    ctx.fillRect(x - 4, y - 9, width + 8, 18);
    ctx.globalAlpha = 1;
    ctx.fillStyle = opts.text ?? '#000';
    ctx.fillText(text, x, y);
    ctx.restore();
  },
};

Chart.register(a11yLabel, endLabel, crosshair, cashflowMarkers, dragSelection, tradeMarkers, watermark);

/**
 * Stride-sample a set of parallel arrays down to at most `max` points, always
 * keeping the first and last. Only used on the stacked chart, where seven
 * series × two thousand days is a lot of geometry for no extra information.
 */
function downsample(labels, seriesList, max) {
  const n = labels.length;
  if (n <= max) return { labels, seriesList };
  const stride = Math.ceil(n / max);
  const keep = [];
  for (let i = 0; i < n; i += stride) keep.push(i);
  if (keep.at(-1) !== n - 1) keep.push(n - 1);
  return {
    labels: keep.map((i) => labels[i]),
    seriesList: seriesList.map((s) => keep.map((i) => s[i])),
  };
}

// ---------------------------------------------------------------------------
// 1. Portfolio value including cash
// ---------------------------------------------------------------------------

/**
 * US-62 — the readout under the pointer, and what it is allowed to claim.
 *
 * The crosshair and the readout were already here: Chart.js's `index` mode with
 * `intersect: false` snaps to the nearest **data point**, so the figure is always
 * a day the series actually holds and never a number between two days. That is
 * the story's first trap answered by the interaction layer rather than by code,
 * and it is why this story added a line rather than a subsystem.
 *
 * What was missing is the honesty marker. A day with no quote is valued at the
 * last price the instrument traded at — the holdings row says `est.` about
 * exactly this, and the chart, which is where the number is actually read, said
 * nothing. `estimated` is per *drawn point*, so at Week or Month it is true when
 * anything inside that bucket was estimated.
 */
export const estimatedNote = (flags, i) => (flags?.[i] ? tr('No quote that day — held at the last price it traded at.') : null);

export function valueChart(ctx, { days, value, positionsValue, netExternal, pnl, trades, estimated, includeCash }, t) {
  const series = includeCash ? value : positionsValue;
  const marks = [];
  for (let i = 0; i < days.length; i++) {
    if (Math.abs(netExternal[i]) > 0.005) marks.push({ index: i, amount: netExternal[i] });
  }

  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: describeSeries({
      title: tr(includeCash ? 'Portfolio value including cash' : 'Value of the positions'),
      days,
      values: series,
      fmt: fmtEurCents,
      estimated,
    }),
  };
  opts.plugins.crosshair = { color: t.axis };
  opts.plugins.cashflowMarkers = { marks, inColor: t.pos, outColor: t.neg };
  opts.plugins.tradeMarkers = { marks: trades ?? [], color: t.muted };
  const tradeByIndex = new Map((trades ?? []).map((e) => [e.index, e]));
  // `active` is written by the drag handler between renders; everything else is
  // fixed at build time so the plugin needs no access to app state.
  // Keyed off the *text* colour rather than the axis or grid colour. Those are
  // deliberately near-invisible hairlines — a 14% wash of one lands at
  // rgba(195,194,183,0.14) on a white surface, which is nothing at all. The
  // text colour is the one token guaranteed to contrast with the surface in
  // both themes, so a scrim built from it is visible light-on-dark and
  // dark-on-light without naming either.
  opts.plugins.dragSelection = {
    days,
    pnl: pnl ?? [],
    fill: alpha(t.text, 0.1),
    edge: t.text,
    labelFill: t.surface,
    text: t.text,
    muted: t.textSecondary,
  };
  opts.plugins.tooltip.callbacks = {
    title: (items) => formatDay(days[items[0].dataIndex]),
    label: (item) => tr('Value: {v}', { v: fmtEurCents(item.parsed.y) }),
    afterBody: (items) => {
      const i = items[0].dataIndex;
      const lines = [];
      if (i > 0) lines.push(tr('Day change: {v}', { v: fmtSigned(series[i] - series[i - 1]) }));
      if (Math.abs(netExternal[i]) > 0.005) {
        lines.push(tr(netExternal[i] > 0 ? 'Deposit: {v}' : 'Withdrawal: {v}', { v: fmtSigned(netExternal[i]) }));
      }
      const est = estimatedNote(estimated, i);
      if (est) lines.push(est);
      const traded = tradeByIndex.get(i);
      if (traded) {
        const what = [
          // Singular and plural are separate keys rather than an English `s`
          // glued on: Dutch does not form its plural the same way, and a
          // dictionary keyed on the finished phrase cannot fix a word built
          // out of pieces.
          traded.buys ? tr(traded.buys === 1 ? '{n} buy' : '{n} buys', { n: traded.buys }) : null,
          traded.sells ? tr(traded.sells === 1 ? '{n} sell' : '{n} sells', { n: traded.sells }) : null,
        ].filter(Boolean).join(', ');
        const who = traded.names.join(', ') + (traded.more ? tr(' +{n} more', { n: traded.more }) : '');
        lines.push(tr('Traded: {what}', { what }) + (who ? ` — ${who}` : ''));
      }
      return lines;
    },
  };

  opts.scales.x.ticks.callback = dayTickFormatter(days);

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: days,
      datasets: [
        {
          data: series,
          borderColor: t.series[0],
          backgroundColor: alpha(t.series[0], 0.12),
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          pointHoverBorderColor: t.surface,
          pointHoverBorderWidth: 2,
          pointHoverBackgroundColor: t.series[0],
          fill: 'origin',
          tension: 0,
        },
      ],
    },
    options: opts,
  });
}

// ---------------------------------------------------------------------------
// 2. Result per period (diverging bars)
// ---------------------------------------------------------------------------

export function pnlChart(ctx, { labels, pnl, starts }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = { text: describeBars({ title: tr('Result per period'), labels: starts ?? labels, values: pnl, fmt: fmtSigned }) };
  opts.interaction = { mode: 'index', intersect: false };
  opts.plugins.tooltip.callbacks = {
    title: (items) => starts[items[0].dataIndex] ?? labels[items[0].dataIndex],
    label: (item) => tr(item.parsed.y >= 0 ? 'Gain: {v}' : 'Loss: {v}', { v: fmtSigned(item.parsed.y) }),
  };
  opts.scales.y.grid.color = (c) => (c.tick.value === 0 ? t.axis : t.grid);

  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          data: pnl,
          backgroundColor: pnl.map((v) => (v >= 0 ? alpha(t.pos, 0.85) : alpha(t.neg, 0.85))),
          borderRadius: 4,
          borderSkipped: 'middle',
          // A 2px surface gap between neighbouring bars instead of a stroke.
          borderColor: t.surface,
          borderWidth: { top: 0, bottom: 0, left: 1, right: 1 },
          maxBarThickness: 42,
        },
      ],
    },
    options: opts,
  });
}

// ---------------------------------------------------------------------------
// 3. Cumulative result — its own chart, so nothing needs a second y-axis
// ---------------------------------------------------------------------------

export function cumulativeChart(ctx, { labels, cumulative, starts, estimated }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: describeSeries({ title: tr('Result, added up'), days: starts ?? labels, values: cumulative, fmt: fmtSigned, estimated }),
  };
  opts.plugins.endLabel = { format: fmtSigned, dot: t.series[0], text: t.text, plate: t.surface };
  opts.plugins.crosshair = { color: t.axis };
  opts.plugins.tooltip.callbacks = {
    title: (items) => starts[items[0].dataIndex] ?? labels[items[0].dataIndex],
    label: (item) => tr('Cumulative: {v}', { v: fmtSigned(item.parsed.y) }),
    afterBody: (items) => [estimatedNote(estimated, items[0].dataIndex)].filter(Boolean),
  };
  opts.scales.y.grid.color = (c) => (c.tick.value === 0 ? t.axis : t.grid);

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        {
          data: cumulative,
          borderColor: t.series[0],
          backgroundColor: alpha(t.series[0], 0.1),
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          fill: 'origin',
        },
      ],
    },
    options: opts,
  });
}

// ---------------------------------------------------------------------------
// 4. Build-up of the portfolio: stacked value per holding, plus cash
// ---------------------------------------------------------------------------

export function compositionChart(ctx, composition, t, colours) {
  // The stack read at its final day: what the portfolio is made of *now*, which
  // is the question a part-of-whole chart answers however many days it draws.
  const a11yParts = composition.layers.map((l) => ({ name: l.label, value: l.values.at(-1) ?? 0 }));
  // `sampledDays` are the ISO days that survived downsampling; the tooltip
  // titles come from these, not from an index arithmetic guess.
  const { labels: sampledDays, seriesList } = downsample(
    composition.days,
    composition.layers.map((l) => l.values),
    500,
  );

  // Resolved by the caller, once, so the stacked chart, the holdings table and
  // the share ring cannot drift apart. A hue belongs to an instrument, not to
  // its position in this particular window's ranking.
  const colorFor = (layer, i) => {
    if (layer.key === '__cash__') return t.cash;
    return colours?.[i] ?? t.series[i % t.series.length];
  };

  const datasets = composition.layers.map((layer, i) => ({
    label: layer.label,
    data: seriesList[i],
    backgroundColor: alpha(colorFor(layer, i), 0.85),
    borderColor: t.surface,
    // A 2px surface gap between stacked bands, rather than an outline.
    borderWidth: 1,
    pointRadius: 0,
    pointHoverRadius: 0,
    fill: true,
    tension: 0,
  }));

  const opts = baseOptions(t);
  opts.plugins.legend.display = true;
  opts.plugins.crosshair = { color: t.axis };
  opts.scales.y.stacked = true;
  opts.scales.x.stacked = true;
  opts.scales.x.ticks.callback = dayTickFormatter(sampledDays);
  opts.plugins.tooltip.callbacks = {
    title: (items) => formatDay(sampledDays[items[0].dataIndex]),
    label: (item) => `${item.dataset.label}: ${fmtEurCents(item.parsed.y)}`,
    footer: (items) => tr('Total: {v}', { v: fmtEurCents(items.reduce((a, i) => a + i.parsed.y, 0)) }),
  };
  opts.plugins.tooltip.itemSort = (a, b) => b.parsed.y - a.parsed.y;

  opts.plugins.a11yLabel = {
    text: describeParts({ title: tr('What the portfolio is made of'), parts: a11yParts, fmt: fmtEurCents, max: 7 }),
  };

  return new Chart(ctx, { type: 'line', data: { labels: sampledDays, datasets }, options: opts });
}

// ---------------------------------------------------------------------------
// 5. Money paid in vs what it is worth — two series, one euro axis
// ---------------------------------------------------------------------------

export function investedVsValueChart(ctx, { days, value, cumulativeDeposited }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: `${describeSeries({ title: tr('Portfolio value'), days, values: value, fmt: fmtEurCents })} `
      + describeSeries({ title: tr('Money paid in (net)'), days, values: cumulativeDeposited, fmt: fmtEurCents }),
  };
  // The value line, not the paid-in one: two labels on top of each other at the
  // right edge is the collision this story's third trap is about.
  opts.plugins.endLabel = { format: fmtEurCents, dot: t.series[0], text: t.text, plate: t.surface };
  opts.plugins.legend.display = true;
  opts.plugins.crosshair = { color: t.axis };
  opts.scales.x.ticks.callback = dayTickFormatter(days);
  opts.plugins.tooltip.callbacks = {
    title: (items) => formatDay(days[items[0].dataIndex]),
    label: (item) => `${item.dataset.label}: ${fmtEurCents(item.parsed.y)}`,
    footer: (items) => {
      const i = items[0].dataIndex;
      const gap = value[i] - cumulativeDeposited[i];
      return tr('Growth: {v}', { v: fmtSigned(gap) });
    },
  };

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: days,
      datasets: [
        {
          label: tr('Portfolio value'),
          data: value,
          borderColor: t.series[0],
          backgroundColor: alpha(t.series[0], 0.1),
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          fill: '+1', // shade the gap between value and money paid in
        },
        {
          label: tr('Money paid in (net)'),
          data: cumulativeDeposited,
          borderColor: t.series[1],
          backgroundColor: 'transparent',
          borderWidth: 2,
          pointRadius: 0,
          pointHoverRadius: 4,
          fill: false,
        },
      ],
    },
    options: opts,
  });
}

// ---------------------------------------------------------------------------
// 6. Deposits and withdrawals per month
// ---------------------------------------------------------------------------

export function depositChart(ctx, { labels, amounts }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = { text: describeBars({ title: tr('Money in and out'), labels, values: amounts, fmt: fmtSigned }) };
  opts.plugins.tooltip.callbacks = {
    label: (item) => tr(item.parsed.y >= 0 ? 'Paid in: {v}' : 'Taken out: {v}', { v: fmtSigned(item.parsed.y) }),
  };
  opts.scales.y.grid.color = (c) => (c.tick.value === 0 ? t.axis : t.grid);

  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          data: amounts,
          backgroundColor: amounts.map((v) => (v >= 0 ? alpha(t.pos, 0.85) : alpha(t.neg, 0.85))),
          borderRadius: 4,
          borderSkipped: 'middle',
          borderColor: t.surface,
          borderWidth: { top: 0, bottom: 0, left: 1, right: 1 },
          maxBarThickness: 28,
        },
      ],
    },
    options: opts,
  });
}

// ---------------------------------------------------------------------------
// 7. Dividend per month — net received, with withholding tax stacked below
// ---------------------------------------------------------------------------

export function dividendChart(ctx, rows, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: describeBars({ title: tr('Dividend per month'), labels: rows.map((x) => x.month), values: rows.map((x) => x.net), fmt: fmtEurCents }),
  };
  opts.plugins.endLabel = { format: fmtEurCents, dot: t.series[0], text: t.text, plate: t.surface };
  opts.plugins.legend.display = true;
  opts.scales.y.stacked = true;
  opts.scales.x.stacked = true;
  opts.plugins.tooltip.callbacks = {
    label: (item) => `${item.dataset.label}: ${fmtEurCents(Math.abs(item.parsed.y))}`,
    footer: (items) => {
      const row = rows[items[0].dataIndex];
      return tr('Gross: {v}', { v: fmtEurCents(row.gross) });
    },
  };

  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels: rows.map((r) => r.month),
      datasets: [
        {
          label: tr('Received (net)'),
          data: rows.map((r) => r.net),
          backgroundColor: alpha(t.series[0], 0.85),
          borderRadius: 4,
          borderSkipped: 'middle',
          borderColor: t.surface,
          borderWidth: { left: 1, right: 1 },
          maxBarThickness: 30,
        },
        {
          label: tr('Withholding tax'),
          data: rows.map((r) => r.tax),
          backgroundColor: alpha(t.series[1], 0.85),
          borderRadius: 4,
          borderSkipped: 'middle',
          borderColor: t.surface,
          borderWidth: { left: 1, right: 1 },
          maxBarThickness: 30,
        },
      ],
    },
    options: opts,
  });
}

/**
 * US-110. This account's own year-over-year dividend income, then a
 * straight-line projection off its own measured growth rate — solid for
 * what was actually paid, dashed for what `projectDividendIncome` projects.
 * Same two-dataset technique `projectionChart` uses for Outlook: the dashed
 * series is padded with `null`s so it only draws from the last real point
 * onward, never redrawing history in a second colour.
 */
export function dividendForecastChart(ctx, { years, observed, projectedYears, projected }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: `${describeSeries({ title: tr('Dividend income per year'), days: years, values: observed, fmt: fmtEurCents })} `
      + tr('Then a projection, not history: {v} by {when}.', {
        v: fmtEurCents(projected.at(-1) ?? 0),
        when: projectedYears.at(-1) ?? '?',
      }),
  };
  opts.plugins.tooltip.callbacks = { label: (item) => `${item.dataset.label}: ${fmtEur(item.parsed.y)}` };
  opts.plugins.legend.display = true;
  opts.plugins.legend.position = 'bottom';

  const pad = new Array(years.length - 1).fill(null);

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: [...years, ...projectedYears],
      datasets: [
        {
          label: tr('Received'),
          data: observed,
          borderColor: t.series[0],
          backgroundColor: alpha(t.series[0], 0.14),
          borderWidth: 2,
          pointRadius: 3,
          tension: 0,
          fill: true,
        },
        {
          label: tr('Projected'),
          data: [...pad, observed.at(-1), ...projected],
          borderColor: t.textSecondary,
          borderDash: [5, 4],
          borderWidth: 1.5,
          pointRadius: 0,
          tension: 0,
          fill: false,
        },
      ],
    },
    options: opts,
  });
}

// ---------------------------------------------------------------------------
// 8. Compare specific months across years — grouped bars, one group per year
// ---------------------------------------------------------------------------

/**
 * @param {{years: string[], series: Array<{label: string, month: number, values: (number|null)[]}>}} data
 * @param {'pnl'|'returnPct'} metric
 */
export function monthCompareChart(ctx, data, metric, t) {
  const money = metric === 'pnl';
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: describeBars({
      title: tr('The same month, year on year'),
      labels: data.labels ?? [],
      values: (data.datasets?.[0]?.data) ?? [],
      fmt: money ? fmtEurCents : (v) => `${v}%`,
    }),
  };
  opts.plugins.legend.display = true;
  opts.scales.y.grid.color = (c) => (c.tick.value === 0 ? t.axis : t.grid);
  opts.scales.y.ticks.callback = (v) => (money ? fmtEur(v) : `${v}%`);
  // A percentage is not an amount: it survives the mask, so its axis does too.
  opts.scales.y.ticks.display = money ? !getAnonymize() : true;
  opts.plugins.tooltip.callbacks = {
    title: (items) => `${items[0].dataset.label} ${items[0].label}`,
    label: (item) =>
      item.parsed.y == null
        ? 'no data'
        : money
          ? fmtSigned(item.parsed.y)
          : `${item.parsed.y > 0 ? '+' : ''}${item.parsed.y.toFixed(2)}%`,
  };

  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels: data.years,
      datasets: data.series.map((s, i) => ({
        label: s.label,
        data: s.values,
        // The caller resolves the hue per month and guarantees no two selected
        // months collide; deselecting June must not repaint November.
        backgroundColor: alpha(s.colour, 0.85),
        borderRadius: 4,
        borderSkipped: 'middle',
        borderColor: t.surface,
        borderWidth: { left: 1, right: 1 },
        maxBarThickness: 46,
      })),
    },
    options: opts,
  });
}

// ---------------------------------------------------------------------------
// popup sparkline
// ---------------------------------------------------------------------------

/**
 * The small shape beside the popup's figures, and on nothing else.
 *
 * `role="img"` with a direction and nothing more: every number this shape is
 * about is already text on the same panel, so a summary repeating them would
 * make a screen reader read the same four figures twice. What the picture adds
 * is the direction, and that is what the label says.
 */
export function sparkline(ctx, values, t) {
  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: values.map((_, i) => i),
      datasets: [
        {
          data: values,
          borderColor: t.series[0],
          backgroundColor: alpha(t.series[0], 0.15),
          borderWidth: 1.5,
          pointRadius: 0,
          fill: 'origin',
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: {
        legend: { display: false },
        tooltip: { enabled: false },
        a11yLabel: {
          text: (() => {
            const xs = values.filter((v) => Number.isFinite(v));
            if (xs.length < 2) return tr('The last 90 days: not enough data to draw a shape.');
            const change = xs.at(-1) - xs[0];
            return tr(change > 0 ? 'The last 90 days, ending higher than it started.'
              : change < 0 ? 'The last 90 days, ending lower than it started.'
                : 'The last 90 days, ending where it started.');
          })(),
        },
      },
      scales: { x: { display: false }, y: { display: false } },
      elements: { line: { tension: 0 } },
    },
  });
}

/**
 * Current holdings as a share of the whole.
 *
 * A part-to-whole read at a glance, and nothing more: it is the wrong shape for
 * comparing two close values, which is why the table it toggles with is one
 * click away and carries the same colours. Segments are already grouped into
 * the composition's top layers plus "Other", so the slice count stays readable.
 *
 * Negative positions are not here, and cannot be. A written option is a
 * liability — a share of a whole cannot be below zero, and folding one in by its
 * absolute value would draw a debt as if it were an asset. The caller says so in
 * words instead.
 */
export function holdingsPieChart(ctx, { labels, values, colours }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: describeParts({ title: tr('What the portfolio is made of'), parts: labels.map((name, i) => ({ name, value: values[i] })), fmt: fmtEur }),
  };
  delete opts.scales;
  opts.plugins.legend.display = true;
  opts.plugins.legend.position = 'right';
  opts.plugins.tooltip.callbacks = {
    label: (item) => {
      const total = item.dataset.data.reduce((a, b) => a + b, 0) || 1;
      return `${item.label} — ${fmtEur(item.parsed)} (${((item.parsed / total) * 100).toFixed(1)}%)`;
    },
  };

  return new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [
        {
          data: values,
          backgroundColor: colours.map((c) => alpha(c, 0.85)),
          // A 2px surface gap between segments, the same spacer the stacked
          // chart uses, rather than an outline.
          borderColor: t.surface,
          borderWidth: 2,
          hoverOffset: 6,
        },
      ],
    },
    options: opts,
  });
}

/**
 * The cumulative result as candles.
 *
 * Drawn with two floating bar datasets rather than a charting plugin: a thin
 * one spanning low to high for the wick, a thick one spanning open to close for
 * the body. Chart.js draws `[min, max]` bars natively, so this needs nothing in
 * `vendor/` beyond what is already there.
 *
 * Blue for up and red for down, not the green and red of a trading terminal.
 * That pair is the single worst one for colour-vision deficiency, and this
 * project's diverging pair was chosen and validated against exactly that. The
 * hint under the chart says which way is which, so direction never rests on
 * hue alone.
 */
export function candleChart(ctx, data, t) {
  const opts = baseOptions(t);
  // A candle is four numbers a period; the close is the one a summary is about,
  // and it is the same series the line view draws.
  opts.plugins.a11yLabel = {
    text: describeBars({
      title: tr('Result per period, open to close'),
      labels: data.labels ?? [],
      values: (data.candles ?? []).map((c) => c.close),
      fmt: fmtSigned,
    }),
  };
  opts.scales.y.grid.color = (c) => (c.tick.value === 0 ? t.axis : t.grid);
  opts.scales.y.ticks.callback = (v) => fmtEur(v);
  opts.plugins.tooltip.callbacks = {
    title: (items) => items[0].label,
    label: (item) => {
      const c = data.candles[item.dataIndex];
      return [
        tr('Open  {v}', { v: fmtSigned(c.open) }),
        tr('High  {v}', { v: fmtSigned(c.high) }),
        tr('Low   {v}', { v: fmtSigned(c.low) }),
        tr('Close {v}', { v: fmtSigned(c.close) }),
      ];
    },
  };
  // One tooltip per candle, not one per dataset — the wick and the body are the
  // same thing drawn twice.
  opts.plugins.tooltip.filter = (item) => item.datasetIndex === 1;

  const colour = (c) => (c.up ? t.pos : t.neg);

  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels: data.labels,
      datasets: [
        {
          label: tr('Range'),
          data: data.candles.map((c) => [c.low, c.high]),
          backgroundColor: data.candles.map((c) => alpha(colour(c), 0.45)),
          barPercentage: 0.14,
          categoryPercentage: 0.9,
          grouped: false,
        },
        {
          label: tr('Open to close'),
          data: data.candles.map((c) => [Math.min(c.open, c.close), Math.max(c.open, c.close)]),
          backgroundColor: data.candles.map((c) => alpha(colour(c), 0.85)),
          borderRadius: 2,
          barPercentage: 0.62,
          categoryPercentage: 0.9,
          grouped: false,
        },
      ],
    },
    options: opts,
  });
}

/**
 * What actually moved, over the selected range.
 *
 * A horizontal bar per instrument, sorted so the extremes are at the ends. It
 * is the same number the holdings table prints and the same one the winner and
 * loser tiles pick from — this is the shape of the distribution between them,
 * which neither a table nor two tiles can show.
 *
 * Horizontal on purpose: an instrument name is a word, and a word rotated
 * ninety degrees is a word nobody reads.
 */
export function moversChart(ctx, { labels, values }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = { text: describeBars({ title: tr('What moved'), labels, values, fmt: fmtSigned }) };
  opts.indexAxis = 'y';
  opts.plugins.tooltip.callbacks = { label: (item) => fmtSigned(item.parsed.x) };
  // The zero line is what separates gain from loss; colour is the second
  // channel, never the only one.
  opts.scales = {
    x: {
      ...opts.scales.y,
      grid: { ...opts.scales.y.grid, color: (c) => (c.tick.value === 0 ? t.axis : t.grid) },
    },
    y: {
      ...opts.scales.x,
      grid: { display: false },
      // Every bar keeps its name. Chart.js drops category labels when it thinks
      // they are crowded, which on a chart whose whole point is *which*
      // instrument moved leaves nine bars and five labels — the reader cannot
      // tell which is which, so the chart says nothing it claims to say.
      ticks: { ...opts.scales.x.ticks, autoSkip: false },
    },
  };

  return new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          data: values,
          backgroundColor: values.map((v) => (v >= 0 ? alpha(t.pos, 0.85) : alpha(t.neg, 0.85))),
          borderRadius: 4,
          maxBarThickness: 18,
        },
      ],
    },
    options: opts,
  });
}

/**
 * One series, one unit, no second line. US-35d's two charts.
 *
 * Deliberately not `cashChart` with different arguments: these are not amounts
 * in every case — the conviction index is measured in points — so the y-axis and
 * the tooltip take their formatter from the caller rather than assuming euros.
 * Everything else is the base chrome, which is the point: they should look like
 * the rest of the page and be wrong about nothing except their premise.
 *
 * No deposits line on either, because it means nothing on either.
 */
export function singleSeriesChart(ctx, { days, values }, t, { colour, format, title = 'Chart' }) {
  const opts = baseOptions(t);
  // `format` rather than a money formatter: this builder draws whatever its
  // caller hands it, and one of its two callers is measured in points.
  opts.plugins.a11yLabel = { text: describeSeries({ title: tr(title), days, values, fmt: format }) };
  opts.scales.x.ticks.callback = dayTickFormatter(days);
  opts.scales.y.ticks.callback = (v) => format(v);
  opts.plugins.tooltip.callbacks = { label: (item) => format(item.parsed.y) };

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: days,
      datasets: [
        {
          data: values,
          borderColor: colour,
          backgroundColor: alpha(colour, 0.18),
          borderWidth: 2,
          fill: true,
          pointRadius: 0,
          tension: 0,
        },
      ],
    },
    options: opts,
  });
}

/**
 * Uninvested cash over time.
 *
 * Its own chart rather than a band on the value chart, which already has one:
 * the question here is *"how much was sitting idle"*, and on a stacked total
 * that is a thin strip at the top of a much larger number.
 */
export function cashChart(ctx, { days, cash }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: describeSeries({ title: tr('Uninvested cash over time'), days, values: cash, fmt: fmtEurCents }),
  };
  opts.plugins.tooltip.callbacks = { label: (item) => fmtEur(item.parsed.y) };
  opts.scales.x.ticks.callback = dayTickFormatter(days);

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: days,
      datasets: [
        {
          data: cash,
          borderColor: t.cash,
          backgroundColor: alpha(t.cash, 0.18),
          borderWidth: 1.5,
          fill: true,
          pointRadius: 0,
          tension: 0,
        },
      ],
    },
    options: opts,
  });
}

/**
 * What the portfolio is exposed to, by currency of the instrument.
 *
 * Not the same question as *what it is worth* — everything on this page is
 * already in euros. This is which currencies those euros are riding on, which
 * is the risk the value chart cannot show and which the FX findings made
 * concrete: a holding priced through a rate observed twice in five years is a
 * different object from one priced in euros.
 *
 * Cash keeps the neutral outside the categorical set, as everywhere else.
 */
export function currencyChart(ctx, { labels, values, colours }, t) {
  const opts = baseOptions(t);
  opts.plugins.a11yLabel = {
    text: describeParts({ title: tr('Currency exposure'), parts: labels.map((name, i) => ({ name, value: values[i] })), fmt: fmtEur }),
  };
  delete opts.scales;
  opts.plugins.legend.display = true;
  opts.plugins.legend.position = 'right';
  opts.plugins.tooltip.callbacks = {
    label: (item) => {
      const total = item.dataset.data.reduce((a, b) => a + b, 0) || 1;
      return `${item.label} — ${fmtEur(item.parsed)} (${((item.parsed / total) * 100).toFixed(1)}%)`;
    },
  };

  return new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{ data: values, backgroundColor: colours.map((c) => alpha(c, 0.85)), borderColor: t.surface, borderWidth: 2, hoverOffset: 6 }],
    },
    options: opts,
  });
}

/**
 * History, and then three futures.
 *
 * The break at today is the whole design. Every other chart on this page is a
 * reconstruction checked against DEGIRO's own total; these three lines are not
 * checkable at all, so they must not read as a continuation of one that is.
 * Dashed, thinner, and starting exactly where the measured line stops.
 *
 * The label lives on the chart rather than in a caption, because a screenshot
 * of this has to carry its own caveat.
 */
export function projectionChart(ctx, { days, value, future, bad, expected, good, labels }, t) {
  const opts = baseOptions(t);
  /**
   * Two sentences, because this chart is two things: what happened, and three
   * scenarios that have not. Saying so in words is the same honesty the caption
   * carries on screen — a reader who cannot see the dashed lines has no other
   * way to learn that half of this picture is not history.
   */
  opts.plugins.a11yLabel = {
    text: `${describeSeries({ title: tr('Portfolio value'), days, values: value, fmt: fmtEurCents })} `
      + tr('Then three scenarios, not history: {bad}, {expected}, {good} at {when}.', {
        bad: fmtEurCents(bad?.at?.(-1) ?? 0),
        expected: fmtEurCents(expected?.at?.(-1) ?? 0),
        good: fmtEurCents(good?.at?.(-1) ?? 0),
        when: (labels ?? future ?? []).at?.(-1) ?? '?',
      }),
  };
  opts.plugins.legend.display = true;
  opts.plugins.legend.position = 'bottom';
  opts.plugins.tooltip.callbacks = { label: (i) => `${i.dataset.label}: ${fmtEur(i.parsed.y)}` };
  // Full dates, so they need more air than the month names elsewhere.
  opts.scales.x.ticks.autoSkipPadding = 36;

  const pad = new Array(days.length - 1).fill(null);
  const dashed = (data, colour, label, width = 1.5) => ({
    label,
    data: [...pad, value.at(-1), ...data],
    borderColor: colour,
    borderDash: [5, 4],
    borderWidth: width,
    pointRadius: 0,
    tension: 0,
    fill: false,
  });

  return new Chart(ctx, {
    type: 'line',
    data: {
      labels: [...days, ...future],
      datasets: [
        {
          label: labels.history,
          data: value,
          borderColor: t.series[0],
          backgroundColor: alpha(t.series[0], 0.14),
          borderWidth: 1.6,
          pointRadius: 0,
          tension: 0,
          fill: true,
        },
        dashed(good, t.pos, labels.good),
        dashed(expected, t.textSecondary, labels.expected, 2),
        dashed(bad, t.neg, labels.bad),
      ],
    },
    options: opts,
  });
}
