# AssetCentral Phase 1 performance optimization

This work addresses the SQL and export bottlenecks in [the earlier scale audit](phase1-performance.md) under PRD §10. It keeps the same staff permissions, Business User query scope, date and sort semantics, capacity rules, and approved-posting restrictions.

## Benchmark method

The [benchmark](../backend/tests/phase1-performance-mysql.test.js) ran the preserved pre-change backend and the optimized backend in separate processes against generated loopback MySQL schemas. A source-only copy captured the baseline before edits. Both use the same fixture and matching endpoint filters, sort defaults and export counts. The paginated subscription comparison measures the same first-page user task. The old register fetched the full set and paginated it in the browser, so the legacy unpaged API is also shown separately.

Each fixture uses 1,000 subscriptions, 1,000 employees and pools, 10,000 allocations, 10,000 linked movement events, 10 organization branches, three fixture roles, and 30 controlled postings. Each route gets a warm-up, then seven timed trials. Exports have three timed trials and include all 10,000 matching rows. With these sample sizes, nearest-rank p95 is the maximum. The figures describe one development host and are not a production SLA.

The response timer ends when the entire body arrives. SQL wall time is the union of intercepted Knex SELECT driver spans, including result transfer from MySQL. Total response time less that union includes application work and HTTP delivery. Export writer time excludes SQL encountered inside the writer and includes rendering, packaging and response delivery. It is not a CPU-only profile. Memory is sampled process RSS, with the client and backend in the same test process. Byte counts are uncompressed for JSON and are the generated file size for exports. JSON plans were captured for measured query shapes, with selected `EXPLAIN ANALYZE` statements run outside the timed requests.

```powershell
# From backend, using local database credentials with temporary schema access.
$env:PHASE1_PERFORMANCE_MYSQL_TEST = '1'
node --test tests/phase1-performance-mysql.test.js
```

The first baseline startup was blocked because its temporary document-store setting was inside the source snapshot. The valid baseline rerun used a separate temporary path. The first optimized run exposed a MySQL nested-loop regression in the natural-text sort and was cancelled within the isolated fixture before the corrected run.

## Tested bottlenecks and changes

| Area | Before and resulting implementation |
| --- | --- |
| Subscription register | The old API joined price, source and organization details for all 1,000 subscriptions before the browser created the first page. The report plan's top sort returned 1,000 rows at about 1.15 s. Staff now use the additive paged API. It counts matching IDs and selects a bounded identity page before retrieving full details. The non-paged API remains for existing callers. |
| Employee allocation and movement | The old detailed query returned and sorted all 10,000 rows. In actual engine plans, the employee sort completed at 6.47 s and the movement sort at 6.31 s. Redaction repeatedly evaluated employee-code membership against saved BUH labels. Both optimized paths keep filters in SQL, reuse the privacy classification for distinct labels and only fetch complete rows for a page or batch. Native numeric/date orders select ordered IDs in SQL. Natural-text orders sort narrow ID/value pairs with the existing comparator and hydrate those IDs in stable order. This preserves accented strings, numeric text order, nulls and stable ties. |
| Operational allocation register | A narrow ID query applies the existing search, access and operational rules and bounds the result before the allocation details and dates are read. Count, page, summary and options share the same read-only snapshot. |
| License utilization | The old plan built a temporary aggregate over 10,000 organization rows and completed its top sort at about 3.05 s. The revised implementation determines hidden label keys once per source, preserving each collation and applying redaction to the aggregate without a privacy join. Saved-assignment and current ownership semantics and the full eligible-seat summary remain. |
| Financial reports | Authorization and the posting ledger remain authoritative. Benchmarks exercised a date-filtered department report using approved fixture records. Source currencies, locked periods and separate demo views retain their existing paths. |
| XLSX and PDF | The original export path accumulated report rows and file buffers, and PDF repeatedly measured text. These formats now stream through the existing libraries. Employee allocation and movement read successive batches under one read-only snapshot. Workbook rows commit incrementally. PDF reuses bounded layout measurements and repeats page headings and numbers. Row counts and completion checks prevent silent truncation. |
| Staff dashboards | Ordinary route entry fetched legacy portfolio and financial figures even when only access was needed. Staff clients now request access-only data with fresh grants and retain the overview as the authorized data request. The overview renewal query selects schedule and forecast fields without repeating license aggregates or generating unused workflow revision hashes. Existing accounting filters and summary values are preserved. |
| Business dashboard | The benchmark uses an explicitly scoped fixture Business User with a posted month. Organization grants and the approved ledger are evaluated on every request. The smallest authorization/report queries did not warrant a shared cache. |
| Frontend | The regular register requests a 15-row page by default and discards obsolete responses using request identity and abort. Existing report controls already kept draft changes local until Apply and discarded obsolete downloads. Staff routes split heavy modules behind their existing layout, the Business dashboard loads on its role, and the dashboard creates only one page of capacity cards and renewal rows at a time. |

## Index review

The main read-only inspection covered 144 index-column entries across the 14 requested tables. The benchmark changes reduce result cardinality and repeated work at their source. They require no new index or migration.

| Existing coverage | Observed role |
| --- | --- |
| Subscription status and catalog/scope keys, `idx_subscription_terms_subscription`, `idx_subscription_terms_renewal_date`, `idx_sub_fin_history_term_start` | Resolve catalog and organization scope, current terms, renewal order and effective financial periods. The paged identity selection can still use filesort for names. Rich details only join the selected IDs. |
| `uq_license_pools_subscription_type`, occupied-seat uniqueness, allocation employee/org keys, `idx_license_allocation_history_timeline` and `idx_license_history_related` | Cover pool/employee relationships, assignment capacity, timelines and reassignment links. Full-scale allocation pages can still sort matching rows before offset. The report improvements do not replace capacity constraints. |
| `uq_employees_employee_code`, `idx_employees_department_id`, both effective employee-history indexes, `uq_departments_division_name`, `idx_divisions_buh_id` | Cover identities, hierarchy and effective-dated links. Existing substring search can scan its candidate set. Redaction now checks distinct labels before joining report rows. |
| Ledger period and BUH indexes, `uq_sub_cost_month` and the posting composite key | Retain approved monthly joins and exact scoped totals. Existing benchmark ledger filters have a small, indexed candidate set. |
| `idx_audit_occurred`, `idx_audit_module_action`, `idx_audit_actor_occurred`, `idx_notification_inbox`, `idx_notification_type_inbox`, and `uq_notification_recipient_dedupe` | Preserve audited event paging, recipient queries and deduplication. No measured regression warranted an index change. |

## Browser payload

Matched Vite production builds with the eager and lazy route definitions measured the static JavaScript dependencies needed for the staff dashboard. Both builds used the same current application and Vite configuration. The browser continues to fetch each lower route's chunk when that route opens. Counts exclude CSS.

| Route | Post-login JS, raw bytes before → after | Post-login JS, gzip bytes before → after | Cold entry and dashboard, gzip bytes before → after |
| --- | ---: | ---: | ---: |
| IT Admin dashboard | 346,898 → 54,329 (84.3% less) | 91,386 → 17,446 (80.9% less) | 209,105 → 135,100 (35.4% less) |
| IT Manager dashboard | 258,052 → 51,447 (80.1% less) | 69,091 → 16,452 (76.2% less) | 186,810 → 134,106 (28.2% less) |

## Paired response times

Both full runs used Windows build 26200, Node 24.21.0, MySQL 8.0.46, an Intel Core i7-10750H and 31.76 GiB of RAM. The utilization row uses a focused final run on the same fixture and seven trials after the index-hint change. That run overlapped regression activity. The first-page register uses 25 rows for comparability, while the UI defaults to 15. The fluctuation on the unchanged full subscription, employee and pool paths provides context for interpreting changes from one run on a shared development host.

| Operation | Before min / mean / median / p95 / max (ms) | After min / mean / median / p95 / max (ms) | p95 change |
| --- | ---: | ---: | ---: |
| Subscription register first page | 1061.21 / 1105.32 / 1072.76 / 1196.06 / 1196.06 | 51.41 / 55.99 / 52.57 / 67.70 / 67.70 | 94.3% faster |
| Legacy full subscription list | 1061.21 / 1105.32 / 1072.76 / 1196.06 / 1196.06 | 1346.51 / 1393.07 / 1372.59 / 1497.36 / 1497.36 | 25.2% slower |
| Employee search page | 10.21 / 10.90 / 11.04 / 11.43 / 11.43 | 14.92 / 15.17 / 15.12 / 15.49 / 15.49 | 35.5% slower |
| License Pools collection | 66.50 / 72.70 / 68.12 / 96.36 / 96.36 | 90.72 / 125.42 / 100.09 / 177.05 / 177.05 | 83.7% slower |
| Allocation register page 1 | 123.33 / 125.35 / 125.72 / 127.61 / 127.61 | 118.04 / 122.23 / 123.15 / 125.59 / 125.59 | 1.6% faster |
| Allocation register page 400 | 129.03 / 130.81 / 130.85 / 132.69 / 132.69 | 124.47 / 128.95 / 128.66 / 132.73 / 132.73 | 0.0% slower |
| Employee allocation report page 200 | 5305.54 / 5523.15 / 5509.15 / 5882.96 / 5882.96 | 120.68 / 126.00 / 122.11 / 151.19 / 151.19 | 97.4% faster |
| License utilization page 1 | 3221.85 / 3355.94 / 3246.10 / 3625.39 / 3625.39 | 1156.46 / 1403.32 / 1373.11 / 1866.12 / 1866.12 | 48.5% faster |
| License movement report page 200 | 5290.85 / 5564.13 / 5541.57 / 5953.19 / 5953.19 | 172.69 / 177.08 / 175.22 / 183.59 / 183.59 | 96.9% faster |
| Department expenditure | 34.62 / 41.20 / 35.57 / 70.26 / 70.26 | 44.87 / 47.66 / 47.05 / 52.69 / 52.69 | 25.0% faster |
| IT Admin overview | 816.23 / 1003.40 / 835.32 / 1520.06 / 1520.06 | 1010.51 / 1019.55 / 1020.82 / 1032.10 / 1032.10 | 32.1% faster |
| IT Manager overview | 832.25 / 868.85 / 871.88 / 895.76 / 895.76 | 997.65 / 1030.53 / 1025.26 / 1097.88 / 1097.88 | 22.6% slower |
| Business Unit overview | 29.23 / 43.51 / 35.03 / 102.36 / 102.36 | 38.63 / 39.27 / 39.07 / 40.63 / 40.63 | 60.3% faster |
| IT Admin access bootstrap | 365.72 / 382.73 / 373.79 / 439.33 / 439.33 | 4.22 / 4.78 / 4.44 / 5.56 / 5.56 | 98.7% faster |
| IT Manager access bootstrap | 346.32 / 351.20 / 349.16 / 365.26 / 365.26 | 3.80 / 4.19 / 4.09 / 4.94 / 4.94 | 98.6% faster |
| XLSX employee allocation export | 6955.01 / 7619.09 / 7481.46 / 8420.81 / 8420.81 | 5380.85 / 5699.07 / 5701.23 / 6015.13 / 6015.13 | 28.6% faster |
| PDF employee allocation export | 9352.48 / 9679.11 / 9623.96 / 10060.88 / 10060.88 | 8973.29 / 8982.80 / 8976.70 / 8998.39 / 8998.39 | 10.6% faster |

The IT Manager overview and several unchanged collection endpoints were slower at p95 on the final run. The separate staff access requests took under 6 ms at p95 and execute independently of the full overview and its filters. The Admin overview and scoped Business Unit report were faster in the measured run.

## Commercial-field follow-up

The reported 22.6% IT Manager overview slowdown did not reproduce. The original paired runs measured 895.76 ms on the archived backend and 1,097.88 ms on the optimized backend at p95. The focused rerun used the same benchmark harness in separate Node processes and fresh isolated MySQL schemas in current, archived, archived, current order. Each run had one warm-up and seven timed requests using the same calendar-year filter, role grants, 1,000 subscriptions and 10,000 allocations. All four runs passed and returned 419,924 bytes across 24 SELECTs per request.

| Pair | Archived median / p95 (ms) | Current median / p95 (ms) | p95 change |
| --- | ---: | ---: | ---: |
| Current, archived | 703.81 / 717.00 | 635.56 / 655.16 | 8.6% faster |
| Archived, current | 736.70 / 793.30 | 615.10 / 622.25 | 21.6% faster |

The longest observed driver span on both revisions came from the portfolio calculation. The plans scanned the fixture's 1,000 financial-history rows in the same demo-classification subquery. This shared query shape did not account for a reproducible slowdown between revisions. The retest required no dashboard code or schema changes.

Separate scale runs passed the operations below before the commercial work, after integrating both commercial migrations and after adding purchase order and maximum users to financial history reads. All runs used fresh isolated schemas. JSON cases used seven timed requests each. The full exports used three timed requests each and included 10,000 matching allocations. The cases confirmed page sizes and totals, report availability, export file signatures and writer completion. Raw timing and plan diagnostics are in the temporary benchmark directory `assetcentral-commercial-perf-4882da513617439ca1457b4d215cae85`. [Scale harness](../backend/tests/phase1-performance-mysql.test.js)

| Operation | Before commercial changes median / p95 (ms) | Integrated changes median / p95 (ms) | Latest mixed run median / p95 (ms) |
| --- | ---: | ---: | ---: |
| Subscription register first page, 25 rows | 31.83 / 36.14 | 53.62 / 65.13 | 51.74 / 70.17 |
| Employee allocation report, page 200 | 74.69 / 86.72 | 90.96 / 95.96 | 96.11 / 109.54 |
| License utilization report, page 1 | 536.27 / 556.01 | 645.01 / 666.64 | 668.23 / 686.85 |
| License movement report, page 200 | 95.48 / 99.18 | 109.69 / 120.57 | 113.75 / 119.95 |
| Department expenditure report | 13.54 / 14.09 | 19.57 / 34.58 | 15.53 / 16.90 |
| XLSX employee allocation export | 3,354.89 / 3,359.96 | 3,583.97 / 3,614.18 | 4,076.26 / 4,078.26 |
| PDF employee allocation export | 5,552.97 / 5,662.33 | 5,778.63 / 6,291.41 | 6,345.05 / 6,546.20 |

The commercial register returned 21,429 bytes and used seven SELECTs per request, up from 19,529 bytes and six SELECTs. The two mixed runs measured Manager p95 at 794.30 and 1,055.08 ms after serving the register workload. Each returned 419,924 bytes and used 24 SELECTs.

The higher mixed-run time did not recur in Manager-only testing. An initial focused run with both extra term fields selected by the shared financial-history query measured 783.70 ms at p95. The final implementation loads those fields only for subscription financial details. In the adjoining archived and final Manager-only runs, p95 fell from 803.48 to 736.62 ms (8.3%) and median from 772.46 to 720.09 ms. Payload size and SELECT count matched the mixed runs. Each focused run used one warm-up and seven timed requests. [Financial history query](../backend/src/modules/finance/financial-read.service.js)

## SQL time, processing and payloads

The SQL count includes authentication and access reads for each request. Batched export increases round trips while bounding the rows sent to the writer at once. Native sort dates, ID tie-breakers and organization redaction are shared by page and export.

| Operation | SELECTs | Median SQL (ms) | Median outside SQL (ms) | Response bytes |
| --- | ---: | ---: | ---: | ---: |
| Subscription register first page | 4 → 6 | 1052.12 → 46.16 | 22.50 → 6.65 | 777,344 → 19,529 |
| Legacy full subscription list | 4 → 4 | 1052.12 → 1347.24 | 22.50 → 25.36 | 777,344 → 777,344 |
| Employee search page | 6 → 6 | 7.81 → 10.51 | 3.22 → 4.70 | 10,630 → 10,630 |
| License Pools collection | 7 → 7 | 58.56 → 85.45 | 9.47 → 14.87 | 544,415 → 544,415 |
| Allocation register page 1 | 7 → 7 | 121.47 → 117.84 | 4.14 → 5.39 | 16,097 → 16,097 |
| Allocation register page 400 | 7 → 7 | 127.11 → 123.55 | 3.97 → 5.14 | 15,888 → 15,888 |
| Employee allocation report page 200 | 5 → 7 | 5472.81 → 92.22 | 31.99 → 28.89 | 17,157 → 17,157 |
| License utilization page 1 | 6 → 8 | 3231.45 → 1318.50 | 16.73 → 71.46 | 71,766 → 71,766 |
| License movement report page 200 | 5 → 8 | 5523.94 → 170.04 | 18.99 → 5.36 | 16,891 → 16,891 |
| Department expenditure | 6 → 6 | 32.08 → 42.55 | 3.47 → 4.39 | 3,739 → 3,739 |
| IT Admin overview | 24 → 24 | 819.30 → 997.89 | 16.83 → 22.93 | 419,924 → 419,924 |
| IT Manager overview | 24 → 24 | 856.94 → 1006.78 | 14.94 → 19.55 | 419,924 → 419,924 |
| Business Unit overview | 15 → 15 | 30.59 → 34.78 | 3.63 → 4.36 | 32,349 → 32,349 |
| IT Admin access bootstrap | 8 → 3 | 366.18 → 2.06 | 7.90 → 2.42 | 712 → 190 |
| IT Manager access bootstrap | 9 → 3 | 341.69 → 1.99 | 7.46 → 2.09 | 879 → 224 |
| XLSX employee allocation export | 5 → 16 | 6325.03 → 4596.54 | 1156.43 → 1104.70 | 588,629 → 742,997 |
| PDF employee allocation export | 5 → 16 | 5520.11 → 4735.00 | 4103.86 → 4241.70 | 2,260,621 → 2,293,339 |

## Export generation and process memory

| Employee allocation export | Render/write median, excluding SQL (ms) | Time to headers median (ms) | Peak process RSS (MiB) | Max observed RSS growth during request (MiB) |
| --- | ---: | ---: | ---: | ---: |
| XLSX, 10,000 rows | 1120.42 → 1070.77 | 7478.96 → 117.66 | 606.3 → 333.1 | 98.2 → 33.3 |
| PDF, 10,000 rows | 4061.73 → 4203.39 | 9615.84 → 135.81 | 548.5 → 433.0 | 8.9 → 37.3 |

Peak sampled process RSS for the full baseline and full retest was 607.3 MiB and 433.2 MiB respectively. These are whole-process observations. The streaming workbook uses faster compression and produced a larger file. Both timed exports exercised the 10,000-row path. The separate integration checks verified contents, formatting, filtering, ordering, role access and completeness.

## Execution-plan evidence

| Measured query | Before | After |
| --- | --- | --- |
| Regular subscription first page | Rich query sorted and returned all 1,000 rows. The top sort ended at about 1,148 ms. | Details read 25 rows by subscription primary key. The measured rich join produced 25 rows at about 41 ms. |
| Operational allocation first page | The largest observed query spent 70.59 ms in the driver and the plan started with the full matching allocation join. | The ID subquery bounds the rich join to 25 records and still applies the filters before paging. The largest observed query took 47.67 ms in the driver. |
| Employee allocation report | The filesort returned 10,000 rich rows at about 6,467 ms. | Natural text order works on narrow ID/value projections. The largest query's sort returned 10,000 narrow rows in about 84 ms. Detail hydration reads the selected 25 IDs. |
| Movement report | The query joined and sorted all 10,000 rich movement rows at about 6,309 ms. | The ordered ID query returned 25 IDs at about 108 ms with a 4,975-row offset. Only the selected rows needed display details. |
| Utilization organization breakdown | The temporary aggregate and sort returned all 10,000 organization groups at about 3,049 ms. | An intermediate draft used a full scan of the effective history table 30,000 times. The final lookup explicitly uses existing `idx_employee_org_history_start`, with estimated one-row index lookup by employee and an observed top sort of 824 ms. Whole-pool group totals remain. |
| Department expenditure | The posting query joined 30 eligible rows before returning two currency groups. | The tested shape continues to join 30 rows through the approved posting path. No finance formula or ledger change was needed. |

The [scale test](../backend/tests/phase1-performance-mysql.test.js) logs the observed driver time and JSON access path for each measured SELECT shape. `PHASE1_PERF_CASES=utilization` runs the same utilization criteria and sample count alone. The private temporary logs are `benchmark-before.tap`, `benchmark-after.tap` and `benchmark-final-utilization.tap` in the source-only baseline directory.

## Main database and local application

The Node API was restarted on the verified loopback listener. Direct health and Vite proxy health identify the main service and returned 200. The Admin, Manager and Business Unit dashboards, both staff subscription registers, and the Admin Reports SPA entry returned 200. Unauthenticated subscription, report, export and dashboard requests returned 401. Signed-in acceptance on main awaits an authorized role-owner session.

The read-only inspection selected `it_asset_management` on MySQL 8.0.46 at `127.0.0.1:3306`. The source migration directory and the main migration ledger still match at 52, with zero pending. The 94 foreign keys and all 144 reviewed index-column entries match. No migration, new index or schema backup was needed for this application update.

| Main data | Before | After |
| --- | ---: | ---: |
| Employees / employee organization history | 126 / 126 | 126 / 126 |
| User accounts / role grants / organization grants | 9 / 20 / 2 | 9 / 20 / 2 |
| Vendors / products | 19 / 16 | 19 / 16 |
| Regular subscriptions / domains / archived demos | 17 / 31 / 6 | 17 / 31 / 6 |
| Cost Centers | 10 | 10 |
| Active license pools | 6 | 6 |
| Purchased / assigned / pending / available seats | 112 / 66 / 0 / 46 | 112 / 66 / 0 / 46 |
| Allocation records / allocation history | 133 / 200 | 133 / 200 |
| Financial history / approved expenditure rows | 12 / 0 | 12 / 0 |
| Approval requests / approval history | 0 / 0 | 0 / 0 |
| Audit records / notifications | 0 / 3 | 0 / 3 |
| Auth session records | 92 | 93 |

Read-only fingerprints matched 39 of 40 tables, including credentials, organization grants, job state, audit and all financial tables. The session row delta occurred before the API restart. Tests use isolated schemas or mocked browser sessions and never authenticate against main.

## Regression and release readiness

| Verification | Passed | Failed | Skipped | Evidence |
| --- | ---: | ---: | ---: | --- |
| Complete backend regression with 18 isolated MySQL opt-ins | 283 | 0 | 1 | The measured performance gate ran in separate processes below. |
| Baseline and optimized full scale | 2 | 0 | 0 | Complete matched workloads in separate isolated schemas. |
| Final indexed utilization scale | 1 | 0 | 0 | Same fixture volume and seven timed responses after the shared membership query changed. |
| Final membership query targeted regressions | 19 | 0 | 0 | License formulas, shared pool utilization and exports, all dashboard types, posted expenditure, grants and organization scope. |
| Frontend unit suite | 118 | 0 | 0 | 14 files. |
| Chrome directory and workflow regression | 72 | 0 | 0 | Includes stale search responses, subscriptions, reports, approvals, documents, employees, renewals, audit and the cost allocation demo. |
| Chrome sign-in | 12 | 0 | 0 | Fixture identities and responsive layouts. |
| Supplemental Chrome UI and theme checks | 72 | 0 | 0 | Eight viewport widths. Total Chrome checks across the three runs: 156. |
| Vite production build | 1 | 0 | 0 | Vite 7.3.8 compiled 1,828 modules. The matched baseline route-graph build also compiled. |

All 13 report types passed with filtered, scoped page and export data comparison. The tests compare real Excel cell values and PDFKit-rendered values for approved fixture expenditure, check content and money formatting, and validate PDF page headings, ordering, authorization, completion and file signatures. Allocation and movement fixtures cover historical organizations and ID tie-breaks. Initial regression attempts caught the changed privacy query fixtures and a MySQL collation difference between master and snapshot labels. The final reports classify the two sources separately. Initial browser runs caught updated pagination expectations and a simulated preview test racing its selected route; the corrected unit and directory runs passed.

PRD PF02 passes for the requested dataset. PF01 remains partial because some data surfaces still load aggregates or collections before paging. Phase 1 release remains open for role-owner acceptance, accounting and posting approval, remaining commercial fields, historical report definitions and deployment validation. [Phase 1 audit](phase1-audit-report.md) · [Requirements](phase1-requirement-matrix.md)

## Files and evidence

- Subscriptions, reports and dashboard APIs. [Subscription source](../backend/src/modules/subscriptions/subscription.repository.js) · [Report queries](../backend/src/modules/reports/license-reports.repository.js) · [Report service](../backend/src/modules/reports/reports.service.js) · [Streaming writers](../backend/src/modules/reports/reports.export.js) · [Dashboard service](../backend/src/modules/dashboard/it-dashboard.service.js) · [Renewal query](../backend/src/modules/renewals/renewal.repository.js)
- Backend entry points and shared code. [Subscription filter validation](../backend/src/modules/subscriptions/subscription-draft.validation.js) · [Subscription routes](../backend/src/modules/subscriptions/subscription.routes.js) · [Subscription service](../backend/src/modules/subscriptions/subscription.service.js) · [Allocation repository](../backend/src/modules/licenses/license-allocation.repository.js) · [Effective seat organization](../backend/src/modules/licenses/license-seat-organization.repository.js) · [Report routes](../backend/src/modules/reports/reports.routes.js) · [Report sort order](../backend/src/modules/reports/report-sort.js) · [Dashboard controller](../backend/src/modules/dashboard/dashboard.controller.js) · [Dashboard access service](../backend/src/modules/dashboard/dashboard.service.js)
- Frontend register, permissions, and chart rendering. [Register](../frontend/src/modules/admin/records/AdminRecordsPage.jsx) · [Dashboard access](../frontend/src/modules/dashboard/DashboardPage.jsx) · [Dashboard panels](../frontend/src/modules/dashboard/StaffDashboardPanels.jsx) · [Admin Workspace](../frontend/src/modules/admin/AdminWorkspace.jsx) · [Manager Workspace](../frontend/src/modules/manager/ManagerWorkspace.jsx)
- Frontend API adapters and route boundaries. [Subscriptions](../frontend/src/api/subscription.api.js) · [Dashboard](../frontend/src/api/dashboard.api.js) · [Admin layout](../frontend/src/modules/admin/AdminLayout.jsx) · [Staff feature imports](../frontend/src/modules/dashboard/staff-feature-routes.js) · [Session error hook](../frontend/src/modules/auth/use-record-session-error.js) · [Reports](../frontend/src/modules/reports/ReportsPage.jsx)
- Backend regressions and API contract. [Scale test](../backend/tests/phase1-performance-mysql.test.js) · [Report access and exports](../backend/tests/reports-api.test.js) · [Exact MySQL page/export parity](../backend/tests/phase1-workflow-mysql.test.js) · [License formulas](../backend/tests/license-reports.test.js) · [Dashboard scope and finance](../backend/tests/it-dashboard-mysql.test.js) · [Subscription API](../backend/tests/subscription-api.test.js) · [Subscription MySQL](../backend/tests/subscription-lifecycle-mysql.test.js) · [API contract](api-contract.md)
- Frontend regressions. [Auth](../frontend/tests/auth-api.test.jsx) · [Subscription actions](../frontend/tests/subscription-activation.test.jsx) · [Subscription register](../frontend/tests/directory-e2e/subscriptions.spec.js) · [Manager routes](../frontend/tests/directory-e2e/it-manager.spec.js) · [Cost allocation preview](../frontend/tests/directory-e2e/cost-allocation.spec.js)

## Remaining scale limits

- The regular register has server paging. The compatibility API, License Pools and some selectors still return collections. The measurement separates the legacy register path and its full response.
- Exact natural-text sorting still loads all matching IDs and the values needed to sort them. Offset paging and leading-wildcard searches can scan their matching set. Daily utilization and grouped financial reports compute the complete filtered aggregate before paging.
- Allocation and movement exports stream rich rows in batches. The read-only export snapshot pins a connection until the writer finishes or the request ends. The browser still collects each completed export as a Blob. Production concurrency, longer approved posting histories and performance above the PRD data size need separate evidence.
- Authorization, access revocation and approved expenditure continue to resolve per request. No shared result cache or accounting policy change was required.

## Independent technical follow-up

The License Pools register now uses a server-side page, search, filters, stable sort, page size, and total count. A separate summary computes portfolio capacity in the dashboard scope. At 1,000 subscriptions and 10,000 allocations, the same setup-authorized Admin fixture returned the legacy full payload at **136.36 ms** p95 and 1,431,391 bytes. Its first 25-row page returned at **59.74 ms** p95 and 28,162 bytes. The Manager filtered page measured **68.77 ms** p95. The bounded subscription filter lookup measured **10.17 ms** p95 for 1,100 bytes. MySQL hydrated 25 pools and 250 detailed allocations by existing index ranges. The separate summary still counts the full cohort.

The first 25 owners measured **7.49 ms** p95 and 1,091 bytes compared with **18.66 ms** and 46,745 bytes for the original full catalog. Exact employee-code search returned one row at **6.79 ms** p95. The measured selector covers 1,000 eligible employees. [Selector comparison and remaining full lists](phase1-selector-optimization.md)

| Isolated report workload | Earlier p95 | Updated p95 |
| --- | ---: | ---: |
| License Utilization | 747.35 ms | 105.19 ms |
| Employee Allocation page | 103.50 ms | 97.08 ms |
| License Movement page | 114.70 ms | 116.77 ms |
| Department Expenditure, 1,000 matching groups | 321.76 ms | 56.89 ms |
| 10,000-row Excel | 4.49 s | 1.12 s |
| 10,000-row PDF | 6.55 s | 3.62 s |

The report comparison records actual MySQL execution plans, the grouped and redacted-label variants, financial reconciliation and export parity. Existing indexes support the changes. Exact natural-text ordering and grouped totals still need complete matched inputs. These local timings establish no approved SLA. [Report follow-up](phase1-report-query-follow-up.md)

### Final integrated scale rerun

This run combined 14 selected cases using one disposable MySQL schema with 1,000 subscriptions, 1,000 employees, 10,000 allocations, 10,000 allocation movements and 30 approved fixture postings. It verified the exact pool page and summary quantities under both staff roles, choice pagination, the regular subscription register, report page counts, and both export signatures. The separate report regression verifies workbook and PDF parity. Seven responses per read and three per export contribute to these p95 figures.

| Case | HTTP p95 | Notes |
| --- | ---: | --- |
| First subscription register page | 52.00 ms | 25 rows |
| Legacy full License Pools | 108.51 ms | 1,431,391 B, same setup-authorized Admin |
| First License Pools page | 63.78 ms | 28,162 B, matching portfolio totals |
| Manager filtered pool page | 63.01 ms | 15,347 B, correct scoped page and portfolio totals |
| Pool subscription filter | 9.13 ms | 25 rows, 1,100 B |
| Original full subscription catalog | 13.93 ms | 46,745 B |
| First owner selector page | 5.53 ms | 25 rows, 1,091 B |
| Exact matching employee code | 5.38 ms | One row, 95 B |
| Employee Allocation | 88.33 ms | 25 rows |
| License Utilization | 73.47 ms | 25 rows |
| License Movement | 104.03 ms | 25 rows |
| Department Expenditure | 23.38 ms | Standard 30-posting fixture |
| Excel export | 1.08 s | 10,000 rows |
| PDF export | 3.37 s | 10,000 rows |

The separate 1,000-group expenditure results above use a larger ledger fixture. Raw diagnostics are in the local temporary file `assetcentral-independent-scale-d8784edef8f444499358312d11ebbe13.tap`. The reproducible benchmark is in the repository. [Scale harness](../backend/tests/phase1-performance-mysql.test.js)
