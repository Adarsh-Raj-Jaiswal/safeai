import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { summarize } from '../src/aggregate.js';
import { isoShift, load } from '../src/load.js';

const row = (overrides = {}) => ({
  service: 'search',
  date: '2026-02-01',
  requests: 100,
  errors: 2,
  p95_ms: 50,
  cost_usd: 12,
  ...overrides,
});

test('cleans numeric values, clamps errors, and keeps the first duplicate', () => {
  const data = load([
    row({ service: ' Search ', requests: '1,200', errors: '12' }),
    row({ service: 'SEARCH', requests: 3600, errors: 36 }),
    row({ date: '2026-02-02', requests: 10, errors: 21, p95_ms: null, cost_usd: -3 }),
    row({ date: '2026-02-03', requests: -10 }),
    row({ date: '2026-02-04T12:00:00Z', errors: 'unknown', p95_ms: 0 }),
  ]);

  assert.equal(data.rows.length, 3);
  const [first, clamped, invalidErrors] = data.rows;
  assert.equal(first.service, 'search');
  assert.equal(first.requests, 1200);
  assert.equal(first.errors, 12);
  assert.equal(clamped.errors, clamped.requests);
  assert.equal(clamped.p95_ms, null);
  assert.equal(clamped.cost_usd, null);
  assert.equal(invalidErrors.date, '2026-02-04');
  assert.equal(invalidErrors.errors, 0);
  assert.equal(invalidErrors.p95_ms, null);
  assert.match(data.notes.join('\n'), /duplicate.*raw service names differ.*3x the traffic, probably mislabelled/);
  for (const phrase of ['clamped', 'p95 missing', 'negative cost', 'invalid errors', 'requests are invalid']) {
    assert.ok(data.notes.some(note => note.includes(phrase)), `Expected note containing ${phrase}`);
  }
});

test('sorts by date and service and reports out-of-window rows together', () => {
  const data = load([
    row({ date: '2026-03-01' }),
    row({ date: '2026-01-30' }),
    row({ date: '2026-02-12' }),
    row({ date: '2026-01-29' }),
    row({ date: '2026-01-31' }),
    row({ date: '2026-03-01', service: 'auth-api' }),
  ]);

  assert.equal(data.start, '2026-01-31');
  assert.equal(data.end, '2026-03-01');
  assert.deepEqual(data.rows.map(({ date, service }) => `${date} ${service}`), [
    '2026-01-31 search', '2026-02-12 search', '2026-03-01 auth-api', '2026-03-01 search',
  ]);
  assert.ok(data.notes.some(note => note.includes('out-of-order')));
  const windowNotes = data.notes.filter(note => note.includes('outside'));
  assert.equal(windowNotes.length, 1);
  assert.match(windowNotes[0], /Dropped 2 row/);
});

test('keeps a row with zero requests', () => {
  const { rows } = load([row({ requests: 0, errors: 0 })]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].requests, 0);
});

test('cleans the real October dataset and reports the known issues', async () => {
  const file = new URL('../data/service-usage.json', import.meta.url);
  const { rows, start, end, notes } = load(JSON.parse(await readFile(file, 'utf8')));

  assert.equal(rows.length, 239);
  assert.equal(start, '2026-10-01');
  assert.equal(end, '2026-10-30');
  assert.ok(notes.length >= 3);
  assert.ok(notes.some(note => note.includes('2026-10-19') && note.includes('probably mislabelled')));
  assert.ok(notes.some(note => note.includes('2026-10-09 search') && note.includes('negative cost')));
  assert.ok(notes.some(note => note.includes('p95 missing')));
  assert.ok(notes.some(note => note.includes('duplicate')));
});

const trendEnd = '2020-01-15';

function trendRows(service, priorErrors, recentErrors) {
  return Array.from({ length: 14 }, (_, index) => row({
    service,
    date: isoShift(trendEnd, index - 13),
    requests: 1000,
    errors: index < 7 ? priorErrors : recentErrors,
  }));
}

test('error rate is null when there is no traffic', () => {
  const data = load([{ service: 'a', date: '2026-01-01', requests: 0, errors: 0 }]);
  const { totals, services, notes } = summarize(data);

  assert.equal(totals.errorRate, null);
  assert.equal(totals.p95, null);
  assert.equal(totals.cost, null);
  assert.equal(services[0].errorRate, null);
  assert.equal(services[0].status, 'unknown');
  assert.equal(notes, data.notes);
});

test('trend is anchored to data end, not today', () => {
  const { window, services } = summarize(load(trendRows('x', 10, 50)));
  const x = services.find(item => item.service === 'x');

  assert.equal(window.end, trendEnd);
  assert.equal(window.recentFrom, '2020-01-09');
  assert.equal(window.priorFrom, '2020-01-02');
  assert.equal(x.status, 'worsening');
  assert.ok(Math.abs(x.deltaPp - 4) < 0.00001);
});

test('trend is unaffected by service filter', () => {
  const data = load([...trendRows('x', 10, 50), ...trendRows('y', 10, 10)]);
  const filtered = summarize(data, { service: 'y' });

  assert.deepEqual(filtered.services.map(item => item.service), ['y']);
  assert.equal(filtered.totals.requests, 14_000);
  assert.deepEqual(filtered.callouts, ['x: error rate 1.00% → 5.00% over the last 7 days (+4.00pp)']);

  const dateFiltered = summarize(data, { from: '2020-01-02', to: '2020-01-02' });
  const x = dateFiltered.services.find(item => item.service === 'x');
  assert.equal(dateFiltered.totals.days, 1);
  assert.equal(x.days, 14);
  assert.equal(x.daysShown, 1);
  assert.equal(x.errorRate, 0.01);
  assert.equal(x.status, 'worsening');
  assert.deepEqual(dateFiltered.callouts, filtered.callouts);
});

test('worsening gate requires BOTH conditions', () => {
  const data = load([
    ...trendRows('misses-ratio', 120, 126),
    ...trendRows('misses-delta', 20, 24),
    ...trendRows('at-delta', 10, 15),
  ]);
  const { services } = summarize(data);
  const byName = Object.fromEntries(services.map(item => [item.service, item]));

  assert.equal(byName['misses-ratio'].status, 'steady');
  assert.equal(byName['misses-delta'].status, 'steady');
  assert.equal(byName['at-delta'].status, 'worsening');
});

test('real file: search is worsening, ledger is steady', async () => {
  const file = new URL('../data/service-usage.json', import.meta.url);
  const { totals, services, callouts } = summarize(load(JSON.parse(await readFile(file, 'utf8'))));
  const byName = Object.fromEntries(services.map(item => [item.service, item]));
  const { search, ledger, 'web-gateway': webGateway, 'payments-api': payments } = byName;

  assert.equal(search.status, 'worsening');
  assert.ok(search.priorRate >= 0.008 && search.priorRate <= 0.009);
  assert.ok(search.recentRate >= 0.026 && search.recentRate <= 0.028);
  assert.ok(search.deltaPp >= 1.8 && search.deltaPp <= 1.9);
  assert.equal(ledger.status, 'steady');
  assert.equal(webGateway.days, 29);
  assert.equal(webGateway.daysShown, 29);
  assert.equal(payments.days, 30);
  assert.equal(payments.daysShown, 30);
  assert.ok(totals.requests >= 44_220_000 && totals.requests <= 44_240_000);
  assert.equal(totals.errors, 167_518);
  assert.ok(totals.errorRate >= 0.0037 && totals.errorRate <= 0.0039);
  assert.equal(callouts.length, 1);
  assert.match(callouts[0], /search/);
});
