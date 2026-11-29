# AssetCentral Phase 1 PRD audit and release assessment

**Phase 1 remains open for release.** Main local development runs the commercial, lifecycle and private document schema. The new migrations passed an isolated restore of the verified main backup. The commercial register, catalog and contract forms have expanded field coverage. Outstanding work includes role-owner acceptance, remaining opening-form differences, official accounting and adjustment decisions, historical reports, and deployment validation.

The audit compared the running implementation to the supplied **PRODUCT REQUIREMENT DOCUMEN1.docx** and the 83-page **Subscription & License Management – Analysis and Technical Design**. The PRD governs requirements. The design records the 17 November 2026 decision to use Node.js and MySQL instead of the original Laravel/PostgreSQL proposal. The implemented stack is React, JavaScript/Express, Knex and MySQL 8. The PRD's stored Word pagination places §11 on pp. 32–33. The brief refers to pp. 36–37. Both references identify the same 22 scenarios.

The updated 82-row PRD matrix records 55 PASS, 13 PARTIAL, 1 FAIL, 2 NOT VERIFIED, 10 BLOCKED — BUSINESS APPROVAL and 1 BLOCKED — ENVIRONMENT CONFIGURATION. The strict PASS percentage is 67.07%. The previous 75-case Design exercise recorded 56 PASS, 17 PARTIAL and 2 NOT IMPLEMENTED. The original 43 license items have 40 PASS, 1 PARTIAL for historical filters, 1 blocked by financial policy and 1 awaiting signed-in main verification.

## Organization audit and Product regression follow-up

The five organization write paths identified in the 29 November complete audit now write centralized events in the business transaction. The Admin Audit Log reads these events through the existing endpoint and details dialog.

| Existing path | Event and captured changes |
| --- | --- |
| BUH create and edit | `buh_created` and `buh_modified` capture head and status. BUH codes are redacted. A remark identifies a code change without storing the value. |
| BUH status update | `buh_activated` and `buh_deactivated` capture both snapshots in one event, including a simultaneous head change. |
| Initial Division ownership assignment | `division_buh_assigned` records the previous empty ownership, the new BUH, and the Division ID. |
| Department create and edit | `department_created` and `department_modified` capture the persisted normalized name and Division, including a permitted initial assignment. |

New API events use the authenticated `users.id`, logical record ID, central timestamp, request IP, and remarks where relevant. Repeated unchanged organization requests create no duplicate event. The isolated audit test verifies nine events through the real filtered audit service, redaction and rollback on an audit actor FK failure. Existing Division creation, Cost Center and Employee Master audit pathways remain in use. The Chrome Audit Log test checks the organization filter and the before-and-after values for a Division assignment. [Organization service](../backend/src/modules/organization/organization.service.js) · [Isolated audit](../backend/tests/audit-mysql.test.js) · [Audit Log browser test](../frontend/tests/directory-e2e/notifications-audit.spec.js)

The Product supplemental Chrome fixture now supports `GET /products/license-types` and the bounded `GET /vendors?choices=active` response with pagination. Both previously failing viewport cases passed in the full 18-case supplemental run. Catalog Chrome coverage verifies Add and Edit, Category and License Type behavior, and saved Vendor and Default Billing Type. [Supplemental fixture](../frontend/tests/ui-qa/audit-fixtures.js) · [Product browser tests](../frontend/tests/directory-e2e/catalog.spec.js)

MySQL keeps the existing BUH → Division → Department → Employee hierarchy, Department → Cost Center one-to-many relationship, and dated employee organization history. Audit events reference `users.id`, and their business record remains a logical module-and-action reference. This change requires zero tables or migrations. Read-only before-and-after checks found matching schema and all 40 table fingerprints, including credentials, grants, and history. Main retained 54 applied migrations, 95 foreign keys with zero orphans, and six active pools with 112 purchased, 66 assigned, and 46 available seats. Main audit history remained empty. [Physical relationships](phase1-database-integrity.md#physical-foreign-keys)

### Completion scores following the fixes

Strict gives credit for PASS and estimated gives half credit for PARTIAL, under the same denominators as the complete November 29 audit. TST02 moves from PARTIAL to PASS after green supplemental QA. Frontend, database, integrations and audit immutability already had credit for their tested capabilities. The scoped organization audit omissions are closed. Project-wide AL01, BE40.3 and DEL13 retain PARTIAL because Product Category create/edit/status and standalone License Type/Pool creation still lack central audit events. DEL15 remains PARTIAL while deployment and restore evidence are outstanding. The migration guide and Cost Center relationship descriptions now agree with the live inventory. [Category writes](../backend/src/modules/vendors/catalog.repository.js) · [License Setup writes](../backend/src/modules/licenses/license-setup.service.js) · [Deployment guide](phase1-operations-and-demonstration.md#deployment-and-operations)

| Category | Pass / applicable | Partial | Strict | Estimated |
| --- | ---: | ---: | ---: | ---: |
| Frontend | 82 / 100 | 9 | 82.00% | 86.50% |
| Backend | 92 / 107 | 4 | 85.98% | 87.85% |
| Database | 21 / 22 | 0 | 95.45% | 95.45% |
| Integration | 47 / 71 | 5 | 66.20% | 69.72% |
| Security | 13 / 16 | 0 | 81.25% | 81.25% |
| Testing | 9 / 14 | 1 | 64.29% | 67.86% |
| Documentation and delivery | 7 / 17 | 8 | 41.18% | 64.71% |
| Overall Phase 1 | 55 / 81 | 13 | 67.90% | 75.93% |

SU04, historical utilization and unused-license reporting, organization restructuring, architecture decisions, approval authority and accounting policies remain as recorded in the complete audit. The stable regression baseline supports planning Phase 2. Delivery still depends on which Phase 2 workflows reuse these pending decisions and on authorized signed-in acceptance, recovery transport, and staging verification for release. [Decision register](phase1-management-decisions.md)


## Independent Phase 1 technical follow-up

**DB03 is closed.** The deployed mapping covers the PRD's 32 logical entities, 40 physical tables, and 95 foreign keys with zero orphans. Plans follow their subscription terms, and attachments use typed private document relationships. Three ER views show the actual keys and cardinalities. [Mapping and ER diagrams](phase1-database-integrity.md#current-deployed-logical-mapping)

**PF01 and OR01 advanced.** Both staff workspaces use a MySQL-paged License Pools register. Its portfolio cards count all data in the dashboard scope independently of register filters. Large Subscription, Domain, Product, License Setup, and Reporting Manager selectors request bounded choices. AssetCentral reuses the small hierarchy lists and keeps compatibility routes available. Report projections use existing indexes and limit eligible detail and label lookups to the page. Full exact natural sorts and aggregate totals still have to process matching inputs, and some recorded-data catalogs remain full collections. Admin Division Add validates an active parent BUH and records the creation in the centralized audit. [Performance evidence](phase1-performance-optimization.md#independent-technical-follow-up) · [Selector inventory](phase1-selector-optimization.md) · [Report plan evidence](phase1-report-query-follow-up.md)

**S02, SU04, OR01 restructuring, RP04 and RP08 retain open work.** The hierarchy evidence covers all nullable links, historical boundaries, existing transfer protections, and recommended future validation. The guided Opening Purchase flow, effective-dated restructuring, and historical report semantics have decision-ready proposals with validation cases. All existing organization history starts on 27 November 2026. Published historical capacity and unused-cost reports require an approved evidence rule. [Hierarchy and workflow preparation](phase1-database-integrity.md#organization-hierarchy-and-independent-workflow-preparation) · [Historical report preparation](phase1-historical-license-report-preparation.md)

**DB04 remains FAIL and DB02 remains PARTIAL.** Written decisions are pending on an exception for the existing integer strategy and the React JavaScript/JSX language choice. The proposals address API representation, migration impact, tests, and Phase 2 dependencies. [Architecture proposals](phase1-management-decisions.md#architecture-proposals-for-db04-and-db02)

**Phase 2 dependencies.** Close the identifier and frontend language decisions before expanding shared contracts affected by either choice. Organization or subscription extensions depend on the relevant hierarchy and opening workflow decisions. Any use of official expenditure depends on approved recognition, FX, period posting, and authority. Historical utilization work depends on the approved time definition and provable source history. Staging security and signed-in role-owner UAT remain Phase 1 release gates. Phase 2 implementation awaits its requirements document.

### Main preservation in this follow-up

Read-only snapshots before and after implementation matched the column and key metadata, trigger inventory, and content fingerprints for all 40 main tables, including the migration ledger, accounts, grants, organization records, contracts, financial and allocation history, sessions, invoices, documents, and audit. All 95 foreign keys passed the orphan check. Main has 54 applied migrations and the repository has the same 54 migration names. Official posted expenditure remains zero. The implemented changes use existing tables, indexes, permissions and constraints, with zero new migrations. All write tests used isolated fixtures or mocked browser APIs.

### Verification for the independent follow-up

| Check | Evidence |
| --- | --- |
| Backend with isolated MySQL gates | 290 passed, zero failed. One scale gate ran separately. |
| Integrated 1,000/10,000 scale gate | Passed all 14 selected workload cases. |
| Frontend unit | 120 passed across 14 files. |
| Chrome workflow | 75 passed, including Admin Division creation, both staff License Pools registers, and existing approval flows. |
| Chrome sign-in and responsive coverage | 12 passed. |
| Vite production build | Passed with 1,830 modules transformed. |

The API and MySQL fixtures verify the active BUH check, duplicate Division protection, new audit event, and unchanged transfer/history protections. SQL and browser coverage verify the bounded options, a retained selected record, stale request protection, pool summary scope, and output parity. The initial Division Chrome fixture omitted its CSRF response. The corrected fixture passed in the complete suite. Main data fingerprints matched after regression. Signed-in main UAT and deployed-environment verification remain release gates.

## Commercial fields and main integration

The field audit used PRD §§5.3–5.6 and Technical Design §§7.2–7.4, PDF pp. 23–29. Six storage fields were absent before the change. Vendor address and GST number belong to `vendors`, the product default license type is a foreign key on `products`, the portal URL belongs to `subscriptions`, and maximum users and purchase order number belong to `subscription_terms`. The term cycle can remain unknown on an incomplete draft. Existing contract metadata and term dates now have validation, authorized form controls and a detail read. Listing and filtering use the paged register.

The existing opening purchase and renewal actions govern license type, quantity and pricing. Calculated tax and total are displayed from saved values. Documents, invoices and payment remain in their existing authorized workflows. Draft and active metadata changes enter centralized audit. The active PATCH accepts the descriptive allowlist and requires a current revision. Approved terms, closed periods, original purchase orders and prior caps remain readable. The Design’s full opening validation and draft purchase staging still differ from the implemented workflow. [Commercial field audit](phase1-commercial-field-audit.md) · [API contract](api-contract.md#commercial-field-contract)

The 452,256-byte backup passed a temporary MySQL restore that matched 40 tables and 49 trigger definitions. Both commercial migrations applied to the restored copy before main. Main applied the same migrations in batch 45 and reports **54 applied, zero pending**. SHA-256 for the verified dump is `77445927d2c236d2a75ece10a135314141ab5aee319a03fe4195b0400cbefd6b`. The matching dump and manifest are in the private local integration backup directory. Main original-column fingerprints matched all 39 tables outside the migration ledger. Four definitions changed and all new fields remained null on existing rows. The API was restarted and reported healthy on the main listener. The first post-restart comparison matched every original table and found zero orphan default license references. The final read matched all original business and authorization data and all 93 original session rows. The live sessions table had one additional row. The two workspace routes and API health returned 200, and unauthenticated session access returned 401. Private document storage contained zero files.

The earlier 22.6% Manager overview p95 increase did not recur in matched runs. The final adjoining Manager-only trials measured 803.48 ms archived and 736.62 ms updated, with 419,924 bytes and 24 SELECTs for each response. Mixed-workload observations varied. The most recent eight-case mixed run measured 70.17 ms for the first 25 subscriptions, 109.54 ms for the allocation report, and 4.08 s Excel and 6.55 s PDF for 10,000-row exports. [Benchmark follow-up](phase1-performance-optimization.md#commercial-field-follow-up)

### Commercial follow-up verification

| Check | Result |
| --- | --- |
| Backend with isolated MySQL opt-ins | 284 passed, zero failed. The performance gate ran separately. All 18 focused financial, report and dashboard cases passed again after the final projection change. |
| Frontend unit tests | 118 passed in 14 files. |
| Chrome directory and workflow regression | 72 passed. |
| Chrome sign-in regression | 12 passed. |
| Real Chrome, Vite, Express and isolated MySQL | Two authenticated end-to-end runs passed. |
| Vite production compilation | Passed with 1,829 modules. |
| Main runtime | API health and both staff routes returned 200. Authenticated main acceptance remains open. |

The isolated Chrome runs verified Admin vendor, contact and product Add/Edit/View against persisted rows. The contact retained its original ID. They also verified Admin subscription Add/Edit/View, scoped owner and manager fields, displayed date validation and audited Manager edits in dark mode. Removing the Manager's update grant disabled Edit. The isolated subscription draft created zero approval, financial history or official expenditure rows. Separate MySQL fixtures confirmed approval gates, immutable history, private file permissions, invoice and adjustment evidence, and report/export parity. Both browser fixture databases were removed.

The initial integrated regression exposed test fixtures that omitted the new finance term schema and filter catalog endpoint. The fixtures now apply the commercial migration or serve the expected catalog response. The backend and Chrome reruns passed.

## Previous contract lifecycle and document follow-up

The [follow-up report](phase1-contract-lifecycle-and-documents.md) records the previous and updated statuses, API paths and ER diagram. The [main integration report](phase1-main-development-integration.md) verifies deployment, backup, private storage and runtime. SU06 and SE03 remain PASS. SU05 had incomplete purchase-order and related commercial fields before the follow-up above. FH02 can store a pending correction with immutable evidence and awaits approval for official posting. DB03 still tracks the wider logical-entity mapping. RE01 remains PASS with persisted expiry and renewed-contract evidence.

Admin lifecycle actions preserve both license and financial history. Cancellation shows assignments, reservations and affected financial periods, then records the reason and UTC effective date. Existing revocation clears outstanding seats before archival. Expiry updates eligible ended terms through the existing scheduler. The approved renewal flow can restore an expired contract with its successor term and price. Archived history is still readable in the authorized register.

Contract, invoice, price revision, adjustment and renewal files use one private document table and typed ownership constraints. A pending adjustment and the associated document retain original and corrected amounts. Invoice payment has its own audit event. Neither operation alters approved posted expenditure.

The main integration passed all 278 backend tests with 19 isolated MySQL opt-ins and zero skips. All 118 frontend unit tests and 109 Chrome checks passed, and Vite compiled 1,826 modules. Main has 52 applied migrations with none pending. Read-only comparisons matched all 37 original tables apart from the expected additions to the migration ledger. All 94 foreign keys passed the orphan check. Both staff routes and the updated API are reachable. An authorized signed-in main session was unavailable.

## Evidence

| Audit area | Where to review |
| --- | --- |
| Requirement-by-requirement status, module rollups, database/API/UI paths and corrections | [Complete PRD requirement matrix](phase1-requirement-matrix.md) |
| 22 acceptance scenarios and connected persisted workflow | [PRD acceptance evidence](phase1-acceptance-evidence.md) |
| 75 Technical Design positive and negative cases | [Design verification matrix](phase1-technical-tests.md) |
| Original 43 license-management requirement IDs and current status | [License audit follow-up](phase1-license-audit.md) |
| Contract lifecycle, invoice operations, private documents, adjustment staging and latest regression | [Contract lifecycle and documents](phase1-contract-lifecycle-and-documents.md) |
| Verified backup, applied migrations, storage, live schema and main runtime | [Current commercial integration](#commercial-fields-and-main-integration) ? [Previous contract integration](phase1-main-development-integration.md) |
| Actual database relationships, safeguards, counts and preserved content | [Integrity and ER diagrams](phase1-database-integrity.md) · [Full schema inventory](phase1-schema-inventory.md) |
| Exact formulas, accounting assumptions and security evidence | [Finance and security](phase1-finance-and-security.md) |
| Load timings, query plans, pagination and query counts | [Matched performance retest](phase1-performance-optimization.md) · [Original scale audit](phase1-performance.md) |
| 16 policy decisions and proposed owners | [Management decision register](phase1-management-decisions.md) |
| Deployment, roles, user instructions and demonstration | [Operations and demonstration](phase1-operations-and-demonstration.md) |

## Connected workflow

A temporary MySQL schema used the deployed migration chain and a fixed test date. A vendor and two products were created, and two subscriptions under one product were independently approved. The Manager submitted saved terms and the configured Admin decision activated the subscription with a current term, financial period and first pool. The fixture added another pool through the existing service.

The workflow allocated and reassigned seats, compared official reports to a fixture-authorized monthly posting, closed the month, then revised prices, transferred an employee and completed an approved renewal. The closed report retained the exact December results. It exercised the employee exit queue and verified capacity, audit records and notifications. The fixture supplied an approval roster and set the contacts needed to test ownership and renewal notifications because the historical test preceded the editor contact fields. The cancelled-subscription eligibility case used an isolated persisted status to verify the allocation guard. See the [acceptance scenarios](phase1-acceptance-evidence.md).

The approved fixture month recorded USD 1,000 attributed and USD 9,000 unused. The three organization levels each reported USD 1,000 attributed. The Excel workbook's eight filtered cells and the PDF renderer's eight drawn values matched the authorized database result, and the actual PDF signature was checked. The workflow also verified the design case where exit flags three open licenses, sends notices and lets staff reclaim all three.

Twenty authenticated HTTP requests competed for one remaining seat. Exactly one returned 201 and nineteen returned 409 with `LICENSE_POOL_FULL`. The database contained two assigned seats in the two-seat test pool. The preview and official ledger each retained their own data path.

## Frontend integration and where to check

| Workspace | Local route and important checks |
| --- | --- |
| Sign-in | [http://localhost:5173/login](http://localhost:5173/login). Chrome sign-in tests cover nine sizes from 320px to 1920px, keyboard submission, status and the recovery dialog. |
| IT Admin | Open [Admin Dashboard](http://localhost:5173/dashboard/admin), [Reports](http://localhost:5173/dashboard/admin/reports) or [Organization → BUH](http://localhost:5173/dashboard/admin/organization/buh) with an authorized account. Directory test coverage includes catalog, contract, approval, renewal, cost allocation, licenses, employee import, audit, notifications and account administration. |
| IT Manager | Open [Manager Dashboard](http://localhost:5173/dashboard/it-manager). Directory fixtures exercise permitted staff navigation, grant-dependent reports/actions, direct admin URL denial, theme and mobile sidebar behavior. |
| BUH, Division and Department | Open [Business Unit Dashboard](http://localhost:5173/dashboard/business-user). Browser and API fixtures exercise scoped filters, cross-unit denial, period totals, approved expenditure and empty states. |

The source and Chrome tests were reviewed for registered routes, sidebar navigation, direct access, reload, search and filters, pagination, form actions, dialogs, loading/empty/error states, themes, responsive layout and permitted downloads. Supplemental Chrome tests navigated and refreshed all 23 Admin destinations and walked the route surfaces in both themes at 1440px and 320px. The regular subscription register requests a server-filtered page and discards responses from superseded searches or filters. Both current capacity snapshot reports still lack historical date support. Settings shows explicitly read-only sections for general, security and organization policies. The cost allocation preview has a separate simulated screen and is exercised by the browser regression.

**Fixed during the audit.** The Organization directory built a new URL query from the previous React render. Rapidly clearing BUH status and submitting a search could restore the old status. The handler now uses the latest browser query for that route. The Chrome assertion checks the exact URL and result before and after refresh. [Directory implementation](../frontend/src/modules/admin/organization/OrganizationPage.jsx) · [Browser regression](../frontend/tests/directory-e2e/visibility.spec.js)

The live local sign-in, Reports and Business Unit SPA paths returned HTTP 200 and API health returned 200. An unauthenticated `/api/v1/auth/me` returned 401. The live SPA HTTP responses only establish route delivery. No verified genuine signed-in Admin, Manager or Business User session was available for this audit, so live navigation, downloads and role-owner UAT remain open. Isolated MySQL tests use real services and browser tests use synthetic identities.

## Automated regression

The performance follow-up passed 283 complete backend checks and all 18 non-performance MySQL opt-ins. The single skipped gate in that process ran separately for the matched scale tests. Nineteen related checks also passed after the final index hint. The frontend unit, Chrome workflow, sign-in and production compilation evidence is tracked with the [performance regression results](phase1-performance-optimization.md#regression-and-release-readiness). The table below records the original audit run.

| Suite | Passed | Failed | Skipped | Notes |
| --- | ---: | ---: | ---: | --- |
| Full backend plus 14 established gated MySQL cases | 269 | 0 | 2 | The two new opt-ins were executed separately below. Includes the four exact worked-example tests. |
| New connected MySQL workflow and concurrency | 3 | 0 | 0 | One parent and two subtests. |
| New isolated performance benchmark | 1 | 0 | 0 | 1,000 subscriptions, 10,000 allocations and 1,000 employees, plus approved test postings. |
| Frontend unit after BUH correction | 118 | 0 | 0 | All 14 test files. Final run used one worker. |
| Chrome directory after BUH correction | 66 | 0 | 0 | Includes directory navigation, authorized actions, refresh, form and spreadsheet/PDF workflows. |
| Chrome sign-in | 12 | 0 | 0 | Synthetic browser sessions. |
| Supplemental Chrome UI and theme suite | 18 | 0 | 0 | All cases at 1440px and 320px after bringing the fixtures up to date. |
| Vite production compilation | 1 | 0 | 0 | 1,819 modules, in-memory build. |

The established fixture flags were `ACCESS_GRANTS_MYSQL_TEST`, `APPROVAL_SUBSCRIPTION_MYSQL_TEST`, `APPROVALS_MYSQL_TEST`, `AUDIT_MYSQL_TEST`, `COST_ALLOCATION_MYSQL_TEST`, `COST_CENTER_DEMO_MYSQL_TEST`, `COST_CENTERS_MYSQL_TEST`, `EMPLOYEE_IMPORT_MYSQL_TEST`, `EMPLOYEE_MASTER_MYSQL_TEST`, `PHASE5_READ_MYSQL_TEST`, `NOTIFICATIONS_MYSQL_TEST`, `RENEWAL_MYSQL_TEST`, `USER_ACCOUNTS_MYSQL_TEST` and `IT_DASHBOARD_MYSQL_TEST`. New cases use `PHASE1_WORKFLOW_MYSQL_TEST` and `PHASE1_PERFORMANCE_MYSQL_TEST`. The fixture switches require a compatible test environment for temporary schemas.

The initial directory pass was 65/66 due to the BUH query race. The first frontend unit run passed 118/118. In the first post-fix unit run, one License Setup assertion hit its one-second timer while the lazy Admin workspace was still loading under concurrent browser and database test load. The full one-worker rerun passed 118/118 with no change to License Setup. The exact A10 employee import and F11 percentage variants also passed in focused reruns after the full backend pass. Early drafts of the new fixture checks used IDs/dates outside the production service input contract or the effective history window. Those inputs were corrected and the published fixture runs passed.

For the supplemental command `npx playwright test --config=playwright.ui-qa.config.js --project=1440 --project=320 --workers=2`, the first pass stopped four cases before navigation because the fixture expected 21 Admin routes and the registry had 23. An intermediate focused run found two Employee Directory assertions still read a generic columns mapping after the page moved to its own component. The refreshed fixture checks the 23 route keys, current API and dedicated employee table headings and empty state. All 18 passed on the final full rerun.

## Files changed

- Application and browser regression: [OrganizationPage.jsx](../frontend/src/modules/admin/organization/OrganizationPage.jsx) and [visibility.spec.js](../frontend/tests/directory-e2e/visibility.spec.js).
- Workflow, scale and formula tests: [phase1-workflow-mysql.test.js](../backend/tests/phase1-workflow-mysql.test.js), [phase1-performance-mysql.test.js](../backend/tests/phase1-performance-mysql.test.js) and [phase1-financial-examples.test.js](../backend/tests/phase1-financial-examples.test.js).
- Exact validation and import cases: [cost-allocation-api.test.js](../backend/tests/cost-allocation-api.test.js) and [employee-master-import.test.js](../backend/tests/employee-master-import.test.js).
- Supplemental browser coverage: [audit-fixtures.js](../frontend/tests/ui-qa/audit-fixtures.js), [ui-audit.spec.js](../frontend/tests/ui-qa/ui-audit.spec.js) and [dark-mode.spec.js](../frontend/tests/ui-qa/dark-mode.spec.js).
- Documentation: this report and its evidence records, plus updates to the [API contract](api-contract.md), [schema summary](phase1-database-schema.md) and [backend setup notes](../backend/README.md).

## Scale results

The original audit measured 8.93 s for the employee allocation report and 29.53 s for its full PDF export at p95. The matched follow-up reran the preserved backend at 1,000 subscriptions and 10,000 allocations. The allocation report improved from 5.88 s to 151 ms, the movement report from 5.95 s to 184 ms, and PDF from 10.06 s to 9.00 s. The utilization follow-up used the existing effective-date index without a schema change. PF02 passes at the requested volume. PF01 remains partial for full-collection selectors and pages that still aggregate before paging. The PRD specifies dataset size and supplies no approved latency target. [Before-and-after results](phase1-performance-optimization.md)

## Main database preservation

The performance follow-up confirmed the running API after restart, 52 applied migrations, zero pending, and matching fingerprints on 39 of 40 main tables. The existing session table gained one row before the restart. All enumerated operational, financial, authorization and history tables matched. [Latest runtime and database checks](phase1-performance-optimization.md#main-database-and-local-application)

Read-only MySQL checks verified 126 employees, 9 accounts, 20 role grants, 2 organization scope grants, 19 vendors, 16 products, 17 operational subscriptions, 31 domains, 6 archived demos and 10 Cost Centers. Six active pools contained 112 purchased, 66 assigned, zero pending and 46 available seats. There were 133 allocation rows, 200 allocation events, 126 employee organization rows, 12 financial history rows and 3 existing notifications. Main approval history and posted allocation expenditure had zero rows. Content digests of 37 tables and metadata matched before and after. Sessions were compared by row count. No passwords, tokens or raw sensitive records are in the report. [Integrity verification](phase1-database-integrity.md)

## PRD §12 development deliverables

| # | Deliverable | Status | Evidence or remaining work |
| ---: | --- | --- | --- |
| 1 | Requirements and process flow | PASS | [Requirement matrix](phase1-requirement-matrix.md) and [actual process flow](phase1-operations-and-demonstration.md). |
| 2 | ER diagram | PASS | Generated relationship inventory and diagrams from the deployed foreign keys. [Actual ER diagrams](phase1-database-integrity.md) |
| 3 | Database schema | PASS | Column types, keys, indexes, checks, references and triggers. [Schema inventory](phase1-schema-inventory.md) |
| 4 | Migrations and seeders | PASS | 52 deployed Knex migrations, none pending, and reviewed role seeds under the approved Node/MySQL stack. [Main integration](phase1-main-development-integration.md) |
| 5 | Backend APIs | PARTIAL | Lifecycle, private documents, invoice/payment and pending corrections have working APIs. Official adjustment posting and remaining metadata work are open. [Requirement matrix](phase1-requirement-matrix.md) |
| 6 | API documentation | PARTIAL | Existing contract plus audit references. A complete current schema and per-route response contract remain open. [API contract](api-contract.md) |
| 7 | React frontend | PARTIAL | Role workspaces are present. Draft editor, register and settings gaps remain. [Frontend routes](phase1-operations-and-demonstration.md) |
| 8 | Role-based access | PARTIAL | Backend role protections and business scopes are tested. Optional Manager delegation and final scoped approval authority need resolution. [Role guide](phase1-operations-and-demonstration.md) |
| 9 | Subscription management | PARTIAL | Connected purchase, renewal, lifecycle and file support pass in isolated verification. Opening-form Design differences and live acceptance remain. [Requirement matrix](phase1-requirement-matrix.md) |
| 10 | License allocation | PASS | Assignment, revocation, reassignment, exit and contention tested. [Acceptance evidence](phase1-acceptance-evidence.md) |
| 11 | Financial engine | BLOCKED — BUSINESS APPROVAL | Calculation passes for the supported profile. Live policy and additional recognition treatments remain open. [Finance verification](phase1-finance-and-security.md) |
| 12 | Organizational reporting | PARTIAL | Scoped reports use approved fixture data. Date/FY exceptions and the live zero-ledger state remain. [Scale and export verification](phase1-performance-optimization.md) |
| 13 | Audit trail | PARTIAL | Central redaction and row protection tested. Confirm complete event coverage with the final lifecycle and attachment flows. [Security evidence](phase1-finance-and-security.md) |
| 14 | Automated tests | PASS | Regression suites and isolated workflow, financial examples and scale fixture. [Design verification matrix](phase1-technical-tests.md) |
| 15 | Deployment documentation | PASS | Local start and production deployment steps documented. Staging TLS, email and restore remain validation tasks. [Deployment guide](phase1-operations-and-demonstration.md) |
| 16 | User manual | PASS | Role-based paths and core tasks documented. [User guide](phase1-operations-and-demonstration.md) |
| 17 | Demonstration of all acceptance scenarios | NOT VERIFIED | Automated evidence and operator walkthrough available. Formal role-owner demonstration and sign-off pending. [Demonstration guide](phase1-operations-and-demonstration.md) |

## Prioritized release work

1. **Release gate · Signed-in contract acceptance.** Run the authorized role walkthrough on the integrated local instance. Resolve the Design differences for required opening metadata and purchase staging.
2. **Release gate · Close remaining commercial and security gaps.** Confirm the scope of Manager organization delegation and agree on official adjustment authority and treatment. Vendor and product commercial metadata is integrated.
3. **Release gate · Approve and stage the business policies.** Confirm authorities, thresholds, fiscal year, tax/FX/recognition and monthly posting/closing. Use an approved staging posting and verify source totals and BUH scope. Enable recovery mail and notification settings only after owner approval. Formalize which HTTP/status behaviors may differ from the design. [Decision register](phase1-management-decisions.md)
4. **High · Validate production performance under concurrent load.** Use representative posting history and report filters, agree on a latency target and verify capacity in staging. Current evidence covers the PRD record volume with matched sequential trials on one local host. [Scale results and remaining limits](phase1-performance-optimization.md)
5. **High · Close report and UAT gaps.** Wire approved fiscal configuration consistently. Define historical utilization/unused snapshots or approve the current-only behavior. Review authenticated main or approved staging routes under all roles, verify backups/restore and confirm email/TLS behavior. Obtain written sign-off or accepted exceptions for each remaining mandatory requirement.
