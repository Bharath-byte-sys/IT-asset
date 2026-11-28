# Phase 1 MySQL schema

This document records the original schema rollout. The 27 November 2026 audit documents the [current MySQL schema inventory](phase1-schema-inventory.md) and [verified relationships and safeguards](phase1-database-integrity.md).

Verified in `it_asset_management` on MySQL 8.0.46.

- 11 empty Phase 1 tables added, for 22 base tables in total.
- 11 primary keys, 23 foreign keys, 7 secondary unique indexes, 24 enforced checks, and 6 triggers.
- All Phase 1 migrations recorded by Knex. Zero files pending and the migration lock is clear.
- The original table definitions and application records matched before and after the migrations.
- Foreign-key enforcement was enabled. Verification used metadata and row counts, with zero source or probe rows inserted.

At the subscription schema rollout, Knex recorded `20261119000003_create_user_organization_scopes.cjs` as applied while its table was absent. The BUH Dashboard Phase 1 [forward reconciliation migration](../backend/database/migrations/20261125000001_reconcile_user_organization_scopes.cjs), batch 24, restored the table and preserved the original ledger entry. The BUH rollout provisioned two separately approved head grants.

## Applied migrations

| Batch | Migration | Table |
| --- | --- | --- |
| 13 | [20261123000001_create_vendors.cjs](../backend/database/migrations/20261123000001_create_vendors.cjs) | `vendors` |
| 14 | [20261123000002_create_vendor_contacts.cjs](../backend/database/migrations/20261123000002_create_vendor_contacts.cjs) | `vendor_contacts` |
| 15 | [20261123000003_create_product_categories.cjs](../backend/database/migrations/20261123000003_create_product_categories.cjs) | `product_categories` |
| 16 | [20261123000004_create_products.cjs](../backend/database/migrations/20261123000004_create_products.cjs) | `products` |
| 17 | [20261123000005_create_subscriptions.cjs](../backend/database/migrations/20261123000005_create_subscriptions.cjs) | `subscriptions` |
| 18 | [20261123000006_create_subscription_terms.cjs](../backend/database/migrations/20261123000006_create_subscription_terms.cjs) | `subscription_terms` |
| 19 | [20261123000007_create_subscription_financial_history.cjs](../backend/database/migrations/20261123000007_create_subscription_financial_history.cjs) | `subscription_financial_history` |
| 20 | [20261123000008_create_subscription_invoices.cjs](../backend/database/migrations/20261123000008_create_subscription_invoices.cjs) | `subscription_invoices` |
| 21 | [20261123000009_create_subscription_renewals.cjs](../backend/database/migrations/20261123000009_create_subscription_renewals.cjs) | `subscription_renewals` |
| 22 | [20261123000010_create_subscription_cost_allocation_rules.cjs](../backend/database/migrations/20261123000010_create_subscription_cost_allocation_rules.cjs) | `subscription_cost_allocation_rules` |
| 23 | [20261123000011_create_subscription_cost_allocations.cjs](../backend/database/migrations/20261123000011_create_subscription_cost_allocations.cjs) | `subscription_cost_allocations` |

## Columns and keys

Every Phase 1 table uses InnoDB, `utf8mb4_0900_as_ci`, and an auto-incrementing unsigned INT primary key named `id`. Check and trigger definitions are in the linked migrations.

### `vendors`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `vendor_code` | `varchar(50)` | Yes | — | — |
| `vendor_name` | `varchar(255)` | No | — | — |
| `vendor_category` | `varchar(100)` | Yes | — | — |
| `website` | `varchar(255)` | Yes | — | — |
| `status` | `varchar(20)` | No | `active` | — |
| `notes` | `text` | Yes | — | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Secondary unique indexes**

- `uq_vendors_normalized_name` on ``trim(`vendor_name`)``.
- `uq_vendors_vendor_code` on `vendor_code`.

**Enforced checks**

- `chk_vendors_name_nonblank`

### `vendor_contacts`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `vendor_id` | `int unsigned` | No | — | — |
| `contact_name` | `varchar(255)` | No | — | — |
| `contact_email` | `varchar(255)` | No | — | — |
| `contact_phone` | `varchar(30)` | Yes | — | — |
| `is_primary` | `tinyint(1)` | No | `0` | — |
| `status` | `varchar(20)` | No | `active` | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Foreign keys**

- `fk_vendor_contacts_vendor` maps `vendor_id` to `vendors` (`id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_vendor_contacts_email_nonblank`
- `chk_vendor_contacts_is_primary`
- `chk_vendor_contacts_name_nonblank`

### `product_categories`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `category_name` | `varchar(150)` | No | — | — |
| `description` | `text` | Yes | — | — |
| `status` | `varchar(20)` | No | `active` | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Secondary unique indexes**

- `uq_product_categories_category_name` on `category_name`.

**Enforced checks**

- `chk_product_categories_name_nonblank`

### `products`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `vendor_id` | `int unsigned` | No | — | — |
| `category_id` | `int unsigned` | No | — | — |
| `product_name` | `varchar(255)` | No | — | — |
| `description` | `text` | Yes | — | — |
| `product_website` | `varchar(255)` | Yes | — | — |
| `default_billing_type` | `varchar(30)` | Yes | — | — |
| `status` | `varchar(20)` | No | `active` | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Secondary unique indexes**

- `uq_products_vendor_id` on `vendor_id`, `id`.
- `uq_products_vendor_normalized_name` on `vendor_id`, ``trim(`product_name`)``.

**Foreign keys**

- `fk_products_category` maps `category_id` to `product_categories` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_products_vendor` maps `vendor_id` to `vendors` (`id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_products_name_nonblank`

### `subscriptions`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `subscription_reference_id` | `varchar(100)` | Yes | — | — |
| `subscription_name` | `varchar(255)` | No | — | — |
| `vendor_id` | `int unsigned` | No | — | — |
| `product_id` | `int unsigned` | No | — | — |
| `external_vendor_account_id` | `varchar(255)` | Yes | — | — |
| `description` | `text` | Yes | — | — |
| `owner_employee_id` | `int unsigned` | Yes | — | — |
| `responsible_it_manager_user_id` | `int unsigned` | Yes | — | — |
| `buh_id` | `int unsigned` | Yes | — | — |
| `division_id` | `int unsigned` | Yes | — | — |
| `department_id` | `int unsigned` | Yes | — | — |
| `pricing_model` | `varchar(30)` | Yes | — | — |
| `cost_attribution_method` | `varchar(40)` | Yes | — | — |
| `status` | `varchar(30)` | No | `draft` | — |
| `internal_notes` | `text` | Yes | — | — |
| `created_by` | `int unsigned` | Yes | — | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Secondary unique indexes**

- `uq_subscriptions_reference` on `subscription_reference_id`.

**Foreign keys**

- `fk_subscriptions_buh` maps `buh_id` to `buh_master` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_subscriptions_created_by` maps `created_by` to `users` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_subscriptions_department` maps `department_id` to `departments` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_subscriptions_division` maps `division_id` to `divisions` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_subscriptions_it_manager` maps `responsible_it_manager_user_id` to `users` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_subscriptions_owner` maps `owner_employee_id` to `employees` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_subscriptions_product` maps `product_id` to `products` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_subscriptions_vendor` maps `vendor_id` to `vendors` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_subscriptions_vendor_product` maps `vendor_id`, `product_id` to `products` (`vendor_id`, `id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_subscriptions_name_nonblank`
- `chk_subscriptions_status`

**Triggers**

- `trg_subscriptions_derive_scope` runs `BEFORE INSERT`.
- `trg_subscriptions_validate_update` runs `BEFORE UPDATE`.

### `subscription_terms`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `subscription_id` | `int unsigned` | No | — | — |
| `plan_name` | `varchar(255)` | Yes | — | — |
| `billing_cycle` | `varchar(30)` | No | — | — |
| `billing_start_date` | `date` | Yes | — | — |
| `start_date` | `date` | Yes | — | — |
| `end_date` | `date` | Yes | — | — |
| `renewal_date` | `date` | Yes | — | — |
| `auto_renewal` | `tinyint(1)` | No | `0` | — |
| `renewal_notice_days` | `int unsigned` | Yes | — | — |
| `status` | `varchar(30)` | No | `current` | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Secondary unique indexes**

- `uq_subscription_terms_current` on ``(case when (trim(`status`) = _utf8mb4\'current\') then `subscription_id` end)``.

**Foreign keys**

- `fk_subscription_terms_subscription` maps `subscription_id` to `subscriptions` (`id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_subscription_terms_auto_renewal`
- `chk_subscription_terms_billing_cycle`
- `chk_subscription_terms_date_order`
- `chk_subscription_terms_status_nonblank`

### `subscription_financial_history`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `subscription_term_id` | `int unsigned` | No | — | — |
| `currency` | `varchar(3)` | No | — | — |
| `unit_price` | `decimal(14,2)` | Yes | — | — |
| `quantity` | `int` | Yes | — | — |
| `discount_amount` | `decimal(14,2)` | Yes | — | — |
| `tax_percentage` | `decimal(7,4)` | Yes | — | — |
| `tax_amount` | `decimal(14,2)` | Yes | — | — |
| `total_amount` | `decimal(14,2)` | No | — | — |
| `monthly_equivalent` | `decimal(14,2)` | Yes | — | — |
| `effective_from` | `date` | No | — | — |
| `effective_to` | `date` | Yes | — | — |
| `change_reason` | `varchar(255)` | Yes | — | — |
| `changed_by` | `int unsigned` | Yes | — | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |

**Foreign keys**

- `fk_sub_fin_history_changed_by` maps `changed_by` to `users` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_sub_fin_history_term` maps `subscription_term_id` to `subscription_terms` (`id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_sub_fin_history_currency`
- `chk_sub_fin_history_dates`

**Triggers**

- `trg_sub_fin_history_preserve_delete` runs `BEFORE DELETE`.
- `trg_sub_fin_history_preserve_update` runs `BEFORE UPDATE`.

### `subscription_invoices`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `subscription_id` | `int unsigned` | No | — | — |
| `invoice_number` | `varchar(100)` | Yes | — | — |
| `invoice_date` | `date` | Yes | — | — |
| `currency` | `varchar(3)` | No | — | — |
| `invoice_amount` | `decimal(14,2)` | No | — | — |
| `payment_method` | `varchar(100)` | Yes | — | — |
| `payment_reference` | `varchar(255)` | Yes | — | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Foreign keys**

- `fk_sub_invoices_subscription` maps `subscription_id` to `subscriptions` (`id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_sub_invoices_currency`

### `subscription_renewals`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `subscription_term_id` | `int unsigned` | No | — | — |
| `renewal_date` | `date` | Yes | — | — |
| `renewal_status` | `varchar(30)` | No | — | — |
| `expected_renewal_cost` | `decimal(14,2)` | Yes | — | — |
| `renewal_currency` | `varchar(3)` | Yes | — | — |
| `remarks` | `text` | Yes | — | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Foreign keys**

- `fk_sub_renewals_term` maps `subscription_term_id` to `subscription_terms` (`id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_sub_renewals_currency`
- `chk_sub_renewals_status`

### `subscription_cost_allocation_rules`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `subscription_id` | `int unsigned` | No | — | — |
| `department_id` | `int unsigned` | Yes | — | — |
| `allocation_method` | `varchar(40)` | No | — | — |
| `allocation_percentage` | `decimal(7,4)` | Yes | — | — |
| `finance_classification` | `varchar(20)` | Yes | — | — |
| `effective_from` | `date` | No | — | — |
| `effective_to` | `date` | Yes | — | — |
| `created_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |
| `updated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED on update CURRENT_TIMESTAMP(3)` |

**Foreign keys**

- `fk_sub_cost_rules_department` maps `department_id` to `departments` (`id`). Delete `RESTRICT` and update `RESTRICT`.
- `fk_sub_cost_rules_subscription` maps `subscription_id` to `subscriptions` (`id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_sub_cost_rules_dates`
- `chk_sub_cost_rules_method`
- `chk_sub_cost_rules_percentage`

### `subscription_cost_allocations`

| Column | MySQL type | Nullable | Default | Attributes |
| --- | --- | --- | --- | --- |
| `id` | `int unsigned` | No | — | `auto_increment` |
| `subscription_id` | `int unsigned` | No | — | — |
| `period_month` | `date` | No | — | — |
| `buh_id` | `int unsigned` | Yes | — | — |
| `division_id` | `int unsigned` | Yes | — | — |
| `department_id` | `int unsigned` | Yes | — | — |
| `finance_classification` | `varchar(20)` | Yes | — | — |
| `allocation_basis` | `varchar(40)` | No | — | — |
| `amount` | `decimal(14,2)` | No | — | — |
| `is_locked` | `tinyint(1)` | No | `0` | — |
| `calculated_at` | `timestamp(3)` | No | `CURRENT_TIMESTAMP(3)` | `DEFAULT_GENERATED` |

**Foreign keys**

- `fk_sub_cost_alloc_buh` maps `buh_id` to `buh_master` (`id`). Delete `NO ACTION` and update `NO ACTION`.
- `fk_sub_cost_alloc_department` maps `department_id` to `departments` (`id`). Delete `NO ACTION` and update `NO ACTION`.
- `fk_sub_cost_alloc_division` maps `division_id` to `divisions` (`id`). Delete `NO ACTION` and update `NO ACTION`.
- `fk_sub_cost_alloc_subscription` maps `subscription_id` to `subscriptions` (`id`). Delete `RESTRICT` and update `RESTRICT`.

**Enforced checks**

- `chk_sub_cost_alloc_basis`
- `chk_sub_cost_alloc_locked`
- `chk_sub_cost_alloc_period`
- `chk_sub_cost_alloc_scope`

**Triggers**

- `trg_sub_cost_alloc_lock_delete` runs `BEFORE DELETE`.
- `trg_sub_cost_alloc_lock_update` runs `BEFORE UPDATE`.

Import sequencing, status transitions, and deferred relationships are documented in the [backend README](../backend/README.md#phase-1-vendor-product-and-subscription-schema).

## License management foundation

Verified in MySQL 8.0.46 on 25 November 2026. None of the four tables existed before the forward migrations. All four tables had zero rows after deployment.

Each table uses InnoDB and has an auto-incrementing primary key on `id`. The existing Vendor ? Product and Product ? Subscription relationships remain in use.

| Batch | Table | Foreign keys |
| --- | --- | --- |
| 25 | `license_types` | None |
| 26 | `subscription_license_pools` | `subscription_id` ? `subscriptions.id`, `license_type_id` ? `license_types.id` |
| 27 | `license_allocations` | (`license_pool_id`, `subscription_id`) ? `subscription_license_pools` (`id`, `subscription_id`), `employee_id` ? `employees.id`, `buh_id` ? `buh_master.id`, `division_id` ? `divisions.id`, `department_id` ? `departments.id`, `allocated_by_user_id` and `revoked_by_user_id` ? `users.id` |
| 28 | `license_allocation_history` | `license_allocation_id` ? `license_allocations.id`, `actor_user_id` ? `users.id` |

A subscription has one pool per license type. A pending or allocated assignment occupies a unique numbered seat within the purchased quantity. The pool lock serializes assignments with capacity changes. A pool cannot shrink below an occupied seat number, and one employee cannot hold two open exclusive assignments in the same subscription. Totals derive from purchased quantities and occupied assignments.

On insert, an allocation captures the employee?s BUH, division, and department IDs and labels. Assignment and organization snapshots are immutable. Revocation or expiry frees the slot while retaining the allocation. History rows are append-only. Allocation workflows will write history events when those workflows are implemented.

### `license_types`

[20261125000002_create_license_types.cjs](../backend/database/migrations/20261125000002_create_license_types.cjs)

| Column | MySQL type | Nullable | Attributes |
| --- | --- | --- | --- |
| `id` | `int unsigned` | No | Primary key, auto-increment |
| `code` | `varchar(50)` | No |  |
| `name` | `varchar(100)` | No |  |
| `description` | `text` | Yes |  |
| `is_exclusive` | `tinyint(1)` | No |  |
| `status` | `varchar(20)` | No |  |
| `created_at` | `timestamp(3)` | No |  |
| `updated_at` | `timestamp(3)` | No | Updated automatically |

### `subscription_license_pools`

[20261125000003_create_subscription_license_pools.cjs](../backend/database/migrations/20261125000003_create_subscription_license_pools.cjs)

| Column | MySQL type | Nullable | Attributes |
| --- | --- | --- | --- |
| `id` | `int unsigned` | No | Primary key, auto-increment |
| `subscription_id` | `int unsigned` | No |  |
| `license_type_id` | `int unsigned` | No |  |
| `purchased_quantity` | `int unsigned` | No |  |
| `created_at` | `timestamp(3)` | No |  |
| `updated_at` | `timestamp(3)` | No | Updated automatically |

### `license_allocations`

[20261125000004_create_license_allocations.cjs](../backend/database/migrations/20261125000004_create_license_allocations.cjs)

| Column | MySQL type | Nullable | Attributes |
| --- | --- | --- | --- |
| `id` | `int unsigned` | No | Primary key, auto-increment |
| `license_pool_id` | `int unsigned` | No |  |
| `subscription_id` | `int unsigned` | No |  |
| `employee_id` | `int unsigned` | No |  |
| `seat_number` | `int unsigned` | No |  |
| `is_exclusive` | `tinyint(1)` | No |  |
| `buh_id` | `int unsigned` | Yes |  |
| `division_id` | `int unsigned` | Yes |  |
| `department_id` | `int unsigned` | Yes |  |
| `buh_name` | `varchar(50)` | Yes |  |
| `division_name` | `varchar(150)` | Yes |  |
| `department_name` | `varchar(150)` | Yes |  |
| `allocated_at` | `datetime(3)` | No | UTC datetime default |
| `effective_date` | `date` | No |  |
| `expiry_date` | `date` | Yes |  |
| `revoked_at` | `datetime(3)` | Yes |  |
| `status` | `varchar(20)` | No |  |
| `allocated_by_user_id` | `int unsigned` | No |  |
| `revoked_by_user_id` | `int unsigned` | Yes |  |
| `active_seat_number` | `int unsigned` | Yes | Stored generated |
| `active_employee_id` | `int unsigned` | Yes | Stored generated |
| `exclusive_employee_id` | `int unsigned` | Yes | Stored generated |

### `license_allocation_history`

[20261125000005_create_license_allocation_history.cjs](../backend/database/migrations/20261125000005_create_license_allocation_history.cjs)

| Column | MySQL type | Nullable | Attributes |
| --- | --- | --- | --- |
| `id` | `int unsigned` | No | Primary key, auto-increment |
| `license_allocation_id` | `int unsigned` | No |  |
| `event_type` | `varchar(20)` | No |  |
| `actor_user_id` | `int unsigned` | Yes |  |
| `occurred_at` | `datetime(3)` | No | UTC datetime default |
| `remarks` | `varchar(500)` | Yes |  |

