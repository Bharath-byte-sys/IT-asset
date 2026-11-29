# Phase 1 database integrity

The current `it_asset_management` schema has 40 InnoDB tables, 52 applied migrations, 94 foreign keys with zero orphans, 187 indexes, 70 enforced CHECK constraints and 49 triggers. See the [main development integration](phase1-main-development-integration.md) for the verification. The schema details below record the pre-integration baseline. The [contract lifecycle ER diagram](phase1-contract-lifecycle-and-documents.md#actual-schema-and-relationships) adds the live document and adjustment relationships.

The baseline read-only inspection of `it_asset_management` on MySQL 8.0.46 found 38 InnoDB tables, 38 primary keys, 43 secondary unique indexes, 89 secondary nonunique indexes, 84 foreign keys, 67 enforced `CHECK` constraints and 44 triggers. The [baseline schema inventory](phase1-schema-inventory.md) shows all 374 original columns, key columns, foreign-key actions and trigger names. Two tables store Knex migration bookkeeping.

Knex recorded 49 applied migrations through batch 41. The migration lock was clear and every migration source file matched a ledger entry. `foreign_key_checks` was enabled in the inspection session. All 84 foreign-key orphan checks returned zero rows. The checks matched composite foreign keys on every component and ignored nullable references permitted by MySQL.

## Actual ER diagram

Each relationship comes from `information_schema`. Lines run from referenced parent to child. A child with a nullable FK can be stored without that parent. Comma-separated columns on an edge form one composite FK. Equivalent single-column and composite constraints are shown separately. `scheduled_job_state`, `knex_migrations` and `knex_migrations_lock` have no foreign keys.

### Organization, employees and identity

```mermaid
erDiagram
    users ||..o{ app_settings : "updated_by"
    employees o|..o{ buh_master : "head_employee_id"
    departments ||..o{ cost_centers : "department_id"
    divisions o|..o{ departments : "division_id"
    buh_master o|..o{ divisions : "buh_id"
    users ||..o{ employee_master_audit_events : "actor_user_id"
    employees ||..o{ employee_master_audit_events : "employee_id"
    users o|..o{ employee_organization_history : "actor_user_id"
    buh_master o|..o{ employee_organization_history : "buh_id"
    departments o|..o{ employee_organization_history : "department_id"
    divisions o|..o{ employee_organization_history : "division_id"
    employees ||..o{ employee_organization_history : "employee_id"
    departments o|..o{ employees : "department_id"
    users o|..o{ employees : "exited_by_user_id"
    employees o|..o{ employees : "reporting_manager_employee_id"
    permissions ||..o{ role_permissions : "permission_id"
    roles ||..o{ role_permissions : "role_id"
    users ||..o{ sessions : "user_id"
    buh_master o|..o{ user_organization_scopes : "buh_id"
    departments o|..o{ user_organization_scopes : "department_id"
    divisions o|..o{ user_organization_scopes : "division_id"
    users ||..o{ user_organization_scopes : "user_id"
    employees ||..o| users : "employee_id"
    roles ||..o{ users : "role_id"
```

### Catalog, subscriptions and finance

```mermaid
erDiagram
    product_categories ||..o{ products : "category_id"
    vendors ||..o{ products : "vendor_id"
    users o|..o{ subscription_financial_history : "changed_by"
    subscription_terms ||..o{ subscription_financial_history : "subscription_term_id"
    subscriptions ||..o{ subscription_invoices : "subscription_id"
    subscriptions ||..o{ subscription_license_pools : "subscription_id"
    license_types ||..o{ subscription_license_pools : "license_type_id"
    users o|..o{ subscription_renewals : "completed_by"
    users o|..o{ subscription_renewals : "decision_by"
    users o|..o{ subscription_renewals : "reviewed_by"
    subscription_terms o|..o| subscription_renewals : "successor_term_id"
    subscription_terms ||..o{ subscription_renewals : "subscription_term_id"
    subscriptions ||..o{ subscription_terms : "subscription_id"
    buh_master o|..o{ subscriptions : "buh_id"
    cost_centers o|..o{ subscriptions : "cost_center_id, department_id"
    users o|..o{ subscriptions : "created_by"
    departments o|..o{ subscriptions : "department_id"
    divisions o|..o{ subscriptions : "division_id"
    users o|..o{ subscriptions : "responsible_it_manager_user_id"
    employees o|..o{ subscriptions : "owner_employee_id"
    products ||..o{ subscriptions : "product_id"
    vendors ||..o{ subscriptions : "vendor_id"
    products ||..o{ subscriptions : "vendor_id, product_id"
    vendors ||..o{ vendor_contacts : "vendor_id"
```

### License allocations and history

```mermaid
erDiagram
    users o|..o{ license_allocation_history : "actor_user_id"
    license_allocations ||..o{ license_allocation_history : "license_allocation_id"
    license_allocations o|..o{ license_allocation_history : "related_allocation_id"
    users o|..o{ license_allocations : "allocated_by_user_id"
    buh_master o|..o{ license_allocations : "buh_id"
    departments o|..o{ license_allocations : "department_id"
    divisions o|..o{ license_allocations : "division_id"
    employees ||..o{ license_allocations : "employee_id"
    subscription_license_pools ||..o{ license_allocations : "license_pool_id, subscription_id"
    users o|..o{ license_allocations : "revoked_by_user_id"
```

### Approval, notifications, audit and accounting postings

```mermaid
erDiagram
    users ||..o{ approval_decision_makers : "configured_by"
    users ||..o| approval_decision_makers : "user_id"
    users ||..o{ approval_history : "actor_user_id"
    approval_requests ||..o{ approval_history : "approval_request_id"
    users o|..o{ approval_requests : "decision_actor_user_id"
    subscription_renewals o|..o{ approval_requests : "renewal_id, subscription_term_id"
    users ||..o{ approval_requests : "requester_user_id"
    subscriptions ||..o{ approval_requests : "subscription_id"
    subscription_terms o|..o{ approval_requests : "subscription_term_id, subscription_id"
    users o|..o{ audit_logs : "actor_user_id"
    approval_history o|..o| audit_logs : "approval_history_id"
    approval_history o|..o{ notification_logs : "approval_history_id"
    users ||..o{ notification_logs : "recipient_user_id"
    users o|..o{ subscription_cost_allocation_months : "closed_by"
    users ||..o{ subscription_cost_allocation_months : "posted_by"
    subscriptions ||..o{ subscription_cost_allocation_months : "subscription_id"
    users o|..o{ subscription_cost_allocation_rules : "created_by"
    departments o|..o{ subscription_cost_allocation_rules : "department_id"
    subscriptions ||..o{ subscription_cost_allocation_rules : "subscription_id"
    buh_master o|..o{ subscription_cost_allocations : "buh_id"
    departments o|..o{ subscription_cost_allocations : "department_id"
    divisions o|..o{ subscription_cost_allocations : "division_id"
    subscriptions ||..o{ subscription_cost_allocations : "subscription_id"
    cost_centers o|..o{ subscription_cost_allocations : "cost_center_id, department_id"
    subscription_financial_history o|..o{ subscription_cost_allocations : "financial_period_id"
    subscription_cost_allocation_months o|..o{ subscription_cost_allocations : "posting_id, subscription_id, period_month"
```

## Constraints and read-only checks

| Area | Database safeguard and verification |
| --- | --- |
| Identity and scope | A unique employee ID links each user account to an employee. Employee code and work email are unique. Role and permission grants use a composite primary key. Each organization scope references actual BUH, Division and Department rows as applicable. Unique generated scope keys prevent duplicates by user and scope level. Sessions have a unique token hash and a user foreign key. |
| Organization and Cost Centers | BUH → Division → Department uses foreign keys. Employees and Cost Centers have separate department references. Cost Centers use a unique trimmed code and a unique trimmed name per department. `subscriptions` has a composite Cost Center/Department FK. Its scope triggers derive or validate the organizational hierarchy. The optional head employee FK belongs to `buh_master`. All current employee, department and division parents are present. |
| Catalog and subscriptions | Unique keys cover vendor code and normalized vendor name, normalized product name within vendor, and subscription reference. The product/vendor composite FK keeps a subscription’s vendor consistent with its product. `chk_subscriptions_status` restricts subscription status. `uq_subscription_terms_current` allows one current term per subscription. Term and financial checks constrain date ordering. The read-only vendor/product/normalized-name grouping found zero duplicate regular subscription groups. |
| Capacity and movement | Allocation foreign keys include both pool and subscription, preventing a seat from crossing pools or subscriptions. Generated columns in `uq_license_allocations_active_seat`, `uq_license_allocations_pool_employee` and `uq_license_allocations_exclusive_employee` protect active-seat, pool-employee and exclusive subscription assignments. The insert guard locks the parent pool and validates capacity. Pending reservations and active assignments occupy capacity. Movement history rejects updates and deletions. The read-only occupied-capacity query found zero overfilled pools. |
| Employee history | `uq_employee_org_history_open` permits at most one open organization period per employee. Insert and close triggers serialize and preserve periods. `chk_employee_org_history_snapshots` pairs snapshots with scope IDs. A read-only self-join found zero overlapping periods and zero employees with multiple open periods. The 126 stored history rows include the opening baseline. |
| Approvals and audit | `uq_approval_pending_target` protects one pending request per target. The renewal request links the exact renewal and term. Checks and triggers enforce request and decision transitions. `uq_approval_history_state` and `uq_audit_approval_event` prevent duplicate transition records. Approval history, centralized audit logs and Employee Master audit events are append-only. The main approval and central audit tables are empty, so behavior evidence comes from isolated workflow tests. |
| Financial history | The schema uses `DECIMAL(14,2)` for most amounts, `DECIMAL(18,2)` for approval request amounts, `DECIMAL(7,4)` for tax and allocation percentages, and `DECIMAL(24,12)` for recorded exchange rates. Financial history triggers preserve original inputs and history rows while allowing an open period to close. A read-only self-join found zero overlapping financial periods in current data. Each of the six active pools has one effective financial period whose quantity equals purchased capacity. |
| Posted financial ledger | A unique subscription and month pair identifies each posting. A composite FK links ledger entries to the relevant monthly posting control when present. The ledger requires approval provenance for new postings and blocks changes or deletions of posted data. The main database contains zero cost allocation rules, posting controls and ledger lines. Nonzero results belong to the isolated workflow and performance fixtures. |
| Notification deduplication | `uq_notification_recipient_dedupe` is unique on recipient and dedupe key. `uq_notification_approval_recipient` prevents duplicate notifications for the same decision and recipient. The notification triggers only allow marking a notification as read and preserve the record. |

## Transaction boundaries

- [License allocation repository](../backend/src/modules/licenses/license-allocation.repository.js) wraps pool locking, assignment changes and movement records in one transaction. Reassignment closes the outgoing assignment and writes the incoming assignment and the two related movement entries as one unit.
- [Organization service](../backend/src/modules/organization/organization.service.js) combines employee changes and organization snapshots. The [organization history repository](../backend/src/modules/organization/employee-organization-history.repository.js) locks the open period before a transfer. The trigger independently checks contiguous effective dates when a new interval is appended.
- [Approval service](../backend/src/modules/approvals/approvals.service.js) and [renewal service](../backend/src/modules/renewals/renewal.service.js) wrap relevant request, state, history, audit and notification writes in transactions. Stateful decision lookups use row locks. A configured decision authority is required before a real decision can be recorded.
- [Subscription financial repository](../backend/src/modules/subscriptions/subscription-financial.repository.js) writes new financial periods through the existing subscription workflow, preserving prices and exchange-rate inputs for prior dates.
- [Cost allocation repository](../backend/src/modules/cost-allocation/cost-allocation.repository.js) locks the subscription and period when preparing, posting or closing a month. Snapshot and period-control writes commit together.

## Main database record counts

| Record | Read-only result |
| --- | ---: |
| Employees | 126 |
| Users, role permission grants, organization scope grants | 9 / 20 / 2 |
| Vendors and products | 19 / 16 |
| Regular subscriptions, domains, archived demo subscriptions | 17 / 31 / 6 |
| Cost Centers | 10 |
| Active license pools | 6 |
| Purchased, assigned, pending, occupied and available seats | 112 / 66 / 0 / 66 / 46 |
| Allocation rows and allocation history events | 133 / 200 |
| Employee organization history | 126 |
| Subscription financial history and posted allocation ledger | 12 / 0 |
| Approval requests and approval history | 0 / 0 |
| Existing notifications | 3 |

The subscription table contains 54 rows across those three groups. Its status counts are 6 active, 42 draft and 6 archived. Seat counts use the existing active-pool metrics calculation. Occupied includes assigned and pending capacity, which are equal to 66 and zero at the time of inspection.

Read-only snapshots taken before and after the audit's isolated tests matched across the schema metadata, subscription status counts and all 37 table content fingerprints. The session table matched on row count (92). Session values were excluded from hashing because sessions are operational state. The comparison retained counts and digest equality, with no raw employee records, user credentials, tokens or database secrets in the audit artifacts.

## Current deployed logical mapping

Read-only inspection of `it_asset_management` for PRD §6, pp. 25–27, found **40 tables, 54 applied migrations and 95 foreign keys**. Every foreign key column matched its referenced column type, and anti-joins returned zero orphans. The original PRD lists **32 logical entities**. Thirty map to their own tables and two share existing storage. The **Physical foreign keys** section gives the foreign keys and cardinality behind every table below, including composite references. The dated baseline sections above describe earlier snapshots.

| PRD entity | Actual table and primary key | Purpose | API under `/api/v1` and workspace | Coverage or consolidation |
| --- | --- | --- | --- | --- |
| `users` | `users` · `id int unsigned` | Account identity and employee link | `/auth/*`, `/admin/users` · Login, User Management | Separate table. |
| `roles` | `roles` · `id int unsigned` | Assignable application roles | `/admin/roles` · Roles and Permissions | Separate table. |
| `permissions` | `permissions` · `id int unsigned` | Action catalog for grants | `/admin/roles` · Roles and Permissions | Separate table. |
| `role_permissions` | `role_permissions` · `role_id int unsigned, permission_id int unsigned` | Role-to-action grants | `/admin/roles` · Roles and Permissions | Separate table. |
| `BUH_master` | `buh_master` · `id int unsigned` | Business-unit heads and parent scope | `/org/buh` · Organization | Separate table. |
| `divisions` | `divisions` · `id int unsigned` | Division and parent BUH | `/org/divisions` · Organization | Separate table. |
| `departments` | `departments` · `id int unsigned` | Department and parent Division | `/org/departments` · Organization | Separate table. |
| `cost_centers` | `cost_centers` · `id int unsigned` | Department-linked financial master | `/org/cost-centers` · Cost Centers | Separate table. |
| `employees` | `employees` · `id int unsigned` | Employee profile, department, and reporting manager | `/employees` · Employee Master | Separate table. |
| `employee_organization_history` | `employee_organization_history` · `id int unsigned` | Dated ownership and label snapshots | `/employees/:id/organization-history` · Employee Master, Reports | Separate table. |
| `user_organization_scopes` | `user_organization_scopes` · `id int unsigned` | One scope target per grant | `/admin/users/:id/scopes` · User Management | Separate table. |
| `vendors` | `vendors` · `id int unsigned` | Vendor business and contact metadata | `/vendors` · Vendors | Separate table. |
| `vendor_contacts` | `vendor_contacts` · `id int unsigned` | Contacts linked to their vendor | `/vendors/:id` · Vendors | Separate table. |
| `product_categories` | `product_categories` · `id int unsigned` | Product classification | `/product-categories` · Product Categories | Separate table. |
| `products` | `products` · `id int unsigned` | Vendor catalog with billing and license defaults | `/products` · Products | Separate table. |
| `subscriptions` | `subscriptions` · `id int unsigned` | Contract identity, scope, and lifecycle | `/subscriptions` · Subscriptions, Domains | Separate table. |
| `subscription_plans` | `subscription_terms` · `id int unsigned` | The term carries the plan name and effective dates | `/subscriptions/:id`, `/renewals` · Subscriptions, Renewals | Consolidated. The plan follows each term so a renewal retains the old terms. A reusable plan catalog is not part of the current model. |
| `subscription_terms` | `subscription_terms` · `id int unsigned` | Effective-dated contract term and capacity cap | `/subscriptions/:id`, `/renewals` · Subscriptions, Renewals | Separate table. |
| `subscription_financial_history` | `subscription_financial_history` · `id int unsigned` | Versioned price, quantity, tax, currency, and cost inputs | `/subscriptions/:id/financial` · Subscription Details, Reports | Separate table. |
| `subscription_invoices` | `subscription_invoices` · `id int unsigned` | Invoice and payment facts | `/subscriptions/:id/invoices` · Subscription Details | Separate table. |
| `subscription_renewals` | `subscription_renewals` · `id int unsigned` | Review and successor-term transition | `/renewals` · Renewals | Separate table. |
| `subscription_documents` | `subscription_documents` · `id bigint unsigned` | Typed document metadata and restricted ownership | `/subscriptions/:id/documents` · Subscription Details, Renewals | Separate table. |
| `subscription_cost_allocations` | `subscription_cost_allocations` · `id int unsigned` | Recognized allocation ledger with saved scope and currency | `/cost-allocation/*`, `/reports/*` · Cost Allocation, Reports | Separate table. |
| `license_types` | `license_types` · `id int unsigned` | License type and assignment policy | `/licenses/types` · License Setup | Separate table. |
| `subscription_license_pools` | `subscription_license_pools` · `id int unsigned` | Capacity by subscription and license type | `/licenses/pools` · License Pools | Separate table. |
| `license_allocations` | `license_allocations` · `id int unsigned` | Seat assignments, reservations, and snapshots | `/licenses/allocations` · License Allocations | Separate table. |
| `license_allocation_history` | `license_allocation_history` · `id int unsigned` | Allocation movement and audit history | `/licenses/allocations/*`, `/reports/license-movements` · License Allocations, Reports | Separate table. |
| `audit_logs` | `audit_logs` · `id bigint unsigned` | Actor, event, and redacted metadata | `/audit-logs` · Audit Logs | Separate table. |
| `approval_requests` | `approval_requests` · `id bigint unsigned` | Request and captured purchase or renewal decision context | `/approvals/requests` · Approval Requests | Separate table. |
| `approval_history` | `approval_history` · `id bigint unsigned` | Approval decision history and actor evidence | `/approvals/requests/:id` · Approval Requests | Separate table. |
| `attachments` | `subscription_documents` · `id bigint unsigned` | Private files with typed invoice, term, revision, or renewal relations | `/subscriptions/:id/documents` · Subscription Details, Renewals | Consolidated. The same private attachment service verifies type and ownership. Generic attachments would need a new use case. |
| `notification_logs` | `notification_logs` · `id bigint unsigned` | Scoped in-app notification log | `/notifications` · Notification Inbox | Separate table. |

**Supporting tables**

| Table | Primary key | Role |
| --- | --- | --- |
| `app_settings` | `setting_key varchar(80)` | Policy and operating configuration |
| `approval_decision_makers` | `user_id int unsigned` | Approved decision-maker roster |
| `employee_master_audit_events` | `id int unsigned` | Employee-specific lifecycle details |
| `knex_migrations` | `id int unsigned` | Physical migration inventory |
| `knex_migrations_lock` | `index int unsigned` | Migration concurrency control |
| `scheduled_job_state` | `job_key varchar(80)` | Scheduler lease and checkpoint |
| `sessions` | `id int unsigned` | Session and recovery state |
| `subscription_cost_allocation_months` | `id int unsigned` | Posting and close controls |
| `subscription_cost_allocation_rules` | `id int unsigned` | Effective-dated attribution rules |
| `subscription_financial_adjustments` | `id bigint unsigned` | Official correction staging and evidence |

### Current ER diagrams

Each edge represents a live MySQL foreign key. The parent end shows whether that reference can be absent. The child end reflects uniqueness of the foreign-key columns. A table can appear in more than one diagram when another module references it. Dated snapshots and conditional service checks add business rules to the physical relationships.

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
    subscription_license_pools ||--o{ license_allocations : "license_pool_id_and_subscription_id"
    users |o--o{ license_allocations : "revoked_by_user_id"
    product_categories ||--o{ products : "category_id"
    license_types |o--o{ products : "default_license_type_id"
    vendors ||--o| products : "vendor_id"
    subscription_financial_history |o--o{ subscription_documents : "financial_history_id_and_subscription_term_id"
    subscription_invoices |o--o{ subscription_documents : "invoice_id_and_subscription_id"
    subscription_renewals |o--o{ subscription_documents : "renewal_id_and_subscription_term_id"
    subscriptions ||--o{ subscription_documents : "subscription_id"
    subscription_terms |o--o{ subscription_documents : "subscription_term_id_and_subscription_id"
    users ||--o{ subscription_documents : "uploaded_by"
    users ||--o{ subscription_financial_adjustments : "created_by"
    subscription_documents ||--o{ subscription_financial_adjustments : "document_id_and_subscription_id"
    subscription_financial_history ||--o{ subscription_financial_adjustments : "original_period_id"
    subscriptions ||--o{ subscription_financial_adjustments : "subscription_id"
    users |o--o{ subscription_financial_history : "changed_by"
    subscription_terms ||--o{ subscription_financial_history : "subscription_term_id"
    subscriptions ||--o{ subscription_invoices : "subscription_id"
    subscriptions ||--o{ subscription_license_pools : "subscription_id"
    license_types ||--o{ subscription_license_pools : "license_type_id"
    subscriptions ||--o{ subscription_terms : "subscription_id"
    buh_master |o--o{ subscriptions : "buh_id"
    cost_centers |o--o{ subscriptions : "cost_center_id_and_department_id"
    users |o--o{ subscriptions : "created_by"
    departments |o--o{ subscriptions : "department_id"
    divisions |o--o{ subscriptions : "division_id"
    users |o--o{ subscriptions : "responsible_it_manager_user_id"
    employees |o--o{ subscriptions : "owner_employee_id"
    products ||--o{ subscriptions : "product_id"
    vendors ||--o{ subscriptions : "vendor_id"
    products ||--o{ subscriptions : "vendor_id_and_product_id"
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
    subscription_renewals |o--o{ approval_requests : "renewal_id_and_subscription_term_id"
    users ||--o{ approval_requests : "requester_user_id"
    subscriptions ||--o{ approval_requests : "subscription_id"
    subscription_terms |o--o{ approval_requests : "subscription_term_id_and_subscription_id"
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
    cost_centers |o--o{ subscription_cost_allocations : "cost_center_id_and_department_id"
    subscription_financial_history |o--o{ subscription_cost_allocations : "financial_period_id"
    subscription_cost_allocation_months |o--o{ subscription_cost_allocations : "posting_id_and_subscription_id_and_period_month"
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

### Physical foreign keys

| Child table and columns | Parent table and columns | Cardinality | ON UPDATE / ON DELETE |
| --- | --- | --- | --- |
| `app_settings` (`updated_by`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `approval_decision_makers` (`configured_by`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `approval_decision_makers` (`user_id`) | `users` (`id`) | 1 parent per child, 0–1 children per parent | NO ACTION / NO ACTION |
| `approval_history` (`actor_user_id`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `approval_history` (`approval_request_id`) | `approval_requests` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `approval_requests` (`decision_actor_user_id`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `approval_requests` (`renewal_id, subscription_term_id`) | `subscription_renewals` (`id, subscription_term_id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `approval_requests` (`requester_user_id`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `approval_requests` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `approval_requests` (`subscription_term_id, subscription_id`) | `subscription_terms` (`id, subscription_id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `audit_logs` (`actor_user_id`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `audit_logs` (`approval_history_id`) | `approval_history` (`id`) | 0–1 parent per child, 0–1 children per parent | NO ACTION / NO ACTION |
| `buh_master` (`head_employee_id`) | `employees` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `cost_centers` (`department_id`) | `departments` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `departments` (`division_id`) | `divisions` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `divisions` (`buh_id`) | `buh_master` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `employee_master_audit_events` (`actor_user_id`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `employee_master_audit_events` (`employee_id`) | `employees` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `employee_organization_history` (`actor_user_id`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `employee_organization_history` (`buh_id`) | `buh_master` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `employee_organization_history` (`department_id`) | `departments` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `employee_organization_history` (`division_id`) | `divisions` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `employee_organization_history` (`employee_id`) | `employees` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `employees` (`department_id`) | `departments` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `employees` (`exited_by_user_id`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `employees` (`reporting_manager_employee_id`) | `employees` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocation_history` (`actor_user_id`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocation_history` (`license_allocation_id`) | `license_allocations` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocation_history` (`related_allocation_id`) | `license_allocations` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocations` (`allocated_by_user_id`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocations` (`buh_id`) | `buh_master` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocations` (`department_id`) | `departments` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocations` (`division_id`) | `divisions` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocations` (`employee_id`) | `employees` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocations` (`license_pool_id, subscription_id`) | `subscription_license_pools` (`id, subscription_id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `license_allocations` (`revoked_by_user_id`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `notification_logs` (`approval_history_id`) | `approval_history` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `notification_logs` (`recipient_user_id`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `products` (`category_id`) | `product_categories` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `products` (`default_license_type_id`) | `license_types` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `products` (`vendor_id`) | `vendors` (`id`) | 1 parent per child, 0–1 children per parent | RESTRICT / RESTRICT |
| `role_permissions` (`permission_id`) | `permissions` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / CASCADE |
| `role_permissions` (`role_id`) | `roles` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / CASCADE |
| `sessions` (`user_id`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / CASCADE |
| `subscription_cost_allocation_months` (`closed_by`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocation_months` (`posted_by`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocation_months` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocation_rules` (`created_by`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocation_rules` (`department_id`) | `departments` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_cost_allocation_rules` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_cost_allocations` (`buh_id`) | `buh_master` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocations` (`department_id`) | `departments` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocations` (`division_id`) | `divisions` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocations` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_cost_allocations` (`cost_center_id, department_id`) | `cost_centers` (`id, department_id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocations` (`financial_period_id`) | `subscription_financial_history` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_cost_allocations` (`posting_id, subscription_id, period_month`) | `subscription_cost_allocation_months` (`id, subscription_id, period_month`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_documents` (`financial_history_id, subscription_term_id`) | `subscription_financial_history` (`id, subscription_term_id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_documents` (`invoice_id, subscription_id`) | `subscription_invoices` (`id, subscription_id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_documents` (`renewal_id, subscription_term_id`) | `subscription_renewals` (`id, subscription_term_id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_documents` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_documents` (`subscription_term_id, subscription_id`) | `subscription_terms` (`id, subscription_id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_documents` (`uploaded_by`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_financial_adjustments` (`created_by`) | `users` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_financial_adjustments` (`document_id, subscription_id`) | `subscription_documents` (`id, subscription_id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_financial_adjustments` (`original_period_id`) | `subscription_financial_history` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_financial_adjustments` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_financial_history` (`changed_by`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_financial_history` (`subscription_term_id`) | `subscription_terms` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_invoices` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_license_pools` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_license_pools` (`license_type_id`) | `license_types` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_renewals` (`completed_by`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_renewals` (`decision_by`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_renewals` (`reviewed_by`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscription_renewals` (`successor_term_id`) | `subscription_terms` (`id`) | 0–1 parent per child, 0–1 children per parent | NO ACTION / NO ACTION |
| `subscription_renewals` (`subscription_term_id`) | `subscription_terms` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscription_terms` (`subscription_id`) | `subscriptions` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`buh_id`) | `buh_master` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`cost_center_id, department_id`) | `cost_centers` (`id, department_id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `subscriptions` (`created_by`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`department_id`) | `departments` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`division_id`) | `divisions` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`responsible_it_manager_user_id`) | `users` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`owner_employee_id`) | `employees` (`id`) | 0–1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`product_id`) | `products` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`vendor_id`) | `vendors` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `subscriptions` (`vendor_id, product_id`) | `products` (`vendor_id, id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |
| `user_organization_scopes` (`buh_id`) | `buh_master` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `user_organization_scopes` (`department_id`) | `departments` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `user_organization_scopes` (`division_id`) | `divisions` (`id`) | 0–1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `user_organization_scopes` (`user_id`) | `users` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / NO ACTION |
| `users` (`employee_id`) | `employees` (`id`) | 1 parent per child, 0–1 children per parent | NO ACTION / RESTRICT |
| `users` (`role_id`) | `roles` (`id`) | 1 parent per child, 0–many children per parent | NO ACTION / RESTRICT |
| `vendor_contacts` (`vendor_id`) | `vendors` (`id`) | 1 parent per child, 0–many children per parent | RESTRICT / RESTRICT |

## Organization hierarchy and independent workflow preparation

### S02 read-only hierarchy evidence

The inspected baseline contained 7 BUHs, 12 Divisions, 35 Departments, 126 employees, 10 Cost Centers, 54 subscriptions including Domains and retained archived records, and 2 organization scope grants. Parent FKs are single reference columns. A BUH head is an employee relationship distinct from the employee's reporting hierarchy.

| Relationship | Nullable | Observed nulls | Meaning and effect |
| --- | --- | ---: | --- |
| `buh_master.head_employee_id` | Yes | 0 / 7 | A BUH can exist without a head. |
| `divisions.buh_id` | Yes | 0 / 12 | Supports legacy initial assignment. New Division creation requires an active parent. |
| `departments.division_id` | Yes | 0 / 35 | Existing legacy records may be unassigned. Employee and Cost Center validation checks applicable parent chains. |
| `employees.department_id` | Yes | 0 / 126 | Legacy assignment is supported. Creation and transfer validate the destination chain. |
| `employees.reporting_manager_employee_id` | Yes | 126 / 126 | An independent profile relationship. Supplied managers must be eligible and cannot form a self-reference or cycle. |
| `employees.exited_by_user_id` | Yes | 126 / 126 | Optional lifecycle actor. |
| `cost_centers.department_id` | No | 0 / 10 | The selected Department determines its Division and BUH. A subscription's Cost Center FK includes Department. |
| `subscriptions.buh_id`, `division_id`, `department_id` | Yes | 22 / 54 each | 32 have the complete path. Five active, six archived, and 11 draft records lack the path. No Division-only or BUH-only rows were present. Product and contract workflows allow shared or unspecified scope. |
| `subscriptions.cost_center_id`, `owner_employee_id`, `responsible_it_manager_user_id`, `created_by` | Yes | 54 / 54 each | Cost Center, ownership, responsible Manager, and creator were unrecorded in these legacy records. Existing scope and metadata safeguards still apply. |
| `user_organization_scopes.buh_id`, `division_id`, `department_id` | Yes individually | 0, 2, 2 / 2 | A CHECK requires exactly one target. Both live grants target a BUH. The other target columns are absent by design. |
| `employee_organization_history.buh_id`, `division_id`, `department_id` | Yes | 0 / 126 each | Historical IDs and corresponding labels are stored together. |
| `employee_organization_history.actor_user_id` and `effective_to` | Yes | 126 / 126 each | All rows are open baseline periods. Baseline events carry no inferred author. A null end date represents an open period. |

All 126 organization periods start on **27 November 2026**. There were zero overlaps, zero mismatches between open history and each employee's current chain, and zero mismatches between a Department-scoped contract and its saved parent links. Existing subscription triggers derive or check scope, and Cost Center writes require a valid Department path. Employee transfer validates an active destination and the caller's expected current Department. It closes the preceding period and appends a dated snapshot in a transaction. Reports can use retained allocation snapshots or effective-dated periods according to their existing rules.

**Proposed future validation** Require a parent at new Division and Department creation and validate active destinations at employee assignment, transfer, and Cost Center creation. Preserve compatible legacy references during unrelated edits. Require exactly one authorized scope target. Apply proposed contract ownership requirements only at the approved submission or activation boundary. Retain the nullable storage needed for shared scopes and partial intake. Any global constraint change requires a documented exception rule and an isolated compatibility check. Historical attributions should use recorded periods or snapshots from their available dates.

### SU04 opening purchase proposal

PRD §5.5 pp. 12–13 and Technical Design §7.4 PDF pp. 25–29 describe staging full purchase inputs and showing calculated amounts on the creation form. Existing Save Draft captures general metadata, term dates, renewal, plan, and the maximum users. Opening Purchase collects license type, quantity, unit price, discount, and tax. The backend verifies them and computes tax and total for confirmation and saved reads. Owner, responsible IT Manager, and BUH/Division/Department are existing draft fields. Their requiredness at submission and activation remains an open design decision.

| Field or flow | Present path | Proposal if approved |
| --- | --- | --- |
| License type and purchased quantity | Opening Purchase validates an active type, positive quantity, and the plan cap. | Stage purchase inputs with the draft. Revalidate type, quantity, and cap at submit and activation. |
| Unit price, discount, tax, total | Opening verifies inputs and derives monetary values on the server. | Expose an authorized read-only calculation endpoint for the proposed draft inputs, reuse the same calculator, and recompute at submit. |
| Subscription owner and responsible IT Manager | Optional draft metadata backed by existing eligible employee and account lookups. | Validate requiredness and eligibility at the approved transition. Preserve compatible legacy drafts during unrelated edits. |
| BUH, Division, and Department | Cascading scope selection with validated parent chain. | Validate the hierarchy at transition using the approved requiredness for dedicated and shared contracts. |
| Draft and approval evidence | The approval request captures verified inputs and the approved purchase creates the term, pool, and financial record. | Keep one staged input representation with a revision. Require matching evidence at submit. Reuse private document links and existing approval and posting boundaries. |

Reuse draft and term storage for compatible fields. A narrowly scoped preapproval purchase payload would be necessary for inputs that have no safe draft representation. Never use active pool capacity or financial history to stand in for draft inputs. Prepared regression cases cover partial save, inactive or changed type, stale revisions, currency and cent rounding, cap enforcement, same source totals at preview and activation, dedicated vs shared requiredness, rejection/withdrawal and retries, Manager/Admin grant separation, and zero ledger writes at draft save or preview. Implementation is pending a workflow decision.

### OR01 additive Division creation and restructure proposal

`POST /api/v1/org/divisions` uses the existing Admin write grant, full session, origin and CSRF checks. The create service validates a named active BUH inside the transaction, uses the existing unique Division name constraint, reads back the parent, and appends a central audit event. The Organization directory exposes Add Division under the same current write capability and refreshes after save. This operation creates an empty Division only and needs no schema migration.

For a future restructure, model an effective-dated Division-to-BUH or Department-to-Division relationship with a single applicable parent per date. Before any cutover, preview affected employee memberships, license snapshots, posted ledgers, subscriptions, and direct and inherited user access. Decide which existing grants follow an entity and which require explicit confirmation. Under an approved change, freeze the preview revision, lock the affected chain, append new organization periods where current memberships change, and keep prior labels and dates for historical reads. Reconcile a closed monthly ledger and its exports before and after cutover, including BUH and Division attribution. Exercise effective date boundaries, conflicting changes, unauthorized transfers, and rollback using isolated data. Existing initial assignment and dated employee transfer remain the documented paths.
