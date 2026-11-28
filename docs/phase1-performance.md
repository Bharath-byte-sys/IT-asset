# Phase 1 performance and scalability

See the [Phase 1 performance optimization and matched retest](phase1-performance-optimization.md) for current results. The figures below are the original audit measurements.

## Method

PRD Section 10 specifies a dataset of at least 1,000 subscriptions and 10,000 license allocations. The [isolated MySQL benchmark](../backend/tests/phase1-performance-mysql.test.js) provisions a randomly named fixture schema, applies project migrations and asserts that the application resolves the fixture database before any endpoint runs. It exercises the production application routes with a fixture IT Admin session and drops the temporary schema on cleanup.

The fixture includes 1,000 active subscriptions, 1,000 employees, 1,000 license pools, 12,000 purchased seats and 10,000 active allocations across 10 organizational branches. It includes 30 authorized fixture posting records across INR and USD to exercise official expenditure queries. Employee organization history has a current baseline. The bulk allocation setup seeds capacity rows directly, so this run does not measure license movement history generation or the employee snapshots produced by the allocation API. Movement and transaction behavior use the separate workflow suite.

Each endpoint gets one unmeasured warm-up request. The test measures from sending a request until the entire response body arrives. Seven samples are taken for each data route and three for each export. The P95 is nearest-rank and equals the maximum at these sample counts. Body sizes are uncompressed bytes. SELECT counts cover authentication and application queries in the measured request. SQL plans use the same fixture query and bindings in `EXPLAIN FORMAT=JSON`.

From `backend` in an authorized local test environment with permission to create and drop a temporary schema on loopback MySQL:

```powershell
$env:PHASE1_PERFORMANCE_MYSQL_TEST = '1'
node --test tests/phase1-performance-mysql.test.js
```

These are single-client warm measurements on one development host. A production latency target and workload mix remain unspecified. The one-seat parallel allocation result is covered by acceptance scenario AC22, which tests integrity under contention separately from elapsed-time scalability.

## Measured results

The suite passed 1 test with 0 failures and 0 skips. It ran on Windows x64 (build 26200) with Node.js 24.21.0, local MySQL 8.0.46, an Intel Core i7-10750H with 12 logical processors and 31.76 GiB RAM. Fixture seeding took 4.73 s. The full run took 234.34 s. The peak Node process resident memory was about 600 MiB across seeding, reads and exports.

| Request | Result size | Samples | Min ms | Median ms | P95 ms | Body bytes | SELECTs |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Subscription register | 1,000 | 7 | 927.31 | 957.56 | 992.70 | 777,344 | 4 |
| Allocations, page 1 | 25 of 10,000 | 7 | 286.84 | 297.87 | 354.49 | 16,097 | 7 |
| Allocations, page 400 | 25 of 10,000 | 7 | 107.47 | 111.46 | 157.32 | 15,888 | 7 |
| IT Admin dashboard | Portfolio | 7 | 680.25 | 711.03 | 1055.35 | 419,924 | 24 |
| Employee Directory search | 25 of 999 | 7 | 9.93 | 10.98 | 11.90 | 10,630 | 6 |
| Employee Allocation report, page 200 | 25 of 10,000 | 7 | 5646.15 | 7504.17 | 8927.01 | 17,157 | 5 |
| Employee Allocation Excel | 10,000 matching records | 3 | 6836.27 | 6855.51 | 14267.32 | 588,629 | 5 |
| Employee Allocation PDF | 10,000 matching records | 3 | 21433.11 | 24274.94 | 29530.42 | 2,259,163 | 5 |

The dashboard reported 1,000 active subscriptions, 10,000 assigned seats and a populated official expenditure chart using October 2026 fixture postings. The export checks received the expected XLSX and PDF content types and signatures. Acceptance scenario AC21 verifies filtered content parity in its workflow fixture.

## Execution plans and pagination

| Query | MySQL 8.0.46 plan observed |
| --- | --- |
| Subscription register | `ALL` access estimated 1,000 rows each for subscriptions, current terms and financial-period candidates. Catalog and selected financial rows used `PRIMARY` key lookups. The main query used filesort. |
| Allocation page queries | `ALL` access estimated 10,000 allocation rows before sorting, with primary-key joins to related records. The page query used filesort for page 1 and page 400. The capacity aggregate scanned the covering `uq_license_allocations_active_seat` index across about 10,000 index entries. |
| Dashboard | The capacity aggregate scanned the same covering index. Renewal selection used `idx_sub_renewals_term` and `idx_sub_fin_history_term_start` for lookups alongside scans of term and financial candidates. Official expenditure grouping scanned the 30 fixture ledger rows. |
| Employee search | `ALL` access estimated 1,000 employee rows on the count and data queries. The data query used filesort. The response contained one SQL page after the same search predicate was applied to the count. |
| Employee Allocation report and both exports | MySQL estimated 10,032 allocation rows for the full scan and 1,000 `uq_employees_employee_code` index entries for the correlated `LOCATE` expression on BUH labels. The query used filesort. The 10,032 figure is a plan estimate. The test asserted 10,000 matching records. |

Measured SELECT counts stayed constant across the samples for each endpoint. The row-producing queries join related data in SQL, so the observed routes do not issue one Node-to-MySQL request per row. Correlated SQL subqueries can still repeat work within a statement, as the BUH redaction expression shows. Allocation and Employee Directory pagination run in SQL. Subscription register pagination is absent from the API, and the Employee Allocation report paginates after loading the full result into Node.js.

## Findings and measurable improvements

| Priority | Observed behavior | Proposed measurement after correction |
| --- | --- | --- |
| 1 | Employee Allocation report pagination sorts and slices in Node.js after reading all matching rows. The SQL evaluates the BUH label privacy check against employee codes at the row level. Both exports use the same full-scope read. | Keep permission, filter, order and privacy semantics. Move page-sized results into SQL and reuse the label privacy decision for distinct labels. Compare rows read, report P95 and full export P95 with identical fixture data and verify all exported rows and redacted labels. |
| 2 | The subscription register returns the full selected set in one request. Its frontend searches and filters the loaded records. | Add server-side pagination and stable search/filter ordering. Compare response bytes, rows read and P95 at the same 1,000 records. |
| 3 | Excel constructs a complete workbook and PDF collects output chunks in server memory before the response. | Compare peak RSS, concurrent request latency and file contents using a streaming export or an authorized background export job. |
| 4 | Allocation listing already returns SQL pages. Deep offset pages and repeated count and summary work still scale with the matching dataset. Employee search uses substring matching, which limits BTREE use for that predicate. | Measure examined rows and P95 by page depth and search selectivity before choosing cursor pagination or a search index. Preserve the existing substring search semantics. |

Implementation references include the [subscription repository](../backend/src/modules/subscriptions/subscription.repository.js), [allocation repository](../backend/src/modules/licenses/license-allocation.repository.js), [employee directory repository](../backend/src/modules/organization/organization.repository.js), [license report repository](../backend/src/modules/reports/license-reports.repository.js), [report service](../backend/src/modules/reports/reports.service.js) and [export implementation](../backend/src/modules/reports/reports.export.js).
