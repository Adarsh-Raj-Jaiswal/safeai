import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { load } from '../src/load.js';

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
