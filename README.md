# Service health — daily briefing

This dashboard gives an operations lead a ten-minute morning review of 30 days of usage across eight services. It shows how much traffic the services handled, how often requests failed, and which service to investigate first. The service and date filters let the lead narrow the metrics while keeping any active regression visible.

## Run

```sh
npm start     # → http://localhost:3000
npm test      # node:test, zero dependencies
```

Node 18+. No install step.

## What it shows

- Three headline cards for total requests, overall error rate, and the service with the largest qualifying error-rate increase.
- A red callout for each service whose error rate rose by at least 0.5 percentage points and 20% relative to the preceding seven days.
- A per-service table with day coverage, requests, errors, error rate, seven-day change in percentage points, traffic-weighted p95 latency, and spend.
- Service and date-range filters. Trends use the full data, so filtering leaves regression alerts visible.
- A Data quality footer listing every cleanup action taken on the source file.

## The data is not clean. Here's what I found.

| Issue | Row(s) | Handling |
| --- | --- | --- |
| Exact duplicate | 2026-10-12 `payments-api` | Kept the first row and logged the duplicate. |
| Case variant and likely mislabel | 2026-10-19 `Payments-API` had 588,035 requests, about 6.16× the first `payments-api` row. No `web-gateway` row exists for that day. | Lowercased service names, kept the first `payments-api` row, and logged the likely mislabel without reassigning it. `web-gateway` shows 29/30 days. |
| Missing `p95_ms` | 2026-10-05 `media-resize` and 2026-10-15 `auth-api` | Kept p95 unknown, excluded those rows from the weighted p95 average, and logged both. |
| Negative cost | 2026-10-09 `search` recorded −$130.28. | Treated the cost as unknown, excluded it from spend, and logged it. |
| Out-of-order rows | The 2026-10-25 `ledger` row followed a 2026-10-26 `payments-api` row. | Sorted by date and service before applying the 30-day window and logged the sort. |
| Zero requests | Covered by a synthetic test case. | Preserved the row and returned a `null` error rate when there was no traffic. |

Every cleanup action applied to this file appears in the dashboard’s **Data quality** footer, where a reviewer can inspect the affected rows and what happened to them.

## Weekend vs weekday traffic

Across the 239 cleaned rows, requests summed by UTC calendar day averaged **1,648,288.7 per weekday** over 22 days and **995,870.9 per weekend day** over eight days. Weekend traffic was **60.4%** of weekday traffic, or **39.6% lower**. That regular drop makes day-over-day comparisons misleading, so the Δ column compares the latest seven days with the preceding seven days.

## What I'd change with more time

Flag the October 19 row for data-owner review with its original service name, request count, and the missing `web-gateway` day. If the owner confirms the mislabel, reassign the row to `web-gateway` and record the decision so the corrected 30/30-day totals can be reproduced.

## Where I stopped

I completed the core dashboard and added date-range filtering, regression alerts, and tests. I left out text search and charts.

## How I checked my own work

I sanity-checked the headline numbers by hand against the raw file. Subtracting the two dropped rows (92,895 and 588,035 requests) from 44,910,249 gives 44,229,319 cleaned requests. My initial request total and weekend traffic estimate were both off, and I corrected them before shipping. `npm test` covers the loader rules and the Search regression on the real file. In the browser I selected the healthy `payments-api` service and confirmed the Search regression was still visible.
