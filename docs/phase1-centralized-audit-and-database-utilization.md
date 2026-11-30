# AssetCentral Phase 1 centralized audit and MySQL utilization

The six missing events now cover Product Category creation, edit, activation and deactivation, standalone License Type creation and standalone License Pool creation. Those writes and their audit events commit together. The existing Audit Log serves the events with its module and action filters. The main database review found 30 dedicated tables and two consolidations for the 32 PRD entities. All 40 deployed tables serve a runtime or infrastructure purpose. Official operational workflows still depend on approved accounting and approval policies.

## Scope and evidence

The original **Product Requirement Document**, especially §§5.13 and 6, defines the required audit behavior and logical entities. The **Subscription & License Management – Analysis and Technical Design**, §§7, 8, 9 and 16, supplies proposed workflows and implementation detail. Its recorded Node.js/MySQL decision governs the stack. The independent table layout, identifier recommendations and recovery storage proposal are assessed below against the deployed schema and the PRD behavior. Existing source references, prior decisions and baselines are tracked in the linked reports. [November 29 audit](phase1-complete-audit-2026-11-29.md) · [Phase 1 assessment](phase1-audit-report.md) · [Requirement matrix](phase1-requirement-matrix.md) · [Database integrity](phase1-database-integrity.md) · [API contract](api-contract.md)

Main MySQL evidence comes from schema metadata, read-only counts, join checks and fingerprints. API behavioral evidence comes from repository source, route tests and disposable local MySQL schemas. Chrome exercises the actual React pages with fixture API responses. The preservation and testing sections record the boundaries of the runtime measurements.

## Centralized audit changes

| Existing authorized API | Module and action | Persisted business values |
| --- | --- | --- |
| `POST /product-categories` | `product_categories / product_category_created` | Empty previous snapshot. Saved category name, description and status. |
| `PUT /product-categories/:id` | `product_categories / product_category_updated` | Normalized previous and saved values for changed fields only. |
| `PATCH /product-categories/:id/status` | `product_categories / product_category_activated` or `product_category_deactivated` | Previous and saved status. |
| `POST /licenses/types` | `licenses / license_type_created` | Empty previous snapshot. Saved code, name, optional description, exclusivity and status. |
| `POST /licenses/pools` | `licenses / license_pool_created` | Empty previous snapshot. Subscription ID, pool ID, license type ID and name, saved purchased quantity and status. |

Catalog routes pass the authenticated actor and request IP to the existing catalog transaction. The category row lock keeps edits and status retries consistent under concurrency. The service compares normalized persisted values and records operation-specific remarks. The Domain Registration safeguard still rejects renaming or deactivating the protected category. The APIs retain their existing origin, role, grant and CSRF checks. Existing category request payloads do not carry a reason, so the audit records operation remarks. [Catalog routes](../backend/src/modules/vendors/catalog.routes.js) · [Catalog repository](../backend/src/modules/vendors/catalog.repository.js)

License setup routes pass the authenticated actor and request IP. The service writes an event after reading the saved type or pool and before committing. The existing uniqueness, eligibility, exclusive assignment and purchase boundary rules still apply. The type and pool APIs expose creation as their standalone mutation. Capacity revision already records its own financial event. Opening purchase creates or reuses capacity in the audited activation workflow. The internal demo seed can still create its system fixture type without recording a human actor. [License routes](../backend/src/modules/licenses/license-allocation.routes.js) · [License setup service](../backend/src/modules/licenses/license-setup.service.js) · [Opening purchase](../backend/src/modules/subscriptions/subscription-purchase.service.js) · [Capacity revision](../backend/src/modules/licenses/license-capacity-revision.js)

The central writer persists the actor against `users.id`, time, logical business record ID and request IP. It still applies its existing redaction rules. An audit foreign-key failure rolls back each tested business write. Duplicate creates and unchanged category requests produce no event. Existing triggers enforce append-only history. The Admin Audit Log shows the new module and action values using its existing filters and comparison dialog. Browser regression coverage checks before and after values and the standalone license setup forms. The changes require zero schema migrations. [Central writer](../backend/src/modules/audit/audit.service.js) · [Catalog API tests](../backend/tests/catalog-api.test.js) · [License API tests](../backend/tests/license-allocation-api.test.js) · [Audit MySQL tests](../backend/tests/audit-mysql.test.js) · [Audit Chrome tests](../frontend/tests/directory-e2e/notifications-audit.spec.js) · [License Setup Chrome tests](../frontend/tests/directory-e2e/license-pools.spec.js)

## Deployed database and utilization

The read-only baseline queried `it_asset_management` on MySQL 8.0.46 on 29 November 2026 at 11:09:39 IST. It used `SHOW FULL TABLES`, `SHOW CREATE TABLE` for every deployed table, and live `INFORMATION_SCHEMA` table, column, key, constraint, index and trigger metadata. The application inventory follows the mounted Express routes into services, repositories and SQL, with React page, job and test evidence as applicable. [Express API composition](../backend/src/api/index.js) · [React app routes](../frontend/src/App.jsx)

| Metric | Verified baseline |
| --- | ---: |
| Deployed tables | 40 |
| Applied repository migrations | 54 of 54, zero pending and zero absent from repository |
| Foreign-key constraints and column pairs | 95 / 108 |
| Indexes, including primary indexes | 188 |
| Check constraints | 71 |
| Triggers | 49 |
| Foreign-key type/collation mismatches or orphaned non-NULL tuples | 0 |
| Employees and employee organization snapshots | 126 / 126 |
| Active pools | 6 |
| Active pool purchased / assigned / pending / available | 112 / 66 / 0 / 46 |

### 32 PRD entities

The live deploy has 30 dedicated tables for these 32 logical entities. Two entities share physical storage with another listed entity, and their physical counts already appear in the matching table rows. MySQL deploys `buh_master` in lower case. API paths below are relative to the `/api` mount. The following physical inventory identifies the creation migration and runtime writes for all mapped rows.

| No. | PRD Entity | Actual MySQL Table | Physical Availability | Record Count | Backend Utilization | Frontend Integration | Related Tables | Functional Status | Missing Work |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `users` | `users` | EXISTS | 9 | [User accounts and auth repositories](../backend/src/modules/auth/auth.repository.js), `GET /admin/users, detail and /auth/me` | User Accounts, Login, Reset/Change Password | `employees`, `roles`, `app_settings`, `approval_decision_makers`, `approval_history`, `approval_requests`, `audit_logs`, `employee_master_audit_events`, `employee_organization_history`, `license_allocation_history`, `license_allocations`, `notification_logs`, `sessions`, `subscription_cost_allocation_months`, `subscription_cost_allocation_rules`, `subscription_documents`, `subscription_financial_adjustments`, `subscription_financial_history`, `subscription_renewals`, `subscriptions`, `user_organization_scopes` | FULLY UTILIZED | Nine current users. Recovery stores a single-use digest and expiry. |
| 2 | `roles` | `roles` | EXISTS | 3 | [Auth/RBAC and access grants](../backend/src/modules/user-access/access-grants.routes.js), `GET /admin/roles and /admin/users/lookups` | Roles and User Accounts | `role_permissions`, `users` | READ-ONLY BY DESIGN | The three role definitions are managed centrally. |
| 3 | `permissions` | `permissions` | EXISTS | 17 | [RBAC middleware and access grants](../backend/src/modules/auth/auth.repository.js), `GET /admin/roles; current grants resolve during authorization` | Roles permissions grid and workspace controls | `role_permissions` | READ-ONLY BY DESIGN | Authority is exercised at runtime; no free-form permission CRUD by design. |
| 4 | `role_permissions` | `role_permissions` | EXISTS | 20 | [Access grants and auth/RBAC repositories](../backend/src/modules/user-access/access-grants.routes.js), `GET /admin/roles and runtime permission loading` | Roles permission matrix | `permissions`, `roles` | FULLY UTILIZED | Composite key and backend grant validation. |
| 5 | `BUH_master` | `buh_master` | EXISTS | 7 | [Organization and organization-scope repositories](../backend/src/modules/organization/organization.repository.js), `GET /org/buh` | Organization BUH and report scopes | `employees`, `divisions`, `employee_organization_history`, `license_allocations`, `subscription_cost_allocations`, `subscriptions`, `user_organization_scopes` | FULLY UTILIZED | Current BUH operations work. Effective-dated restructuring is separately gated. |
| 6 | `divisions` | `divisions` | EXISTS | 12 | [Organization and organization-scope repositories](../backend/src/modules/organization/organization.repository.js), `GET /org/divisions` | Organization Divisions and report scopes | `buh_master`, `departments`, `employee_organization_history`, `license_allocations`, `subscription_cost_allocations`, `subscriptions`, `user_organization_scopes` | FULLY UTILIZED | Current hierarchy connected. Cross-tree restructure remains gated. |
| 7 | `departments` | `departments` | EXISTS | 35 | [Organization and organization-scope repositories](../backend/src/modules/organization/organization.repository.js), `GET /org/departments` | Organization Departments and report scopes | `divisions`, `cost_centers`, `employee_organization_history`, `employees`, `license_allocations`, `subscription_cost_allocation_rules`, `subscription_cost_allocations`, `subscriptions`, `user_organization_scopes` | FULLY UTILIZED | Current hierarchy connected. Controlled reparenting remains organizational lifecycle work. |
| 8 | `cost_centers` | `cost_centers` | EXISTS | 10 | [Organization repository and allocation resolver](../backend/src/modules/organization/organization.repository.js), `GET /org/cost-centers` | Cost Centers and contract scope | `departments`, `subscription_cost_allocations`, `subscriptions` | FULLY UTILIZED | Organization CRUD connected. Official posting gate tracked separately. |
| 9 | `employees` | `employees` | EXISTS | 126 | [Organization, auth and license exit/assignment repositories](../backend/src/modules/organization/organization.service.js), `GET /employees, /employees/:id and license employee lookups` | Employee Directory, user lookup, License Allocations and Exit Queue | `departments`, `users`, `buh_master`, `employee_master_audit_events`, `employee_organization_history`, `license_allocations`, `subscriptions` | FULLY UTILIZED | Main 126 active and zero explicit exits. Exit Queue empty as expected. |
| 10 | `employee_organization_history` | `employee_organization_history` | EXISTS | 126 | [Organization history repository](../backend/src/modules/organization/employee-organization-history.repository.js), `GET /employees/:id/organization-history` | Employee organization history panel | `users`, `buh_master`, `departments`, `divisions`, `employees` | READ-ONLY BY DESIGN | Closed entries preserved; one open period per employee. |
| 11 | `user_organization_scopes` | `user_organization_scopes` | EXISTS | 2 | [Organization access and access-grants repositories](../backend/src/modules/organization-access/organization-access.repository.js), `GET /admin/users/:id/scopes and runtime authorization` | User Accounts scope controls | `buh_master`, `departments`, `divisions`, `users` | FULLY UTILIZED | Two main rows; reconciliation 20261125000001 also applied. |
| 12 | `vendors` | `vendors` | EXISTS | 19 | [Catalog and subscription repositories](../backend/src/modules/vendors/catalog.repository.js), `GET /vendors, detail and active choices` | Vendors, Products and Subscription lookups | `products`, `subscriptions`, `vendor_contacts` | FULLY UTILIZED | 19 live vendors. Product/vendor composite integrity verified. |
| 13 | `vendor_contacts` | `vendor_contacts` | EXISTS | 16 | [Catalog repository](../backend/src/modules/vendors/catalog.repository.js), `GET /vendors/:id embeds contacts` | Vendor editor and details | `vendors` | INDIRECTLY UTILIZED | 16 current contact rows. No independent contact API required. |
| 14 | `product_categories` | `product_categories` | EXISTS | 13 | [Catalog repository and reports](../backend/src/modules/vendors/catalog.repository.js), `GET /product-categories and /product-categories/:id` | Product Categories and Product editor | `products` | FULLY UTILIZED | Centralized create/update/status audit exercised separately. |
| 15 | `products` | `products` | EXISTS | 16 | [Catalog and subscription repositories](../backend/src/modules/vendors/catalog.repository.js), `GET /products and /products/:id` | Product Registry and Subscription Register | `product_categories`, `license_types`, `vendors`, `subscriptions` | FULLY UTILIZED | Current scoped CRUD and lookups wired. |
| 16 | `subscriptions` | `subscriptions` | EXISTS | 54 | [Subscription repository, lifecycle, approval and finance services](../backend/src/modules/subscriptions/subscription.repository.js), `GET /subscriptions, detail, catalog and Domains` | Subscription Register, Opening Purchase and Domains | `buh_master`, `cost_centers`, `users`, `departments`, `divisions`, `employees`, `products`, `vendors`, `approval_requests`, `subscription_cost_allocation_months`, `subscription_cost_allocation_rules`, `subscription_cost_allocations`, `subscription_documents`, `subscription_financial_adjustments`, `subscription_invoices`, `subscription_license_pools`, `subscription_terms` | PARTIALLY UTILIZED | SU04 staged draft quote/transition inputs remain incomplete. Current split purchase flows work. |
| 17 | `subscription_plans` | `subscription_terms` | CONSOLIDATED INTO ANOTHER TABLE | 52 term rows, plan values are term-scoped | [Subscription repository, finance and renewal services](../backend/src/modules/subscriptions/subscription.repository.js), `GET /subscriptions/:id/financial, /renewals/terms/:termId and subscription detail` | Subscription editor, Financial History and Renewals | `subscriptions`, `approval_requests`, `subscription_documents`, `subscription_financial_history`, `subscription_renewals` | FULLY UTILIZED | Dated plan fields and successor-term plan changes are supported. Section on consolidation covers the plan-only revision boundary. |
| 18 | `subscription_terms` | `subscription_terms` | EXISTS | 52 | [Subscription repository, finance and renewal services](../backend/src/modules/subscriptions/subscription.repository.js), `GET /subscriptions/:id/financial, /renewals/terms/:termId and subscription detail` | Subscription editor, Financial History and Renewals | `subscriptions`, `approval_requests`, `subscription_documents`, `subscription_financial_history`, `subscription_renewals` | FULLY UTILIZED | 52 rows. Historical and new plan names live on dated terms. |
| 19 | `subscription_financial_history` | `subscription_financial_history` | EXISTS | 12 | [Subscription financial repository, revision/renewal services](../backend/src/modules/subscriptions/subscription-financial.repository.js), `GET /subscriptions/:id/financial, pool financial reads and financial reports` | Financial History, license financial detail and reports | `users`, `subscription_terms`, `subscription_cost_allocations`, `subscription_documents`, `subscription_financial_adjustments` | READ-ONLY BY DESIGN | 12 initial periods, zero positive monthly equivalent. Calculation exercised on fixtures. |
| 20 | `subscription_invoices` | `subscription_invoices` | EXISTS | 0 | [Subscription financial operations service](../backend/src/modules/subscriptions/subscription-financial-operations.service.js), `GET /subscriptions/:id/invoices` | Subscription Invoices | `subscriptions`, `subscription_documents` | EMPTY BUT FUNCTIONAL | No main invoices. Creation/payment checks exercised on fixtures. |
| 21 | `subscription_renewals` | `subscription_renewals` | EXISTS | 0 | [Renewal repository and approval service](../backend/src/modules/renewals/renewal.repository.js), `GET /renewals and /renewals/terms/:termId` | Renewals Workspace | `users`, `subscription_terms`, `approval_requests`, `subscription_documents` | EMPTY BUT FUNCTIONAL | No completed/submitted renewals in main. Isolated workflow produces successor terms. |
| 22 | `subscription_documents` | `subscription_documents` | EXISTS | 0 | [Subscription documents service and authorization policy](../backend/src/modules/subscription-documents/subscription-document.service.js), `GET /subscriptions/:id/documents, details and download` | Subscription Documents, Invoices and Adjustments | `subscription_financial_history`, `subscription_invoices`, `subscription_renewals`, `subscriptions`, `subscription_terms`, `users`, `subscription_financial_adjustments` | EMPTY BUT FUNCTIONAL | No documents in main. Isolated private storage/path permissions covered by source/tests. |
| 23 | `subscription_cost_allocations` | `subscription_cost_allocations` | EXISTS | 0 | [Cost Allocation persistence and official expenditure reports](../backend/src/modules/cost-allocation/cost-allocation.repository.js), `GET /cost-allocation/subscriptions/:id/ledger and official reports` | Cost Allocation ledger and official expenditure report | `buh_master`, `departments`, `divisions`, `subscriptions`, `cost_centers`, `subscription_financial_history`, `subscription_cost_allocation_months` | BLOCKED BY BUSINESS APPROVAL | No official rows in main. Business approval pending, isolated posting/reconciliation tested. |
| 24 | `license_types` | `license_types` | EXISTS | 1 | [License setup, catalog and pool queries](../backend/src/modules/licenses/license-setup.service.js), `GET /licenses/types and /products/license-types` | License Setup and Product editor lookup | `products`, `subscription_license_pools` | FULLY UTILIZED | Setup create and centralized audit tested. |
| 25 | `subscription_license_pools` | `subscription_license_pools` | EXISTS | 12 | [License setup and allocation repositories](../backend/src/modules/licenses/license-setup.service.js), `GET /licenses/pools and /licenses/pools/:id/financial` | License Setup and Subscription Opening Purchase | `subscriptions`, `license_types`, `license_allocations` | FULLY UTILIZED | 12 physical pools, six active. Direct create/revision audit and rollback covered separately. |
| 26 | `license_allocations` | `license_allocations` | EXISTS | 133 | [License allocation repository, lifecycle and exit services](../backend/src/modules/licenses/license-allocation.repository.js), `GET /licenses/allocations, /licenses/exit-queue` | License Allocations and Exit Queue | `users`, `buh_master`, `departments`, `divisions`, `employees`, `subscription_license_pools`, `license_allocation_history` | FULLY UTILIZED | 66 active assignments and 67 closed; no pending or deallocation flags in main. |
| 27 | `license_allocation_history` | `license_allocation_history` | EXISTS | 200 | [License allocation repository and history writer](../backend/src/modules/licenses/license-allocation.repository.js), `GET /licenses/allocations/:id` | License Allocation details/history, Exit Queue actions | `users`, `license_allocations` | READ-ONLY BY DESIGN | Historical event records persist after revocation. |
| 28 | `audit_logs` | `audit_logs` | EXISTS | 0 | [Central audit service](../backend/src/modules/audit/audit.service.js), `GET /audit-logs and /audit-logs/export` | Audit Logs | `users`, `approval_history` | EMPTY BUT FUNCTIONAL | No main audit events in snapshot. Isolated transactions verify audit and rollback. |
| 29 | `approval_requests` | `approval_requests` | EXISTS | 0 | [Approvals repository and renewal service](../backend/src/modules/approvals/approvals.repository.js), `GET /approvals and /approvals/:id` | Approval Requests, Subscription Register, Renewals | `users`, `subscription_renewals`, `subscriptions`, `subscription_terms`, `approval_history` | EMPTY BUT FUNCTIONAL | No recorded main approval requests. Submission and decisions exercised on fixtures. |
| 30 | `approval_history` | `approval_history` | EXISTS | 0 | [Approvals service and repository](../backend/src/modules/approvals/approvals.repository.js), `GET /approvals/:id and /subscriptions/:id/approval-history` | Approvals and subscription history | `users`, `approval_requests`, `audit_logs`, `notification_logs` | EMPTY BUT FUNCTIONAL | No main approval transitions. Functional in isolated MySQL. |
| 31 | `attachments` | `subscription_documents` | CONSOLIDATED INTO ANOTHER TABLE | 0 shared document rows | [Subscription documents service and authorization policy](../backend/src/modules/subscription-documents/subscription-document.service.js), `GET /subscriptions/:id/documents, details and download` | Subscription Documents, Invoices and Adjustments | `subscription_financial_history`, `subscription_invoices`, `subscription_renewals`, `subscriptions`, `subscription_terms`, `users`, `subscription_financial_adjustments` | EMPTY BUT FUNCTIONAL | Shared private document store is in use through the authorized source paths shown below. |
| 32 | `notification_logs` | `notification_logs` | EXISTS | 3 | [Notification repository, producers and scheduling](../backend/src/modules/notifications/notification.repository.js), `GET /notifications and /approvals/notifications` | Notifications and approval notification tab | `approval_history`, `users` | FULLY UTILIZED | Three existing main rows and isolated scheduler/inbox exercise. |

### All 40 deployed physical tables

All entries in this inventory have physical availability **EXISTS**. Every listed creation migration is applied. Knex owns and uses its bookkeeping tables directly. The runtime paths shown establish use independently of fixtures and seeds, including the centrally managed role and permission definitions consumed by live authorization middleware. **No physical table is seed-only or test-only.**

| Physical table | Rows | Creation migration / Applied | Functional status | Backend module and read API | Write path | React integration | Background, indirect use and operating limits |
| --- | ---: | --- | --- | --- | --- | --- | --- |
| `app_settings` | 0 | [20261127110001](../backend/database/migrations/20261127110001_create_approval_workflow.cjs), applied | PARTIALLY UTILIZED | [Approval and notification services](../backend/src/modules/approvals/approvals.repository.js), `GET /approvals/settings and /notifications/settings` | `PUT same settings paths` | Approval Policy and Notification Settings | Scheduler reads policy. Approval/notification settings work. Finance/fiscal/FX policy integration remains open. |
| `approval_decision_makers` | 0 | [20261127110001](../backend/database/migrations/20261127110001_create_approval_workflow.cjs), applied | EMPTY BUT FUNCTIONAL | [Approvals repository](../backend/src/modules/approvals/approvals.repository.js), `GET /approvals/settings` | `PUT /approvals/settings replaces authorized decision makers` | Approval Policy | Approval decisions check authority. No configured rows in main. Isolated policy and approval writes exercised. |
| `approval_history` | 0 | [20261127110001](../backend/database/migrations/20261127110001_create_approval_workflow.cjs), applied | EMPTY BUT FUNCTIONAL | [Approvals service and repository](../backend/src/modules/approvals/approvals.repository.js), `GET /approvals/:id and /subscriptions/:id/approval-history` | `Submission/decision/withdraw append immutable events` | Approvals and subscription history | Audit/notifications reference individual history entries. No main approval transitions. Functional in isolated MySQL. |
| `approval_requests` | 0 | [20261127110001](../backend/database/migrations/20261127110001_create_approval_workflow.cjs), applied | EMPTY BUT FUNCTIONAL | [Approvals repository and renewal service](../backend/src/modules/approvals/approvals.repository.js), `GET /approvals and /approvals/:id` | `POST /subscriptions/:id/submit, /renewals/terms/:termId/submit, and /approvals/:id/:action` | Approval Requests, Subscription Register, Renewals | Linked purchase and renewal transitions gate activation/completion. No recorded main approval requests. Submission and decisions exercised on fixtures. |
| `audit_logs` | 0 | [20261127110001](../backend/database/migrations/20261127110001_create_approval_workflow.cjs), applied | EMPTY BUT FUNCTIONAL | [Central audit service](../backend/src/modules/audit/audit.service.js), `GET /audit-logs and /audit-logs/export` | `Service append through authorized mutations, including categories and license setup` | Audit Logs | Approval event, actor, and due activation automation. No main audit events in snapshot. Isolated transactions verify audit and rollback. |
| `buh_master` | 7 | [20261119000001](../backend/database/migrations/20261119000001_create_buh_master.cjs), applied | FULLY UTILIZED | [Organization and organization-scope repositories](../backend/src/modules/organization/organization.repository.js), `GET /org/buh` | `Authorized /org/buh writes` | Organization BUH and report scopes | Scopes, snapshots and downstream reports resolve BUH. Current BUH operations work. Effective-dated restructuring is separately gated. |
| `cost_centers` | 10 | [20261127030001](../backend/database/migrations/20261127030001_add_cost_centers.cjs), applied | FULLY UTILIZED | [Organization repository and allocation resolver](../backend/src/modules/organization/organization.repository.js), `GET /org/cost-centers` | `Authorized /org/cost-centers writes` | Cost Centers and contract scope | Official projections resolve department-qualified code. Organization CRUD connected. Official posting gate tracked separately. |
| `departments` | 35 | [20261118000009](../backend/database/migrations/20261118000009_create_departments.cjs), applied | FULLY UTILIZED | [Organization and organization-scope repositories](../backend/src/modules/organization/organization.repository.js), `GET /org/departments` | `Authorized /org/departments writes` | Organization Departments and report scopes | Employee and historical org inputs. Current hierarchy connected. Controlled reparenting remains organizational lifecycle work. |
| `divisions` | 12 | [20261118000008](../backend/database/migrations/20261118000008_create_divisions.cjs), applied | FULLY UTILIZED | [Organization and organization-scope repositories](../backend/src/modules/organization/organization.repository.js), `GET /org/divisions` | `Authorized /org/divisions writes` | Organization Divisions and report scopes | Scope inheritance and snapshots. Current hierarchy connected. Cross-tree restructure remains gated. |
| `employee_master_audit_events` | 0 | [20261127100001](../backend/database/migrations/20261127100001_complete_employee_master.cjs), applied | BACKEND ONLY | [Organization repository addEmployeeAuditEvent](../backend/src/modules/organization/organization.repository.js#L411), `No stand-alone API` | `Authorized Employee Master mutations append actor/event snapshots` | Employee Directory indirectly drives writes | Specialized immutable employee evidence complements central audit. Zero main rows. Create/edit/import/status appends verified in Employee Master MySQL coverage. |
| `employee_organization_history` | 126 | [20261127020001](../backend/database/migrations/20261127020001_create_employee_organization_history.cjs), applied | READ-ONLY BY DESIGN | [Organization history repository](../backend/src/modules/organization/employee-organization-history.repository.js), `GET /employees/:id/organization-history` | `Employee assignment, transfer, exit and selected user/employee workflows preserve dated history` | Employee organization history panel | License as-of allocation and cost seat history resolve relevant dates. Closed entries preserved; one open period per employee. |
| `employees` | 126 | [20261118000001](../backend/database/migrations/20261118000001_create_employees.cjs), applied | FULLY UTILIZED | [Organization, auth and license exit/assignment repositories](../backend/src/modules/organization/organization.service.js), `GET /employees, /employees/:id and license employee lookups` | `Create/edit/import/status/transfer/exit employee routes` | Employee Directory, user lookup, License Allocations and Exit Queue | Role linkage, hierarchy and dated evidence. Main 126 active and zero explicit exits. Exit Queue empty as expected. |
| `knex_migrations` | 54 | Knex bootstrap, live | BACKEND ONLY | [Knex migration runner](../backend/knexfile.cjs), `No application API` | `Migration runner appends applied migration ledger` | None | Used by migration deploy and migration status. 54 exact applied repository filenames. |
| `knex_migrations_lock` | 1 | Knex bootstrap, live | BACKEND ONLY | [Knex migration runner](../backend/knexfile.cjs), `No application API` | `Migration runner acquires/releases lock row` | None | Prevents concurrent migration runs. One row, unlocked. |
| `license_allocation_history` | 200 | [20261125000005](../backend/database/migrations/20261125000005_create_license_allocation_history.cjs), applied | READ-ONLY BY DESIGN | [License allocation repository and history writer](../backend/src/modules/licenses/license-allocation.repository.js), `GET /licenses/allocations/:id` | `Allocate, activate, reassign, revoke and close append events` | License Allocation details/history, Exit Queue actions | Scheduled due activation appends history when relevant. Historical event records persist after revocation. |
| `license_allocations` | 133 | [20261125000004](../backend/database/migrations/20261125000004_create_license_allocations.cjs), applied | FULLY UTILIZED | [License allocation repository, lifecycle and exit services](../backend/src/modules/licenses/license-allocation.repository.js), `GET /licenses/allocations, /licenses/exit-queue` | `Allocate/reassign/revoke, employee exit flag and revoke-all` | License Allocations and Exit Queue | Due activation, reporting, effective-dated allocation and cost preview. 66 active assignments and 67 closed; no pending or deallocation flags in main. |
| `license_types` | 1 | [20261125000002](../backend/database/migrations/20261125000002_create_license_types.cjs), applied | FULLY UTILIZED | [License setup, catalog and pool queries](../backend/src/modules/licenses/license-setup.service.js), `GET /licenses/types and /products/license-types` | `POST /licenses/types` | License Setup and Product editor lookup | Pool and product relationships use type IDs. Setup create and centralized audit tested. |
| `notification_logs` | 3 | [20261127110001](../backend/database/migrations/20261127110001_create_approval_workflow.cjs), applied | FULLY UTILIZED | [Notification repository, producers and scheduling](../backend/src/modules/notifications/notification.repository.js), `GET /notifications and /approvals/notifications` | `POST /notifications/:id/read or /mark-all-read; services insert deduplicated events` | Notifications and approval notification tab | Renewal/expiry/payment/unused-capacity scheduler, opens/exits/revokes where applicable. Three existing main rows and isolated scheduler/inbox exercise. |
| `permissions` | 17 | [20261118000003](../backend/database/migrations/20261118000003_create_permissions.cjs), applied | READ-ONLY BY DESIGN | [RBAC middleware and access grants](../backend/src/modules/auth/auth.repository.js), `GET /admin/roles; current grants resolve during authorization` | `Permission catalogue managed by migrations/seeds; mappings configurable` | Roles permissions grid and workspace controls | Used on every guarded route. Authority is exercised at runtime; no free-form permission CRUD by design. |
| `product_categories` | 13 | [20261123000003](../backend/database/migrations/20261123000003_create_product_categories.cjs), applied | FULLY UTILIZED | [Catalog repository and reports](../backend/src/modules/vendors/catalog.repository.js), `GET /product-categories and /product-categories/:id` | `POST /product-categories, PUT category and PATCH status` | Product Categories and Product editor | Products and report grouping use categories. Centralized create/update/status audit exercised separately. |
| `products` | 16 | [20261123000004](../backend/database/migrations/20261123000004_create_products.cjs), applied | FULLY UTILIZED | [Catalog and subscription repositories](../backend/src/modules/vendors/catalog.repository.js), `GET /products and /products/:id` | `POST /products and PUT /products/:id` | Product Registry and Subscription Register | Category, vendor and default license-type joins, reporting. Current scoped CRUD and lookups wired. |
| `role_permissions` | 20 | [20261118000004](../backend/database/migrations/20261118000004_create_role_permissions.cjs), applied | FULLY UTILIZED | [Access grants and auth/RBAC repositories](../backend/src/modules/user-access/access-grants.routes.js), `GET /admin/roles and runtime permission loading` | `PUT /admin/roles/:id/permissions` | Roles permission matrix | Role authorization and permission checks on protected endpoints. Composite key and backend grant validation. |
| `roles` | 3 | [20261118000002](../backend/database/migrations/20261118000002_create_roles.cjs), applied | READ-ONLY BY DESIGN | [Auth/RBAC and access grants](../backend/src/modules/user-access/access-grants.routes.js), `GET /admin/roles and /admin/users/lookups` | `Seeded role definitions; update grant mapping through roles API` | Roles and User Accounts | Authorization middleware, actor eligibility and notification recipient selection. The three role definitions are managed centrally. |
| `scheduled_job_state` | 4 | [20261127120001](../backend/database/migrations/20261127120001_extend_notifications_and_jobs.cjs), applied | BACKGROUND JOB ONLY | [Notification job lease coordinator](../backend/src/modules/notifications/notification-jobs.js#L167), `No application API` | `Scheduler atomically leases and stores run/checkpoint/error state` | None | Four registered scheduled jobs. Scheduler used in app runtime and isolated fixture runs. |
| `sessions` | 95 | [20261118000006](../backend/database/migrations/20261118000006_create_sessions.cjs), applied | BACKEND ONLY | [Auth repository, session token middleware](../backend/src/modules/auth/auth.repository.js), `GET /auth/me, protected route authentication` | `POST /auth/login, /auth/logout, password rotation/revocation` | Shared session, Login and Change Password | CSRF and session expiry enforcement; no direct table UI. Volatile runtime state, compared separately. |
| `subscription_cost_allocation_months` | 0 | [20261127060001](../backend/database/migrations/20261127060001_cost_allocation_engine.cjs), applied | BLOCKED BY BUSINESS APPROVAL | [Cost Allocation repository and official expenditure reports](../backend/src/modules/cost-allocation/cost-allocation.repository.js), `GET /cost-allocation/subscriptions/:id/ledger and official reports` | `POST ledger/post and ledger/close guarded by deployment/approval` | Cost Allocation ledger view and official reports | Month parent prevents duplicate/concurrent posting and guards closed periods. No official postings in main. Accounting approval and operational enablement pending. |
| `subscription_cost_allocation_rules` | 0 | [20261123000010](../backend/database/migrations/20261123000010_create_subscription_cost_allocation_rules.cjs), applied | EMPTY BUT FUNCTIONAL | [Cost Allocation repository and preview engine](../backend/src/modules/cost-allocation/cost-allocation.repository.js), `GET /cost-allocation/subscriptions/:id/rules` | `POST /cost-allocation/subscriptions/:id/rules` | Cost Allocation rule editor and preview | Method selection, Department weights and reporting inputs. No saved rules in main. Safe rule and isolated allocation tests exist. |
| `subscription_cost_allocations` | 0 | [20261123000011](../backend/database/migrations/20261123000011_create_subscription_cost_allocations.cjs), applied | BLOCKED BY BUSINESS APPROVAL | [Cost Allocation persistence and official expenditure reports](../backend/src/modules/cost-allocation/cost-allocation.repository.js), `GET /cost-allocation/subscriptions/:id/ledger and official reports` | `POST ledger/post writes reconciled posting lines when enabled` | Cost Allocation ledger and official expenditure report | Basis periods, monthly posting and org keys. No official rows in main. Business approval pending, isolated posting/reconciliation tested. |
| `subscription_documents` | 0 | [20261127140001](../backend/database/migrations/20261127140001_create_subscription_documents.cjs), applied | EMPTY BUT FUNCTIONAL | [Subscription documents service and authorization policy](../backend/src/modules/subscription-documents/subscription-document.service.js), `GET /subscriptions/:id/documents, details and download` | `POST /subscriptions/:id/documents` | Subscription Documents, Invoices and Adjustments | Typed targets validate owning subscription, invoice, term, revision or renewal; referenced by adjustments. No documents in main. Isolated private storage/path permissions covered by source/tests. |
| `subscription_financial_adjustments` | 0 | [20261127140002](../backend/database/migrations/20261127140002_create_subscription_financial_adjustments.cjs), applied | BLOCKED BY BUSINESS APPROVAL | [Subscription financial operations service](../backend/src/modules/subscriptions/subscription-financial-operations.service.js), `GET /subscriptions/:id/financial-adjustments` | `POST same route stages review and records supporting evidence` | Subscription Adjustments | Original financial period and document ownership checks. Staged review works. Official accounting effect requires approval. |
| `subscription_financial_history` | 12 | [20261123000007](../backend/database/migrations/20261123000007_create_subscription_financial_history.cjs), applied | READ-ONLY BY DESIGN | [Subscription financial repository, revision/renewal services](../backend/src/modules/subscriptions/subscription-financial.repository.js), `GET /subscriptions/:id/financial, pool financial reads and financial reports` | `Opening purchase, capacity revision and renewal create effective periods` | Financial History, license financial detail and reports | Cost allocation and payment reminders consume effective amounts. 12 initial periods, zero positive monthly equivalent. Calculation exercised on fixtures. |
| `subscription_invoices` | 0 | [20261123000008](../backend/database/migrations/20261123000008_create_subscription_invoices.cjs), applied | EMPTY BUT FUNCTIONAL | [Subscription financial operations service](../backend/src/modules/subscriptions/subscription-financial-operations.service.js), `GET /subscriptions/:id/invoices` | `POST invoice and PATCH invoice payment for authorized roles` | Subscription Invoices | Payment reminders and typed documents consume invoice keys. No main invoices. Creation/payment checks exercised on fixtures. |
| `subscription_license_pools` | 12 | [20261125000003](../backend/database/migrations/20261125000003_create_subscription_license_pools.cjs), applied | FULLY UTILIZED | [License setup and allocation repositories](../backend/src/modules/licenses/license-setup.service.js), `GET /licenses/pools and /licenses/pools/:id/financial` | `Direct create, opening purchase, revise-capacity and eligible renewal setup` | License Setup and Subscription Opening Purchase | Availability computed from live allocated and pending seats; unused capacity scheduler. 12 physical pools, six active. Direct create/revision audit and rollback covered separately. |
| `subscription_renewals` | 0 | [20261123000009](../backend/database/migrations/20261123000009_create_subscription_renewals.cjs), applied | EMPTY BUT FUNCTIONAL | [Renewal repository and approval service](../backend/src/modules/renewals/renewal.repository.js), `GET /renewals and /renewals/terms/:termId` | `POST term review, submit, decision and complete` | Renewals Workspace | Renewal/reminder scheduler plus typed documents and approval history. No completed/submitted renewals in main. Isolated workflow produces successor terms. |
| `subscription_terms` | 52 | [20261123000006](../backend/database/migrations/20261123000006_create_subscription_terms.cjs), applied | FULLY UTILIZED | [Subscription repository, finance and renewal services](../backend/src/modules/subscriptions/subscription.repository.js), `GET /subscriptions/:id/financial, /renewals/terms/:termId and subscription detail` | `Draft term writes and controlled activation/renewal transitions` | Subscription editor, Financial History and Renewals | Reports, expiry jobs and cost periods use term chronology. 52 rows. Historical and new plan names live on dated terms. |
| `subscriptions` | 54 | [20261123000005](../backend/database/migrations/20261123000005_create_subscriptions.cjs), applied | PARTIALLY UTILIZED | [Subscription repository, lifecycle, approval and finance services](../backend/src/modules/subscriptions/subscription.repository.js), `GET /subscriptions, detail, catalog and Domains` | `POST subscription, PATCH detail, approval submission, activation and lifecycle actions` | Subscription Register, Opening Purchase and Domains | Links product/vendor, owners, terms, price history, license pools and reports. SU04 staged draft quote/transition inputs remain incomplete. Current split purchase flows work. |
| `user_organization_scopes` | 2 | [20261119000003](../backend/database/migrations/20261119000003_create_user_organization_scopes.cjs), applied | FULLY UTILIZED | [Organization access and access-grants repositories](../backend/src/modules/organization-access/organization-access.repository.js), `GET /admin/users/:id/scopes and runtime authorization` | `POST and DELETE scopes via /admin/users/:id/scopes` | User Accounts scope controls | Business/IT/Finance report filtering and route authorization. Two main rows; reconciliation 20261125000001 also applied. |
| `users` | 9 | [20261118000005](../backend/database/migrations/20261118000005_create_users.cjs), applied | FULLY UTILIZED | [User accounts and auth repositories](../backend/src/modules/auth/auth.repository.js), `GET /admin/users, detail and /auth/me` | `POST/PATCH account, status, password change/reset routes` | User Accounts, Login, Reset/Change Password | Actors, account/session checks and notification routing. Nine current users. Recovery stores a single-use digest and expiry. |
| `vendor_contacts` | 16 | [20261123000002](../backend/database/migrations/20261123000002_create_vendor_contacts.cjs), applied | INDIRECTLY UTILIZED | [Catalog repository](../backend/src/modules/vendors/catalog.repository.js), `GET /vendors/:id embeds contacts` | `Vendor create/edit persists contact child rows` | Vendor editor and details | Vendor FK and contact constraints. 16 current contact rows. No independent contact API required. |
| `vendors` | 19 | [20261123000001](../backend/database/migrations/20261123000001_create_vendors.cjs), applied | FULLY UTILIZED | [Catalog and subscription repositories](../backend/src/modules/vendors/catalog.repository.js), `GET /vendors, detail and active choices` | `POST/PATCH vendor and PATCH status` | Vendors, Products and Subscription lookups | Products, subscriptions, contact ownership and reporting. 19 live vendors. Product/vendor composite integrity verified. |


### A. Physical tables not created

| PRD Table | Reason Not Created | Implemented Elsewhere? | Missing Functionality | Is a New Table Required? |
| --- | --- | --- | --- | --- |
| `subscription_plans` | A plan belongs to a dated subscription term | `subscription_terms` | SU04 still lacks the complete staged purchase/quote flow. Historical plans and successor-term changes are represented. | Existing terms cover confirmed persistence requirements. |
| `attachments` | The application uses one private document model with typed subscription references | `subscription_documents` | Document types and controlled upload/download are connected. | Existing document storage covers confirmed persistence requirements. |
| `password_reset_tokens` (additional Technical Design entity) | Single-use reset state is owned by the account | `users.password_reset_token_hash` and `password_reset_expires_at` | Recovery service uses account expiry, verifies the digest and consumes it transactionally. | Existing account storage covers the current reset lifecycle. |

### B. Existing tables not utilized

| Table Name | Record Count | Backend Usage | Frontend Usage | Reason Unused | Required Work |
| --- | ---: | --- | --- | --- | --- |
| None | — | All 40 have an identified use | See the inventory for direct, indirect and infrastructure paths | — | None |

### C. Partially utilized tables

| Table Name | Existing Usage | Missing Integration | Required Frontend Work | Required Backend Work |
| --- | --- | --- | --- | --- |
| `app_settings` | Revisioned approval and notification policy with scheduled consumption | Broader fiscal/accounting/FX configuration remains owner-dependent | Add agreed controls after policy is approved | Connect agreed configuration to governed reporting/calculation services |
| `subscriptions` | Draft, register, approvals, split Opening Purchase, lifecycle and financial/history paths | SU04 complete staged input and backend-priced preview are pending | Add agreed draft/purchase stages and server-result view | Reuse the precise money calculator and enforce transition-specific validation |

Official cost postings, month close and adjustment application are scored separately as business-blocked. The current technical integration already supports cost allocation previews and isolated ledger posting/closing, as well as adjustment staging. Approval is still required to enable official use. [Cost Allocation service](../backend/src/modules/cost-allocation/cost-allocation.service.js) · [Financial operations](../backend/src/modules/subscriptions/subscription-financial-operations.service.js)

### D. Empty but functional tables

| Table Name | Current Record Count | Working Functionality | Why No Records Exist |
| --- | ---: | --- | --- |
| `approval_decision_makers` | 0 | PUT /approvals/settings replaces authorized decision makers | There is no persisted decision-maker configuration in the main snapshot. |
| `approval_history` | 0 | Submission/decision/withdraw append immutable events | The main snapshot contains zero approval requests and consequently zero history. |
| `approval_requests` | 0 | POST /subscriptions/:id/submit, /renewals/terms/:termId/submit, and /approvals/:id/:action | No approval request is recorded in the main snapshot. |
| `audit_logs` | 0 | Service append through authorized mutations, including categories and license setup | No central event is recorded in the main snapshot. The fixed handlers were exercised on isolated MySQL. |
| `subscription_cost_allocation_rules` | 0 | POST /cost-allocation/subscriptions/:id/rules | No department split rules are stored in the main snapshot. |
| `subscription_documents` | 0 | POST /subscriptions/:id/documents | No uploaded document metadata is recorded in the main snapshot. |
| `subscription_invoices` | 0 | POST invoice and PATCH invoice payment for authorized roles | No invoices are recorded in the main snapshot. |
| `subscription_renewals` | 0 | POST term review, submit, decision and complete | No renewal action has been recorded in the main snapshot. |

Five other tables contain zero rows. `employee_master_audit_events` is a backend append-only path verified through Employee Master fixtures. `app_settings` has working defaults plus tested overrides and still has wider policy integration pending. The monthly posting, cost-ledger and adjustment tables await business approval for official use. [Employee Master MySQL test](../backend/tests/employee-master-mysql.test.js) · [Approvals MySQL test](../backend/tests/approvals-mysql.test.js) · [Notifications MySQL test](../backend/tests/notifications-mysql.test.js) · [Official cost-allocation test](../backend/tests/cost-allocation-mysql.test.js)

### E. Consolidated entities

| Original PRD Entity | Actual Table | Existing Relationship | Reason for Consolidation |
| --- | --- | --- | --- |
| `subscription_plans` | `subscription_terms` | `subscription_terms.subscription_id → subscriptions.id` | Plan name, term dates and maximum users are dated with the commercial term. Effective previous terms and new successor plans remain distinguishable. |
| `attachments` | `subscription_documents` | The record links to its subscription and uploader, with conditional same-contract term, invoice, financial-period and renewal references | One authorized private upload/download model preserves attachment ownership and target integrity. |
| `password_reset_tokens` (Design supplement) | `users` | Account-owned digest and expiry | Recoverable account state has one current reset token and atomic consumption. |

- **Plan coverage.** Main holds 52 subscription terms, with 12 nonblank plan names. The Subscription editor persists the draft term plan fields. Renewal can create a successor term with a new plan, preserving the old term. Financial price/capacity revisions preserve their own period trail. A standalone active plan-only edit has no separate workflow and is not needed to represent historical or successor plans. [Subscription repository](../backend/src/modules/subscriptions/subscription.repository.js) · [Renewal MySQL test](../backend/tests/renewal-workflow-mysql.test.js)
- **Document coverage.** Contracts can attach to the subscription or a term. Invoice attachments point to the invoice, price revisions and adjustment evidence point to financial history, and renewal documents point to a same-term renewal. Financial adjustments retain the supporting document link. Common read guards apply to metadata and download. Upload requires the applicable Admin setting or authorized subscription update grant, adjustment upload additionally requires Admin. Source and tests cover the typed targets, ownership and private download. [Document service](../backend/src/modules/subscription-documents/subscription-document.service.js) · [Document authorization and routes](../backend/src/modules/subscription-documents/subscription-document.routes.js) · [Document tests](../backend/tests/subscription-documents.test.js)
- **Recovery coverage.** The authentication service creates random tokens, stores a SHA-256 digest and expiry on the account, then locks the matched eligible account and clears both fields on successful reset. Forced password changes and admin lifecycle actions invalidate outstanding reset state where applicable. [Auth service](../backend/src/modules/auth/auth.service.js) · [Auth repository](../backend/src/modules/auth/auth.repository.js)

### F. Additional deployed tables

| Table Name | Purpose | Related Tables | Actual Utilization | Required or Optional |
| --- | --- | --- | --- | --- |
| `app_settings` | Versioned application settings | `users` | Approval and notification services, PUT same settings paths | Needed for optional approval and notification overrides |
| `approval_decision_makers` | Approval authority allowlist | `users` | Approvals repository, PUT /approvals/settings replaces authorized decision makers | Needed for configured decision makers |
| `employee_master_audit_events` | Employee-specific immutable evidence | `users`, `employees` | Organization repository addEmployeeAuditEvent, Authorized Employee Master mutations append actor/event snapshots | Required by the current Employee Master write path |
| `knex_migrations` | Applied migration registry | None | Knex migration runner, Migration runner appends applied migration ledger | Required for Knex deployment history |
| `knex_migrations_lock` | Migration concurrency lock | None | Knex migration runner, Migration runner acquires/releases lock row | Required for serialized Knex migrations |
| `scheduled_job_state` | Notification job leases and last-run state | None | Notification job lease coordinator, Scheduler atomically leases and stores run/checkpoint/error state | Required for persisted job coordination |
| `sessions` | Server-side authenticated sessions | `users` | Auth repository, session token middleware, POST /auth/login, /auth/logout, password rotation/revocation | Required for authentication |
| `subscription_cost_allocation_months` | Guarded monthly accounting posting/closing parent | `users`, `subscriptions`, `subscription_cost_allocations` | Cost Allocation repository and official expenditure reports, POST ledger/post and ledger/close guarded by deployment/approval | Required when official posting is enabled |
| `subscription_cost_allocation_rules` | Department splits and preview inputs | `users`, `departments`, `subscriptions` | Cost Allocation repository and preview engine, POST /cost-allocation/subscriptions/:id/rules | Required for manual split workflows |
| `subscription_financial_adjustments` | Financial correction review evidence | `users`, `subscription_documents`, `subscription_financial_history`, `subscriptions` | Subscription financial operations service, POST same route stages review and records supporting evidence | Required for review intake. Applying official effects is gated |

### G. Missing relationships or columns

| Table | Missing Column or Relationship | Business Impact | Proposed Correction |
| --- | --- | --- | --- |
| None confirmed in the required physical linkage | All referenced key columns and applicable uniqueness/association rules are present | The 36 required edge reconciliations distinguish conditional physical keys and polymorphic references | Reuse the current schema |
| Identity keys across the deployed schema | Mixed key types diverge from the common identifier strategy in the reference Design | A broad key conversion would affect FKs, APIs and historical references | Obtain architecture disposition before any conversion |
| `audit_logs.record_id` and `notification_logs.source_record_id` | The target varies by event, with module/source discriminator | A fixed FK would prevent valid heterogeneous event targets | Preserve the logical references and their application validation |
| `subscriptions` and `subscription_terms` | Persisted staged inputs or an effective-dated organization-parent model may be needed after workflow policy is agreed | Proposed draft restoration, restructure and financial governance remain policy-dependent | Specify and approve the required semantics and reuse established tables where possible before considering migration |

### Live ER diagram and physical MySQL constraints

The diagrams below contain all 95 deployed foreign-key constraints. An edge's parent end shows child-side relationship optionality, including nullable composite references. Its child end shows how many children a particular parent may have. A unique child key limits that count only when all key parts are within the child FK columns. Vendor to products is one-to-many. The vendor-qualified product unique keys include another column or an expression.

#### Organization and access

```mermaid
erDiagram
    users ||--o{ app_settings : "updated_by"
    employees |o--o{ buh_master : "head_employee_id"
    departments ||--o{ cost_centers : "department_id"
    divisions |o--o{ departments : "division_id"
    buh_master |o--o{ divisions : "buh_id"
    users ||--o{ employee_master_audit_events : "actor_user_id"
    employees ||--o{ employee_master_audit_events : "employee_id"
    users |o--o{ employee_organization_history : "actor_user_id"
    buh_master |o--o{ employee_organization_history : "buh_id"
    departments |o--o{ employee_organization_history : "department_id"
    divisions |o--o{ employee_organization_history : "division_id"
    employees ||--o{ employee_organization_history : "employee_id"
    departments |o--o{ employees : "department_id"
    users |o--o{ employees : "exited_by_user_id"
    employees |o--o{ employees : "reporting_manager_employee_id"
    permissions ||--o{ role_permissions : "permission_id"
    roles ||--o{ role_permissions : "role_id"
    users ||--o{ sessions : "user_id"
    buh_master |o--o{ user_organization_scopes : "buh_id"
    departments |o--o{ user_organization_scopes : "department_id"
    divisions |o--o{ user_organization_scopes : "division_id"
    users ||--o{ user_organization_scopes : "user_id"
    employees ||--o| users : "employee_id"
    roles ||--o{ users : "role_id"
```

#### Catalog, subscriptions, and licenses

```mermaid
erDiagram
    users |o--o{ license_allocation_history : "actor_user_id"
    license_allocations ||--o{ license_allocation_history : "license_allocation_id"
    license_allocations |o--o{ license_allocation_history : "related_allocation_id"
    users |o--o{ license_allocations : "allocated_by_user_id"
    buh_master |o--o{ license_allocations : "buh_id"
    departments |o--o{ license_allocations : "department_id"
    divisions |o--o{ license_allocations : "division_id"
    employees ||--o{ license_allocations : "employee_id"
    subscription_license_pools ||--o{ license_allocations : "license_pool_id, subscription_id"
    users |o--o{ license_allocations : "revoked_by_user_id"
    product_categories ||--o{ products : "category_id"
    license_types |o--o{ products : "default_license_type_id"
    vendors ||--o{ products : "vendor_id"
    subscription_financial_history |o--o{ subscription_documents : "financial_history_id, subscription_term_id"
    subscription_invoices |o--o{ subscription_documents : "invoice_id, subscription_id"
    subscription_renewals |o--o{ subscription_documents : "renewal_id, subscription_term_id"
    subscriptions ||--o{ subscription_documents : "subscription_id"
    subscription_terms |o--o{ subscription_documents : "subscription_term_id, subscription_id"
    users ||--o{ subscription_documents : "uploaded_by"
    users ||--o{ subscription_financial_adjustments : "created_by"
    subscription_documents ||--o{ subscription_financial_adjustments : "document_id, subscription_id"
    subscription_financial_history ||--o{ subscription_financial_adjustments : "original_period_id"
    subscriptions ||--o{ subscription_financial_adjustments : "subscription_id"
    users |o--o{ subscription_financial_history : "changed_by"
    subscription_terms ||--o{ subscription_financial_history : "subscription_term_id"
    subscriptions ||--o{ subscription_invoices : "subscription_id"
    subscriptions ||--o{ subscription_license_pools : "subscription_id"
    license_types ||--o{ subscription_license_pools : "license_type_id"
    subscriptions ||--o{ subscription_terms : "subscription_id"
    buh_master |o--o{ subscriptions : "buh_id"
    cost_centers |o--o{ subscriptions : "cost_center_id, department_id"
    users |o--o{ subscriptions : "created_by"
    departments |o--o{ subscriptions : "department_id"
    divisions |o--o{ subscriptions : "division_id"
    users |o--o{ subscriptions : "responsible_it_manager_user_id"
    employees |o--o{ subscriptions : "owner_employee_id"
    products ||--o{ subscriptions : "product_id"
    vendors ||--o{ subscriptions : "vendor_id"
    products ||--o{ subscriptions : "vendor_id, product_id"
    vendors ||--o{ vendor_contacts : "vendor_id"
```

#### Renewals, approvals, and accounting

```mermaid
erDiagram
    users ||--o{ approval_decision_makers : "configured_by"
    users ||--o| approval_decision_makers : "user_id"
    users ||--o{ approval_history : "actor_user_id"
    approval_requests ||--o{ approval_history : "approval_request_id"
    users |o--o{ approval_requests : "decision_actor_user_id"
    subscription_renewals |o--o{ approval_requests : "renewal_id, subscription_term_id"
    users ||--o{ approval_requests : "requester_user_id"
    subscriptions ||--o{ approval_requests : "subscription_id"
    subscription_terms |o--o{ approval_requests : "subscription_term_id, subscription_id"
    users |o--o{ audit_logs : "actor_user_id"
    approval_history |o--o| audit_logs : "approval_history_id"
    approval_history |o--o{ notification_logs : "approval_history_id"
    users ||--o{ notification_logs : "recipient_user_id"
    users |o--o{ subscription_cost_allocation_months : "closed_by"
    users ||--o{ subscription_cost_allocation_months : "posted_by"
    subscriptions ||--o{ subscription_cost_allocation_months : "subscription_id"
    users |o--o{ subscription_cost_allocation_rules : "created_by"
    departments |o--o{ subscription_cost_allocation_rules : "department_id"
    subscriptions ||--o{ subscription_cost_allocation_rules : "subscription_id"
    buh_master |o--o{ subscription_cost_allocations : "buh_id"
    departments |o--o{ subscription_cost_allocations : "department_id"
    divisions |o--o{ subscription_cost_allocations : "division_id"
    subscriptions ||--o{ subscription_cost_allocations : "subscription_id"
    cost_centers |o--o{ subscription_cost_allocations : "cost_center_id, department_id"
    subscription_financial_history |o--o{ subscription_cost_allocations : "financial_period_id"
    subscription_cost_allocation_months |o--o{ subscription_cost_allocations : "posting_id, subscription_id, period_month"
    users |o--o{ subscription_renewals : "completed_by"
    users |o--o{ subscription_renewals : "decision_by"
    users |o--o{ subscription_renewals : "reviewed_by"
    subscription_terms |o--o| subscription_renewals : "successor_term_id"
    subscription_terms ||--o{ subscription_renewals : "subscription_term_id"
    scheduled_job_state {
        string job_key PK
    }
    knex_migrations {
        int id PK
    }
    knex_migrations_lock {
        int index PK
    }
```

**Physical metadata.** Live metadata confirmed 407 columns, 188 indexes including primary indexes, 71 checks and 49 triggers. All 40 tables have a primary key. The key-type split is 31 simple unsigned integers, six simple unsigned BIGINTs, two `VARCHAR(80)` keys and one composite unsigned-integer key. Foreign keys use 61 `NO ACTION` delete/update paths, with 29 `RESTRICT` delete/update paths, two `RESTRICT` delete plus `NO ACTION` update paths, and three `CASCADE` delete plus `NO ACTION` update paths. The 36 requested application edge reconciliations also identify discriminator-backed target references.

The key and index tables list deployed primary and secondary unique keys. `expression` indicates a MySQL functional key part. See the detailed per-table structure for named checks, trigger behaviors and access indexes. The ER and FK tables below use the current exact key definitions. [Per-table source audit and DDL-derived metadata](phase1-complete-audit-2026-11-29.md#complete-physical-table-inventory)

| Physical table | Primary key and data type | Secondary unique keys | Indexes | Checks | Triggers |
| --- | --- | --- | ---: | ---: | ---: |
| `app_settings` | `setting_key` varchar(80) | — | 2 | 0 | 0 |
| `approval_decision_makers` | `user_id` int unsigned | — | 2 | 0 | 0 |
| `approval_history` | `id` bigint unsigned | `uq_approval_history_state(approval_request_id, new_status)` | 3 | 1 | 3 |
| `approval_requests` | `id` bigint unsigned | `uq_approval_pending_target(request_type, pending_target)` | 9 | 3 | 3 |
| `audit_logs` | `id` bigint unsigned | `uq_audit_approval_event(approval_history_id)` | 6 | 0 | 2 |
| `buh_master` | `id` int unsigned | `uq_buh_master_code(buh_code)` | 3 | 2 | 0 |
| `cost_centers` | `id` int unsigned | `uq_cost_centers_code(trim(`cost_center_code`))`, `uq_cost_centers_department_name(department_id, trim(`cost_center_name`))`, `uq_cost_centers_id_department(id, department_id)` | 4 | 2 | 0 |
| `departments` | `id` int unsigned | `uq_departments_division_name(division_id, department_name)` | 2 | 0 | 0 |
| `divisions` | `id` int unsigned | `uq_divisions_division_name(division_name)` | 3 | 0 | 0 |
| `employee_master_audit_events` | `id` int unsigned | — | 3 | 1 | 2 |
| `employee_organization_history` | `id` int unsigned | `uq_employee_org_history_open(open_employee_id)` | 8 | 3 | 3 |
| `employees` | `id` int unsigned | `uq_employees_employee_code(employee_code)`, `uq_employees_work_email(work_email)` | 7 | 1 | 0 |
| `knex_migrations` | `id` int unsigned | — | 1 | 0 | 0 |
| `knex_migrations_lock` | `index` int unsigned | — | 1 | 0 | 0 |
| `license_allocation_history` | `id` int unsigned | — | 4 | 3 | 3 |
| `license_allocations` | `id` int unsigned | `uq_license_allocations_active_seat(license_pool_id, active_seat_number)`, `uq_license_allocations_exclusive_employee(subscription_id, exclusive_employee_id)`, `uq_license_allocations_pool_employee(license_pool_id, active_employee_id)` | 15 | 7 | 7 |
| `license_types` | `id` int unsigned | `uq_license_types_code(code)`, `uq_license_types_name(name)` | 3 | 4 | 1 |
| `notification_logs` | `id` bigint unsigned | `uq_notification_approval_recipient(approval_history_id, recipient_user_id)`, `uq_notification_recipient_dedupe(recipient_user_id, dedupe_key)` | 6 | 1 | 2 |
| `permissions` | `id` int unsigned | `uq_permissions_code(code)` | 2 | 0 | 0 |
| `product_categories` | `id` int unsigned | `uq_product_categories_category_name(category_name)` | 2 | 1 | 0 |
| `products` | `id` int unsigned | `uq_products_vendor_id(vendor_id, id)`, `uq_products_vendor_normalized_name(vendor_id, trim(`product_name`))` | 5 | 1 | 0 |
| `role_permissions` | `role_id` int unsigned, `permission_id` int unsigned | — | 2 | 0 | 0 |
| `roles` | `id` int unsigned | `uq_roles_code(code)` | 2 | 0 | 0 |
| `scheduled_job_state` | `job_key` varchar(80) | — | 1 | 2 | 0 |
| `sessions` | `id` int unsigned | `uq_sessions_token_hash(session_token_hash)` | 4 | 0 | 0 |
| `subscription_cost_allocation_months` | `id` int unsigned | `uq_sub_cost_month(subscription_id, period_month)`, `uq_sub_cost_month_scope(id, subscription_id, period_month)` | 5 | 3 | 3 |
| `subscription_cost_allocation_rules` | `id` int unsigned | `uq_sub_cost_rules_target(rule_set_id, coalesce(`department_id`,0))` | 5 | 4 | 2 |
| `subscription_cost_allocations` | `id` int unsigned | — | 9 | 4 | 5 |
| `subscription_documents` | `id` bigint unsigned | `uq_sub_documents_id_subscription(id, subscription_id)`, `uq_sub_documents_storage(storage_key)` | 9 | 2 | 2 |
| `subscription_financial_adjustments` | `id` bigint unsigned | `uq_sub_adjustments_request(subscription_id, request_fingerprint)` | 6 | 1 | 3 |
| `subscription_financial_history` | `id` int unsigned | `uq_sub_fin_history_id_term(id, subscription_term_id)` | 4 | 5 | 3 |
| `subscription_invoices` | `id` int unsigned | `uq_sub_invoice_id_subscription(id, subscription_id)` | 4 | 2 | 0 |
| `subscription_license_pools` | `id` int unsigned | `uq_license_pools_id_subscription(id, subscription_id)`, `uq_license_pools_subscription_type(subscription_id, license_type_id)` | 4 | 1 | 1 |
| `subscription_renewals` | `id` int unsigned | `uq_approval_renewal_term(id, subscription_term_id)`, `uq_sub_renewals_managed_term(expression)`, `uq_sub_renewals_successor(successor_term_id)` | 9 | 3 | 2 |
| `subscription_terms` | `id` int unsigned | `uq_approval_term_subscription(id, subscription_id)`, `uq_subscription_terms_current(expression)` | 5 | 5 | 0 |
| `subscriptions` | `id` int unsigned | `uq_subscriptions_reference(subscription_reference_id)` | 12 | 3 | 2 |
| `user_organization_scopes` | `id` int unsigned | `uq_user_org_scope_buh(user_id, buh_id)`, `uq_user_org_scope_department(user_id, department_id)`, `uq_user_org_scope_division(user_id, division_id)` | 7 | 1 | 0 |
| `users` | `id` int unsigned | `uq_users_employee_id(employee_id)`, `uq_users_password_reset_token_hash(password_reset_token_hash)` | 4 | 1 | 0 |
| `vendor_contacts` | `id` int unsigned | — | 2 | 3 | 0 |
| `vendors` | `id` int unsigned | `uq_vendors_normalized_name(trim(`vendor_name`))`, `uq_vendors_vendor_code(vendor_code)` | 3 | 1 | 0 |

**Deletion and historical integrity.** The original organization, allocation and commercial historical records are retained through their deployed FK and lifecycle protections. The `sessions.user_id` FK cascades as authentication cleanup, and the full rules follow. Append-only employee, finance, approval, audit and allocation events have mutation protection where shown in their per-table definitions. Generated conditional unique assignments and pending slots enforce one active association where applicable. MySQL FKs passed all type, charset, collation and non-NULL tuple checks. Non-physical polymorphic event targets use the source discriminator.



| Child table | Constraint | Child columns → parent columns | Parent relation from child | Children per parent | ON DELETE | ON UPDATE |
| --- | --- | --- | --- | --- | --- | --- |
| `app_settings` | `fk_app_settings_actor` | `updated_by` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `approval_decision_makers` | `fk_approval_maker_configurer` | `configured_by` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `approval_decision_makers` | `fk_approval_maker_user` | `user_id` → `users(id)` | Required | 0..1 | NO ACTION | NO ACTION |
| `approval_history` | `fk_approval_history_actor` | `actor_user_id` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `approval_history` | `fk_approval_history_request` | `approval_request_id` → `approval_requests(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `approval_requests` | `fk_approval_request_decision_actor` | `decision_actor_user_id` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `approval_requests` | `fk_approval_request_renewal_term` | `renewal_id, subscription_term_id` → `subscription_renewals(id, subscription_term_id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `approval_requests` | `fk_approval_request_requester` | `requester_user_id` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `approval_requests` | `fk_approval_request_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `approval_requests` | `fk_approval_request_term_subscription` | `subscription_term_id, subscription_id` → `subscription_terms(id, subscription_id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `audit_logs` | `fk_audit_logs_actor` | `actor_user_id` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `audit_logs` | `fk_audit_logs_approval_event` | `approval_history_id` → `approval_history(id)` | Optional | 0..1 | NO ACTION | NO ACTION |
| `buh_master` | `fk_buh_master_head_employee` | `head_employee_id` → `employees(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `cost_centers` | `fk_cost_centers_department` | `department_id` → `departments(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `departments` | `fk_departments_division` | `division_id` → `divisions(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `divisions` | `fk_divisions_buh` | `buh_id` → `buh_master(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `employee_master_audit_events` | `fk_employee_master_audit_actor` | `actor_user_id` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `employee_master_audit_events` | `fk_employee_master_audit_employee` | `employee_id` → `employees(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `employee_organization_history` | `fk_employee_org_history_actor` | `actor_user_id` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `employee_organization_history` | `fk_employee_org_history_buh` | `buh_id` → `buh_master(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `employee_organization_history` | `fk_employee_org_history_department` | `department_id` → `departments(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `employee_organization_history` | `fk_employee_org_history_division` | `division_id` → `divisions(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `employee_organization_history` | `fk_employee_org_history_employee` | `employee_id` → `employees(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `employees` | `fk_employees_department` | `department_id` → `departments(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `employees` | `fk_employees_exited_by` | `exited_by_user_id` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `employees` | `fk_employees_reporting_manager` | `reporting_manager_employee_id` → `employees(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `license_allocation_history` | `fk_license_allocation_history_actor` | `actor_user_id` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `license_allocation_history` | `fk_license_allocation_history_allocation` | `license_allocation_id` → `license_allocations(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `license_allocation_history` | `fk_license_history_related` | `related_allocation_id` → `license_allocations(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `license_allocations` | `fk_license_allocations_allocated_by` | `allocated_by_user_id` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `license_allocations` | `fk_license_allocations_buh` | `buh_id` → `buh_master(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `license_allocations` | `fk_license_allocations_department` | `department_id` → `departments(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `license_allocations` | `fk_license_allocations_division` | `division_id` → `divisions(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `license_allocations` | `fk_license_allocations_employee` | `employee_id` → `employees(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `license_allocations` | `fk_license_allocations_pool` | `license_pool_id, subscription_id` → `subscription_license_pools(id, subscription_id)` | Required | 0..N | NO ACTION | NO ACTION |
| `license_allocations` | `fk_license_allocations_revoked_by` | `revoked_by_user_id` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `notification_logs` | `fk_notification_approval_event` | `approval_history_id` → `approval_history(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `notification_logs` | `fk_notification_recipient` | `recipient_user_id` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `products` | `fk_products_category` | `category_id` → `product_categories(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `products` | `fk_products_default_license_type` | `default_license_type_id` → `license_types(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `products` | `fk_products_vendor` | `vendor_id` → `vendors(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `role_permissions` | `fk_role_permissions_permission` | `permission_id` → `permissions(id)` | Required | 0..N | CASCADE | NO ACTION |
| `role_permissions` | `fk_role_permissions_role` | `role_id` → `roles(id)` | Required | 0..N | CASCADE | NO ACTION |
| `sessions` | `fk_sessions_user` | `user_id` → `users(id)` | Required | 0..N | CASCADE | NO ACTION |
| `subscription_cost_allocation_months` | `fk_sub_cost_month_closer` | `closed_by` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocation_months` | `fk_sub_cost_month_poster` | `posted_by` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocation_months` | `fk_sub_cost_month_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocation_rules` | `fk_sub_cost_rules_created_by` | `created_by` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocation_rules` | `fk_sub_cost_rules_department` | `department_id` → `departments(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `subscription_cost_allocation_rules` | `fk_sub_cost_rules_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_cost_allocations` | `fk_sub_cost_alloc_buh` | `buh_id` → `buh_master(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocations` | `fk_sub_cost_alloc_department` | `department_id` → `departments(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocations` | `fk_sub_cost_alloc_division` | `division_id` → `divisions(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocations` | `fk_sub_cost_alloc_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_cost_allocations` | `fk_sub_cost_ledger_cost_center` | `cost_center_id, department_id` → `cost_centers(id, department_id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocations` | `fk_sub_cost_ledger_financial_period` | `financial_period_id` → `subscription_financial_history(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_cost_allocations` | `fk_sub_cost_ledger_posting` | `posting_id, subscription_id, period_month` → `subscription_cost_allocation_months(id, subscription_id, period_month)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_documents` | `fk_sub_documents_financial` | `financial_history_id, subscription_term_id` → `subscription_financial_history(id, subscription_term_id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_documents` | `fk_sub_documents_invoice` | `invoice_id, subscription_id` → `subscription_invoices(id, subscription_id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_documents` | `fk_sub_documents_renewal` | `renewal_id, subscription_term_id` → `subscription_renewals(id, subscription_term_id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_documents` | `fk_sub_documents_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `subscription_documents` | `fk_sub_documents_term` | `subscription_term_id, subscription_id` → `subscription_terms(id, subscription_id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_documents` | `fk_sub_documents_uploader` | `uploaded_by` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `subscription_financial_adjustments` | `fk_sub_adjustment_actor` | `created_by` → `users(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_financial_adjustments` | `fk_sub_adjustment_document` | `document_id, subscription_id` → `subscription_documents(id, subscription_id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_financial_adjustments` | `fk_sub_adjustment_period` | `original_period_id` → `subscription_financial_history(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_financial_adjustments` | `fk_sub_adjustment_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_financial_history` | `fk_sub_fin_history_changed_by` | `changed_by` → `users(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `subscription_financial_history` | `fk_sub_fin_history_term` | `subscription_term_id` → `subscription_terms(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_invoices` | `fk_sub_invoices_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_license_pools` | `fk_license_pools_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `subscription_license_pools` | `fk_license_pools_type` | `license_type_id` → `license_types(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `subscription_renewals` | `fk_sub_renewals_completed` | `completed_by` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_renewals` | `fk_sub_renewals_decision` | `decision_by` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_renewals` | `fk_sub_renewals_reviewer` | `reviewed_by` → `users(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscription_renewals` | `fk_sub_renewals_successor` | `successor_term_id` → `subscription_terms(id)` | Optional | 0..1 | NO ACTION | NO ACTION |
| `subscription_renewals` | `fk_sub_renewals_term` | `subscription_term_id` → `subscription_terms(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscription_terms` | `fk_subscription_terms_subscription` | `subscription_id` → `subscriptions(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_buh` | `buh_id` → `buh_master(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_cost_center_department` | `cost_center_id, department_id` → `cost_centers(id, department_id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `subscriptions` | `fk_subscriptions_created_by` | `created_by` → `users(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_department` | `department_id` → `departments(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_division` | `division_id` → `divisions(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_it_manager` | `responsible_it_manager_user_id` → `users(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_owner` | `owner_employee_id` → `employees(id)` | Optional | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_product` | `product_id` → `products(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_vendor` | `vendor_id` → `vendors(id)` | Required | 0..N | RESTRICT | RESTRICT |
| `subscriptions` | `fk_subscriptions_vendor_product` | `vendor_id, product_id` → `products(vendor_id, id)` | Required | 0..N | RESTRICT | RESTRICT |
| `user_organization_scopes` | `fk_user_org_scope_buh` | `buh_id` → `buh_master(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `user_organization_scopes` | `fk_user_org_scope_department` | `department_id` → `departments(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `user_organization_scopes` | `fk_user_org_scope_division` | `division_id` → `divisions(id)` | Optional | 0..N | NO ACTION | NO ACTION |
| `user_organization_scopes` | `fk_user_org_scope_user` | `user_id` → `users(id)` | Required | 0..N | NO ACTION | NO ACTION |
| `users` | `fk_users_employee` | `employee_id` → `employees(id)` | Required | 0..1 | RESTRICT | NO ACTION |
| `users` | `fk_users_role` | `role_id` → `roles(id)` | Required | 0..N | RESTRICT | NO ACTION |
| `vendor_contacts` | `fk_vendor_contacts_vendor` | `vendor_id` → `vendors(id)` | Required | 0..N | RESTRICT | RESTRICT |



### Evidence across the application

The frontend API clients call the mounted route families. React workspaces use the same subscription, finance, reporting and license services as the isolated tests. Staff authentication and grants run before authorized operations. The main HTTP smoke probe established that the main process responded, the protected auth endpoint returned 401 to an anonymous caller, and SPA paths returned HTML. Application actions and rendered payloads were exercised in isolation. [Subscription client](../frontend/src/api/subscription.api.js) · [Financial client](../frontend/src/api/financial.api.js) · [License client](../frontend/src/api/license.api.js) · [Employee client](../frontend/src/api/employees.api.js) · [Reporting client](../frontend/src/api/reports.api.js) · [Scheduler startup](../backend/src/server.js)

| Stage | Main read-only evidence | Isolated or operational evidence |
| --- | --- | --- |
| Vendor → Product → Subscription | 19 vendors, 16 products, 54 subscriptions. All 54 matched the application family grouping (31 domains, 17 current non-domain, 6 archived non-domain), with no FK mismatches. The sampled contract matches the vendor-qualified product join. | Connected MySQL workflow creates a vendor and multiple products, then reads and drives subscriptions through application routes. [Workflow test](../backend/tests/phase1-workflow-mysql.test.js) |
| Subscription → dated term | 52 terms overall. Existing internal sample subscription #48 resolves to one term. | Draft term edits and successor-term renewal exercised on disposable schemas. [Renewal workflow](../backend/tests/renewal-workflow-mysql.test.js) |
| Approval request/history | Both tables empty in main, including for the sampled contract. | A gated subscription creates a pending request, decision and history. Renewal can reference a separate request under the same policy. [Subscription approvals](../backend/tests/approval-subscription-mysql.test.js) · [Role/policy approval tests](../backend/tests/approvals-mysql.test.js) |
| Effective financial history | 12 periods total, zero positive monthly equivalents. Sample resolves one period with monthly equivalent 0.00. | Opening purchase, financial revision and eligible renewal use controlled calculations and persist effective periods. Invoices, payments and adjustment staging are available and have zero records in main. [Financial operations test](../backend/tests/subscription-financial-operations-mysql.test.js) · [Workflow test](../backend/tests/phase1-workflow-mysql.test.js) |
| License pool → allocations → employee org history | Six contracts connect through vendor, product, term, financial period and active pool to all 66 allocated licenses. All 66 resolve to an employee and a current open org snapshot. The sample resolves one active pool and 18 assigned licenses, all with an open org snapshot. | Effective organization attribution, allocation and revocation are exercised on isolated fixtures. [Workflow test](../backend/tests/phase1-workflow-mysql.test.js) · [Exit lifecycle test](../backend/tests/license-lifecycle-exit.test.js) |
| Cost Allocation → Reports/Dashboards | Zero saved rules, zero official posting months and ledger entries. SQL reporting sources have live subscription, pool and allocation records. Financial results reflect the absence of official postings. | Month preview, approval-gated posting and close, official report sources and report exports exercised with isolated records. Official business approval remains pending. [Allocation test](../backend/tests/cost-allocation-mysql.test.js) · [Official expenditure queries](../backend/src/modules/reports/official-expenditure.repository.js) · [Connected report/export tests](../backend/tests/phase1-workflow-mysql.test.js) |
| Renewal → Documents → Audit and Notifications | Zero renewals, documents and centralized audit rows. The inbox has three pre-existing events. | Isolated renewal creates dated successor evidence, typed document operations enforce private access, audit writes preserve actor and transaction history, scheduled inbox delivery deduplicates. [Renewal](../backend/tests/renewal-workflow-mysql.test.js) · [Documents](../backend/tests/subscription-documents.test.js) · [Audit](../backend/tests/audit-mysql.test.js) · [Notifications](../backend/tests/notifications-mysql.test.js) |

### License Exit Queue baseline

The empty queue is expected for current main data. All 126 employees are active and have a NULL exit date. The 66 allocated licenses and 67 revoked records all reference non-exited employees and have `pending_deallocation = 0`. There are zero pending allocations. The live query for an exited employee, flagged allocation and an allocated/pending status returned zero distinct employees and zero licenses, with assigned and reserved counts also zero. Controlled exit, seat return and history evidence comes from isolation. [Exit Queue query and transactional workflow](../backend/src/modules/licenses/license-exit.service.js)

### Main database preservation

| Measurement | Before 11:09:39 IST | After 11:20:38 IST |
| --- | ---: | ---: |
| Employees / dated employee snapshots | 126 / 126 | 126 / 126 |
| Tables / migrations / foreign-key constraints | 40 / 54 / 95 | 40 / 54 / 95 |
| Active pools / purchased / assigned / pending / available | 6 / 112 / 66 / 0 / 46 | 6 / 112 / 66 / 0 / 46 |
| Subscription / term / financial period records | 54 / 52 / 12 | 54 / 52 / 12 |
| Allocation records / allocation movement events | 133 / 200 | 133 / 200 |
| Audit entries / notification rows | 0 / 3 | 0 / 3 |
| Application users / roles / permissions / role grants / organization grants | 9 / 3 / 17 / 20 / 2 | 9 / 3 / 17 / 20 / 2 |

Both snapshots used MySQL read-only transactions on 29 November 2026. Ordered record-content digests match table by table across all 40 tables, including sessions and scheduled job state. User/password-hash and access-grant state are covered by those digests. A separate digest of `SHOW GRANTS FOR CURRENT_USER()` also matches. These checks emitted no raw private records, secret values or credential strings. The schema digest covers normalized DDL and metadata, with transient auto-increment counters omitted. No migration was applied to main.

| Verified fingerprint | Same SHA-256 before and after |
| --- | --- |
| Schema | `54deb3228e2c6e044d6d3d0de41d0002918bdf381a8d6496704e319295280beb` |
| Durable record contents | `fda6ac1ba39ada0827ec220012ada08984f6ad7aee8f6a147d2485974cdddeb0` |
| All table contents | `f73b8ba467282e000c08fd489860c8d13baa7ce1c427fdaedbf0c8874e013db5` |
| Configured database principal privileges | `dab07e62c372b1340fd52f0b694fafcefb6fc0e4de85ac3c548403ad4eed1773` |

## Verification of all 36 requested application relationships

Each entry below is enforced by the deployed foreign key shown. The physical inventory and ER views also include relationships beyond these 36. `audit_logs.record_id` and `notification_logs.source_record_id` are polymorphic, identified with their module fields. Both use logical business record references. The actor and recipient links are enforced, as are the explicit optional `approval_history_id` links.

| Area | Requested logical edge | Deployed child → parent FK | Application use |
| --- | --- | --- | --- |
| Org & Access | roles → users | `users.role_id → roles.id` | One role per user. Grants are resolved on authenticated requests. |
| Org & Access | roles → role_permissions | `role_permissions.role_id → roles.id` | Role side of the many-to-many grant join. |
| Org & Access | permissions → role_permissions | `role_permissions.permission_id → permissions.id` | Permission side of the many-to-many grant join. |
| Org & Access | users → user_organization_scopes | `user_organization_scopes.user_id → users.id` | Multiple explicit BUH, Division or Department scopes can constrain one user. |
| Org & Access | employees → users | `users.employee_id → employees.id` (unique) | A user belongs to one employee. An employee has zero or one account. |
| Org & Access | BUH Master → divisions | `divisions.buh_id → buh_master.id` | Division ownership can be unassigned. Multiple divisions may share a BUH. |
| Org & Access | divisions → departments | `departments.division_id → divisions.id` | Department parent is nullable. A Division can have multiple departments. |
| Org & Access | departments → employees | `employees.department_id → departments.id` | Current department is nullable. Employee history is separate. |
| Org & Access | departments → cost_centers | `cost_centers.department_id → departments.id` | Required parent. Subscription and ledger use the composite center/department key. |
| Org & Access | employees → employee_organization_history | `employee_organization_history.employee_id → employees.id` | Required parent for each history row. Runtime and constraints maintain the open snapshot. |
| Vendor & Product | vendors → vendor_contacts | `vendor_contacts.vendor_id → vendors.id` | Contact records are read and written in Vendor management. |
| Vendor & Product | vendors → products | `products.vendor_id → vendors.id` | One vendor can have multiple products. Product name uniqueness is scoped to the vendor. |
| Vendor & Product | product_categories → products | `products.category_id → product_categories.id` | Category choice is required. Domain Registration stays protected. |
| Vendor & Product | vendors → subscriptions | `subscriptions.vendor_id → vendors.id` | Also covered by the subscription product-owner composite constraint. |
| Vendor & Product | products → subscriptions | `subscriptions.product_id → products.id` and `(vendor_id, product_id) → products(vendor_id, id)` | A subscription's product belongs to the selected vendor. |
| Subscription & Finance | subscriptions → subscription_terms | `subscription_terms.subscription_id → subscriptions.id` | Current and historical contracts, including plan names. |
| Subscription & Finance | subscription_terms → subscription_financial_history | `subscription_financial_history.subscription_term_id → subscription_terms.id` | Effective-dated price and quantity periods. |
| Subscription & Finance | subscriptions → subscription_invoices | `subscription_invoices.subscription_id → subscriptions.id` | Invoice register and payment evidence through the subscription. |
| Subscription & Finance | subscription_terms → subscription_renewals | `subscription_renewals.subscription_term_id → subscription_terms.id` | Optional `successor_term_id` links the new contract term after completion. |
| Subscription & Finance | subscriptions → documents/attachments | `subscription_documents.subscription_id → subscriptions.id` | Typed ownership adds composite constraints for term, financial history, invoice and renewal. |
| Subscription & Finance | subscriptions → subscription_cost_allocation_rules | `subscription_cost_allocation_rules.subscription_id → subscriptions.id` | Effective-dated configuration and versioned rule lookup. |
| Subscription & Finance | subscriptions → subscription_cost_allocations | `subscription_cost_allocations.subscription_id → subscriptions.id` | Ledger linked and exercised with authorized fixture policy. Official main posting awaits policy. |
| Subscription & Finance | subscription_cost_allocation_months → subscription_cost_allocations | `(posting_id, subscription_id, period_month) → subscription_cost_allocation_months(id, subscription_id, period_month)` | Nullable legacy link. New posted rows reference their matching subscription and month. |
| Licenses | license_types → subscription_license_pools | `subscription_license_pools.license_type_id → license_types.id` | Type, exclusivity and subscription/type uniqueness constrain setup. |
| Licenses | subscriptions → subscription_license_pools | `subscription_license_pools.subscription_id → subscriptions.id` | Multiple pools can belong to one subscription through distinct types. |
| Licenses | subscription_license_pools → license_allocations | `(license_pool_id, subscription_id) → subscription_license_pools(id, subscription_id)` | Pool membership cannot be assigned across contracts. |
| Licenses | employees → license_allocations | `license_allocations.employee_id → employees.id` | Allocation history survives employee exit and assignment closure. |
| Licenses | license_allocations → license_allocation_history | `license_allocation_history.license_allocation_id → license_allocations.id` | Required original and optional related allocation for provenance. |
| Approvals & Audit | subscriptions → approval_requests | `approval_requests.subscription_id → subscriptions.id` | Required subscription. Composite term link enforces matching owner when present. |
| Approvals & Audit | subscription_renewals → approval_requests | `(renewal_id, subscription_term_id) → subscription_renewals(id, subscription_term_id)` | Nullable for purchases and required by the renewal workflow. |
| Approvals & Audit | approval_requests → approval_history | `approval_history.approval_request_id → approval_requests.id` | Multiple append-only history rows per request. |
| Approvals & Audit | users → submitted approval requests | `approval_requests.requester_user_id → users.id` | Required submitting actor. |
| Approvals & Audit | users → approval decisions | `approval_requests.decision_actor_user_id → users.id` and `approval_history.actor_user_id → users.id` | The request has an actor after decision. Decision history retains its actor. |
| Approvals & Audit | users → audit_logs | `audit_logs.actor_user_id → users.id` | Optional for explicit system events. These HTTP mutations always use the authenticated actor. |
| Approvals & Audit | users → notification_logs | `notification_logs.recipient_user_id → users.id` | One recipient per event row. Sources are selected by module and record. |
| Approvals & Audit | users → attachments | `subscription_documents.uploaded_by → users.id` | Uploader is required for the typed attachment row. |

The relationship percentage counts named edge integration with code and runtime evidence. Empty main approval, document, renewal and ledger stages were exercised in isolated MySQL. It measures supported links and their enforcement. Business authorization is assessed in the operational readiness criteria.

## Isolated end-to-end verification

| Stage | Disposable MySQL evidence |
| --- | --- |
| Vendor, Product and Subscription | Created a vendor and two products under that vendor. Two subscriptions shared one product. MySQL rejected a missing vendor, an inconsistent vendor/product pair and deletion of a referenced vendor. |
| Term, approval and financial opening | Manager submitted a draft and a plan. Pending state created no pool. Unauthorized approval was rejected. An authorized Admin approved and the service saved the term, opening finance, pool, approval history and status notification. A second isolated suite verified staging, rollback and one exact opening period on replay. |
| License and employee organization | Allocated from a matching pool, preserved the original allocation on reassignment and used the dated organization snapshot after a Department transfer. A separate 20-request race for one seat produced one HTTP 201 and 19 HTTP 409 responses. |
| Cost Allocation, reports and dashboards | December fixture USD 10,000 recognized = USD 1,000 allocated + USD 9,000 unused, with USD 500 each in North and South and zero pending or unattributed. Default policy rejected posting. An explicitly approved fixture policy posted and closed the month. The Department, Division and BUH totals reconciled. Scoped dashboard and Excel/PDF agreed with report rows. Cross-scope requests were rejected. |
| Renewal | Renewal reminder, Manager review and submission, Admin decision and completion advanced the term. Preserved financial periods totaled USD 10,000 at 20 × 500, USD 13,750 at 25 × 550, and USD 18,000 at 30 × 600. The closed December ledger reread unchanged after transfer, revision and renewal. |
| Evidence and history | A separate isolated run verified typed private document metadata and file delivery permissions, invoice payment, and saved pending adjustments. Audit and notification tests verified action and module filters, before/after values, the persisted actor, append-only behavior, safe scoped reads, scheduling and deduplication. |
| Exit Queue and revocation | The fixture flagged three assigned licenses without revoking them. Outstanding rows went 3 → 2 → 0 after single and bulk revocation. The three respective pools had 28/0/1 available before exit, unchanged on exit, 29/0/1 after one revocation and 29/1/2 after bulk. Total returned capacity was three. Historical allocations and organization history remained accessible. Admin and Manager exit notifications carried the outstanding count, and audit and allocation history rows were persisted. Duplicate revocations restored zero extra seats, and an exited employee could not receive another allocation. A separate pending reservation verified the status filter. |

The fixtures explicitly configure authorities, finance policy and transaction dates. Role-owner acceptance, genuine financial evidence and external mail delivery remain separate release checks. [Phase 1 workflow](../backend/tests/phase1-workflow-mysql.test.js) · [Approval posting tests](../backend/tests/approval-subscription-mysql.test.js) · [Cost Allocation tests](../backend/tests/cost-allocation-mysql.test.js) · [Dashboard tests](../backend/tests/it-dashboard-mysql.test.js) · [Renewal tests](../backend/tests/renewal-workflow-mysql.test.js) · [Document tests](../backend/tests/subscription-documents.test.js) · [Notifications tests](../backend/tests/notifications-mysql.test.js)

## Regression and runtime results

| Check | Passed | Failed | Skipped | Evidence and scope |
| --- | ---: | ---: | ---: | --- |
| Default backend suite | 255 | 0 | 19 | `npm test`. The 19 skips are opt-in MySQL gates run separately below. |
| Focused catalog and license APIs | 39 | 0 | 0 | 10 catalog and 29 license/setup/purchase cases. These overlap the default suite. |
| Opt-in MySQL | 49 | 0 | 0 | All 19 gates run across four invocations. Their reported case totals were 5 connected workflow, 1 centralized audit, 30 relationship and policy, and 13 document/import/financial/scale cases. Counts include nested cases and some rerun helper tests. |
| Vitest, serial | 121 | 0 | 0 | 15 files, `--maxWorkers=1`. |
| Vitest, default scheduling | 121 | 0 | 0 | 15 files. Other test processes had finished. |
| Targeted Chrome | 31 | 0 | 0 | Final result across six selected files. 22 unchanged Catalog, Cost Allocation and Exit Queue cases passed, and the final License Pools and Audit Log rerun passed all nine. |
| Vite production build | 1 | 0 | 0 | 1,830 modules transformed. |
| Main HTTP smoke | 10 | 0 | 0 | Health returned 200 with service header `main`. Anonymous `/auth/me` returned 401. Eight requested SPA URLs returned HTML with status 200. |

The first two Chrome runs exposed overly broad or mismatched selectors in the new fixture tests. One Record ID appeared in both the metadata and pool snapshot. The subscription selector needed the combobox's accessible name. The corrected selectors passed in the final nine-case run. The previous two intermittent Vitest timeouts did not recur in either current run. Both runs emitted jsdom's existing `scrollTo()` messages and passed.

Signed-in main actions and Admin audit browsing were **unverified** because no authorized main session was available. Real account recovery delivery, official financial postings, release-environment backup/restore and owner acceptance remain open. All MySQL writes occurred in disposable schemas. Browser actions used fixture API responses. A fresh schema and data fingerprint comparison supports main preservation.

## Local Git checkpoint

`9d80c44` · Complete centralized catalog and license setup audit. The checkpoint includes only the five audit source files, six focused test files and the API contract. Git ancestry verifies previous checkpoints `ca2addc`, `7c536fc` and `cd0faa9`. SHA-256 checks matched the 11 pre-existing unstaged Cost Allocation files and the prior November 29 report. The large reports, generated outputs and private material remain outside this checkpoint. The staged diff check and post-commit working-tree diff check passed.

## Updated completion

Strict completion = PASS ÷ applicable requirements × 100. Estimated completion = (PASS + 0.5 × PARTIAL) ÷ applicable requirements × 100. Each category uses the same denominator as the November 29 project assessment where available. The 81-item overall denominator excludes the item previously marked inapplicable and counts blocked and unverified items without credit. Overall Phase 1 is the PRD result, independent of the display of component scores. This audit upgrades PRD AL01, BE40.3 and DEL13 for the verified centralized event coverage. Deployment, signed-in live acceptance and official policy remain open in their respective criteria. [Prior score baseline](phase1-audit-report.md#completion-scores-following-the-fixes) · [Requirement matrix](phase1-requirement-matrix.md)

| Measure | Pass / applicable | Partial | Strict | Estimated | Basis |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Frontend | 82 / 100 | 9 | 82.00% | 86.50% | Existing form and Audit Log verification retained. |
| Backend | 93 / 107 | 3 | 86.92% | 88.32% | BE40.3 moved from PARTIAL to PASS. |
| Database structure | 21 / 22 | 0 | 95.45% | 95.45% | Existing DAT requirements. Identifier architecture remains open. |
| PRD logical storage coverage | 32 / 32 | 0 | 100.00% | 100.00% | 30 dedicated entities and 2 consolidations. |
| PRD logical functional utilization | 30 / 32 | 1 | 93.75% | 95.31% | 30 supported, 1 partial, 1 business-blocked, 0 unverified. |
| Physical functional utilization | 35 / 40 | 2 | 87.50% | 90.00% | 35 supported, 2 partial, 3 business-blocked, 0 unused or unverified. |
| Database relationship integration | 36 / 36 | 0 | 100.00% | 100.00% | 36 named application links supported by physical FKs and repository or fixture evidence. |
| Live referential integrity | 95 / 95 | 0 | 100.00% | 100.00% | All deployed foreign keys verified in main metadata and orphan checks. |
| Overall integration | 47 / 71 | 5 | 66.20% | 69.72% | Current architecture and business integration criteria. |
| Security | 13 / 16 | 0 | 81.25% | 81.25% | Existing permission, redaction and immutability test credit retained. |
| Testing | 9 / 14 | 1 | 64.29% | 67.86% | Existing suite and release verification criteria. |
| Documentation and delivery | 8 / 17 | 7 | 47.06% | 67.65% | DEL13 moved from PARTIAL to PASS for technical audit coverage. |
| Overall Phase 1 | 56 / 81 | 12 | 69.14% | 76.54% | PRD AL01 moved from PARTIAL to PASS. |

For logical utilization, PASS covers the implemented entity purpose with runtime, fixture or source evidence, including consolidated, intentionally read-only and empty-but-functional storage. The separate documented SU04 gap makes `subscriptions` partial. Official Cost Allocation posting is blocked by policy. The 30 supported logical entities include 28 dedicated tables and both consolidations. For physical utilization, PASS also covers supported background, indirect and infrastructure roles. All 40 have an identified use, including 35 at full intended coverage, two partial and three business-blocked. The 35 supported physical tables comprise 16 fully utilized, five read-only by design, one indirectly utilized, four backend-only, one background-job-only and eight empty but functional. The report verified an application or infrastructure use for all 40 tables. The physical structure score is an independent 22-criterion assessment, with identifier consistency still outstanding.

## Recommended next development work

**SU04, Subscription Creation and server-calculated purchase preview.** Agree how a saved incomplete draft moves to a validated opening purchase and which inputs become mandatory at submission or activation. The current draft editor and separate Opening Purchase dialog preserve saved terms and existing validated purchase paths. An approved flow should give Admin and Manager users a recoverable draft and server-calculated totals before a financial transition. [PRD requirement SU04](phase1-requirement-matrix.md) · [Workflow proposal](phase1-database-integrity.md#su04-opening-purchase-proposal)

| Area | Proposed work after approval |
| --- | --- |
| Frontend | Update Add/Edit Subscription and the Subscription Details Opening Purchase area. Show saved metadata and proposed plan, cycle, dates, capacity, currency, price, discount and tax in one guided flow. Show preview totals and make draft, Manager submission and Admin activation boundaries clear. Link evidence and allocation actions where applicable. |
| Backend | Reuse existing subscription and finance validators, the fixed-point purchase calculation, private document checks, approval adapter and role gates. Add a read-only preview contract if approved. Revalidate the saved revision and monetary inputs on commit. Keep activation, immutable history, approval decisions and audit transactional. |
| Data flow | Reuse `subscriptions → subscription_terms → subscription_financial_history` and `subscriptions → subscription_license_pools → license_types`. Use typed `subscription_documents`, `approval_requests → approval_history`, and the current rule and Cost Center relationships when included. Preserve prior terms and periods. A new table is currently unsubstantiated. Storage for persistable incomplete inputs is a decision after field ownership and resume requirements are agreed. |
| Approval | Procurement, IT and Finance should settle requiredness, purchase authority, evidence and staged draft behavior. Any additive database structure requires approval after review. |

## Remaining development and release work

| Item | Outstanding decision or implementation |
| --- | --- |
| SU04 | Approve the staged creation scope and requiredness, then implement and verify the flow above. |
| RP04 and RP08 | Approve evidence boundaries for historical utilization and unused license costs. Resolve capacity and assignment intervals, date filters and export parity from retained evidence. |
| S02, OR01 and OR02 | Set rules for effective-dated restructuring, deactivation, legacy nullable links and Manager organization-write delegation. Verify inherited scopes and history at cutover. |
| DB02 and DB04 | Record owner decisions on JavaScript/JSX and the existing integer identifier strategy before expanding shared contracts. |
| AP02 and renewals | Set the authorized decision roster, opening and renewal authority, thresholds and currency treatment. The PRD business-read scope and Design authority options need a recorded decision. |
| FI03, FI04, CA03, FH02 and S03 | Authorize recognition, source currency, FX, tax, rounding, cutoff and posting. Confirm genuine financial evidence and official adjustment treatment. Preserve immutable posted history. |
| CC02 and dashboard fiscal periods | Decide optional multi-center splitting and one fiscal calendar for dashboards, reports and exports. Existing single department/Cost Center linkage is supported. |
| NO02 and AU02 | Approve payment reminder and unused capacity thresholds, scheduler ownership and mail transport. Verify recovery delivery through an authorized mailbox. |
| SE02 and Design contract differences | Decide whether persistent per-account lockout and exact Design status/error parity are required. Verify deployment TLS, headers, private file access and least-privilege sessions. |
| PF01 and PF02 | Use representative volume and owner-set service targets to measure remaining full catalogs, aggregate queries and any proposed caching. |
| AC02, DEL15, DEL17 and delivery | Complete authorized role-owner acceptance, staging, backup/restore and operational runbooks. Refresh release and support guidance once decisions are recorded. |

The prior November 29 work list and decision register provide requirement-level status and assigned owner classes. The organization audit omissions, supplemental Product regression and the remaining three centralized audit paths are now closed in engineering. [Prior work register](phase1-complete-audit-2026-11-29.md) · [Management decisions](phase1-management-decisions.md) · [Historical report preparation](phase1-historical-license-report-preparation.md)

## Phase 2 database dependencies and readiness

The verified schema and regression baseline support Phase 2 planning. Reuse of users, roles and organization scopes depends on approved access boundaries. Cross-phase keys and frontend contracts depend on the identifier and language decisions. Subscription extensions depend on SU04 and renewal authority. Financial or procurement extensions depend on approved posting, adjustment and currency policies. Historical trends depend on evidence from dated organization, license capacity and allocation history. Document reuse depends on approved evidence ownership, access and backup/restore. Define Phase 2 requirements before committing schema changes or initiating delivery. The current task made no phase-scope, policy or schema changes.
