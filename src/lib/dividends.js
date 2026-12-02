/**
 * The dividend layer, US-121 onwards: everything that can be said about a
 * position's dividends from the account's own cash rows and share counts.
 *
 * Pure, like `engine.js`: plain arrays in, plain arrays and objects out, a
 * `today` passed in wherever a date matters, no I/O, no clock. Nothing here is
 * persisted; it is recomputed from the raw rows on every load (rule 2), and it
 * changes no figure `computePortfolio` produces — the one engine change was to
 * export its ledger (`positionLedger`) so a payment is divided by the same
 * share count the valuation multiplies.
 *
 * Two data decisions hold for the whole module, from the backlog (US-121):
 *
 *  - **Euros per share, from what settled.** A cash row's `change` is the euro
 *    amount that landed, so a foreign payer's per-share figure moves with the
 *    exchange rate even when the declared dividend did not. Nothing here
 *    converts it back, and every figure is tagged `unit: 'EUR/share'`.
 *  - **Never guess.** A row whose per-share figure cannot be formed — no
 *    position on the pay-date, no product, a reversal — becomes an entry in
 *    `undetermined` with a reason and the amount, and is counted. It is never
 *    a silent zero, and the guardrail test proves the two halves (points and
 *    undetermined) still sum to the engine's own `dividendGross` to the cent.
 *
 * Exports and shapes:
 *
 *   perShareSeries(transactions, cashRows, products) →
 *     { unit: 'EUR/share',
 *       byProduct: { [productId]: { productId, name, heldFrom, heldTo,
 *                    points: [{ date, grossPerShare, taxPerShare, gross, tax,
 *                               quantity, quantityChangedRecently }] } },
 *       undetermined: [{ date, productId, category, amount, reason }] }
 *
 *     `grossPerShare` or `taxPerShare` is null on a date that had only the
 *     other kind of row — no pairing is assumed (US-102 AC3). `gross` and `tax`
 *     are the day's euro totals. `heldTo` is null while the position is open.
 *
 *   detectRhythm(points) →                                           (US-124)
 *     { rhythm: 'monthly'|'quarterly'|'semiannual'|'annual'|'irregular',
 *       confidence, intervalDays, gaps, reason }
 *     `intervalDays` is the nominal length of the detected interval, null when
 *     irregular; `reason` says why it is irregular, null otherwise.
 *
 *   nextExpected(points, rhythm, today) →                            (US-124)
 *     { expected, from, to, lastDate, intervalDays, marginDays, overdue,
 *       reason: null }
 *     or { expected: null, from: null, to: null, lastDate, reason, detail }
 *     The last regular payment plus the nominal interval, with a margin of
 *     ±15 % of the interval on either side. An estimate from the rhythm, never
 *     an announced date — every consumer says so. `overdue` is true when the
 *     whole window is before `today` (the payment has not been seen yet, but
 *     the stream is not stopped either). Null with reason 'no-payments',
 *     'irregular-rhythm' or 'stopped' (STOPPED_AFTER_INTERVALS, as US-122).
 *
 *   classifyPayments(series) →                                       (US-125)
 *     the same shape as perShareSeries, plus `classified: true`, a `rhythm`
 *     (detectRhythm over the regular payments) per product, and on every
 *     point: label 'regular'|'special'|null (null for a tax-only point),
 *     rule 'amount'|'off-rhythm'|null, comparedAgainst (how many earlier
 *     regular payments the amount rule saw), deviationPct (from their median,
 *     null when there were too few). Trailing only: a point's label never
 *     depends on a later point.
 *
 *   changes(series, today) →                                         (US-122)
 *     { unit, byProduct: { [productId]: { productId,
 *         payments: [{ date, grossPerShare, label, pct, comparedTo, reason }],
 *         stopped: null | { lastDate, expectedBy, overdueDays, rhythm } } } }
 *     One entry per regular payment; label 'raised'|'unchanged'|'cut'|'new'
 *     (the stream is younger than eleven months), or null with a reason when
 *     older history exists but nothing 11 to 13 months earlier does. `comparedTo` is { date, grossPerShare } or null. `pct` is
 *     the change in EUR per share. `stopped` is set when the detected rhythm
 *     says a payment is more than 1.5 intervals overdue as of `today`.
 *
 *   forwardIncome(series, currentQuantities, today) →                (US-123)
 *     { unit: 'EUR', total, determinedCount, undeterminedCount,
 *       byProduct: [{ productId, income, perShareAnnual, quantity, rhythm,
 *                     expectedPerYear, paymentsInWindow, trimmed, windowFrom,
 *                     payments: [date], excluded: [{ date, grossPerShare, rule }] }],
 *       undetermined: [{ productId, reason, detail }],
 *       closed: [productId] }
 *     `currentQuantities` is { [productId]: quantity today }. Regular
 *     per-share payments of the trailing twelve months (half an interval of
 *     tolerance, at most one cycle's worth) times today's quantity. Reasons:
 *     'irregular-rhythm', 'stopped', 'incomplete-cycle'. `total` sums the
 *     determined products only.
 *
 *   yields(series, positions, today) →                               (US-126)
 *     { unit: 'EUR', windowFrom,
 *       byProduct: [{ productId, received, paymentsInWindow, specialsInWindow,
 *                     quantity, cost, current, yieldOnCostPct, currentYieldPct,
 *                     reasons: { yieldOnCost, currentYield } }] }
 *     `positions` are computePortfolio's `byProduct` entries (bought,
 *     boughtQty, qty[], current). Received is the euro gross of the trailing
 *     twelve months, specials included. Cost is the engine's average buy price
 *     times today's quantity. A figure is null with a reason ('closed',
 *     'no-payments', 'no-cost-basis', 'no-current-value') rather than 0 %.
 *
 *   trackRecord(series, today) →                                     (US-127)
 *     { unit: 'EUR/share', boundedByWindow: true,
 *       byProduct: [{ productId, heldFrom, heldTo, firstPayment, lastPayment,
 *                     regularPayments, rhythm, yearsPaid: [year],
 *                     consecutiveYearsPaid, raises, cuts, largestCutPct,
 *                     cagrPct, cagrYears: [first, last] | null, cagrReason }] }
 *     Facts only, bounded by this account's own history — every consumer says
 *     so beside the years figure. `cagrPct` is measured over complete calendar
 *     years the position was held from first day to last, on regular per-share
 *     payments; null with 'too-short' or 'zero-first-year'.
 *
 *   measuredDividendGrowth(track, forward) →                         (US-128)
 *     { growthPct, basis: 'measured', products, of, years: [from, to] }
 *     or { growthPct: null, basis: 'none', reason, products: 0, of }
 *     One dividend growth rate for the account, from US-127's per-position
 *     CAGRs weighted by US-123's forward income — the growth the income stream
 *     would show if each position's own measured per-share rate continued.
 *     Positions without a CAGR (too few complete years) or without a forward
 *     income carry no weight, and the result says how many did. Null with
 *     'no-measured-growth' when none qualifies.
 *
 *   incomeGoal(input) →                                              (US-128)
 *     { unit: 'EUR', refused: null, horizonMonths, goalPerMonth, currentPerMonth,
 *       pctOfGoal, gapPerMonth, monthsToGoal, reachedOn, path: [perMonth] }
 *     or { unit: 'EUR', refused: 'no-goal'|'implausible-growth'|'implausible-yield' }
 *     Month by month from `annualIncome`: the stream grows at `growthPct` a
 *     year, and new money — `monthly` plus, when `reinvest`, the month's own
 *     dividend — buys income at `yieldPct`. `monthsToGoal` is the first month
 *     the income per month meets the goal, 0 when it already does, null when
 *     the horizon ends first. Horizon and plausibility are `projectPortfolio`'s
 *     own guards, imported, not redefined. Arithmetic on stated assumptions;
 *     the caller shows every one of them.
 *
 *   incomeConcentration(series, today) →                             (US-150)
 *     { unit: 'EUR', windowFrom, total, payerCount,
 *       top1: { pct, payers: [{ productId, name, gross, pct }], allOf },
 *       top3: { pct, payers: [{ productId, name, gross, pct }], allOf },
 *       unattributedPayments }
 *     The share of the trailing twelve months' regular gross income that the
 *     largest payer, and the largest three, account for — with their names.
 *     Specials excluded, as in forwardIncome. With fewer payers than the top
 *     asks for, `pct` is null and `allOf` is the payer count, so the label
 *     reads "all 2 positions" rather than a percentage of itself; `payers` then
 *     lists all of them. Gross rows that could not be attributed to a position
 *     stay out of the total and are counted in `unattributedPayments`.
 */
import { CATEGORY } from './classify.js';
import { addDays, dayRange, daysBetween, subMonths } from './dates.js';
import { MAX_HORIZON_MONTHS, PLAUSIBLE_ANNUAL, deriveFxRates, positionLedger } from './engine.js';

/**
 * A trade this close before (or on) a pay-date means the share count on the
 * pay-date may not be the count that earned the payment: ex-date and pay-date
 * straddle it. Thirty days covers every ex-to-pay gap seen on ordinary equities
 * and ETFs; the point is kept and flagged rather than dropped, because the
 * money did land and the figure is right for the quantity stated.
 */
export const RECENT_TRADE_DAYS = 30;

const BASE = 'EUR';
const UNIT = `${BASE}/share`;

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

/** `null` for a row that cannot be attributed to a product, else the id as a string. */
function productKey(row) {
  return row.productId == null || row.productId === '' ? null : String(row.productId);
}

/**
 * US-121. Dividend per share, from the account's own payments.
 *
 * @param {Array<{date, productId, quantity, totalBase}>} transactions normalised, from parse.js
 * @param {Array<{date, productId, change, category}>} cashRows classified, from parse.js + classify.js
 * @param {Record<string, {name?: string, symbol?: string}>} products for the display name only
 */
export function perShareSeries(transactions = [], cashRows = [], products = {}) {
  const undetermined = [];
  const byProduct = {};

  const dividendRows = cashRows.filter(
    (r) => r.category === CATEGORY.DIVIDEND || r.category === CATEGORY.DIVIDEND_TAX,
  );
  if (!dividendRows.length) return { unit: UNIT, byProduct, undetermined };

  // The ledger over the whole span the rows and trades cover. Cheap: days ×
  // products of doubles, the same arrays the engine builds on every load.
  const dates = [...transactions.map((t) => t.date), ...dividendRows.map((r) => r.date)].sort();
  const start = dates[0];
  const end = dates.at(-1);
  const days = dayRange(start, end);
  const n = days.length;
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const idxOf = (iso) => dayIndex.get(iso) ?? -1;
  const { qtyByProduct, tradeDaysByProduct } = positionLedger(transactions, n, idxOf);
  // The ledger keys by the transaction's own productId; cash rows are keyed
  // as strings. Look both ways so a numeric id on one side still meets a
  // string id on the other, exactly as `computePortfolio` does.
  const ledgerOf = (map, id) => map.get(id) ?? map.get(Number(id));
  // US-167. The unit is euros per share, so a payment booked in another
  // currency is converted at the rate the account's own conversions and trades
  // state for that day — the same rates the valuation uses. Without one it
  // cannot be a euro figure at all, and it goes where every other row that
  // cannot be turned into one goes.
  const { series: fx } = deriveFxRates(transactions, products, days, dayIndex, BASE, cashRows);

  // Sum same-day rows per product and category first: two lines on one day
  // are one payment as far as a per-share figure is concerned.
  /** @type {Map<string, Map<string, {gross: number, tax: number, grossRows: number, taxRows: number}>>} */
  const dayTotals = new Map();
  for (const row of dividendRows) {
    const id = productKey(row);
    if (id === null) {
      undetermined.push({ date: row.date, productId: null, category: row.category, amount: row.change, reason: 'no-product' });
      continue;
    }
    let amount = row.change;
    if (row.currency != null && row.currency !== BASE) {
      const rate = fx[row.currency]?.[idxOf(row.date)];
      if (!(rate > 0)) {
        undetermined.push({ date: row.date, productId: id, category: row.category, amount: row.change, reason: 'no-exchange-rate' });
        continue;
      }
      amount *= rate;
    }
    let perDay = dayTotals.get(id);
    if (!perDay) dayTotals.set(id, (perDay = new Map()));
    let t = perDay.get(row.date);
    if (!t) perDay.set(row.date, (t = { gross: 0, tax: 0, grossRows: 0, taxRows: 0 }));
    if (row.category === CATEGORY.DIVIDEND) {
      t.gross += amount;
      t.grossRows++;
    } else {
      t.tax += amount;
      t.taxRows++;
    }
  }

  for (const [id, perDay] of dayTotals) {
    const qty = ledgerOf(qtyByProduct, id);
    const tradeDays = ledgerOf(tradeDaysByProduct, id) ?? new Set();
    const meta = products[id] ?? {};
    const points = [];

    for (const date of [...perDay.keys()].sort()) {
      const t = perDay.get(date);
      const i = idxOf(date);
      const quantity = qty && i >= 0 ? qty[i] : 0;

      if (!(quantity > 0)) {
        if (t.grossRows) undetermined.push({ date, productId: id, category: CATEGORY.DIVIDEND, amount: t.gross, reason: 'no-position-on-pay-date' });
        if (t.taxRows) undetermined.push({ date, productId: id, category: CATEGORY.DIVIDEND_TAX, amount: t.tax, reason: 'no-position-on-pay-date' });
        continue;
      }

      // A reversal or a zero cannot be read as a payment. Tax keeps whatever
      // sign it has: it is negative by nature and a positive tax row is a
      // refund, which is still a fact about the same payment.
      let gross = null;
      if (t.grossRows) {
        if (t.gross > 0) gross = t.gross;
        else undetermined.push({ date, productId: id, category: CATEGORY.DIVIDEND, amount: t.gross, reason: 'non-positive-amount' });
      }
      const tax = t.taxRows ? t.tax : null;
      if (gross === null && tax === null) continue;

      let quantityChangedRecently = false;
      for (let d = addDays(date, -RECENT_TRADE_DAYS); d <= date; d = addDays(d, 1)) {
        if (tradeDays.has(d)) {
          quantityChangedRecently = true;
          break;
        }
      }

      points.push({
        date,
        grossPerShare: gross === null ? null : gross / quantity,
        taxPerShare: tax === null ? null : tax / quantity,
        gross,
        tax,
        quantity,
        quantityChangedRecently,
      });
    }

    if (!points.length) continue;

    let heldFrom = null;
    let heldTo = null;
    if (qty) {
      for (let i = 0; i < n; i++) {
        if (qty[i] !== 0) {
          heldFrom = days[i];
          break;
        }
      }
      // Open while the last day still holds shares; else the first day at zero
      // after the last day that held any.
      if (qty[n - 1] === 0) {
        for (let i = n - 1; i >= 0; i--) {
          if (qty[i] !== 0) {
            heldTo = days[i + 1] ?? days[n - 1];
            break;
          }
        }
      }
    }

    byProduct[id] = {
      productId: id,
      name: meta.name ?? `Product ${id}`,
      heldFrom,
      heldTo,
      points,
    };
  }

  undetermined.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return { unit: UNIT, byProduct, undetermined };
}

// ---------------------------------------------------------------------------
// US-124: payment rhythm
// ---------------------------------------------------------------------------

/**
 * Gap buckets in days, inclusive lower bound, exclusive upper. Wide on purpose:
 * pay-dates drift by weeks around holidays and a monthly payer's gap runs 28 to
 * 35 days. A gap in no bucket is a fact about an irregular payer, not a
 * rounding problem.
 */
export const RHYTHM_BUCKETS = {
  monthly: [20, 45],
  quarterly: [60, 125],
  semiannual: [150, 230],
  annual: [300, 431],
};

/** Nominal interval per rhythm, in days, for "how overdue is the next one". */
export const NOMINAL_INTERVAL_DAYS = {
  monthly: 365.25 / 12,
  quarterly: 365.25 / 4,
  semiannual: 365.25 / 2,
  annual: 365.25,
};

/** Regular payments per year, per rhythm. What one full cycle of data means. */
export const PAYMENTS_PER_YEAR = { monthly: 12, quarterly: 4, semiannual: 2, annual: 1 };

/**
 * Below this share of gaps agreeing with the median gap's bucket, the answer
 * is irregular. 0.6 lets a quarterly payer skip one quarter in four and still
 * be quarterly (2 of 3 gaps agree), and refuses a payer whose gaps are split
 * evenly between two buckets.
 */
export const MIN_RHYTHM_CONFIDENCE = 0.6;

/** Two gaps are the least that can agree or disagree with each other. */
export const MIN_POINTS_FOR_RHYTHM = 3;

const IRREGULAR = (gaps, reason) => ({ rhythm: 'irregular', confidence: 0, intervalDays: null, gaps, reason });

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function bucketOf(gapDays) {
  for (const [rhythm, [lo, hi]] of Object.entries(RHYTHM_BUCKETS)) {
    if (gapDays >= lo && gapDays < hi) return rhythm;
  }
  return null;
}

/**
 * US-124. The rhythm behind a list of dated payments, from the gaps between
 * them. Pass regular payments only — a special in the list is a gap that
 * disagrees, which is exactly what US-125 uses this for.
 *
 * @param {Array<{date: string}>} points any order; sorted here
 */
export function detectRhythm(points) {
  const dates = points.map((p) => p.date).sort();
  const gaps = [];
  for (let i = 1; i < dates.length; i++) gaps.push(daysBetween(dates[i - 1], dates[i]));
  if (dates.length < MIN_POINTS_FOR_RHYTHM) return IRREGULAR(gaps, 'too-few-points');

  const rhythm = bucketOf(median(gaps));
  if (!rhythm) return IRREGULAR(gaps, 'gap-outside-buckets');
  const agreeing = gaps.filter((g) => bucketOf(g) === rhythm).length;
  const confidence = agreeing / gaps.length;
  if (confidence < MIN_RHYTHM_CONFIDENCE) return IRREGULAR(gaps, 'gaps-disagree');
  return { rhythm, confidence, intervalDays: NOMINAL_INTERVAL_DAYS[rhythm], gaps, reason: null };
}

/**
 * The window around the estimated next pay-date, as a fraction of the interval.
 * 15 % of a quarter is two weeks either side, of a year seven weeks — about the
 * drift real pay-dates show around holidays and year boundaries, and wide
 * enough that the estimate is a window rather than a day nobody can promise.
 */
export const NEXT_EXPECTED_MARGIN = 0.15;

/**
 * US-124. Where the next regular payment is expected, from the rhythm alone.
 *
 * @param {Array<{date: string, label?: string}>} points a product's points; labelled ones are filtered to 'regular', unlabelled ones are taken as they are
 * @param {{rhythm: string, intervalDays: number|null, reason: string|null}} rhythm from detectRhythm
 * @param {string} today
 */
export function nextExpected(points, rhythm, today) {
  const regular = points.filter((p) => (p.label === undefined ? true : p.label === 'regular') && p.grossPerShare !== null);
  const dates = regular.map((p) => p.date).sort();
  const lastDate = dates.at(-1) ?? null;
  const refused = (reason, detail = null) => ({ expected: null, from: null, to: null, lastDate, reason, detail });
  if (!lastDate) return refused('no-payments');
  if (rhythm.rhythm === 'irregular') return refused('irregular-rhythm', { rhythmReason: rhythm.reason, regularPayments: dates.length });

  const stoppedBy = addDays(lastDate, Math.round(STOPPED_AFTER_INTERVALS * rhythm.intervalDays));
  if (today > stoppedBy) return refused('stopped', { lastDate, expectedBy: stoppedBy, overdueDays: daysBetween(stoppedBy, today) });

  const marginDays = Math.round(NEXT_EXPECTED_MARGIN * rhythm.intervalDays);
  const expected = addDays(lastDate, Math.round(rhythm.intervalDays));
  const to = addDays(expected, marginDays);
  return {
    expected,
    from: addDays(expected, -marginDays),
    to,
    lastDate,
    intervalDays: rhythm.intervalDays,
    marginDays,
    overdue: to < today,
    reason: null,
  };
}

// ---------------------------------------------------------------------------
// US-125: special dividends
// ---------------------------------------------------------------------------

/**
 * A payment more than this far from the median of the recent regular ones is
 * a special. 60 % is wide enough that a raise of half again passes as a raise;
 * a doubling does not, and a genuine special is usually several times the
 * regular amount.
 */
export const SPECIAL_AMOUNT_DEVIATION = 0.6;

/** The amount rule compares against the regular payments this far back. */
export const SPECIAL_LOOKBACK_MONTHS = 24;

/** A median of one number is not a median: the amount rule needs two others. */
export const MIN_COMPARISON_PAYMENTS = 2;

/**
 * A payment that recurs yearly is regular by definition, whatever its size:
 * the larger final of an interim/final payer, or a fixed year-end extra. A
 * twin is a regular payment 11 to 13 months earlier within this tolerance.
 */
export const YEARLY_TWIN_TOLERANCE = 0.2;
export const YEARLY_WINDOW_MONTHS = [11, 13];

/**
 * With a rhythm known, a payment closer than this fraction of the interval to
 * the previous regular one is an extra payment inside the cycle.
 */
export const OFF_RHYTHM_FRACTION = 0.5;

/** Earlier regular payments whose date falls inside [date − hi months, date − lo months]. */
function inYearlyWindow(regular, date) {
  const [lo, hi] = YEARLY_WINDOW_MONTHS;
  const from = subMonths(date, hi);
  const to = subMonths(date, lo);
  return regular.filter((q) => q.date >= from && q.date <= to);
}

function hasYearlyTwin(regular, p) {
  return inYearlyWindow(regular, p.date).some(
    (q) => Math.abs(q.grossPerShare - p.grossPerShare) / q.grossPerShare <= YEARLY_TWIN_TOLERANCE,
  );
}

/**
 * US-125. Label every gross point regular or special, trailing only.
 *
 * Idempotent: classifying a classified series returns an equal series. Every
 * downstream function accepts either and classifies for itself when needed.
 */
export function classifyPayments(series) {
  const byProduct = {};
  for (const [id, prod] of Object.entries(series.byProduct ?? {})) {
    const points = [...prod.points].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const regular = [];
    const out = [];
    for (const p of points) {
      if (p.grossPerShare === null) {
        out.push({ ...p, label: null, rule: null, comparedAgainst: 0, deviationPct: null });
        continue;
      }
      const others = regular.filter((q) => q.date >= subMonths(p.date, SPECIAL_LOOKBACK_MONTHS));
      const twin = hasYearlyTwin(regular, p);
      let deviationPct = null;
      let rule = null;

      if (others.length >= MIN_COMPARISON_PAYMENTS) {
        const med = median(others.map((q) => q.grossPerShare));
        deviationPct = ((p.grossPerShare - med) / med) * 100;
        if (Math.abs(deviationPct) / 100 > SPECIAL_AMOUNT_DEVIATION && !twin) rule = 'amount';
      }
      if (!rule && !twin && regular.length) {
        const rhythm = detectRhythm(regular);
        if (rhythm.rhythm !== 'irregular') {
          const gap = daysBetween(regular.at(-1).date, p.date);
          if (gap < OFF_RHYTHM_FRACTION * rhythm.intervalDays) rule = 'off-rhythm';
        }
      }

      const labelled = { ...p, label: rule ? 'special' : 'regular', rule, comparedAgainst: others.length, deviationPct };
      out.push(labelled);
      if (!rule) regular.push(labelled);
    }
    byProduct[id] = { ...prod, points: out, rhythm: detectRhythm(regular) };
  }
  return { ...series, classified: true, byProduct };
}

/** The series, classified if it is not already. */
function classified(series) {
  return series.classified ? series : classifyPayments(series);
}

/** Regular gross points of one classified product, sorted. */
function regularPoints(prod) {
  return prod.points.filter((p) => p.label === 'regular');
}

// ---------------------------------------------------------------------------
// US-122: raises and cuts
// ---------------------------------------------------------------------------

/**
 * Below this, a change is noise rather than a decision: a per-share figure is
 * a cent-rounded euro total over a share count, and a foreign payer's figure
 * moves with the exchange rate. One percent is the rounding of a €0,50
 * dividend on a hundred shares.
 */
export const UNCHANGED_TOLERANCE_PCT = 1;

/**
 * A stream is stopped when the next payment its rhythm predicts is this many
 * intervals overdue. One interval late is a shifted pay-date; one and a half
 * means the following payment is already due too.
 */
export const STOPPED_AFTER_INTERVALS = 1.5;

/**
 * Whether a classified product's regular payments have stopped as of `today`:
 * null when its rhythm is irregular (nothing predicts a next payment) or when
 * the next payment is not yet overdue.
 */
function stoppedAsOf(prod, today) {
  const regular = regularPoints(prod);
  if (!regular.length || prod.rhythm.rhythm === 'irregular') return null;
  const lastDate = regular.at(-1).date;
  const expectedBy = addDays(lastDate, Math.round(STOPPED_AFTER_INTERVALS * prod.rhythm.intervalDays));
  if (today <= expectedBy) return null;
  return { lastDate, expectedBy, overdueDays: daysBetween(expectedBy, today), rhythm: prod.rhythm.rhythm };
}

/**
 * US-122. Each regular payment against the closest regular payment 11 to 13
 * months earlier.
 */
export function changes(series, today) {
  const c = classified(series);
  const byProduct = {};
  for (const [id, prod] of Object.entries(c.byProduct)) {
    const regular = regularPoints(prod);
    const payments = regular.map((p, i) => {
      const earlier = regular.slice(0, i);
      const candidates = inYearlyWindow(earlier, p.date);
      if (!candidates.length) {
        // Younger than a year: every earlier payment is inside the last eleven
        // months, so there is nothing to compare with yet. Older history with
        // a hole where the comparison should be is a different fact.
        const olderHistory = earlier.some((q) => q.date < subMonths(p.date, YEARLY_WINDOW_MONTHS[0]));
        return olderHistory
          ? { date: p.date, grossPerShare: p.grossPerShare, label: null, pct: null, comparedTo: null, reason: 'no-payment-11-13-months-earlier' }
          : { date: p.date, grossPerShare: p.grossPerShare, label: 'new', pct: null, comparedTo: null, reason: null };
      }
      // Closest to exactly a year before.
      const target = subMonths(p.date, 12);
      const q = candidates.reduce((best, x) =>
        Math.abs(daysBetween(target, x.date)) < Math.abs(daysBetween(target, best.date)) ? x : best);
      const pct = ((p.grossPerShare - q.grossPerShare) / q.grossPerShare) * 100;
      const label = Math.abs(pct) < UNCHANGED_TOLERANCE_PCT ? 'unchanged' : pct > 0 ? 'raised' : 'cut';
      return { date: p.date, grossPerShare: p.grossPerShare, label, pct, comparedTo: { date: q.date, grossPerShare: q.grossPerShare }, reason: null };
    });
    byProduct[id] = { productId: id, payments, stopped: stoppedAsOf(prod, today) };
  }
  return { unit: UNIT, byProduct };
}

// ---------------------------------------------------------------------------
// US-123: forward twelve-month income
// ---------------------------------------------------------------------------

/** The trailing window a forward figure is read from. */
export const FORWARD_WINDOW_MONTHS = 12;

/**
 * Pay-dates drift by days around a year boundary, so a strict twelve-month
 * window holds five quarterlies one week and three the next. The window is
 * stretched back by this fraction of an interval when it holds too few, and
 * trimmed to the most recent cycle's worth when it holds too many.
 */
export const FORWARD_WINDOW_TOLERANCE = 0.5;

/**
 * US-123. Expected annual income from the regular payments of the last year,
 * at today's share count. Specials are excluded and listed.
 */
export function forwardIncome(series, currentQuantities = {}, today) {
  const c = classified(series);
  const byProduct = [];
  const undetermined = [];
  const closed = [];

  for (const [id, prod] of Object.entries(c.byProduct)) {
    const quantity = currentQuantities[id] ?? currentQuantities[Number(id)];
    if (!(quantity > 0)) {
      closed.push(id);
      continue;
    }
    if (prod.rhythm.rhythm === 'irregular') {
      undetermined.push({ productId: id, reason: 'irregular-rhythm', detail: { rhythmReason: prod.rhythm.reason, regularPayments: regularPoints(prod).length } });
      continue;
    }
    const stopped = stoppedAsOf(prod, today);
    if (stopped) {
      undetermined.push({ productId: id, reason: 'stopped', detail: stopped });
      continue;
    }

    const expectedPerYear = PAYMENTS_PER_YEAR[prod.rhythm.rhythm];
    const gross = prod.points.filter((p) => p.grossPerShare !== null && p.date <= today);
    let windowFrom = subMonths(today, FORWARD_WINDOW_MONTHS);
    let regular = gross.filter((p) => p.label === 'regular' && p.date > windowFrom);
    let trimmed = false;
    if (regular.length < expectedPerYear) {
      windowFrom = addDays(windowFrom, -Math.round(FORWARD_WINDOW_TOLERANCE * prod.rhythm.intervalDays));
      regular = gross.filter((p) => p.label === 'regular' && p.date > windowFrom);
    }
    if (regular.length < expectedPerYear) {
      undetermined.push({ productId: id, reason: 'incomplete-cycle', detail: { paymentsInWindow: regular.length, expectedPerYear, windowFrom } });
      continue;
    }
    if (regular.length > expectedPerYear) {
      regular = regular.slice(regular.length - expectedPerYear);
      trimmed = true;
    }

    const perShareAnnual = regular.reduce((k, p) => k + p.grossPerShare, 0);
    byProduct.push({
      productId: id,
      income: perShareAnnual * quantity,
      perShareAnnual,
      quantity,
      rhythm: prod.rhythm.rhythm,
      expectedPerYear,
      paymentsInWindow: regular.length,
      trimmed,
      windowFrom,
      payments: regular.map((p) => p.date),
      excluded: gross
        .filter((p) => p.label === 'special' && p.date > windowFrom)
        .map((p) => ({ date: p.date, grossPerShare: p.grossPerShare, rule: p.rule })),
    });
  }

  return {
    unit: 'EUR',
    total: byProduct.reduce((k, p) => k + p.income, 0),
    determinedCount: byProduct.length,
    undeterminedCount: undetermined.length,
    byProduct,
    undetermined,
    closed,
  };
}

// ---------------------------------------------------------------------------
// US-126: yield on cost, current yield
// ---------------------------------------------------------------------------

/**
 * US-126. Trailing-twelve-month gross received over what the shares held
 * cost, and over what they are worth.
 *
 * @param {Array<{productId, bought: number, boughtQty: number, qty: number[], current: number}>} positions
 */
export function yields(series, positions = [], today) {
  const c = classified(series);
  const windowFrom = subMonths(today, FORWARD_WINDOW_MONTHS);
  const byProduct = positions.map((pos) => {
    const id = String(pos.productId);
    const quantity = Array.isArray(pos.qty) ? (pos.qty.at(-1) ?? 0) : Number(pos.qty ?? 0);
    const points = (c.byProduct[id]?.points ?? []).filter((p) => p.grossPerShare !== null && p.date > windowFrom && p.date <= today);
    const received = points.reduce((k, p) => k + p.gross, 0);
    const cost = pos.boughtQty > 0 ? (pos.bought / pos.boughtQty) * quantity : 0;
    const current = pos.current ?? 0;

    const row = {
      productId: id,
      received,
      paymentsInWindow: points.length,
      specialsInWindow: points.filter((p) => p.label === 'special').length,
      quantity,
      cost,
      current,
      yieldOnCostPct: null,
      currentYieldPct: null,
      reasons: { yieldOnCost: null, currentYield: null },
    };

    const shared = !(quantity > 0) ? 'closed' : received <= 0 ? 'no-payments' : null;
    if (shared) {
      row.reasons.yieldOnCost = shared;
      row.reasons.currentYield = shared;
      return row;
    }
    if (cost > 0) row.yieldOnCostPct = (received / cost) * 100;
    else row.reasons.yieldOnCost = 'no-cost-basis';
    if (current > 0) row.currentYieldPct = (received / current) * 100;
    else row.reasons.currentYield = 'no-current-value';
    return row;
  });
  return { unit: 'EUR', windowFrom, byProduct };
}

// ---------------------------------------------------------------------------
// US-127: track record
// ---------------------------------------------------------------------------

/**
 * US-127. What this account saw of each position's dividends: years paid
 * without a gap, raises, cuts, the largest cut, growth per year. No score.
 */
export function trackRecord(series, today) {
  const c = classified(series);
  const ch = changes(c, today);
  const byProduct = [];

  for (const [id, prod] of Object.entries(c.byProduct)) {
    const regular = regularPoints(prod).filter((p) => p.date <= today);
    if (!regular.length) continue;

    const years = [...new Set(regular.map((p) => p.date.slice(0, 4)))].sort();
    let consecutive = 1;
    for (let i = years.length - 1; i > 0; i--) {
      if (Number(years[i]) - Number(years[i - 1]) === 1) consecutive++;
      else break;
    }

    const payments = ch.byProduct[id]?.payments ?? [];
    const cuts = payments.filter((p) => p.label === 'cut');
    const raises = payments.filter((p) => p.label === 'raised').length;
    const largestCutPct = cuts.length ? Math.min(...cuts.map((p) => p.pct)) : null;

    // Complete years: held on 1 January and on 31 December, and the year is
    // over. A year with a purchase in February or a sale in November holds
    // fewer payments than the company made, and comparing it to a full one
    // would read the trade as a change in the dividend.
    const completeYears = [];
    if (prod.heldFrom) {
      const firstYear = Number(prod.heldFrom.slice(0, 4));
      const lastYear = Number(today.slice(0, 4));
      for (let y = firstYear; y <= lastYear; y++) {
        const jan1 = `${y}-01-01`;
        const dec31 = `${y}-12-31`;
        if (jan1 < prod.heldFrom || dec31 >= today) continue;
        if (prod.heldTo !== null && prod.heldTo <= dec31) continue;
        completeYears.push(String(y));
      }
    }
    const perYear = completeYears.map((y) => regular.filter((p) => p.date.startsWith(y)).reduce((k, p) => k + p.grossPerShare, 0));
    let cagrPct = null;
    let cagrYears = null;
    let cagrReason = null;
    if (completeYears.length < 2) cagrReason = 'too-short';
    else if (!(perYear[0] > 0)) cagrReason = 'zero-first-year';
    else {
      cagrPct = ((perYear.at(-1) / perYear[0]) ** (1 / (completeYears.length - 1)) - 1) * 100;
      cagrYears = [completeYears[0], completeYears.at(-1)];
    }

    byProduct.push({
      productId: id,
      heldFrom: prod.heldFrom,
      heldTo: prod.heldTo,
      firstPayment: regular[0].date,
      lastPayment: regular.at(-1).date,
      regularPayments: regular.length,
      rhythm: prod.rhythm.rhythm,
      yearsPaid: years,
      consecutiveYearsPaid: consecutive,
      raises,
      cuts: cuts.length,
      largestCutPct,
      cagrPct,
      cagrYears,
      cagrReason,
    });
  }

  return { unit: UNIT, boundedByWindow: true, byProduct };
}

// ---------------------------------------------------------------------------
// US-128: an income goal
// ---------------------------------------------------------------------------

/**
 * US-128. The account's own dividend growth, one figure, for the goal card's
 * default. Weighted by forward income because that is what grows: a position
 * paying €500 a year and raising 5 % moves the stream more than one paying €20
 * and raising 30 %.
 *
 * @param {ReturnType<typeof trackRecord>} track
 * @param {ReturnType<typeof forwardIncome>} forward
 */
export function measuredDividendGrowth(track, forward) {
  const incomeById = new Map(forward.byProduct.map((p) => [p.productId, p.income]));
  const qualifying = track.byProduct.filter((t) => t.cagrPct !== null && (incomeById.get(t.productId) ?? 0) > 0);
  const of = track.byProduct.length;
  if (!qualifying.length) return { growthPct: null, basis: 'none', reason: 'no-measured-growth', products: 0, of };
  const weight = qualifying.reduce((k, t) => k + incomeById.get(t.productId), 0);
  const growthPct = qualifying.reduce((k, t) => k + t.cagrPct * incomeById.get(t.productId), 0) / weight;
  const years = [
    qualifying.map((t) => t.cagrYears[0]).sort()[0],
    qualifying.map((t) => t.cagrYears[1]).sort().at(-1),
  ];
  return { growthPct, basis: 'measured', products: qualifying.length, of, years };
}

/**
 * US-128. Months until the dividend income per month meets a goal, under
 * stated assumptions.
 *
 * @param {object} input
 * @param {number} input.annualIncome   forwardIncome().total, EUR a year
 * @param {number} input.goalPerMonth   the goal, EUR a month
 * @param {number} [input.monthly]      contribution per month, EUR
 * @param {number} [input.growthPct]    dividend growth a year, per cent
 * @param {number} [input.yieldPct]     yield on new money a year, per cent
 * @param {boolean} [input.reinvest]    whether each month's dividend buys income too
 * @param {number} [input.months]       horizon, capped at MAX_HORIZON_MONTHS
 * @param {string} [input.today]        ISO day; `reachedOn` is this plus the months
 */
export function incomeGoal({ annualIncome, goalPerMonth, monthly = 0, growthPct = 0, yieldPct = 0, reinvest = false, months = MAX_HORIZON_MONTHS, today = null }) {
  const refuse = (refused) => ({ unit: 'EUR', refused });
  if (!(goalPerMonth > 0)) return refuse('no-goal');
  if (!Number.isFinite(growthPct) || Math.abs(growthPct) > PLAUSIBLE_ANNUAL) return refuse('implausible-growth');
  if (!Number.isFinite(yieldPct) || Math.abs(yieldPct) > PLAUSIBLE_ANNUAL) return refuse('implausible-yield');

  const horizonMonths = Math.max(1, Math.min(MAX_HORIZON_MONTHS, Math.round(months)));
  const currentPerMonth = annualIncome / 12;
  const monthlyGrowth = (1 + growthPct / 100) ** (1 / 12);
  const path = [];
  let annual = annualIncome;
  let monthsToGoal = currentPerMonth >= goalPerMonth ? 0 : null;
  for (let m = 1; m <= horizonMonths; m++) {
    const newMoney = monthly + (reinvest ? annual / 12 : 0);
    annual = annual * monthlyGrowth + newMoney * (yieldPct / 100);
    path.push(annual / 12);
    if (monthsToGoal === null && annual / 12 >= goalPerMonth) monthsToGoal = m;
  }
  return {
    unit: 'EUR',
    refused: null,
    horizonMonths,
    goalPerMonth,
    currentPerMonth,
    pctOfGoal: (currentPerMonth / goalPerMonth) * 100,
    gapPerMonth: Math.max(0, goalPerMonth - currentPerMonth),
    monthsToGoal,
    reachedOn: monthsToGoal === null || today === null ? null : subMonths(today, -monthsToGoal),
    path,
  };
}

// ---------------------------------------------------------------------------
// US-150: income concentration
// ---------------------------------------------------------------------------

/**
 * US-150. How much of the trailing year's regular dividend income rests on the
 * largest payer, and on the largest three.
 *
 * The Dividends tab lists income by position; this is the risk that list
 * implies, as one number with the names on it: if three payers are 80 % of the
 * income, one cut is a fifth of it. Same window as `yields` (the twelve months
 * up to `today`) and the same exclusion as `forwardIncome`: a special is not
 * income that recurs, so a payer whose one-off makes it the largest is not the
 * one the reader depends on. Gross, in euros as they landed.
 *
 * Fewer payers than the top asks for is not "100 %". A share of the whole of
 * two positions says nothing about concentration that the count does not, so
 * the share is null and `allOf` carries the count instead. Payments that could
 * not be attributed to a position (`undetermined`, per US-121) are left out of
 * the total and counted, so the label can say the figure is over what could be
 * attributed.
 *
 * @returns {{unit: 'EUR', windowFrom: string, total: number, payerCount: number,
 *   top1: {pct: number|null, payers: Array<{productId, name, gross, pct}>, allOf: number|null},
 *   top3: {pct: number|null, payers: Array<{productId, name, gross, pct}>, allOf: number|null},
 *   unattributedPayments: number}}
 */
export function incomeConcentration(series, today) {
  const c = classified(series);
  const windowFrom = subMonths(today, FORWARD_WINDOW_MONTHS);
  const inWindow = (date) => date > windowFrom && date <= today;

  const payers = [];
  for (const prod of Object.values(c.byProduct)) {
    const gross = prod.points.filter((p) => p.label === 'regular' && inWindow(p.date)).reduce((k, p) => k + p.gross, 0);
    if (gross > 0) payers.push({ productId: prod.productId, name: prod.name, gross, pct: 0 });
  }
  payers.sort((a, b) => b.gross - a.gross || (a.productId < b.productId ? -1 : 1));
  const total = payers.reduce((k, p) => k + p.gross, 0);
  for (const p of payers) p.pct = (p.gross / total) * 100;

  const top = (n) =>
    payers.length < n
      ? { pct: null, payers, allOf: payers.length }
      : { pct: payers.slice(0, n).reduce((k, p) => k + p.pct, 0), payers: payers.slice(0, n), allOf: null };

  const unattributedPayments = (c.undetermined ?? []).filter((u) => u.category === CATEGORY.DIVIDEND && inWindow(u.date)).length;

  return { unit: 'EUR', windowFrom, total, payerCount: payers.length, top1: top(1), top3: top(3), unattributedPayments };
}
