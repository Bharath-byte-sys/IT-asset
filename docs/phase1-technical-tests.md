# Technical Design §15 verification

Sections and case IDs reference Technical Design pages 74–79. A PASS indicates direct matching automated evidence. PARTIAL identifies a narrower check or a deviation. The original PRD remains the acceptance source, with [AC01–AC22 tracked separately](phase1-acceptance-evidence.md).

| ID | Exact intent | Status | Result or remaining verification |
| --- | --- | --- | --- |
| L1 | Admin login lands on its workspace | PASS | Login and Admin routing covered by the auth and directory tests. |
| L2 | Business User lands in the assigned workspace | PASS | Browser fixture checks the Business User path. Scope queries use distinct fixture grants. |
| L3 | Wrong password returns generic error and increments persistent failure count | PARTIAL | Generic failures and rate limiting are tested. A persistent per-account counter was not found. |
| L4 | Sixth wrong attempt locks that account and returns 429 | PARTIAL | Endpoint limiter returns 429, with the current login route configured for eight requests. Account-specific lockout differs. |
| L5 | Inactive account rejected | PASS | Auth fixture rejects inactive identity and persisted account changes revoke access. |
| L6 | Protected API without authentication returns 401 | PASS | Backend regression and main read-only session probe returned 401. |
| L7 | Reset token cannot be reused | PASS | One-time token redemption, replay rejection and revocation covered by auth tests. |
| A1 | Create vendor and record central audit event | PASS | Catalog and connected tests exercise creation and its audit record. |
| A2 | Save two products under one vendor | PASS | Connected MySQL fixture reads both saved product IDs. |
| A3 | Save two subscriptions with separate terms under one product | PASS | Connected fixture saves distinct subscriptions and opening purchases. |
| A4 | Save two license pools on a contract | PASS | Connected fixture adds and reads a second type/pool. |
| A5 | Reject a case-insensitive duplicate vendor with 422 | PARTIAL | Duplicate name protection is case-insensitive. The API returns 409 VENDOR_DUPLICATE. |
| A6 | Exclude inactive vendor and reject new use with 422 | PARTIAL | Catalog and draft validation tests protect active selection and preserve existing inactive links. Exact 422 contract differs. |
| A7 | Refuse Division deactivation when it has active children | NOT IMPLEMENTED | Division page handles ownership assignment. The specified division deactivate workflow is missing. |
| A8 | Protect self and last active Admin | PASS | Access tests exercise self and last-Admin guards. |
| A9 | Transfer closes old employee history and opens new history | PASS | Employee fixture verifies dated history, and the connected workflow retains recorded attribution. |
| A10 | Preview file containing three bad rows; commit only valid rows | PASS | An isolated CSV preview reports errors in exactly three of five rows and performs no writes. Confirmation stores only the two valid employees and their organization histories. |
| A11 | Audit API is read-only and the database refuses direct mutation | PASS | Audit API and isolated append-only triggers tested. |
| M1 | Manager submits draft and notifies configured Admin | PASS | Connected and approval fixture paths create Pending Approval and notice. |
| M2 | Editing while pending is blocked with 422 | PARTIAL | Pending purchase cannot be edited. Current conflict handling differs from the design status. |
| M3 | Manager cannot edit roles/permissions | PASS | AC18 fixture attempts the update and receives a denial. |
| M4 | Manager cannot access users, settings or audit | PASS | Staff authorization and browser direct URL checks deny Admin routes. |
| M5 | Manager without organization grant cannot create master records | PASS | Organization routes require Admin authorization. |
| M6 | Manager granted org.manage can create organization records | NOT IMPLEMENTED | Current routes enforce Admin-only organization administration. |
| M7 | Manager cannot cancel/archive a subscription | PASS | The real lifecycle routes deny Manager write attempts and reject missing CSRF. Staff can see authorized impact data. |
| M8 | No destructive financial or subscription delete workflow | PASS | Route inventory, regression authorization and database financial guards. |
| M9 | Exit flags records, revokes seats and preserves history | PASS | The connected and notification fixtures verify exit, revocation, history and restored capacity. |
| B1 | BUH scoped totals reconcile through its divisions | PASS | Posted cost fixture and connected rollups reconcile. |
| B2 | Division grant reads its own division | PASS | Scope API tests restrict allowed filters to granted units. |
| B3 | Department grant reads its own department | PASS | Connected fixture verifies the authorized department. |
| B4 | BUH cannot read a second BUH | PASS | AC16 scope exclusion tested over posted fixture rows. |
| B5 | Department user cannot read another department | PASS | AC17 fixture returns 403. |
| B6 | Business User cannot access operations and report APIs | PASS | Staff-only authorization and browser routing deny access. |
| B7 | User without scope gets an explanatory empty result | PARTIAL | Backend fails closed with 403 and an explanatory access message. The design calls for an empty dashboard result. |
| W1 | Approval activates the purchase, writes first period and notifies | PASS | Approval fixture and connected workflow assert the persisted effects. |
| W2 | Rejection with reason returns purchase to Draft | PASS | Approval and subscription fixture services exercise the transition. |
| W3 | Rejection without reason disallowed with 422 | PARTIAL | The validator requires remarks and returns 400 INVALID_APPROVAL_INPUT. |
| W4 | An approval cannot be decided twice | PARTIAL | MySQL approval fixtures verify one decision on the pending state. A repeat returns 409 APPROVAL_ALREADY_FINALIZED. The design specifies 422. |
| W5 | Submitter cannot self-approve | PASS | Service and MySQL constraints protect the path. |
| W6 | Return, edit and resubmit preserve each request and decision | PASS | Approval fixtures check repeat request lifecycle and history. |
| W7 | Invalid status transitions are blocked | PARTIAL | Lifecycle API and database checks reject Draft → Suspended, Cancelled → Active, Archived → Active and Pending Approval → Cancelled. The API uses 409 INVALID_SUBSCRIPTION_TRANSITION, while the design specifies 422 INVALID_TRANSITION. |
| W8 | Expiry job persists Expired and sends notice | PASS | Isolated expiry tests persist Expired for an ended term and verify repeat-run notification deduplication. A recorded term end remains inclusive. |
| W9 | Renewal writes a new period and retains old financial history | PASS | Fixture checks predecessor close, successor term and period. |
| S1 | Allocation shows recorded employee organization | PASS | Connected fixture asserts the North Department snapshot and movement history. |
| S2 | Full-capacity allocation returns 409 NO_SEATS_AVAILABLE | PARTIAL | Nineteen simultaneous valid requests lost the last seat with 409 LICENSE_POOL_FULL. The PRD capacity requirement passes. |
| S3 | Duplicate open employee/pool allocation returns 409 | PASS | MySQL open-allocation uniqueness and normal application conflict handling protect the combination. |
| S4 | Suspended, expired and cancelled contracts reject allocation with 422 | PARTIAL | All three statuses reject with 409 LICENSE_ALLOCATION_INELIGIBLE in isolated MySQL, without inserting a row. The same employee and pool succeed with Active status. |
| S5 | Revocation frees capacity | PASS | Exit and revocation fixture observes one additional available seat. |
| S6 | Reassignment preserves predecessor and successor | PASS | Connected and notification fixtures retain the original and new records and events. |
| S7 | Twenty requests for one seat produce exactly one success | PASS | One 201 and nineteen 409 responses. One added row, with full capacity verified after commit. |
| S8 | Reject capacity reduction below occupied | PARTIAL | Capacity guard protects assigned and reserved seats. Conflicts use 409 where the design calls for 422. |
| S9 | Exited employee rejected with 422 | PARTIAL | Eligibility and isolated lifecycle tests cover rejection of exited employees. Current ineligibility response uses 409. |
| F1 | Price update appends a financial period | PASS | Connected fixture checks prior and successor values. |
| F2 | Posted history is immutable | PASS | MySQL ledger tests reject change, as documented in database integrity evidence. |
| F3 | Exact 20×500, 25×550, 30×600 sequence remains in history | PASS | Calculator reproduces 10,000/13,750/18,000. Connected fixture persists the sequence through a revision and renewal. |
| F4 | Annual 120,000 and quarterly 30,000 each equal 10,000 monthly | PASS | Exact calculator fixture. |
| F5 | Shared 100-seat cost of 10,000 splits 20/40/30/10 | PASS | Exact preview lines of 2,000/4,000/3,000/1,000. |
| F6 | With 75 assigned, 7,500 assigned and 2,500 unused | PASS | Exact preview and per-seat metrics. |
| F7 | Department, Division and BUH reconcile | PASS | Connected and allocation fixtures assert posted totals. |
| F8 | Employee transfer preserves previous financial attribution | PASS | Connected fixture retains closed report and historical snapshots. |
| F9 | Price revision leaves previously locked ledger rows unchanged | PASS | Connected fixture compares the same December rows before and after revision and renewal. |
| F10 | Percentage rules total 100 | PASS | Rule validator plus isolated preview and posting. |
| F11 | Percentage rule totaling 90 is rejected with 422 | PARTIAL | The API validator rejects the exact 40 + 50 split with 400 INVALID_COST_ALLOCATION. |
| F12 | Excel and PDF export the filtered result | PASS | The connected fixture matches all eight Excel cells and the eight values drawn by the PDF renderer to authorized MySQL rows, and checks the actual PDF signature. |
| F13 | Equal three-way share of 10,000 reconciles | PASS | Exact 3,333.34/3,333.33/3,333.33 total 10,000. |
| N1 | Renewal reminder at 30 days deduplicates per recipient | PASS | Isolated scheduled job tests cover threshold and repeated notification. |
| N2 | Exit with three seats flags each and sends a notice | PASS | Exit flags two active assignments and one pending reservation across three pools. Admin and Manager notices each report three. Revoke All restores one seat to each pool and writes an employee audit event. |
| N3 | Unused alert exceeds the configured threshold | PASS | Tests cover exact threshold boundary and above-threshold materialization. Live configuration unset. |
| V1 | Required fields, dates, negative amounts and tax over 100 rejected with 422 and fields | PARTIAL | Draft, purchase, approval and financial validators reject invalid values. Their actual response contracts include coded 400 errors, so the design's 422 field envelope is unverified. |
| V2 | Reject unknown sort and oversized pages | PASS | Report and listing query validators and tests cover invalid paging and sorting. |
| V3 | Invoice upload rejects disallowed content identified as a PDF | PASS | Validator tests use inert executable-signature bytes and other unsupported content under permitted MIME labels. The bounded, protected upload rejects invalid content before storage. |
| V4 | Search remains safe for untrusted literal values | PARTIAL | Bound Knex search values and allowlisted identifiers were reviewed. The design's crafted injection attempt was outside this run. |
| D1 | Vendor FK prevents deleting a referenced row | PASS | MySQL rejects deletion of the referenced fixture vendor with ER_ROW_IS_REFERENCED_2. |
| D2 | Reject a subscription using a product from another vendor | PASS | Isolated fixture verifies composite FK failure. |
| D3 | Prevent overlapping/open pricing periods for the designed model | PARTIAL | Deployed checks protect financial periods per subscription term. Design refers to pool-level periods and the application models capacity and purchase history separately. |

Source evidence includes [auth](../backend/tests/auth-api.test.js), [access grants](../backend/tests/access-grants-mysql.test.js), [catalog](../backend/tests/catalog-api.test.js), [Employee Master](../backend/tests/employee-master-mysql.test.js), [imports](../backend/tests/employee-master-import.test.js), [approvals](../backend/tests/approvals-mysql.test.js), [purchase activation](../backend/tests/approval-subscription-mysql.test.js), [renewal](../backend/tests/renewal-workflow-mysql.test.js), [notifications](../backend/tests/notifications-mysql.test.js), [audit](../backend/tests/audit-mysql.test.js), [scope API](../backend/tests/business-dashboard-api.test.js), [allocation API](../backend/tests/license-allocation-api.test.js), [posted allocations](../backend/tests/cost-allocation-mysql.test.js), [financial examples](../backend/tests/phase1-financial-examples.test.js), [reports and formats](../backend/tests/reports-api.test.js) and [connected MySQL workflow](../backend/tests/phase1-workflow-mysql.test.js).
