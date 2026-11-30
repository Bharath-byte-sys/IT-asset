# Historical license report preparation

## Implemented on 30 November 2026: the "as of date" option

The License Utilization and Unused License reports now accept one optional **As of date** (API filter `to`). With no date, they show the current inventory, exactly as before.

- **Basis.** The report is an end-of-day UTC snapshot, taken at 23:59:59.999 on the selected date. A date range and a financial year are rejected for these two reports, and so is a future date.
- **Capacity.** Pool capacity and status come from the new append-only `license_pool_capacity_history` table (migration `20261130000003`). Triggers write a row whenever a pool is created or its capacity or status changes, inside the same transaction. This covers setup, capacity revision and renewal.
- **Seats.** Seat status comes from each allocation's latest `license_allocation_history` event at or before the snapshot instant, with ties broken by id. Pending and Allocated seats count as occupied; only Allocated seats count as assigned. Organization attribution uses the employee membership effective on the selected date.
- **Price.** The unused-cost estimate uses the unique financial period effective on the selected date, checked against the subscription's recorded capacity at the snapshot instant. Demo, fixed-price and mismatched quotes are excluded as before.
- **Baseline.** A pool never updated since creation is recorded from its creation time. Any other pool is recorded from the migration time. Pools without capacity evidence for a date are excluded, and the report shows how many were excluded (`poolsWithoutCapacityEvidence`). An unknown capacity is never shown as a number. On the live database, the six active pools have evidence from 26 November 2026.
- **Evidence.** The acceptance cases are covered by `backend/tests/phase1-workflow-mysql.test.js`: capacity 20, then 25 after the revision, then 30 after the renewal; unused cost USD 9,000.00, then USD 12,650.00; and earlier dates stay unchanged after later changes. `backend/tests/license-reports.test.js`, `backend/tests/reports-api.test.js` and `frontend/tests/reports-snapshot.test.jsx` cover the query, validation and screen.

The analysis below records the evidence review that led to this option.

## Original preparation

RP04 and RP08 retain the current snapshot behavior. The following inventory and fixture cases prepare a decision about historical License Utilization and Unused License reports. Existing Employee Allocations and License Movement date filters continue to show recorded rows and events.

## Read-only coverage

A read-only transaction on local MySQL `it_asset_management` on 28 November 2026 (UTC) measured table counts and dates. The figures describe the database at inspection.

| Source | Recorded evidence | Limit |
| --- | --- | --- |
| `subscription_terms` | 52 terms. Twelve have a recorded start and six have a recorded end. The known start dates are 26 November 2026. | Term dates establish the known contract window. A missing start prevents date-specific confirmation for that term. An open end is a supported state. A term has no capacity breakdown by pool. |
| `subscription_financial_history` | 12 periods, all effective from 26 November 2026. All record quantity and monthly equivalent. Six have an open end. | A unique applicable genuine financial period can establish the contract quantity and quoted cost. Quantity is subscription-wide. Multiple pools require separate evidence for each pool's capacity and eligibility. |
| `subscription_license_pools` | 12 pools created on 26 November 2026. Six are active and six rows have an update timestamp later than creation. Each subscription has at most one pool in this database snapshot. | The row records present capacity and status. The creation or update timestamp alone does not establish former values. Single-pool capacity revisions record old and new quantities in audit and an effective financial period. Treat matched evidence as case-specific because other pool changes have different evidence. |
| `license_allocations` | 133 rows, 66 allocated and 67 revoked. All have an effective date. No current row has a scheduled expiry date. The recorded allocation dates are 26 November 2026. | Allocation and revocation timestamps anchor known records. Current status and pending-deallocation flags do not describe every prior transition. Stored organization labels identify the allocation snapshot. |
| `license_allocation_history` | 200 events on 26 November 2026, consisting of 133 allocated events and 67 revoked events. Every allocation has a first event, and every existing event predates structured status capture. | Explicit legacy event types preserve the known event itself. A historical state requires corroborated timing and a complete transition chain. The structured fields support reservation, activation, closure, and linked reassignment for future records. |
| `employee_organization_history` | 126 open baseline periods, all effective 27 November 2026. The baseline rows have complete BUH, Division, and Department links. | A recorded membership applies from effective-from, inclusive, to effective-to, exclusive. Pre-baseline allocation snapshots convey attribution at allocation rather than the employee's continuously effective hierarchy. |

The main database supports the current operational snapshot and dated facts with individually complete source evidence. It cannot certify a complete historical portfolio capacity and utilization snapshot for an arbitrary prior date. The date 27 November 2026 is the earliest observed employee membership baseline. Pool quantities, status, and historical pricing still need independent coverage on and after that date. Subscription status, pool status, eligible license type status, employees' effective membership, and staff access scope each require an explicit interpretation for historical reporting.

## Options for review

| Option | Change and dependency |
| --- | --- |
| As-of date | Evaluate membership, allocation events, genuine quote and pool capacity at one approved point in time. Decide the UTC cut-off, expiry treatment when the scheduler has yet to act, and how to show periods with missing or inconsistent records. Show date and coverage in the page and both export contexts. |
| Date range | Define whether the result is one row per daily snapshot, closing snapshot per period, or a separate seat-day aggregate. Decide the basis for utilization on changing purchased capacity, missing days, monthly estimates, and price changes. Apply the same period and provenance to both exporters. |
| Current snapshot exception | Keep RP04 and RP08 current-only for the two capacity reports. Preserve dates in Employee Allocations and License Movement. Record the owner-approved exception. |

If historical capacity is required for general use, define an effective-dated pool capacity and status history with an evidenced baseline. Capture changes transactionally at setup, revision, and renewal. Evaluate whether other eligibility changes also need history before adding storage. Keep older periods marked unknown when evidence is incomplete. Reuse exact monetary and seat calculations and keep estimated unused cost separate from approved posted expenditure. Report access and filter checks continue to require the existing authorization model.

## Prepared acceptance cases

These are proposed fixture expectations for an end-of-day snapshot measured from committed UTC status events, subject to approval. Use an isolated fixture with a genuine per-seat monthly USD term, complete pool capacity evidence and date-bounded memberships. Each row specifies the source facts that a future implementation must reproduce.

| Case | Fixture and expected result |
| --- | --- |
| Historical purchase and available capacity | On D1, purchase ten seats with a USD 50.00 monthly quote and ten priced seats. With four assigned and one reserved, show purchased 10, assigned 4, pending 1, occupied 5, and available 5. Assigned utilization is 40%, occupied capacity is 50%, and the monthly unused estimate is USD 25.00. |
| Reservation and activation | Activate the reservation on D2. Show assigned 5, pending 0, occupied 5, available 5, and unchanged USD 25.00 estimated unused cost. A future-effective reservation remains pending until the chosen status boundary. Exercise both events on the same UTC day and equal timestamps with an ID tie-break. |
| Revocation, expiry, and reassignment | Revoke one assignment on D3. Show assigned 4, occupied 4, available 6, and USD 30.00 estimated unused cost. Test scheduler delay explicitly under the agreed expiry policy. Reassign in one transaction and count the seat once, with attribution moving to the new employee. |
| Capacity and price revision | On D4, change proven capacity to 12 and the monthly quote to USD 72.00 for 12 priced seats. With four assigned, show available 8 and USD 48.00 estimated unused, while D3 retains capacity 10 and USD 30.00. Exercise renewal successor terms with matching and missing capacity evidence. |
| Partial data | For multiple pools with only a subscription-level quote, a legacy ambiguous first event, or overlapping effective periods, signal incomplete evidence. Check for absence of invented quantities, dates, or cost. Distinguish an independently established zero from an unknown value. |
| Pricing protections | Cover fixed pricing, demo contracts, mismatched quantity, a missing quote, and differing currencies. Use the existing exact calculation for an eligible quote and show unavailable for unsupported costs. Reconcile currencies separately. |
| Historical organization attribution | Build consecutive membership periods at a transfer boundary. The earlier date uses the earlier hierarchy, and the transfer date uses the successor. Before 27 November 2026, treat saved allocation snapshots as snapshot provenance and omit unsupported effective membership claims. A shared pool keeps one capacity total across all organization breakdown rows. |
| Authorization, figures, and export parity | Use approved and denied roles and filter by organization, vendor, product, and date. Compare all paged rows, summary totals, Excel records, and PDF records in the same sort order and under the same scope. Assert period, currency, and incomplete-coverage markers in export context. For ranges, test changed prices and capacity on period boundaries and a gap in daily evidence. |

The existing tests cover current whole-pool calculations, effective organization joins, dated movement records, and read-only Excel/PDF parity. The historical date guard stays active until the semantics are approved and the new fixtures pass. [Current report logic](../backend/src/modules/reports/license-reports.repository.js) · [Report checks](../backend/tests/license-reports.test.js) · [Isolated MySQL parity](../backend/tests/cost-allocation-mysql.test.js) · [Structured event migration](../backend/database/migrations/20261127010002_structure_license_allocation_history.cjs) · [Organization history migration](../backend/database/migrations/20261127020001_create_employee_organization_history.cjs)
