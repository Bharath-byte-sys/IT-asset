# License Management audit — 43-item follow-up

This follows the exact IDs and requirement names of the original License Management audit. The original conversation report recorded 23 PASS, 3 FAIL, 8 PARTIAL, 8 NOT IMPLEMENTED and 1 NOT VERIFIED. The criteria below retain the original inventory. The current evidence comes from this audit’s source review, regression results, acceptance fixtures and read-only schema inspection. See the [Phase 1 requirement matrix](phase1-requirement-matrix.md) for the related PRD sections.

See the [new acceptance evidence](phase1-acceptance-evidence.md), [main data integrity check](phase1-database-integrity.md), [finance verification](phase1-finance-and-security.md) and [management decision register](phase1-management-decisions.md). Main inventory measured 112 purchased, 66 assigned, 0 pending, 66 occupied and 46 available across six active pools.

| Current status | Rows |
| --- | ---: |
| PASS | 40 |
| BLOCKED — BUSINESS APPROVAL | 1 |
| PARTIAL | 1 |
| NOT VERIFIED | 1 |
| **Total** | **43** |

## Pool inventory and utilization

| ID | Original requirement | Original status | Current status | Current implementation and remaining work | Evidence |
| --- | --- | --- | --- | --- | --- |
| P1 | Purchased, occupied, and available per pool | PASS | PASS | Operational pool summaries read purchased quantity and reserved/allocated occupancy from MySQL. Pool Views show the saved vendor, product and license type. | license-setup-candidates; it-dashboard-mysql |
| P2 | Available = purchased − occupied | PASS | PASS | Available capacity is purchased less occupied. Pending and allocated occupy capacity. Revoked and expired release it. | license-operational-metrics; license-lifecycle-exit |
| P3 | Operational totals exclude ineligible capacity | FAIL | PASS | Operational eligibility gates the subscription, product/category, type and pool. Domain and archived demo contracts stay outside the current totals. Current operational zero-cost demo entitlements that meet eligibility are included as explicitly identified inventory. | it-dashboard-mysql; license-setup-candidates; subscription-api |
| P4 | Empty data and zero capacity | PASS | PASS | Empty counts stay at zero, zero-capacity ratios are null and an empty/full pool rejects new allocations. | license-operational-metrics; license-allocation-mutations |
| P5 | Search, filters, pagination, summaries, and View | PARTIAL | PASS | Search, filters, totals, paging and detail work through License Pools. Setup choices check current quantity, access and eligibility. | license-setup-candidates; license-allocation-api; frontend license-setup |
| P6 | Consistent list filtering and pagination | PASS | PASS | Allocation list uses validated backend filter/paging options and the portfolio summary remains a distinct weighted total. | license-allocation-api; frontend license-allocations |
| P7 | Weighted utilization and unallocated percentage | NOT IMPLEMENTED | PASS | Weighted occupancy and availability aggregate numerators and denominator across eligible pools. A zero denominator stays undefined; assigned utilization is separately calculated for reporting. | license-operational-metrics; license-reports; it-dashboard-mysql |
| P8 | KPIs and utilization chart backed by operational counts | PARTIAL | PASS | IT dashboards display ten KPI readings and database-derived renewal and seat charts. Pending, assigned, occupied and available are separated. | it-dashboard-mysql; frontend staff-dashboard |

## Allocation eligibility, actions and concurrency

| ID | Original requirement | Original status | Current status | Current implementation and remaining work | Evidence |
| --- | --- | --- | --- | --- | --- |
| A1 | Eligible subscription and employee | PASS | PASS | Pool eligibility and current employee status are checked under the transaction, including explicit exits and expiry guards. | license-allocation-mutations; license-lifecycle-exit; live fixture AC19 |
| A2 | Duplicate prevention and multiple license types | PASS | PASS | Duplicate active/pending allocations, including exclusive license types within the subscription, are rejected. Distinct allowed types can have distinct pools. | license-allocation-mutations; live fixture AC04; schema integrity report |
| A3 | Full pool and concurrent last seat | PASS | PASS | Transaction locks the pool and reads availability on the serialized path. The isolated MySQL fixture sent 20 authenticated requests for the last seat. One returned HTTP 201 and 19 returned HTTP 409. Database checks and conditional uniqueness preserved capacity. | license-allocation-mutations; live fixture AC05 and AC22 |
| A4 | Allocate, revoke, and repeat revoke | PASS | PASS | Allocation reserves a seat, revoke transitions its original row and emits an event, a repeated revoke cannot recapture capacity. | license-allocation-mutations; live fixture AC07 |
| A5 | Reassign and roll back safely | PASS | PASS | Reassignment closes the old row and creates its replacement transactionally, with linked events and shared pool-locking logic. | license-allocation-mutations; live fixture AC08 |
| A6 | Pending and expired lifecycle | PASS | PASS | Pending occupies one seat. Lifecycle only activates eligible due reservations and expires occupied assignments once. | license-lifecycle-exit; notifications-mysql |
| A7 | Eligibility on pending-to-allocated update | PARTIAL | PASS | Lifecycle reruns eligibility before activation. Database allocation update trigger independently checks state change eligibility and protects the stored assignment. | license-lifecycle-exit; allocation safeguard migration and schema review |

## Exit Queue and historical attribution

| ID | Original requirement | Original status | Current status | Current implementation and remaining work | Evidence |
| --- | --- | --- | --- | --- | --- |
| E1 | Flag all outstanding assignments after explicit exit | PASS | PASS | An explicit employee exit flags all outstanding rows pending deallocation. Rows continue to occupy seats until revoked. | license-lifecycle-exit; employee-master-mysql |
| E2 | Individual and bulk revocation | PASS | PASS | Queue handles individual and bulk revoke. Backend preserves historical events and rolls back the batch on a late failure. | license-lifecycle-exit; frontend license-exit |
| E3 | Status filter | FAIL | PASS | Queue status filters nested assignment rows without changing the all-assignment count used by Revoke All. | license-lifecycle-exit; frontend license-exit |
| H1 | Retain initial, revocation, and reassignment events | PASS | PASS | Allocation events retain event, reason, timestamp, allocation, employee and human actor when recorded. | license-allocation-mutations; license-reports; audit-mysql |
| H2 | Explicit previous/new states and related record | PARTIAL | PASS | New movement events persist previous and resulting status and related allocation IDs. Legacy rows expose known references and keep missing metadata null. | license-allocation-mutations; license-reports |
| O1 | Link to Employee Master and assignment-time hierarchy | PASS | PASS | Employee Master lookups populate identity and effective organization. Allocation detail reads persisted assignment snapshots. | license-allocation-api; live fixture AC06 |
| O2 | Preserve organization and cost attribution after transfers | PARTIAL | PASS | Effective-dated membership history supplements protected assignment snapshots. Transfer preserves prior cost attribution. | employee-master-mysql; cost-allocation-preview; live fixture AC15 |

## Financial calculation, allocation and reporting

| ID | Original requirement | Original status | Current status | Current implementation and remaining work | Evidence |
| --- | --- | --- | --- | --- | --- |
| F1 | Opening per-seat charge = quantity × unit price | PASS | PASS | Fixed-point calculator derives subtotal, discount, taxable subtotal, tax and payable total. Opening activation posts a matched financial period and pool atomically. | cost-calculation; subscription-purchase |
| F2 | Monthly equivalent = recurring cycle cost ÷ months | PARTIAL | PASS | Monthly equivalent uses recorded billing duration and discounted pre-tax recurring basis. One-time has no recurring monthly equivalent; accounting recognition is tracked in F10. | cost-calculation; financial-reads |
| F3 | Capacity revision recomputes or validates amounts | FAIL | PASS | Capacity revisions recompute the successor period and reject invalid or mismatched submitted amounts. Failed capacity updates roll back the period revision. | license-setup-candidates; live fixture AC09 |
| F4 | Annualized = monthly recurring × 12 | NOT IMPLEMENTED | PASS | Annualized recurring cost is 12 times monthly recurring equivalent. Portfolio views group by recorded currency. | cost-calculation; it-dashboard-mysql |
| F5 | Monthly cost per purchased seat | NOT IMPLEMENTED | PASS | Monthly per-seat equivalent is recurring monthly cost divided by purchased seats on eligible per-seat pricing. A missing denominator or unsuitable basis yields no seat value. | cost-calculation; financial-reads |
| F6 | Allocated seat cost | NOT IMPLEMENTED | PASS | Assigned-seat cost uses per-seat equivalent and active assignments. Reserved seats keep a separate quantity and estimated value. | cost-calculation; financial-reads |
| F7 | Unused seat cost | NOT IMPLEMENTED | PASS | Available unallocated seat value uses compatible genuine quoted pricing. Posted unallocated reconciliation is separately visible. | license-reports; cost-allocation-mysql; live fixture AC14 |
| F8 | Shared per-seat department cost | NOT IMPLEMENTED | PASS | Shared cost previews use effective seat-days and amount groups with the selected recognition policy. The distinct unallocated remainder preserves total recognized cost. | cost-allocation-preview; cost-allocation-mysql; live fixture AC13 |
| F9 | Dedicated and fixed shared methods | NOT IMPLEMENTED | PASS | Dedicated attribution and fixed shared equal, license-based, percentage and manual methods use effective-dated targets. Rounding reconciles each period. | cost-allocation-mysql; cost-allocation-api; phase1-financial-examples |
| F10 | Centralized recognition and locked monthly ledger | PARTIAL | BLOCKED — BUSINESS APPROVAL | Isolated MySQL verifies calendar-day previews, versions, posting, period close and separate invoices and FX. Official posting is gated by the unresolved accounting basis, tax, FY and currency policy. Main approved ledger remains empty. | financial-reads; cost-allocation-mysql; decision register |
| F11 | License Utilization and Unused License reports | NOT IMPLEMENTED | PARTIAL | Utilization and unused license reports read and export filtered authorized pool data, with active assignment and occupied capacity separate. Both report current snapshots. PRD date range is unavailable for these two types. The workflow verified filtered Excel cells and matching PDF rendering cells. | license-reports; reports-api; cost-allocation-mysql |
| F12 | License Movement History report | PARTIAL | PASS | Movement report returns structured and legacy transition relationships and applies filter/sort controls. PDF and Excel share the same query. | license-reports; reports-api |
| F13 | Display existing posted amounts | PASS | PASS | Authorized views distinguish stored posted period totals and recurring equivalent, with recorded amount history. Source figures and demos are separately labeled. | financial-reads; license-setup-candidates; subscription-api |

## Integrity, access and verification

| ID | Original requirement | Original status | Current status | Current implementation and remaining work | Evidence |
| --- | --- | --- | --- | --- | --- |
| D1 | Vendor → Product → Subscription → Pool → Allocation → Employee | PASS | PASS | Foreign keys connect product and contract to the pool, allocation and employee. Existing source identities and assignment references are preserved. | actual schema and integrity report; live fixture AC01–AC08 |
| D2 | Valid current financial period and purchased quantity | PASS | PASS | All six active main pools have one effective financial period and matching purchased quantity. Setup and revision enforce the guard. Updates that would invalidate reserved seats fail without changing the posted period. | license-setup-candidates; read-only active-pool and effective-period counts |
| D3 | No orphans or duplicate operational subscriptions | PASS | PASS | All 84 foreign-key orphan checks passed. Read-only normalized vendor/product/name grouping found zero duplicate operational groups. Existing compatible multiple contracts for one product are supported. | schema integrity report; live fixture AC03 |
| D4 | Domain and archived-demo separation | PASS | PASS | Domain classification uses product category; normal subscription lists and current licensing totals exclude domains. Archived demos remain separately queryable. | subscription-api; it-dashboard-mysql |
| R1 | Admin, Manager, and BUH boundaries | PASS | PASS | Module grants and server-side role guards control allocation, revocation, setup and capacity revision. BUH has a separate scoped workspace. | license-allocation-api; business-dashboard-api; access-grants-mysql |
| T1 | Exercise allocation, exit, finance, and authorization | PASS | PASS | The complete backend regression passed 269 tests, including four exact financial examples. Two gated fixtures ran separately: 3 counted workflow tests and 1 scale test passed. | [Test results](phase1-audit-report.md), [acceptance](phase1-acceptance-evidence.md), [scale](phase1-performance.md) |
| T2 | Verify real components, refresh, and error handling | PASS | PASS | Component and automated browser suites exercise license pools, allocation, exit queue and workspace routing using fixture data. The final runs passed 118 frontend unit, 66 Chrome directory, 12 sign-in and 18 supplemental UI checks. | [Test results](phase1-audit-report.md) |
| T3 | Signed-in verification against the live API and MySQL | NOT VERIFIED | NOT VERIFIED | An authorized genuine live user session must confirm signed-in main inventory, permissions and refresh. Automated isolated tests and main read-only SQL address separate evidence. | authenticated main-app verification in summary |

The date-filter exception in F11 needs a historical definition and snapshot design or formal acceptance of a current-only report. Finance in F10 requires the business policies and approvals recorded in the management decision register. T3 requires an authorized live user to sign in against the main app. Test names refer to the corresponding `backend/tests/*.test.js` and `frontend/tests/*.test.jsx` files where applicable.
