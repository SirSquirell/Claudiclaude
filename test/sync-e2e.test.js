import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { underFakeClock } from './fake-clock.js';

import { installFakeIndexedDb } from './fake-indexeddb.js';

/**
 * A whole sync, end to end, against a DEGIRO that is not there.
 *
 * This is the piece the coverage report kept pointing at: `sync.js` at 40 % of
 * its functions, with `doSync` — the seven-step orchestration, two hundred
 * lines of it — never executed by a test. It is also the piece CLAUDE.md says
 * cannot be verified without a logged-in browser.
 *
 * That was half right. What needs a real browser is whether DEGIRO's endpoints
 * still answer the way we think and whether the field names still match. What
 * does *not* need one is everything this file asserts: that the steps run in
 * order, that each one's rows reach the right store, that a failure part-way
 * leaves a usable error rather than a half-written database, that a second sync
 * does not refetch what it already has, and that the numbers the engine
 * produces from what was stored reconcile against the total DEGIRO reported.
 *
 * A fake broker cannot tell us the API is unchanged. It can tell us that if the
 * API behaves, we do.
 */

installFakeIndexedDb();

// The 1.1s spacing between requests is an account-safety rule and it is tested
// for real in degiro.test.js. Re-proving it here would only make a whole sync
// take a minute, so it is turned off for these tests and nothing else is.
const { RATE, HISTORY_START } = await import('../src/lib/config.js');
RATE.minIntervalMs = 0;
RATE.backoffBaseMs = 1;
RATE.backoffMaxMs = 4;

const store = await import('../src/lib/store.js');
const sync = await import('../src/lib/sync.js');

// --- a broker that answers ---------------------------------------------------

const DAYS = 40;
const iso = (i) => new Date(Date.UTC(2026, 5, 1 + i)).toISOString().slice(0, 10);

/** Two instruments, a deposit, two trades, a dividend and a fee. */
function fakeBroker({ fail = null } = {}) {
  const calls = [];
  // Shaped after fixtures/chart-*.json: two series per instrument, and the one
  // carrying the prices is the `price:` id, with `times` as the anchor.
  const chart = (id, base) => ({
    requestid: '1',
    start: iso(0) + 'T00:00:00',
    end: iso(DAYS - 1) + 'T00:00:00',
    resolution: 'P1D',
    series: [
      { type: 'object', id: `issueid:${id}`, times: `${iso(0)}/P1D`, expires: '', data: { issueId: Number(id), name: 'Testable NV', currency: 'EUR', lastPrice: base } },
      { type: 'time', id: `price:issueid:${id}`, times: `${iso(0)}/P1D`, expires: '', data: Array.from({ length: DAYS }, (_, i) => [i, base]) },
    ],
  });

  const handler = async (url) => {
    const u = String(url);
    calls.push(u);
    if (fail && u.includes(fail.on)) return new Response('', { status: fail.status });

    if (u.includes('/login/secure/config')) {
      return json({ data: { tradingUrl: 'https://trader.degiro.nl/trading/secure/', reportingUrl: 'https://trader.degiro.nl/reporting/secure/', productSearchUrl: 'https://trader.degiro.nl/product_search/secure/', paUrl: 'https://trader.degiro.nl/pa/secure/' } });
    }
    if (u.includes('/pa/secure/client')) {
      return json({ data: { intAccount: 42, id: 'tok', displayName: 'X' } }); // leak-check: ok — invented
    }
    if (u.includes('/v5/update/')) {
      return json({
        portfolio: { value: [
          { id: '900', value: [{ name: 'size', value: 10 }, { name: 'price', value: 39 }, { name: 'value', value: 390 }] },
        ] },
        totalPortfolio: { value: [{ name: 'total', value: 890 }, { name: 'totalCash', value: 500 }] },
        cashFunds: { value: [{ value: [{ name: 'currencyCode', value: 'EUR' }, { name: 'value', value: 500 }] }] },
      });
    }
    if (u.includes('/v4/transactions')) {
      return json({ data: inWindow(u, [
        { id: 1, date: iso(2) + 'T10:00:00', productId: 900, quantity: 10, price: 30, currency: 'EUR', totalPlusFeeInBaseCurrency: -300.5, feeInBaseCurrency: -0.5 },
      ]) });
    }
    if (u.includes('/v6/accountoverview')) {
      return json({ data: { cashMovements: inWindow(u, [
        { id: 1, date: iso(0) + 'T09:00:00', description: 'Storting', change: 1000, currency: 'EUR', type: 'CASH_TRANSACTION' },
        { id: 2, date: iso(2) + 'T10:00:00', description: 'Koop 10 @ 30 EUR', change: -300, currency: 'EUR', productId: 900, type: 'TRANSACTION' },
        { id: 3, date: iso(2) + 'T10:00:00', description: 'Transactiekosten', change: -0.5, currency: 'EUR', type: 'CASH_TRANSACTION' },
        { id: 4, date: iso(9) + 'T09:00:00', description: 'Dividend', change: 12, currency: 'EUR', productId: 900, type: 'CASH_TRANSACTION' },
      ]) } });
    }
    if (u.includes('/v5/products/info')) {
      return json({ data: { 900: { id: 900, name: 'Testable NV', symbol: 'TST', isin: 'NL0000000000', currency: 'EUR', productType: 'STOCK', vwdId: '900', vwdIdentifierType: 'issueid', closePrice: 39 } } });
    }
    if (u.includes('charting.vwdservices.com')) return json(chart('900', 39));
    return json({});
  };
  return { handler, calls };
}

const json = (o) => new Response(JSON.stringify(o), { status: 200 });

/**
 * Only the rows that fall inside the window the caller asked for.
 *
 * The first version of this returned every row for every window, and the sync
 * refused to store them — correctly. Nineteen windows produced nineteen copies
 * of one transaction, all sharing a storage key, and the collision guard added
 * in 0.9.0 stopped the write and said so. Worth recording that the guard fired:
 * that defect once lost 46 cash movements.
 */
function inWindow(url, rows) {
  const m = /fromDate=(\d\d)\/(\d\d)\/(\d{4})&toDate=(\d\d)\/(\d\d)\/(\d{4})/.exec(url);
  if (!m) return rows;
  const from = `${m[3]}-${m[2]}-${m[1]}`;
  const to = `${m[6]}-${m[5]}-${m[4]}`;
  return rows.filter((r) => {
    const d = String(r.date).slice(0, 10);
    return d >= from && d <= to;
  });
}

async function withBroker(broker, fn) {
  const realChrome = globalThis.chrome;
  const realFetch = globalThis.fetch;
  globalThis.chrome = { cookies: { get: async () => ({ value: 'COOKIE' }) } };
  globalThis.fetch = broker.handler;
  try {
    // US-80: a seven-step sync makes a dozen requests, each spaced 1,1 s apart
    // by the queue rule 5 owns. Faked, the same requests happen in the same
    // order without the wall clock.
    return await underFakeClock(() => fn());
  } finally {
    globalThis.chrome = realChrome;
    globalThis.fetch = realFetch;
  }
}

const wipe = () => store.wipeAll();

// --- the tests ---------------------------------------------------------------

test('a whole sync runs its steps in order and stores what it fetched', async (t) => {
  await wipe();
  const broker = fakeBroker();
  const steps = [];

  await withBroker(broker, async () => {
    const result = await sync.runSync({ force: true, onProgress: (e) => steps.push(e.phase) });
    assert.ok(result, 'the sync resolved');
  });

  // The seven steps SPEC §6 describes, in the order the connection check reports.
  const order = [...sync.SYNC_STEPS, 'done'];
  const seen = order.filter((s) => steps.includes(s));
  assert.deepEqual(seen, order.filter((s) => seen.includes(s)), 'phases arrive in the documented order');
  assert.ok(steps.includes('done'), 'and it finishes');

  assert.equal((await store.getAll('transactions')).length, 1);
  assert.equal((await store.getAll('cashflows')).length, 4);
  assert.equal((await store.getAll('products')).length, 1);
  assert.ok((await store.getAll('prices')).length >= 1, 'a price series was stored');
  assert.equal(await store.getMeta('lastError', 'unset'), null, 'a clean run clears the last error');
});

test('what was stored reconstructs to what the broker said it was worth', async () => {
  // The acceptance test of the whole project, run over a sync rather than over
  // an export: SPEC §6 makes agreement with the broker's own total the check.
  const { computePortfolio } = await import('../src/lib/engine.js');
  const products = Object.fromEntries((await store.getAll('products')).map((p) => [p.id, p]));
  const prices = await store.getPriceMap();
  const r = computePortfolio({
    transactions: await store.getAll('transactions'),
    cashRows: await store.getAll('cashflows'),
    products,
    prices,
    today: await store.getMeta('lastDataDate'),
    liveTotal: await store.getMeta('liveTotal', null),
  });
  assert.ok(r.days.length > 0, 'a history came out');
  assert.equal(r.warnings.filter((w) => w.code === 'no-data').length, 0);
  // 10 shares closing at 39 plus 711.50 of cash — the deposit less the trade,
  // its fee and plus the dividend.
  assert.ok(Math.abs(r.totals.positions - 390) < 0.01, `positions ${r.totals.positions}`);
  assert.ok(Math.abs(r.totals.cash - 711.5) < 0.01, `cash ${r.totals.cash}`);
});

test('a second sync does not refetch product details it already has', async () => {
  const broker = fakeBroker();
  await withBroker(broker, async () => {
    await sync.runSync({ force: true, onProgress: () => {} });
  });
  const productCalls = broker.calls.filter((u) => u.includes('/products/info'));
  assert.equal(productCalls.length, 0, 'the one product was already known');
});

test('US-79 — disconnect forgets who, keeps what, and stops reaching out', async () => {
  /**
   * The request was *"a logout button — throw the token away"*, followed by
   * *"but the figures freeze"*, which is the opposite of `wipeAndResync`. So this
   * asserts both halves at once: nothing identifying survives, and nothing else is
   * gone.
   *
   * AC2 is checked **against the exported constant** rather than against four
   * names written out here. A key added to `IDENTIFYING_META` next month fails
   * this test on the day it is added, which is the whole reason that list exists —
   * writing the names out again is how the 0.10.0 export leaked three of them.
   */
  await wipe();
  const broker = fakeBroker();
  await withBroker(broker, () => sync.runSync({ force: true, onProgress: () => {} }));

  for (const key of store.IDENTIFYING_META) {
    // Not all four are written by a sync; the ones that are must be there, or the
    // test below proves nothing.
    if (key === 'intAccount' || key === 'userToken' || key === 'displayName') {
      assert.notEqual(await store.getMeta(key, null), null, `${key} should be cached before a disconnect`);
    }
  }
  const before = {
    transactions: (await store.getAll('transactions')).length,
    cashflows: (await store.getAll('cashflows')).length,
    products: (await store.getAll('products')).length,
    prices: (await store.getAll('prices')).length,
    derived: await store.getDerived(),
    lastSyncAt: await store.getMeta('lastSyncAt', 0),
  };
  assert.ok(before.transactions && before.cashflows && before.derived, 'there is something to freeze');

  const out = await sync.disconnectAccount();
  assert.deepEqual(out.forgotten, store.IDENTIFYING_META);

  // AC2: gone, and *gone* rather than set to null — a row holding null is a row.
  const rows = await store.getAll('meta');
  const keys = new Set(rows.map((r) => r.key));
  for (const key of store.IDENTIFYING_META) {
    assert.ok(!keys.has(key), `${key} still exists in meta after a disconnect`);
  }

  // AC7: nothing else was touched. The figures are the point of the feature.
  assert.equal((await store.getAll('transactions')).length, before.transactions);
  assert.equal((await store.getAll('cashflows')).length, before.cashflows);
  assert.equal((await store.getAll('products')).length, before.products);
  assert.equal((await store.getAll('prices')).length, before.prices);
  assert.deepEqual(await store.getDerived(), before.derived);
  assert.equal(await store.getMeta('lastSyncAt', 0), before.lastSyncAt, 'the as-of date survives — it is what dates the figures');

  // AC4: and both UIs can say so.
  const status = await sync.getStatus({ includeDerived: true });
  assert.equal(status.disconnected, true);
  assert.ok(status.disconnectedAt, 'with a date');
  assert.ok(status.derived, 'and the figures still render from the cache');
});

test('US-79 AC3 — a disconnected account is reached by nothing but a press of Sync', async () => {
  /**
   * The trap that decides whether the story is worth building: `sw.js` arms a
   * periodic sync, and the next firing calls `resolveSession`, which re-reads
   * `/pa/secure/client` and re-caches everything the disconnect deleted. A logout
   * that only deletes rows has an hour's half-life.
   */
  const broker = fakeBroker();
  await withBroker(broker, async () => {
    const out = await sync.runSync({ scheduled: true });
    assert.equal(out.skipped, 'disconnected', 'the alarm and the tab listener are refused');
  });
  assert.equal(broker.calls.length, 0, 'not one request left the extension');

  // And the way back is the ordinary path: no cached identifiers, so
  // `resolveSession` fetches them exactly as it does on a first run.
  const reconnect = fakeBroker();
  await withBroker(reconnect, () => sync.runSync({ force: true, onProgress: () => {} }));
  assert.ok(reconnect.calls.some((u) => u.includes('/pa/secure/client')), 'the session was resolved again');
  assert.equal(await store.getMeta('disconnected', 'unset'), false, 'and the flag is cleared');
  assert.notEqual(await store.getMeta('intAccount', null), null, 'the account number is back, from the cookie');
});

test('US-79 — nothing anywhere removes DEGIRO’s own cookie, and the alarm is disarmed', () => {
  /**
   * AC6, asserted rather than intended. Deleting `JSESSIONID` would log the reader
   * out of their own trading tab, and acting on the broker's session is the mirror
   * image of rule 9 — the extension reads a session it did not create and writes
   * nothing back. The only cookie call in this codebase is a `get`.
   *
   * AC3's other half — the disconnect message clears the alarm, a pressed Sync
   * re-arms it, and `tab-ready` reaches `runSync` as `scheduled` — used to be
   * asserted here by regexes over `sw.js`'s source. It is now *executed*, against
   * a fake `chrome`, in `test/sw.test.js`. What stays here is what a fake
   * `chrome` cannot see: the one caller that is not a message at all (the alarm),
   * and the absence of two things across five files.
   */
  const src = ['../src/sw.js', '../src/lib/sync.js', '../src/lib/session.js', '../src/ui/app.js', '../src/ui/popup.js']
    .map((f) => readFileSync(new URL(f, import.meta.url), 'utf8'))
    .join('\n');
  assert.ok(!/cookies\.remove|cookies\.set/.test(src), 'the broker’s cookie is not ours to delete or write');

  const sw = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /runSync\(\{ scheduled: true \}\).*alarm-sync/s, 'the alarm is a caller that is not a person');
  assert.ok(!/tabs\.onUpdated/.test(sw), 'the old per-page-load trigger is removed, not left beside the new one');
});

test('US-79 — the action states what it does, and the verdict is dated rather than softened', () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../src/ui/app.html', import.meta.url), 'utf8');

  // AC1: in the More menu, next to Wipe & resync but not dressed as it — this one
  // destroys nothing.
  assert.match(html, /id="btn-disconnect"[^>]*role="menuitem"/);
  const item = html.slice(html.indexOf('id="btn-disconnect"'), html.indexOf('id="btn-disconnect"') + 200);
  assert.ok(!/class="[^"]*danger/.test(item), 'a disconnect is not a destructive action');

  // The confirm says all three things a reader could reasonably fear.
  const at = app.indexOf('Disconnect this account?');
  assert.ok(at > 0, 'the confirm exists');
  const confirmText = app.slice(at, at + 500);
  for (const phrase of ['forgotten', 'syncing stops', 'stay logged in at DEGIRO']) {
    assert.ok(confirmText.includes(phrase), `the confirm does not mention: ${phrase}`);
  }

  // AC8: three sentences, through `t()`, on a control reachable by hover *and*
  // focus — which is what the second delegated root is for.
  assert.match(app, /btn-disconnect-tip'\)\.dataset\.tip/);
  // The delegated root list grew with US-93 (the Positions header and its
  // chooser joined), so this pins the intent rather than the old two-entry
  // literal: the More menu is one of the decided roots.
  assert.match(app, /\{ el: \$\('#more-menu'\), tap: true \}/);
  const tipBlock = app.slice(app.indexOf("btn-disconnect-tip').dataset.tip"), app.indexOf("btn-disconnect-tip').setAttribute"));
  assert.equal((tipBlock.match(/tr\(/g) ?? []).length, 3, 'three sentences, each translated');

  // AC5: the verdict gains a date and keeps its level. `asOfClause` returns a
  // suffix and nothing else — no branch anywhere turns a red verdict amber.
  const clause = app.slice(app.indexOf('function asOfClause'), app.indexOf('function renderBanners'));
  assert.match(clause, /data\.disconnected \?/);
  assert.ok(!/error|warn|'ok'/.test(clause), 'the clause must not touch the level or the colour');
});

test('a failure part-way leaves an error a person can act on, not a half-written state', async () => {
  const broker = fakeBroker({ fail: { on: '/v6/accountoverview', status: 500 } });
  const before = (await store.getAll('cashflows')).length;

  // It resolves rather than rejecting: an alarm drives this, and an unhandled
  // rejection in a service worker helps nobody. The failure has to be *findable*
  // instead, which is what the popup and the bug report read.
  await withBroker(broker, async () => {
    await sync.runSync({ force: true, onProgress: () => {} });
  });

  const err = await store.getMeta('lastError', null);
  assert.ok(err, 'the failure was recorded');
  assert.ok(err.reason, 'and it names the step that broke');
  assert.doesNotMatch(JSON.stringify(err), /COOKIE/, 'without carrying the session cookie');
  assert.equal((await store.getAll('cashflows')).length, before, 'nothing was half-written');
});

test('an expired session stops rather than retrying, and says to log in', async () => {
  const broker = fakeBroker({ fail: { on: '/v5/update/', status: 401 } });
  await withBroker(broker, async () => {
    await sync.runSync({ force: true, onProgress: () => {} });
  });
  const attempts = broker.calls.filter((u) => u.includes('/v5/update/'));
  assert.equal(attempts.length, 1, 'a rejected session is never retried — that looks like a login attempt');
  const err = await store.getMeta('lastError', null);
  assert.ok(err, 'and the popup has something to show');
  assert.match(JSON.stringify(err), /session|401|expired/i, 'that says the session is the problem');
});

// --- US-112: an unattended sync is a daily one -------------------------------

/**
 * The story is a bug report, not a preference. A reader watched his own DEGIRO
 * portfolio hang on a spinner while our strip said "Syncing…", and the cause is
 * arithmetic rather than mystery: `sw.js` started a sync from `tabs.onUpdated`
 * (since replaced by US-113's `tab-ready`), which fires on every page load, and
 * a sync is dozens of requests spaced 1,1 s apart against the same session the
 * trading page is using. The gate that was supposed to bound this was five
 * minutes — a limit on how often a *person* could click, in a design where
 * nobody clicks.
 *
 * What these four tests pin is the whole of the fix: fresh means no requests,
 * stale means a sync, a pressed button ignores both, and a failure cannot turn
 * every page load back into a backfill.
 */

/** Run `fn` against a broker whose cookie jar is empty. */
async function withoutCookie(broker, fn) {
  const realChrome = globalThis.chrome;
  const realFetch = globalThis.fetch;
  globalThis.chrome = { cookies: { get: async () => null } };
  globalThis.fetch = broker.handler;
  try {
    return await underFakeClock(() => fn());
  } finally {
    globalThis.chrome = realChrome;
    globalThis.fetch = realFetch;
  }
}

test('US-112 — a tab load within a day of the last sync sends nothing at all', async () => {
  await wipe();
  await withBroker(fakeBroker(), () => sync.runSync({ force: true, onProgress: () => {} }));

  // Every DEGIRO page load for the rest of the day is this call.
  const later = fakeBroker();
  const out = await withBroker(later, () => sync.runSync({ scheduled: true }));

  assert.equal(out.skipped, 'fresh');
  assert.equal(later.calls.length, 0, 'not one request left the extension');
  // And the skip does not drag the derived bundle across the worker boundary
  // for a caller that throws it away — under a daily rule this is the common path.
  assert.equal(out.result, undefined);
});

test('US-112 — once the history is a day old, the next tab load syncs', async () => {
  await wipe();
  await withBroker(fakeBroker(), () => sync.runSync({ force: true, onProgress: () => {} }));
  // Both stamps, because a day passing moves both: the attempt gate exists to
  // space out *failures*, and a run that succeeded wrote them within a second
  // of each other.
  const yesterday = Date.now() - 25 * 60 * 60 * 1000;
  await store.setMeta('lastSyncAt', yesterday);
  await store.setMeta('lastSyncAttemptAt', yesterday);

  const tomorrow = fakeBroker();
  const out = await withBroker(tomorrow, () => sync.runSync({ scheduled: true }));

  assert.notEqual(out.skipped, 'fresh');
  assert.ok(tomorrow.calls.some((u) => u.includes('/v6/accountoverview')), 'it fetched');
});

test('US-112 — pressing Sync is never refused, however fresh the data is', async () => {
  await wipe();
  await withBroker(fakeBroker(), () => sync.runSync({ force: true, onProgress: () => {} }));

  // Same second, so both gates would refuse a run nobody asked for.
  const pressed = fakeBroker();
  const out = await withBroker(pressed, () => sync.runSync({ force: true, onProgress: () => {} }));

  assert.equal(out.ok, true);
  assert.equal(out.skipped, undefined, 'force is what a person means');
  assert.ok(pressed.calls.some((u) => u.includes('/v6/accountoverview')));
});

test('US-112 — a sync that failed part-way is not restarted by the next page load', async () => {
  await wipe();
  /**
   * The hole a plain 24-hour rule would leave, and the reason the second gate
   * exists: `lastSyncAt` is written only on success, so an account whose sync
   * keeps failing is never "fresh". Without a stamp on the *attempt*, every page
   * load would start the whole backfill again — the original defect, amplified.
   */
  const broke = fakeBroker({ fail: { on: '/v4/transactions', status: 500 } });
  const failed = await withBroker(broke, () => sync.runSync({ scheduled: true }));
  assert.equal(failed.ok, false, 'the run reached the network and did not finish');
  assert.equal(await store.getMeta('lastSyncAt', 0), 0, 'so nothing marked it fresh');

  const reload = fakeBroker();
  const out = await withBroker(reload, () => sync.runSync({ scheduled: true }));
  assert.equal(out.skipped, 'cooldown');
  assert.equal(reload.calls.length, 0, 'the backfill did not start over');
});

test('US-112 — a run that stopped before reaching DEGIRO does not hold back the next one', async () => {
  await wipe();
  /**
   * The mirror of the test above. "Not logged in" costs DEGIRO nothing — the
   * cookie is read from the jar and the run stops — and the next page load is
   * exactly the moment it might work. Arming the retry gate on those would make
   * logging in feel broken for half an hour.
   */
  const noSession = fakeBroker();
  const refused = await withoutCookie(noSession, () => sync.runSync({ scheduled: true }));
  assert.equal(refused.ok, false);
  assert.equal(noSession.calls.length, 0, 'nothing was sent, so nothing is owed');

  const loggedIn = fakeBroker();
  await withBroker(loggedIn, () => sync.runSync({ scheduled: true }));
  assert.ok(loggedIn.calls.some((u) => u.includes('/v6/accountoverview')), 'it syncs straight away');
});

/**
 * The race the wipe and the disconnect used to lose, made to happen on purpose.
 *
 * A sync A is in flight. The wipe (or disconnect) is asked for and waits on it.
 * The moment A settles, a new sync B is asked for from A's own `then`, which runs
 * after the slot is cleared and before the waiter resumes. That is the gap: with
 * the slot free, B started and the wipe ran underneath it. B is held at its first
 * request so the state can be read while it is in flight.
 */
async function raceAgainstASync(demand) {
  const broker = fakeBroker();
  const inner = broker.handler;
  let hold = null;
  broker.handler = async (url) => {
    if (hold) {
      const h = hold;
      hold = null;
      h.reached();
      await h.release;
    }
    return inner(url);
  };
  const gate = () => {
    const g = {};
    g.release = new Promise((r) => { g.open = r; });
    g.arrived = new Promise((r) => { g.reached = r; });
    return g;
  };

  let atStall = null;
  await withBroker(broker, async () => {
    await sync.runSync({ force: true, onProgress: () => {} }); // something to lose
    const gateA = gate();
    hold = gateA;
    const a = sync.runSync({ force: true });
    await gateA.arrived;

    const demanded = demand();
    const gateB = gate();
    const startB = () => {
      hold = gateB;
      return sync.runSync({ force: true });
    };
    const b = a.then(startB, startB); // one tick: ahead of the waiter's own resumption
    gateA.open();
    await gateB.arrived;
    await new Promise((r) => setImmediate(r));
    atStall = {
      transactions: (await store.getAll('transactions')).length,
      disconnected: await sync.isDisconnected(),
    };
    gateB.open();
    await Promise.all([demanded, b]);
  });
  return atStall;
}

test('a wipe holds the sync slot: a sync that starts while it waits does not run underneath it', async () => {
  await wipe();
  const atStall = await raceAgainstASync(() => sync.wipeAndResync());
  assert.equal(atStall.transactions, 1, 'the wipe had not emptied the stores while a sync was still writing');
  assert.equal((await store.getAll('transactions')).length, 1, 'and afterwards there is one coherent history');
  assert.equal((await store.getAll('cashflows')).length, 4);
});

test('a disconnect holds the sync slot: it does not forget under a sync that is still running', async () => {
  await wipe();
  const atStall = await raceAgainstASync(() => sync.disconnectAccount());
  assert.equal(atStall.disconnected, false, 'not disconnected while a sync was still running');
  assert.equal(await sync.isDisconnected(), true, 'but disconnected once it let go');
  const keys = new Set((await store.getAll('meta')).map((r) => r.key));
  for (const key of store.IDENTIFYING_META) assert.ok(!keys.has(key), `${key} survived the disconnect`);
});

test('a window DEGIRO refused is asked for again by the next sync, not left behind the watermark', async () => {
  // The page says "Press Sync now to try them again". The watermark moves to today
  // either way, so without the stored gap the next run starts ten days back, never
  // asks for the missing month, and clears the warning over a history with a hole.
  await wipe();
  const broken = fakeBroker();
  const healthy = broken.handler;
  const deposit = { id: 9, date: '2025-03-01T09:00:00', description: 'Storting', change: 50, currency: 'EUR', type: 'CASH_TRANSACTION' };
  let refusing = true;
  broken.handler = async (url) => {
    const u = String(url);
    if (u.includes('/v6/accountoverview')) {
      const m = /fromDate=(\d\d)\/(\d\d)\/(\d{4})&toDate=(\d\d)\/(\d\d)\/(\d{4})/.exec(u);
      const from = `${m[3]}-${m[2]}-${m[1]}`;
      const to = `${m[6]}-${m[5]}-${m[4]}`;
      if (refusing && from <= '2026-06-03' && to >= '2026-06-03') return new Response('', { status: 502 });
      const res = await (await healthy(url)).json();
      if (from <= '2025-03-01' && to >= '2025-03-01') res.data.cashMovements.push(deposit);
      return json(res);
    }
    return healthy(url);
  };

  await withBroker(broken, () => sync.runSync({ force: true, onProgress: () => {} }));
  assert.equal((await store.getAll('cashflows')).length, 1, 'June is missing after the first run');
  assert.ok((await store.getMeta('missingWindows'))?.length, 'and the run said so');

  // Nobody pressed anything: the daily run does not ask again, and the warning stays.
  const reports = () => broken.calls.filter((u) => /accountoverview|transactions/.test(u)).length;
  const gaps = await store.getMeta('missingWindows');
  let before = reports();
  const yesterday = Date.now() - 25 * 60 * 60 * 1000;
  await store.setMeta('lastSyncAt', yesterday);
  await store.setMeta('lastSyncAttemptAt', yesterday);
  const daily = await withBroker(broken, () => sync.runSync({ scheduled: true, onProgress: () => {} }));
  assert.ok(daily.ok && !daily.skipped, 'the daily run ran');
  assert.equal(reports() - before, 2, 'one window per source, as without a gap');
  assert.deepEqual(await store.getMeta('missingWindows'), gaps, 'the warning is still there');

  // A pressed Sync asks for the refused months only, once with one retry each.
  before = reports();
  await withBroker(broken, () => sync.runSync({ force: true, onProgress: () => {} }));
  assert.ok(reports() - before <= 2 + 2 * gaps.length, `${reports() - before} requests for ${gaps.length} gap(s)`);
  assert.deepEqual(await store.getMeta('missingWindows'), gaps);

  refusing = false;
  await withBroker(broken, () => sync.runSync({ force: true, onProgress: () => {} }));
  assert.equal((await store.getAll('cashflows')).length, 5, 'the refused month was fetched after all');
  assert.equal(await store.getMeta('missingWindows'), null);
});

test('a price series older than the tail window is fetched in full, not topped up with a hole in it', async () => {
  // The daily tail is three months. A sync after a longer break asked for only
  // those, so the months between the last stored close and the tail never
  // arrived and every later sync asked for the tail again.
  const { addDays, todayISO } = await import('../src/lib/dates.js');
  const periods = async (lastCloseDaysAgo) => {
    await wipe();
    await store.putAll('products', [{ id: '900', name: 'Testable NV', currency: 'EUR', vwdId: '900', vwdIdType: 'issueid' }]);
    await store.putAll('prices', [{
      vwdId: '900', start: addDays(todayISO(), -lastCloseDaysAgo - 5), stepDays: 1,
      points: [{ offsetDays: 0, close: 39 }, { offsetDays: 5, close: 39 }],
    }]);
    const broker = fakeBroker();
    await withBroker(broker, () => sync.runSync({ force: true, onProgress: () => {} }));
    return broker.calls.filter((u) => u.includes('charting.vwdservices.com')).map((u) => new URL(u).searchParams.get('period'));
  };

  assert.deepEqual(await periods(10), ['P3M'], 'a recent series needs only the tail');
  assert.deepEqual(await periods(200), ['P50Y'], 'an old one is fetched whole');
});
