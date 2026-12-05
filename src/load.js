const isoDay = /^\d{4}-\d{2}-\d{2}$/;

export function isoShift(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function isMissing(value) {
  return value == null || (typeof value === 'string' && value.trim() === '');
}

function parseNumber(value, label, notes) {
  if (isMissing(value)) return null;
  if (typeof value === 'string') {
    value = value.trim();
    if (value.includes(',') && !/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(value)) return null;
    value = Number(value.replaceAll(',', ''));
    if (Number.isFinite(value)) notes.push(`${label}: parsed numeric text`);
  }
  return Number.isFinite(value) ? value : null;
}

function duplicateNote(kept, dropped, rawService) {
  let note = `${dropped.date} ${dropped.service}: duplicate dropped (kept the first row)`;
  if (rawService !== kept.rawService) {
    note += `. The raw service names differ (${JSON.stringify(kept.rawService)} and ${JSON.stringify(rawService)})`;
  }

  const keptRequests = kept.row.requests;
  const droppedRequests = dropped.requests;
  const ratio = Math.max(keptRequests, droppedRequests) / Math.min(keptRequests, droppedRequests);
  if (ratio >= 3) {
    if (keptRequests === 0) {
      note += ` — the dropped row had ${droppedRequests} requests and the kept row had 0, probably mislabelled`;
    } else {
      const multiplier = Number((droppedRequests / keptRequests).toPrecision(3));
      note += ` — the dropped row had ${multiplier}x the traffic, probably mislabelled`;
    }
  }
  return note;
}

export function load(raw, { windowDays = 30 } = {}) {
  if (!Array.isArray(raw)) throw new TypeError('Usage data must be an array');
  if (!Number.isSafeInteger(windowDays) || windowDays < 1) {
    throw new RangeError('windowDays must be a positive integer');
  }

  const notes = [];
  const firstByServiceDay = new Map();
  for (const [index, row] of raw.entries()) {
    const rawService = row?.service;
    const service = typeof rawService === 'string' ? rawService.trim().toLowerCase() : '';
    const date = typeof row?.date === 'string' ? row.date.slice(0, 10) : '';
    if (!service || !isoDay.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`)) || isoShift(date, 0) !== date) {
      notes.push(`Row ${index + 1}: dropped because the service or date is unusable`);
      continue;
    }

    const label = `${date} ${service}`;
    const requests = parseNumber(row.requests, `${label} requests`, notes);
    if (requests === null || requests < 0) {
      notes.push(`${label}: dropped because requests are invalid`);
      continue;
    }

    let errors = parseNumber(row.errors, `${label} errors`, notes);
    if (errors === null || errors < 0) {
      errors = 0;
      notes.push(`${label}: invalid errors set to 0`);
    } else if (errors > requests) {
      errors = requests;
      notes.push(`${label}: errors clamped to requests`);
    }

    let p95_ms = parseNumber(row.p95_ms, `${label} p95`, notes);
    if (p95_ms === null || p95_ms <= 0) {
      p95_ms = null;
      const issue = isMissing(row.p95_ms) ? 'p95 missing' : 'invalid or non-positive p95';
      notes.push(`${label}: ${issue}, treated as unknown`);
    }

    let cost_usd = parseNumber(row.cost_usd, `${label} cost`, notes);
    if (cost_usd === null || cost_usd < 0) {
      const issue = cost_usd < 0 ? 'negative cost' : 'missing or invalid cost';
      cost_usd = null;
      notes.push(`${label}: ${issue}, treated as unknown`);
    }

    if (rawService !== service) notes.push(`${label}: normalised service name from ${JSON.stringify(rawService)}`);
    if (row.date !== date) notes.push(`${label}: shortened date to its first 10 characters`);

    const clean = { ...row, date, service, requests, errors, p95_ms, cost_usd };
    const key = `${date} ${service}`;
    const kept = firstByServiceDay.get(key);
    if (kept) {
      notes.push(duplicateNote(kept, clean, rawService));
    } else {
      firstByServiceDay.set(key, { row: clean, rawService });
    }
  }

  const rows = Array.from(firstByServiceDay.values(), ({ row }) => row);
  if (rows.some((row, index) => index > 0 && row.date < rows[index - 1].date)) {
    notes.push('Sorted out-of-order rows by date and service');
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));

  if (!rows.length) return { rows, start: null, end: null, notes };
  const end = rows.at(-1).date;
  const start = isoShift(end, 1 - windowDays);
  const inWindow = rows.filter(row => row.date >= start);
  const dropped = rows.length - inWindow.length;
  if (dropped) notes.push(`Dropped ${dropped} row(s) outside the ${windowDays}-day window (${start} to ${end})`);
  return { rows: inWindow, start, end, notes };
}
