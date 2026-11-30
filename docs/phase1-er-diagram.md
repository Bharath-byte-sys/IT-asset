# Phase 1 ER diagram

Written for: developers and reviewers of the Phase 1 database (PRD §6, §12 deliverable "ER diagram").

This diagram is generated from the live MySQL schema `it_asset_management` (39 application tables, 109 foreign keys) on 30 November 2026, after the Division status, BUH Name and license pool capacity history migrations. Every line below is a real foreign key. Entities show their primary key and foreign key columns; see [phase1-database-schema.md](phase1-database-schema.md) for all columns.

Notation: `||--o{` one-to-many with a required parent, `|o--o{` one-to-many with an optional parent, `||--o|` one-to-one. Relationship labels name the foreign key column. Tables from another area are shown without columns.

Primary key types are explained in [phase1-primary-key-decision.md](phase1-primary-key-decision.md).

## Organization and access

PRD §3, §4, §5.8, §5.9.

| Table | Purpose |
| --- | --- |
| `buh_master` | Business Unit Heads; optional unique BUH Name, head employee, Active/Inactive. |
| `divisions` | Divisions under one BUH; active/inactive (deactivated, never deleted). |
| `departments` | Departments under one division; active/inactive. |
| `cost_centers` | Cost centers belonging to one department. |
| `employees` | Employee master: code, name, email, designation, manager, exit date. |
| `employee_organization_history` | Effective-dated BUH/division/department membership; keeps transfers historical. |
| `employee_master_audit_events` | Employee master lifecycle events (append-only). |
| `users` | Sign-in accounts, one per employee. |
| `roles` | Admin, IT Manager, Business User. |
| `permissions` | Permission codes. |
| `role_permissions` | Role-to-permission grants. |
| `user_organization_scopes` | Which BUH/division/department a business user may see. |
| `sessions` | Opaque session records. |
| `app_settings` | Key/value application settings. |

```mermaid
erDiagram
  buh_master {
    int id PK
    int head_employee_id FK
  }
  divisions {
    int id PK
    int buh_id FK
  }
  departments {
    int id PK
    int division_id FK
  }
  cost_centers {
    int id PK
    int department_id FK
  }
  employees {
    int id PK
    int department_id FK
    int exited_by_user_id FK
    int reporting_manager_employee_id FK
  }
  employee_organization_history {
    int id PK
    int actor_user_id FK
    int buh_id FK
    int department_id FK
    int division_id FK
    int employee_id FK
  }
  employee_master_audit_events {
    int id PK
    int actor_user_id FK
    int employee_id FK
  }
  users {
    int id PK
    int employee_id FK
    int role_id FK
  }
  roles {
    int id PK
  }
  permissions {
    int id PK
  }
  role_permissions {
    int role_id PK,FK
    int permission_id PK,FK
  }
  user_organization_scopes {
    int id PK
    int buh_id FK
    int department_id FK
    int division_id FK
    int user_id FK
  }
  sessions {
    int id PK
    int user_id FK
  }
  app_settings {
    varchar setting_key PK
    int updated_by FK
  }
  users ||--o{ app_settings : "updated_by"
  employees |o--o{ buh_master : "head_employee_id"
  departments ||--o| cost_centers : "department_id"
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

## Vendors, products and subscriptions

PRD §5.3–§5.5, §5.10.

| Table | Purpose |
| --- | --- |
| `vendors` | Software vendors; unique name and code. |
| `vendor_contacts` | Vendor contact people. |
| `product_categories` | Configurable product categories. |
| `products` | Products, unique per vendor. |
| `subscriptions` | Individual subscription contracts with owner and organizational scope. |
| `subscription_terms` | Plan, billing cycle and contract window per term; renewal creates a successor term. |
| `subscription_renewals` | Renewal workflow per term. |
| `subscription_documents` | Private contract and invoice files. |

```mermaid
erDiagram
  vendors {
    int id PK
  }
  vendor_contacts {
    int id PK
    int vendor_id FK
  }
  product_categories {
    int id PK
  }
  products {
    int id PK
    int category_id FK
    int default_license_type_id FK
    int vendor_id FK
  }
  subscriptions {
    int id PK
    int buh_id FK
    int cost_center_id FK
    int created_by FK
    int department_id FK
    int department_id FK
    int division_id FK
    int owner_employee_id FK
    int product_id FK
    int product_id FK
    int responsible_it_manager_user_id FK
    int vendor_id FK
    int vendor_id FK
  }
  subscription_terms {
    int id PK
    int subscription_id FK
  }
  subscription_renewals {
    int id PK
    int completed_by FK
    int decision_by FK
    int reviewed_by FK
    int subscription_term_id FK
    int successor_term_id FK
  }
  subscription_documents {
    bigint id PK
    int financial_history_id FK
    int invoice_id FK
    int renewal_id FK
    int subscription_id FK
    int subscription_id FK
    int subscription_id FK
    int subscription_term_id FK
    int subscription_term_id FK
    int subscription_term_id FK
    int uploaded_by FK
  }
  product_categories ||--o{ products : "category_id"
  license_types |o--o{ products : "default_license_type_id"
  vendors ||--o| products : "vendor_id"
  subscription_financial_history |o--o{ subscription_documents : "financial_history_id"
  subscription_invoices |o--o{ subscription_documents : "invoice_id"
  subscription_renewals |o--o{ subscription_documents : "renewal_id"
  subscription_invoices ||--o{ subscription_documents : "subscription_id"
  subscriptions ||--o{ subscription_documents : "subscription_id"
  subscription_terms ||--o{ subscription_documents : "subscription_id"
  subscription_financial_history |o--o{ subscription_documents : "subscription_term_id"
  subscription_renewals |o--o{ subscription_documents : "subscription_term_id"
  subscription_terms |o--o{ subscription_documents : "subscription_term_id"
  users ||--o{ subscription_documents : "uploaded_by"
  users |o--o{ subscription_renewals : "completed_by"
  users |o--o{ subscription_renewals : "decision_by"
  users |o--o{ subscription_renewals : "reviewed_by"
  subscription_terms ||--o{ subscription_renewals : "subscription_term_id"
  subscription_terms |o--o| subscription_renewals : "successor_term_id"
  subscriptions ||--o{ subscription_terms : "subscription_id"
  buh_master |o--o{ subscriptions : "buh_id"
  cost_centers |o--o{ subscriptions : "cost_center_id"
  users |o--o{ subscriptions : "created_by"
  cost_centers |o--o{ subscriptions : "department_id"
  departments |o--o{ subscriptions : "department_id"
  divisions |o--o{ subscriptions : "division_id"
  employees |o--o{ subscriptions : "owner_employee_id"
  products ||--o{ subscriptions : "product_id"
  products ||--o{ subscriptions : "product_id"
  users |o--o{ subscriptions : "responsible_it_manager_user_id"
  vendors ||--o{ subscriptions : "vendor_id"
  products ||--o{ subscriptions : "vendor_id"
  vendors ||--o{ vendor_contacts : "vendor_id"
```

Linked tables from other areas: `license_types`, `subscription_financial_history`, `subscription_invoices`, `users`, `buh_master`, `cost_centers`, `departments`, `divisions`, `employees`.

## Finance and cost allocation

PRD §5.6, §7, §8.

| Table | Purpose |
| --- | --- |
| `subscription_financial_history` | Immutable financial periods: quantity, price, tax, discount, currency, monthly equivalent. |
| `subscription_financial_adjustments` | Controlled corrections to posted periods. |
| `subscription_invoices` | Invoices and payments. |
| `subscription_cost_allocation_rules` | Effective-dated cost attribution rules. |
| `subscription_cost_allocations` | Posted cost lines per department/division/BUH snapshot. |
| `subscription_cost_allocation_months` | Monthly posting and close records. |

```mermaid
erDiagram
  subscription_financial_history {
    int id PK
    int changed_by FK
    int subscription_term_id FK
  }
  subscription_financial_adjustments {
    bigint id PK
    int created_by FK
    bigint document_id FK
    int original_period_id FK
    int subscription_id FK
    int subscription_id FK
  }
  subscription_invoices {
    int id PK
    int subscription_id FK
  }
  subscription_cost_allocation_rules {
    int id PK
    int created_by FK
    int department_id FK
    int subscription_id FK
  }
  subscription_cost_allocations {
    int id PK
    int buh_id FK
    int cost_center_id FK
    int department_id FK
    int department_id FK
    int division_id FK
    int financial_period_id FK
    int period_month FK
    int posting_id FK
    int subscription_id FK
    int subscription_id FK
  }
  subscription_cost_allocation_months {
    int id PK
    int closed_by FK
    int posted_by FK
    int subscription_id FK
  }
  users |o--o{ subscription_cost_allocation_months : "closed_by"
  users ||--o{ subscription_cost_allocation_months : "posted_by"
  subscriptions ||--o{ subscription_cost_allocation_months : "subscription_id"
  users |o--o{ subscription_cost_allocation_rules : "created_by"
  departments |o--o{ subscription_cost_allocation_rules : "department_id"
  subscriptions ||--o{ subscription_cost_allocation_rules : "subscription_id"
  buh_master |o--o{ subscription_cost_allocations : "buh_id"
  cost_centers |o--o{ subscription_cost_allocations : "cost_center_id"
  departments |o--o{ subscription_cost_allocations : "department_id"
  cost_centers |o--o{ subscription_cost_allocations : "department_id"
  divisions |o--o{ subscription_cost_allocations : "division_id"
  subscription_financial_history |o--o{ subscription_cost_allocations : "financial_period_id"
  subscription_cost_allocation_months ||--o{ subscription_cost_allocations : "period_month"
  subscription_cost_allocation_months |o--o{ subscription_cost_allocations : "posting_id"
  subscriptions ||--o{ subscription_cost_allocations : "subscription_id"
  subscription_cost_allocation_months ||--o{ subscription_cost_allocations : "subscription_id"
  users ||--o{ subscription_financial_adjustments : "created_by"
  subscription_documents ||--o{ subscription_financial_adjustments : "document_id"
  subscription_financial_history ||--o{ subscription_financial_adjustments : "original_period_id"
  subscription_documents ||--o{ subscription_financial_adjustments : "subscription_id"
  subscriptions ||--o{ subscription_financial_adjustments : "subscription_id"
  users |o--o{ subscription_financial_history : "changed_by"
  subscription_terms ||--o{ subscription_financial_history : "subscription_term_id"
  subscriptions ||--o{ subscription_invoices : "subscription_id"
```

Linked tables from other areas: `users`, `subscriptions`, `departments`, `buh_master`, `cost_centers`, `divisions`, `subscription_documents`, `subscription_terms`.

## License management

PRD §5.7, §5.8 exit workflow, §5.12.

| Table | Purpose |
| --- | --- |
| `license_types` | License types (exclusive or shared). |
| `subscription_license_pools` | Purchased seats per subscription and license type. |
| `license_pool_capacity_history` | Effective-dated pool capacity and status, captured by triggers (append-only). |
| `license_allocations` | Seats allocated to employees, with an organizational snapshot. |
| `license_allocation_history` | Allocation event timeline: reserved, allocated, activated, revoked, expired, reassigned. |

```mermaid
erDiagram
  license_types {
    int id PK
  }
  subscription_license_pools {
    int id PK
    int license_type_id FK
    int subscription_id FK
  }
  license_pool_capacity_history {
    bigint id PK
    int license_pool_id FK
  }
  license_allocations {
    int id PK
    int allocated_by_user_id FK
    int buh_id FK
    int department_id FK
    int division_id FK
    int employee_id FK
    int license_pool_id FK
    int revoked_by_user_id FK
    int subscription_id FK
  }
  license_allocation_history {
    int id PK
    int actor_user_id FK
    int license_allocation_id FK
    int related_allocation_id FK
  }
  users |o--o{ license_allocation_history : "actor_user_id"
  license_allocations ||--o{ license_allocation_history : "license_allocation_id"
  license_allocations |o--o{ license_allocation_history : "related_allocation_id"
  users |o--o{ license_allocations : "allocated_by_user_id"
  buh_master |o--o{ license_allocations : "buh_id"
  departments |o--o{ license_allocations : "department_id"
  divisions |o--o{ license_allocations : "division_id"
  employees ||--o{ license_allocations : "employee_id"
  subscription_license_pools ||--o{ license_allocations : "license_pool_id"
  users |o--o{ license_allocations : "revoked_by_user_id"
  subscription_license_pools ||--o{ license_allocations : "subscription_id"
  subscription_license_pools ||--o{ license_pool_capacity_history : "license_pool_id"
  license_types ||--o{ subscription_license_pools : "license_type_id"
  subscriptions ||--o{ subscription_license_pools : "subscription_id"
```

Linked tables from other areas: `users`, `buh_master`, `departments`, `divisions`, `employees`, `subscriptions`.

## Approvals, audit and notifications

PRD §4.2, §5.13, §9.

| Table | Purpose |
| --- | --- |
| `approval_requests` | Purchase and renewal approval requests. |
| `approval_history` | Approval decisions (append-only). |
| `approval_decision_makers` | Users allowed to decide approvals. |
| `audit_logs` | Central audit log (append-only). |
| `notification_logs` | In-app notifications. |
| `scheduled_job_state` | Scheduled job checkpoints. |

```mermaid
erDiagram
  approval_requests {
    bigint id PK
    int decision_actor_user_id FK
    int renewal_id FK
    int requester_user_id FK
    int subscription_id FK
    int subscription_id FK
    int subscription_term_id FK
    int subscription_term_id FK
  }
  approval_history {
    bigint id PK
    int actor_user_id FK
    bigint approval_request_id FK
  }
  approval_decision_makers {
    int user_id PK,FK
    int configured_by FK
  }
  audit_logs {
    bigint id PK
    int actor_user_id FK
    bigint approval_history_id FK
  }
  notification_logs {
    bigint id PK
    bigint approval_history_id FK
    int recipient_user_id FK
  }
  scheduled_job_state {
    varchar job_key PK
  }
  users ||--o{ approval_decision_makers : "configured_by"
  users ||--o| approval_decision_makers : "user_id"
  users ||--o{ approval_history : "actor_user_id"
  approval_requests ||--o{ approval_history : "approval_request_id"
  users |o--o{ approval_requests : "decision_actor_user_id"
  subscription_renewals |o--o{ approval_requests : "renewal_id"
  users ||--o{ approval_requests : "requester_user_id"
  subscriptions ||--o{ approval_requests : "subscription_id"
  subscription_terms ||--o{ approval_requests : "subscription_id"
  subscription_renewals |o--o{ approval_requests : "subscription_term_id"
  subscription_terms |o--o{ approval_requests : "subscription_term_id"
  users |o--o{ audit_logs : "actor_user_id"
  approval_history |o--o| audit_logs : "approval_history_id"
  approval_history |o--o{ notification_logs : "approval_history_id"
  users ||--o{ notification_logs : "recipient_user_id"
```

Linked tables from other areas: `users`, `subscription_renewals`, `subscriptions`, `subscription_terms`.

## Key relationships required by PRD §6

| PRD relationship | Implemented by |
| --- | --- |
| One vendor → many products | `products.vendor_id` |
| One vendor → many subscriptions | `subscriptions.vendor_id` (with `products(vendor_id, id)` so a subscription's product belongs to its vendor) |
| One product → many subscriptions | `subscriptions.product_id` |
| One subscription → many financial history records | `subscription_terms.subscription_id` → `subscription_financial_history.subscription_term_id` |
| One subscription → many license pools | `subscription_license_pools.subscription_id` |
| One license pool → many license allocations | `license_allocations.license_pool_id` |
| One employee → many historical license allocations | `license_allocations.employee_id` |
| One BUH → many divisions | `divisions.buh_id` |
| One division → many departments | `departments.division_id` |
| One department → many employees | `employees.department_id` |
