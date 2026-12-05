# Phase 2 physical asset database

Source: *PRODUCT REQUIREMENT DOCUMENT2.docx* (Phase 2 – Physical Asset Management), §3, §5, §6 and §7.

## Stack decision

The PRD says PostgreSQL and Laravel. Phase 1 is **MySQL 8 with Node.js and Knex migrations**, and PRD §3 requires Phase 2 to reuse the Phase 1 users, roles, organization, employee and audit tables without duplicating them. Foreign keys only work inside one database, so Phase 2 is built as **MySQL Knex migrations in the same `it_asset_management` database**, following the Phase 1 conventions:

- InnoDB, `utf8mb4_0900_as_ci`, unsigned integer `id` keys.
- Named `fk_` / `chk_` / `uq_` / `idx_` constraints, all foreign keys `ON DELETE RESTRICT`.
- History tables that cannot be edited or deleted, enforced by triggers.
- A generated "open row" column with a unique key wherever a record must be single (the same pattern as `employee_organization_history.open_employee_id`).

## Migration files

All are in `backend/database/migrations/` and run in this order:

| File | Milestone | Tables |
| --- | --- | --- |
| `20261204000001_create_physical_asset_masters.cjs` | M3 | `asset_categories`, `manufacturers`, `asset_specification_attributes`, `asset_models`, `model_specifications`, `asset_locations`, `asset_accessories`, `depreciation_policies`, `asset_code_sequences` |
| `20261204000002_create_physical_asset_register.cjs` | M4 | `asset_procurements`, `asset_purchase_lines`, `physical_assets`, `asset_specifications`, `asset_cost_history`, `asset_status_history` |
| `20261204000003_create_asset_assignment_transfer_return.cjs` | M5, M6 | `asset_assignments`, `asset_assignment_items`, `asset_transfers`, `asset_transfer_history`, `employee_asset_clearances`, `asset_returns`, `asset_return_items`, `employee_asset_clearance_items` |
| `20261204000004_create_asset_warranty_maintenance.cjs` | M7, M8 | `asset_warranties`, `asset_amc_contracts`, `asset_amc_contract_assets`, `maintenance_requests`, `maintenance_history`, `maintenance_parts`, `maintenance_costs` |
| `20261204000005_create_asset_depreciation_disposal.cjs` | M9, M10 | `asset_depreciation_schedules`, `asset_depreciation_entries`, `asset_disposals`, `asset_disposal_approvals` |
| `20261204000006_create_asset_verification_documents_guards.cjs` | M10 | `asset_stocktakes`, `asset_stocktake_items`, `asset_reconciliation_results`, `asset_documents`, and the `physical_assets` lifecycle trigger |

That is 38 new tables. No Phase 1 table is altered.

## How Phase 2 connects to Phase 1

Phase 2 tables hold foreign keys **to** Phase 1 tables. No Phase 1 table points to a Phase 2 table, so Phase 1 keeps working unchanged.

| Phase 1 table | Phase 2 columns that reference it | Meaning |
| --- | --- | --- |
| `employees` | `physical_assets.custodian_employee_id`, `asset_assignments.employee_id`, `asset_transfers.from/to_employee_id`, `asset_returns.employee_id`, `employee_asset_clearances.employee_id`, `maintenance_requests.reported_by_employee_id`, `asset_stocktake_items.expected/found_employee_id` | Who holds, holds custody of, returned or reported the asset |
| `buh_master` | `physical_assets.buh_id`, `asset_assignments.buh_id`, `asset_transfers.from/to_buh_id`, `asset_stocktakes.scope_buh_id` | BUK ownership (the PRD's "buk_master" is Phase 1 `buh_master`) |
| `divisions` | `*.division_id`, `asset_transfers.from/to_division_id` | Division ownership |
| `departments` | `*.department_id`, `asset_transfers.from/to_department_id` | Department ownership |
| `cost_centers` | `physical_assets.(cost_center_id, department_id)`, `asset_transfers.from/to_cost_center_id` | Cost attribution. The composite key ensures the cost center belongs to the asset's department |
| `vendors` | `asset_procurements.vendor_id`, `physical_assets.vendor_id`, `asset_warranties.provider_vendor_id`, `asset_amc_contracts.vendor_id`, `maintenance_requests.service_provider_vendor_id`, `maintenance_costs.vendor_id` | One supplier master for software and hardware |
| `users` | every `*_by_user_id`, `created_by`, `approver_user_id`, `assigned_technician_user_id` | The logged-in actor (IT Admin or IT Manager) |
| `employee_organization_history` | not referenced. `asset_assignments` copies the same snapshot (BUH/division/department id and name) at assignment time | History survives later reorganizations |
| `user_organization_scopes` | used in queries, not as a foreign key | Business heads see only assets whose `buh_id` / `division_id` / `department_id` match their granted scopes |
| `audit_logs` | written by the API with `module = 'physical_assets'` | One audit trail for both phases |
| `roles`, `permissions`, `role_permissions` | new permission rows only (see below) | Phase 2 access control |

Ownership is entered at department level. As with Phase 1 `subscriptions`, a trigger then fills in `division_id` and `buh_id` from `departments` → `divisions`, so an asset can never show a department in one BUK and a BUK of another.

### Example joins

Asset register (PRD Report 1):

```sql
SELECT a.asset_code, c.category_name, m.manufacturer_name, md.model_name, a.serial_number,
       a.purchase_date, a.purchase_cost, a.status,
       e.employee_code, e.full_name AS assigned_employee,
       d.department_name, v.division_name, COALESCE(b.buh_name, b.buh_code) AS buk
FROM physical_assets a
JOIN asset_categories c ON c.id = a.category_id
JOIN manufacturers m ON m.id = a.manufacturer_id
JOIN asset_models md ON md.id = a.model_id
LEFT JOIN asset_assignments aa ON aa.open_asset_id = a.id          -- the current holder
LEFT JOIN employees e ON e.id = aa.employee_id                    -- Phase 1
LEFT JOIN departments d ON d.id = a.department_id                 -- Phase 1
LEFT JOIN divisions v ON v.id = a.division_id                     -- Phase 1
LEFT JOIN buh_master b ON b.id = a.buh_id;                        -- Phase 1
```

Business head scope (PRD §4.3, §5.16):

```sql
SELECT a.* FROM physical_assets a
WHERE EXISTS (
  SELECT 1 FROM user_organization_scopes s
  WHERE s.user_id = :currentUserId
    AND (s.buh_id = a.buh_id OR s.division_id = a.division_id OR s.department_id = a.department_id)
);
```

Outstanding assets at employee exit (PRD §5.10), using the Phase 1 `employees.exit_date`:

```sql
SELECT e.employee_code, e.full_name, a.asset_code, a.serial_number, aa.assigned_at
FROM employees e
JOIN asset_assignments aa ON aa.employee_id = e.id AND aa.status = 'active'
JOIN physical_assets a ON a.id = aa.asset_id
WHERE e.id = :employeeId;
```

## Entity relationships

```mermaid
erDiagram
  employees ||--o{ asset_assignments : holds
  buh_master ||--o{ divisions : owns
  divisions ||--o{ departments : owns
  departments ||--o{ cost_centers : has
  departments ||--o{ physical_assets : owns
  cost_centers ||--o{ physical_assets : charged_to
  vendors ||--o{ asset_procurements : supplies
  vendors ||--o{ asset_amc_contracts : services
  users ||--o{ physical_assets : registers

  asset_categories ||--o{ asset_models : groups
  manufacturers ||--o{ asset_models : makes
  asset_models ||--o{ physical_assets : "is model of"
  asset_categories ||--o{ asset_specification_attributes : defines
  asset_procurements ||--o{ asset_purchase_lines : contains
  asset_purchase_lines ||--o{ physical_assets : "source of"
  asset_locations ||--o{ physical_assets : located_at

  physical_assets ||--o{ asset_assignments : "assigned via"
  asset_assignments ||--o{ asset_assignment_items : issues
  physical_assets ||--o{ asset_transfers : moves
  asset_assignments ||--o{ asset_returns : "closed by"
  employee_asset_clearances ||--o{ employee_asset_clearance_items : checklist
  physical_assets ||--o{ asset_warranties : covered_by
  asset_amc_contracts ||--o{ asset_amc_contract_assets : covers
  physical_assets ||--o{ maintenance_requests : repaired_in
  maintenance_requests ||--o{ maintenance_costs : costs
  physical_assets ||--o{ asset_depreciation_schedules : depreciates
  asset_depreciation_schedules ||--o{ asset_depreciation_entries : periods
  physical_assets ||--o| asset_disposals : "disposed by"
  asset_disposals ||--o{ asset_disposal_approvals : approvals
  asset_stocktakes ||--o{ asset_stocktake_items : verifies
```

## Where this differs from the PRD's recommended entity list

PRD §6 asks the developer to evaluate normalization. These are the changes:

| PRD entity | Decision | Reason |
| --- | --- | --- |
| `asset_statuses` | Fixed list in a `CHECK` constraint, with transitions enforced by a trigger | Statuses drive rules (only `available` can be assigned, `disposed` needs approval). A user-editable table would let those rules break |
| `model_specifications` / `asset_specifications` | Kept, plus a new `asset_specification_attributes` table | Lets each category define its own fields (PRD §5.4) instead of fixed processor/RAM/screen columns |
| `asset_transfer_history` | Kept as the transfer status log (requested → approved → completed) | `asset_transfers` already holds every movement; the history table records the workflow |
| `asset_amc_contracts` | Plus `asset_amc_contract_assets` | One AMC contract covers many assets |
| *(not listed)* `asset_status_history` | Added | Supports "assets by status" on past dates and lifecycle audit (PRD §5.13) |
| *(not listed)* `employee_asset_clearances`, `employee_asset_clearance_items` | Added | Exit checklist and clearance-with-exception (PRD §5.10) |
| *(not listed)* `asset_code_sequences` | Added | Generates Asset IDs that are never reused (PRD §5.6) |
| `asset_disposal_approvals` | Separate table, not Phase 1 `approval_requests` | Phase 1 `approval_requests.request_type` only allows `subscription` and `renewal` and requires a `subscription_id`. Reusing it would mean altering a Phase 1 table. If one approval inbox is wanted later, extend that table in a separate migration |
| `audit_logs` | Reused from Phase 1 | No duplicate audit table (PRD §3) |
| `users`, `roles`, `permissions`, `buk_master`, `divisions`, `departments`, `employees`, `employee_organization_history` | Reused from Phase 1 | PRD §3 |

## Rules the database enforces

| PRD rule | How |
| --- | --- |
| Unique Asset ID, never reused | `uq_physical_assets_code`, a sequence that only moves forward, and assets cannot be deleted |
| Duplicate serial number detection | `uq_physical_assets_serial` on manufacturer + upper-cased, trimmed serial |
| A model is not an asset | `physical_assets.(model_id, manufacturer_id)` and `(model_id, category_id)` composite foreign keys |
| One employee per asset at a time | `asset_assignments.open_asset_id` unique |
| Only available assets can be assigned; under-repair assets cannot | `trg_asset_assignments_before_insert` |
| Assign only to active, non-exited employees | Same trigger, which reads Phase 1 `employees.is_active` and `exit_date` |
| Organization captured at assignment time | Same trigger copies the employee's department, division and BUH |
| Cannot mark available without a return | `trg_physical_assets_before_update` refuses a status change while an assignment is open |
| Valid status transitions; never Assigned → Disposed | `trg_physical_assets_before_update` |
| Disposal approval cannot be bypassed | Disposal moves to `approved` only when every approval level is approved, and an asset moves to `disposed` only with an approved disposal |
| Storage devices need data sanitization | `chk_asset_disposals_completion` |
| Employee not cleared while assets are outstanding | `trg_employee_asset_clearances_before_update`; an exception needs a reason and an approver |
| Posted purchase history cannot be altered | Posted procurement and its lines are locked; corrections go to `asset_cost_history` |
| Complete history | Assignment, transfer, return, maintenance, status, cost, depreciation and disposal records cannot be deleted; closed ones cannot be edited |

## Rules the API must still implement

- **Asset ID:** lock `asset_code_sequences` with `SELECT … FOR UPDATE`, increment it and build `IT-000123`, all in the registration transaction.
- **Transaction order for assignment:** insert into `asset_assignments`, then set `physical_assets.status = 'assigned'`, in one transaction.
- **Transaction order for transfer:** close the old assignment (`status = 'transferred'`), insert the new one with `source_transfer_id`, then complete the transfer, in one transaction.
- **Return:** insert into `asset_returns` and close the assignment, then move the asset to the return outcome.
- **Status history context:** before status changes, set `@app_user_id` (and optionally `@asset_status_reason` or `@maintenance_remarks`) on the connection. The triggers record them in the history tables.
- **Depreciation calculation** (straight line and written-down value) and writing `asset_depreciation_entries`. Net book value is the latest posted `closing_book_value`.
- **Scope filtering** with `user_organization_scopes` on every business-head query (PRD §4.3: "enforced at the backend").
- **Audit:** write `audit_logs` rows with `module = 'physical_assets'` for create, edit, assign, transfer, return, dispose and so on.

## Transfer and disposal approval workflow (implemented 2026-12-05)

The API in `backend/src/modules/physical-assets/physical-asset-approval.js` uses the existing tables. No table changed.
The one approved addition is the `physical-assets.dispose` permission row (migration `20261207000001`), granted to Admin and
IT Manager, so an IT Manager can request a disposal that a configured IT Admin approves.

| Endpoint | Guard | Effect |
| --- | --- | --- |
| `GET /physical-assets/approval-overview` | `physical-assets.view` | Whether transfer and disposal approvers are configured, and whether the caller is one |
| `GET`/`PUT /physical-assets/approval-settings` | Admin + `settings.manage` | Configure approvers in `app_settings` key `physical_asset_approvals`, using a revision check. Changes are audited (`settings` / `physical_asset_approvers_updated`) |
| `GET`/`POST /physical-assets/transfers` | view / `physical-assets.assign` | List requests or submit one (`requested`) |
| `POST /physical-assets/transfers/:id/approve`, `/reject` | view + configured approver | A due approved transfer is completed in the same transaction. A rejection needs a reason |
| `POST /physical-assets/transfers/:id/complete`, `/cancel` | `physical-assets.assign` | Complete a future-dated approved transfer once it is due, or cancel (requester or Admin) |
| `GET`/`POST /physical-assets/disposals` | view / `physical-assets.dispose` | List requests or submit one (`requested` → `pending_approval`) |
| `POST /physical-assets/disposals/:id/approve`, `/reject` | view + configured approver | Writes `asset_disposal_approvals` level 1, then the status |
| `POST /physical-assets/disposals/:id/complete`, `/cancel` | `physical-assets.dispose` | Completion needs the Finance-confirmed book value and, when required, sanitization. The asset then moves `retired` → `disposed` |

Approval authority:

- Neither PRD names the approver, so nobody can approve until an IT Admin configures approvers.
- Only active IT Admin accounts can be configured. Business Users are never eligible (PRD §4.3).
- The requester can never decide their own request.
- A request is refused at submission when no configured approver other than the requester exists.

Custody, location and ownership change only on completion:

- On completion, the old assignment closes as `transferred` and a new one is created with `source_transfer_id`. Accessories are copied and the sample/test class is inherited.
- Location and owning department/cost center are updated on the asset.

Tests:

- `backend/tests/physical-asset-approvals-mysql.test.js`: opt in with `PHYSICAL_ASSET_APPROVALS_MYSQL_TEST=1`.
- `frontend/tests/physical-asset-approvals.test.jsx`.

## Financial values (PRD §7)

| Value | Source |
| --- | --- |
| Purchase cost | `physical_assets.purchase_cost` |
| Tax amount | `physical_assets.tax_amount` |
| Capitalized cost | `physical_assets.capitalized_cost`, with changes in `asset_cost_history` |
| Depreciation / accumulated depreciation | `asset_depreciation_entries` |
| Current net book value | Latest posted `asset_depreciation_entries.closing_book_value` |
| Repair and maintenance cost | `SUM(maintenance_costs.amount)` |
| Disposal value | `asset_disposals.sale_value`, minus `disposal_charges`; `gain_loss` is computed |
| Total cost of ownership | Capitalized cost + maintenance cost + AMC allocation − disposal value |

## Permissions to add

Add these as new rows in the Phase 1 `permissions` table and grant them through `role_permissions`. Following the Phase 1 seeds, add a seed file for them; the migrations do not create any.

| Permission code | Admin | IT Manager | Business head |
| --- | --- | --- | --- |
| `physical_assets.view` | ✓ | ✓ | — |
| `physical_assets.masters.manage` | ✓ | — | — |
| `physical_assets.register` | ✓ | if authorized | — |
| `physical_assets.assign`, `.transfer`, `.return` | ✓ | ✓ | — |
| `physical_assets.maintenance.manage` | ✓ | ✓ | — |
| `physical_assets.warranty.manage` | ✓ | view only | — |
| `physical_assets.depreciation.manage` | ✓ | — | — |
| `physical_assets.disposal.request` / `.approve` | ✓ | request only | — |
| `physical_assets.finance.view` | ✓ | ✓ | — |
| `dashboard.physical_assets.business.view` | — | — | ✓ (scoped) |

## Running the migrations

From `backend/`, after taking a backup:

```bash
npx knex migrate:status --knexfile knexfile.cjs
npx knex migrate:latest --knexfile knexfile.cjs
```

Rollback (`npx knex migrate:rollback`) refuses to drop a table that contains records.
