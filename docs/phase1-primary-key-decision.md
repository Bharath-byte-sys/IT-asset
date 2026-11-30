# Primary key types: decision record

Written for: the project reviewer and future developers. Status: proposed for approval, 30 November 2026.

## Requirement

PRD §6, "Mandatory database considerations": *Use UUID or bigint primary keys consistently.*

The [29 November audit](phase1-complete-audit-2026-11-29.md) rated this item **FAIL** (DAT04 / PRD-DB04), because the schema mixes integer sizes.

## Current schema

Measured on the live `it_asset_management` schema on 30 November 2026 (39 application tables):

| Key type | Tables | Used for |
| --- | ---: | --- |
| `INT UNSIGNED` surrogate `id` | 28 | Master and transaction records: organization, users, vendors, products, subscriptions, terms, financial periods, pools, allocations, cost allocation. |
| `BIGINT UNSIGNED` surrogate `id` | 7 | Append-only, high-volume logs: `audit_logs`, `approval_requests`, `approval_history`, `notification_logs`, `subscription_documents`, `subscription_financial_adjustments`, `license_pool_capacity_history`. |
| Composite or natural key | 4 | `role_permissions (role_id, permission_id)`, `approval_decision_makers (user_id)`, `app_settings (setting_key)`, `scheduled_job_state (job_key)`. |

Every table has a primary key, and every foreign key column has exactly the same type as the key it references. No UUIDs are used.

## Decision

Keep **typed auto-increment integer keys**, and record this as an approved exception to the literal wording of PRD §6:

1. **The PRD's intent is met.** The PRD offers UUID *or* bigint to get stable, non-reused, efficiently indexed surrogate keys. Auto-increment integers meet all three, and foreign keys keep them consistent within each relationship.
2. **`INT UNSIGNED` has ample headroom.** It holds up to 4,294,967,295 rows per table. The PRD's scale target is 10,000 allocations and 1,000 subscriptions (§10). The live schema holds 133 allocations and 54 subscriptions.
3. **`BIGINT` is used where growth is unbounded.** Append-only logs grow with every action and are never deleted, so they already use `BIGINT`.
4. **Natural keys are deliberate.** Join tables and settings are identified by their natural key, and adding a surrogate key would add nothing.
5. **Changing it is high-risk for no functional gain.** Widening 28 keys means rewriting 109 foreign keys, about 50 triggers and their stored routines, and every migration's rollback, with full data migration. Any mistake could break referential integrity in financial history.

## Rule for new tables

- Use `INT UNSIGNED AUTO_INCREMENT` for master and transaction tables.
- Use `BIGINT UNSIGNED AUTO_INCREMENT` for append-only logs and histories that grow with every action.
- Declare each foreign key with exactly the referenced key's type.
- Phase 2 (physical assets) follows the same rule. `physical_assets` and assignment tables use `INT UNSIGNED`. Event and depreciation histories use `BIGINT UNSIGNED`.

## If the exception is not approved

Plan a separate, tested migration that widens all surrogate keys and their foreign keys to `BIGINT UNSIGNED` in a maintenance window:

- Take a full backup.
- Drop and recreate the foreign keys and triggers.
- Run the complete isolated MySQL test suite before and after.

Expect several days of work, including verification.

## Approval

| Role | Name | Decision | Date |
| --- | --- | --- | --- |
| Project reviewer | | | |
