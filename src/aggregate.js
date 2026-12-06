import { isoShift } from './load.js';

function rate(errors, requests) {
  return requests > 0 ? errors / requests : null;
}

function metrics(rows) {
  let requests = 0;
  let errors = 0;
  let p95Traffic = 0;
  let weightedP95Sum = 0;
  let cost = null;
  const dates = new Set();

  for (const row of rows) {
    requests += row.requests;
    errors += row.errors;
    dates.add(row.date);
    if (row.p95_ms !== null) {
      p95Traffic += row.requests;
      weightedP95Sum += row.p95_ms * row.requests;
    }
    if (row.cost_usd !== null) cost = (cost ?? 0) + row.cost_usd;
  }

  return {
    requests,
    errors,
    errorRate: rate(errors, requests),
    p95: p95Traffic > 0 ? weightedP95Sum / p95Traffic : null,
    cost,
    days: dates.size,
  };
}

function compareRates(recentRate, priorRate) {
  if (recentRate === null || priorRate === null) {
    return { recentRate, priorRate, deltaPp: null, status: 'unknown' };
  }

  const deltaPp = (recentRate - priorRate) * 100;
  // Allow for floating-point rounding at the inclusive thresholds.
  const rateTolerance = Number.EPSILON;
  const pointTolerance = rateTolerance * 100;
  let status = 'steady';
  if (deltaPp >= 0.5 - pointTolerance && recentRate >= priorRate * 1.2 - rateTolerance) {
    status = 'worsening';
  } else if (deltaPp <= -0.5 + pointTolerance && recentRate <= priorRate * 0.8 + rateTolerance) {
    status = 'improving';
  }
  return { recentRate, priorRate, deltaPp, status };
}

export function summarize({ rows, start, end, notes }, { service = null, from = null, to = null } = {}) {
  const recentDays = 7;
  const recentFrom = end ? isoShift(end, 1 - recentDays) : null;
  const priorFrom = recentFrom ? isoShift(recentFrom, -recentDays) : null;
  const priorTo = recentFrom ? isoShift(recentFrom, -1) : null;

  const filteredRows = [];
  const byService = new Map();
  for (const row of rows) {
    if (!byService.has(row.service)) byService.set(row.service, { full: [], filtered: [] });
    const group = byService.get(row.service);
    group.full.push(row);
    if ((!service || row.service === service) && (!from || row.date >= from) && (!to || row.date <= to)) {
      group.filtered.push(row);
      filteredRows.push(row);
    }
  }

  const allServices = [...byService.keys()].sort((a, b) => a.localeCompare(b)).map(name => {
    const { full, filtered } = byService.get(name);
    const recent = metrics(full.filter(row => row.date >= recentFrom && row.date <= end));
    const prior = metrics(full.filter(row => row.date >= priorFrom && row.date <= priorTo));
    const { days: daysShown, ...filteredMetrics } = metrics(filtered);
    return {
      service: name,
      days: new Set(full.map(row => row.date)).size,
      daysShown,
      ...filteredMetrics,
      ...compareRates(recent.errorRate, prior.errorRate),
    };
  });

  const callouts = allServices
    .filter(row => row.status === 'worsening')
    .sort((a, b) => b.deltaPp - a.deltaPp)
    .map(({ service, priorRate, recentRate, deltaPp }) =>
      `${service}: error rate ${(priorRate * 100).toFixed(2)}% → ${(recentRate * 100).toFixed(2)}% over the last 7 days (+${deltaPp.toFixed(2)}pp)`);

  return {
    window: { start, end, recentFrom, priorFrom, recentDays },
    filters: { service, from, to },
    totals: metrics(filteredRows),
    services: service ? allServices.filter(row => row.service === service) : allServices,
    callouts,
    notes,
  };
}
