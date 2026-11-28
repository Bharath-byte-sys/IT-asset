# Phase 1 MySQL schema inventory

Captured read-only from `information_schema` for the 38-table `it_asset_management` baseline on 27 November 2026, before the three contract migrations. The [main development integration](phase1-main-development-integration.md) lists the two new tables, lifecycle column, added indexes, constraints and ten new foreign keys confirmed on main. All tables use InnoDB. Names with no explicit referential action use MySQL `NO ACTION`. Index columns appear in index order. Generated columns are marked `GENERATED` and nullable columns are marked `NULL`.

See the [Phase 1 database integrity report](phase1-database-integrity.md) for the ER diagrams, data checks and transaction safeguards.

## `app_settings`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `setting_key` | `varchar(80)` | Required |
| `setting_value` | `json` | Required |
| `revision` | `int unsigned` | Required |
| `updated_by` | `int unsigned` | Required |
| `updated_at` | `datetime(3)` | Required |

- Index `fk_app_settings_actor` on `updated_by`.
- Primary key on `setting_key`.
- Foreign key `fk_app_settings_actor` links `updated_by` to `users` (`id`).

## `approval_decision_makers`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `user_id` | `int unsigned` | Required |
| `configured_by` | `int unsigned` | Required |
| `configured_at` | `datetime(3)` | Required |

- Index `fk_approval_maker_configurer` on `configured_by`.
- Primary key on `user_id`.
- Foreign key `fk_approval_maker_configurer` links `configured_by` to `users` (`id`).
- Foreign key `fk_approval_maker_user` links `user_id` to `users` (`id`).

## `approval_history`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `bigint unsigned` | AUTO_INCREMENT |
| `approval_request_id` | `bigint unsigned` | Required |
| `actor_user_id` | `int unsigned` | Required |
| `occurred_at` | `datetime(3)` | Required |
| `remarks` | `varchar(255)` | NULL |
| `action` | `enum('submitted','resubmitted','approved','rejected','returned','withdrawn')` | Required |
| `previous_status` | `enum('pending','approved','rejected','returned','withdrawn')` | NULL |
| `new_status` | `enum('pending','approved','rejected','returned','withdrawn')` | Required |

- Index `fk_approval_history_actor` on `actor_user_id`.
- Primary key on `id`.
- Unique index `uq_approval_history_state` on `approval_request_id`, `new_status`.
- Foreign key `fk_approval_history_actor` links `actor_user_id` to `users` (`id`).
- Foreign key `fk_approval_history_request` links `approval_request_id` to `approval_requests` (`id`).
- Enforced checks `chk_approval_history_action`.
- Triggers `trg_approval_history_delete` (`BEFORE DELETE`), `trg_approval_history_match` (`BEFORE INSERT`), `trg_approval_history_update` (`BEFORE UPDATE`).

## `approval_requests`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `bigint unsigned` | AUTO_INCREMENT |
| `request_type` | `enum('subscription','renewal')` | Required |
| `subscription_id` | `int unsigned` | Required |
| `renewal_id` | `int unsigned` | NULL |
| `subscription_term_id` | `int unsigned` | NULL |
| `requester_user_id` | `int unsigned` | Required |
| `submitted_at` | `datetime(3)` | Required |
| `status` | `enum('pending','approved','rejected','returned','withdrawn')` | Required |
| `decision_actor_user_id` | `int unsigned` | NULL |
| `decision_at` | `datetime(3)` | NULL |
| `remarks` | `varchar(255)` | NULL |
| `requested_amount` | `decimal(18,2)` | Required |
| `currency` | `char(3)` | Required |
| `policy_revision` | `int unsigned` | Required |
| `snapshot` | `json` | Required |
| `pending_target` | `int unsigned` | NULL, STORED GENERATED |

- Index `fk_approval_request_decision_actor` on `decision_actor_user_id`.
- Index `fk_approval_request_renewal_term` on `renewal_id`, `subscription_term_id`.
- Index `fk_approval_request_term_subscription` on `subscription_term_id`, `subscription_id`.
- Index `idx_approval_request_queue` on `status`, `submitted_at`, `id`.
- Index `idx_approval_request_renewal` on `renewal_id`, `request_type`, `status`, `id`.
- Index `idx_approval_request_requester` on `requester_user_id`, `submitted_at`, `id`.
- Index `idx_approval_request_subscription` on `subscription_id`, `request_type`, `status`, `id`.
- Primary key on `id`.
- Unique index `uq_approval_pending_target` on `request_type`, `pending_target`.
- Foreign key `fk_approval_request_decision_actor` links `decision_actor_user_id` to `users` (`id`).
- Foreign key `fk_approval_request_renewal_term` links `renewal_id`, `subscription_term_id` to `subscription_renewals` (`id`, `subscription_term_id`).
- Foreign key `fk_approval_request_requester` links `requester_user_id` to `users` (`id`).
- Foreign key `fk_approval_request_subscription` links `subscription_id` to `subscriptions` (`id`).
- Foreign key `fk_approval_request_term_subscription` links `subscription_term_id`, `subscription_id` to `subscription_terms` (`id`, `subscription_id`).
- Enforced checks `chk_approval_request_amount`, `chk_approval_request_state`, `chk_approval_request_target`.
- Triggers `trg_approval_request_delete` (`BEFORE DELETE`), `trg_approval_request_insert` (`BEFORE INSERT`), `trg_approval_request_transition` (`BEFORE UPDATE`).

## `audit_logs`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `bigint unsigned` | AUTO_INCREMENT |
| `actor_user_id` | `int unsigned` | NULL |
| `module` | `varchar(80)` | Required |
| `action` | `varchar(80)` | Required |
| `record_id` | `bigint unsigned` | NULL |
| `previous_values` | `json` | NULL |
| `new_values` | `json` | NULL |
| `occurred_at` | `datetime(3)` | Required |
| `ip_address` | `varchar(45)` | NULL |
| `remarks` | `varchar(255)` | NULL |
| `approval_history_id` | `bigint unsigned` | NULL |

- Index `idx_audit_actor_occurred` on `actor_user_id`, `occurred_at`, `id`.
- Index `idx_audit_module_action` on `module`, `action`, `occurred_at`, `id`.
- Index `idx_audit_occurred` on `occurred_at`, `id`.
- Index `idx_audit_record` on `module`, `record_id`, `occurred_at`, `id`.
- Primary key on `id`.
- Unique index `uq_audit_approval_event` on `approval_history_id`.
- Foreign key `fk_audit_logs_actor` links `actor_user_id` to `users` (`id`).
- Foreign key `fk_audit_logs_approval_event` links `approval_history_id` to `approval_history` (`id`).
- Triggers `trg_audit_logs_delete` (`BEFORE DELETE`), `trg_audit_logs_update` (`BEFORE UPDATE`).

## `buh_master`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `buh_code` | `varchar(50)` | Required |
| `head_employee_id` | `int unsigned` | NULL |
| `status` | `varchar(8)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Index `idx_buh_master_head_employee_id` on `head_employee_id`.
- Primary key on `id`.
- Unique index `uq_buh_master_code` on `buh_code`.
- Foreign key `fk_buh_master_head_employee` links `head_employee_id` to `employees` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_buh_master_code_nonblank`, `chk_buh_master_status`.

## `cost_centers`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `department_id` | `int unsigned` | Required |
| `cost_center_code` | `varchar(50)` | Required |
| `cost_center_name` | `varchar(150)` | Required |
| `status` | `varchar(8)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Primary key on `id`.
- Unique index `uq_cost_centers_code` on expression `trim(cost_center_code)`.
- Unique index `uq_cost_centers_department_name` on `department_id`, expression `trim(cost_center_name)`.
- Unique index `uq_cost_centers_id_department` on `id`, `department_id`.
- Foreign key `fk_cost_centers_department` links `department_id` to `departments` (`id`).
- Enforced checks `chk_cost_centers_nonblank`, `chk_cost_centers_status`.

## `departments`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `department_name` | `varchar(150)` | Required |
| `division_id` | `int unsigned` | NULL |
| `status` | `enum('active','inactive')` | Required |

- Primary key on `id`.
- Unique index `uq_departments_division_name` on `division_id`, `department_name`.
- Foreign key `fk_departments_division` links `division_id` to `divisions` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.

## `divisions`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `division_name` | `varchar(150)` | Required |
| `buh_id` | `int unsigned` | NULL |

- Index `idx_divisions_buh_id` on `buh_id`.
- Primary key on `id`.
- Unique index `uq_divisions_division_name` on `division_name`.
- Foreign key `fk_divisions_buh` links `buh_id` to `buh_master` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.

## `employee_master_audit_events`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `employee_id` | `int unsigned` | Required |
| `actor_user_id` | `int unsigned` | Required |
| `event_type` | `enum('created','imported','edited','deactivated','activated')` | Required |
| `reason` | `varchar(400)` | NULL |
| `recorded_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Index `fk_employee_master_audit_actor` on `actor_user_id`.
- Index `idx_employee_master_audit_employee` on `employee_id`, `recorded_at`, `id`.
- Primary key on `id`.
- Foreign key `fk_employee_master_audit_actor` links `actor_user_id` to `users` (`id`).
- Foreign key `fk_employee_master_audit_employee` links `employee_id` to `employees` (`id`).
- Enforced checks `chk_employee_master_audit_reason`.
- Triggers `trg_employee_master_audit_delete` (`BEFORE DELETE`), `trg_employee_master_audit_update` (`BEFORE UPDATE`).

## `employee_organization_history`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `employee_id` | `int unsigned` | Required |
| `buh_id` | `int unsigned` | NULL |
| `division_id` | `int unsigned` | NULL |
| `department_id` | `int unsigned` | NULL |
| `buh_label` | `varchar(200)` | NULL |
| `division_name` | `varchar(150)` | NULL |
| `department_name` | `varchar(150)` | NULL |
| `effective_from` | `date` | Required |
| `effective_to` | `date` | NULL |
| `source` | `varchar(10)` | Required |
| `reason` | `varchar(400)` | NULL |
| `actor_user_id` | `int unsigned` | NULL |
| `recorded_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `open_employee_id` | `int unsigned` | NULL, STORED GENERATED |

- Index `fk_employee_org_history_actor` on `actor_user_id`.
- Index `fk_employee_org_history_buh` on `buh_id`.
- Index `fk_employee_org_history_department` on `department_id`.
- Index `fk_employee_org_history_division` on `division_id`.
- Index `idx_employee_org_history_end` on `employee_id`, `effective_to`, `id`.
- Index `idx_employee_org_history_start` on `employee_id`, `effective_from`, `id`.
- Primary key on `id`.
- Unique index `uq_employee_org_history_open` on `open_employee_id`.
- Foreign key `fk_employee_org_history_actor` links `actor_user_id` to `users` (`id`).
- Foreign key `fk_employee_org_history_buh` links `buh_id` to `buh_master` (`id`).
- Foreign key `fk_employee_org_history_department` links `department_id` to `departments` (`id`).
- Foreign key `fk_employee_org_history_division` links `division_id` to `divisions` (`id`).
- Foreign key `fk_employee_org_history_employee` links `employee_id` to `employees` (`id`).
- Enforced checks `chk_employee_org_history_dates`, `chk_employee_org_history_master_source`, `chk_employee_org_history_snapshots`.
- Triggers `trg_employee_org_history_close_only` (`BEFORE UPDATE`), `trg_employee_org_history_master_append` (`BEFORE INSERT`), `trg_employee_org_history_no_delete` (`BEFORE DELETE`).

## `employees`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `employee_code` | `varchar(40)` | Required |
| `full_name` | `varchar(200)` | Required |
| `work_email` | `varchar(254)` | Required |
| `is_active` | `tinyint(1)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `department_id` | `int unsigned` | NULL |
| `exit_date` | `date` | NULL |
| `exit_remarks` | `varchar(400)` | NULL |
| `exited_by_user_id` | `int unsigned` | NULL |
| `designation` | `varchar(150)` | NULL |
| `reporting_manager_employee_id` | `int unsigned` | NULL |

- Index `idx_employees_department_id` on `department_id`.
- Index `idx_employees_exit_date` on `exit_date`, `id`.
- Index `idx_employees_exited_by` on `exited_by_user_id`.
- Index `idx_employees_reporting_manager` on `reporting_manager_employee_id`.
- Primary key on `id`.
- Unique index `uq_employees_employee_code` on `employee_code`.
- Unique index `uq_employees_work_email` on `work_email`.
- Foreign key `fk_employees_department` links `department_id` to `departments` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_employees_exited_by` links `exited_by_user_id` to `users` (`id`).
- Foreign key `fk_employees_reporting_manager` links `reporting_manager_employee_id` to `employees` (`id`).
- Enforced checks `chk_employees_exit_details`.

## `knex_migrations`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `name` | `varchar(255)` | NULL |
| `batch` | `int` | NULL |
| `migration_time` | `timestamp` | NULL |

- Primary key on `id`.

## `knex_migrations_lock`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `index` | `int unsigned` | AUTO_INCREMENT |
| `is_locked` | `int` | NULL |

- Primary key on `index`.

## `license_allocation_history`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `license_allocation_id` | `int unsigned` | Required |
| `event_type` | `varchar(20)` | Required |
| `actor_user_id` | `int unsigned` | NULL |
| `occurred_at` | `datetime(3)` | VIRTUAL GENERATED |
| `remarks` | `varchar(500)` | NULL |
| `previous_status` | `varchar(20)` | NULL |
| `new_status` | `varchar(20)` | NULL |
| `related_allocation_id` | `int unsigned` | NULL |

- Index `idx_license_allocation_history_actor` on `actor_user_id`.
- Index `idx_license_allocation_history_timeline` on `license_allocation_id`, `occurred_at`, `id`.
- Index `idx_license_history_related` on `related_allocation_id`.
- Primary key on `id`.
- Foreign key `fk_license_allocation_history_actor` links `actor_user_id` to `users` (`id`).
- Foreign key `fk_license_allocation_history_allocation` links `license_allocation_id` to `license_allocations` (`id`).
- Foreign key `fk_license_history_related` links `related_allocation_id` to `license_allocations` (`id`).
- Enforced checks `chk_license_allocation_history_actor`, `chk_license_allocation_history_event`, `chk_license_history_transition`.
- Triggers `trg_license_allocation_history_demo_actor` (`BEFORE INSERT`), `trg_license_allocation_history_no_delete` (`BEFORE DELETE`), `trg_license_allocation_history_no_update` (`BEFORE UPDATE`).

## `license_allocations`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `license_pool_id` | `int unsigned` | Required |
| `subscription_id` | `int unsigned` | Required |
| `employee_id` | `int unsigned` | Required |
| `seat_number` | `int unsigned` | Required |
| `is_exclusive` | `tinyint(1)` | Required |
| `buh_id` | `int unsigned` | NULL |
| `division_id` | `int unsigned` | NULL |
| `department_id` | `int unsigned` | NULL |
| `buh_name` | `varchar(50)` | NULL |
| `division_name` | `varchar(150)` | NULL |
| `department_name` | `varchar(150)` | NULL |
| `allocated_at` | `datetime(3)` | VIRTUAL GENERATED |
| `effective_date` | `date` | Required |
| `expiry_date` | `date` | NULL |
| `revoked_at` | `datetime(3)` | NULL |
| `status` | `varchar(20)` | Required |
| `allocated_by_user_id` | `int unsigned` | NULL |
| `revoked_by_user_id` | `int unsigned` | NULL |
| `active_seat_number` | `int unsigned` | NULL, STORED GENERATED |
| `active_employee_id` | `int unsigned` | NULL, STORED GENERATED |
| `exclusive_employee_id` | `int unsigned` | NULL, STORED GENERATED |
| `notes` | `varchar(500)` | NULL |
| `pending_deallocation` | `tinyint(1)` | Required |

- Index `idx_license_allocations_allocated_by` on `allocated_by_user_id`.
- Index `idx_license_allocations_buh` on `buh_id`.
- Index `idx_license_allocations_deallocation` on `pending_deallocation`, `employee_id`, `license_pool_id`, `id`.
- Index `idx_license_allocations_department` on `department_id`.
- Index `idx_license_allocations_division` on `division_id`.
- Index `idx_license_allocations_effective` on `status`, `effective_date`, `id`.
- Index `idx_license_allocations_employee` on `employee_id`.
- Index `idx_license_allocations_expiry` on `status`, `expiry_date`, `id`.
- Index `idx_license_allocations_pool_subscription` on `license_pool_id`, `subscription_id`.
- Index `idx_license_allocations_revoked_by` on `revoked_by_user_id`.
- Index `idx_license_allocations_status_date` on `status`, `allocated_at`, `id`.
- Primary key on `id`.
- Unique index `uq_license_allocations_active_seat` on `license_pool_id`, `active_seat_number`.
- Unique index `uq_license_allocations_exclusive_employee` on `subscription_id`, `exclusive_employee_id`.
- Unique index `uq_license_allocations_pool_employee` on `license_pool_id`, `active_employee_id`.
- Foreign key `fk_license_allocations_allocated_by` links `allocated_by_user_id` to `users` (`id`).
- Foreign key `fk_license_allocations_buh` links `buh_id` to `buh_master` (`id`).
- Foreign key `fk_license_allocations_department` links `department_id` to `departments` (`id`).
- Foreign key `fk_license_allocations_division` links `division_id` to `divisions` (`id`).
- Foreign key `fk_license_allocations_employee` links `employee_id` to `employees` (`id`).
- Foreign key `fk_license_allocations_pool` links `license_pool_id`, `subscription_id` to `subscription_license_pools` (`id`, `subscription_id`).
- Foreign key `fk_license_allocations_revoked_by` links `revoked_by_user_id` to `users` (`id`).
- Enforced checks `chk_license_allocations_dates`, `chk_license_allocations_deallocation`, `chk_license_allocations_exclusive`, `chk_license_allocations_revocation`, `chk_license_allocations_seat`, `chk_license_allocations_snapshot`, `chk_license_allocations_status`.
- Triggers `trg_license_allocations_demo_actor_insert` (`BEFORE INSERT`), `trg_license_allocations_demo_actor_update` (`BEFORE UPDATE`), `trg_license_allocations_guard_pending_activation` (`BEFORE UPDATE`), `trg_license_allocations_guard_pool_status` (`BEFORE INSERT`), `trg_license_allocations_preserve_assignment` (`BEFORE UPDATE`), `trg_license_allocations_preserve_delete` (`BEFORE DELETE`), `trg_license_allocations_validate_insert` (`BEFORE INSERT`).

## `license_types`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `code` | `varchar(50)` | Required |
| `name` | `varchar(100)` | Required |
| `description` | `text` | NULL |
| `is_exclusive` | `tinyint(1)` | Required |
| `status` | `varchar(20)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Primary key on `id`.
- Unique index `uq_license_types_code` on `code`.
- Unique index `uq_license_types_name` on `name`.
- Enforced checks `chk_license_types_code`, `chk_license_types_exclusive`, `chk_license_types_name`, `chk_license_types_status`.
- Triggers `trg_license_types_preserve_exclusivity` (`BEFORE UPDATE`).

## `notification_logs`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `bigint unsigned` | AUTO_INCREMENT |
| `recipient_user_id` | `int unsigned` | Required |
| `notification_type` | `varchar(80)` | Required |
| `title` | `varchar(160)` | Required |
| `message` | `varchar(500)` | Required |
| `source_module` | `varchar(80)` | Required |
| `source_record_id` | `bigint unsigned` | NULL |
| `dedupe_key` | `varchar(191)` | Required |
| `navigation_path` | `varchar(255)` | NULL |
| `event_type` | `varchar(80)` | Required |
| `record_id` | `bigint unsigned` | NULL |
| `payload` | `json` | Required |
| `created_at` | `datetime(3)` | Required |
| `read_at` | `datetime(3)` | NULL |
| `approval_history_id` | `bigint unsigned` | NULL |

- Index `idx_notification_inbox` on `recipient_user_id`, `read_at`, `id`.
- Index `idx_notification_source` on `source_module`, `source_record_id`, `id`.
- Index `idx_notification_type_inbox` on `recipient_user_id`, `notification_type`, `read_at`, `id`.
- Primary key on `id`.
- Unique index `uq_notification_approval_recipient` on `approval_history_id`, `recipient_user_id`.
- Unique index `uq_notification_recipient_dedupe` on `recipient_user_id`, `dedupe_key`.
- Foreign key `fk_notification_approval_event` links `approval_history_id` to `approval_history` (`id`).
- Foreign key `fk_notification_recipient` links `recipient_user_id` to `users` (`id`).
- Enforced checks `chk_notification_navigation`.
- Triggers `trg_notification_logs_no_delete` (`BEFORE DELETE`), `trg_notification_logs_read_only` (`BEFORE UPDATE`).

## `permissions`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `code` | `varchar(100)` | Required |
| `description` | `text` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Primary key on `id`.
- Unique index `uq_permissions_code` on `code`.

## `product_categories`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `category_name` | `varchar(150)` | Required |
| `description` | `text` | NULL |
| `status` | `varchar(20)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Primary key on `id`.
- Unique index `uq_product_categories_category_name` on `category_name`.
- Enforced checks `chk_product_categories_name_nonblank`.

## `products`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `vendor_id` | `int unsigned` | Required |
| `category_id` | `int unsigned` | Required |
| `product_name` | `varchar(255)` | Required |
| `description` | `text` | NULL |
| `product_website` | `varchar(255)` | NULL |
| `default_billing_type` | `varchar(30)` | NULL |
| `status` | `varchar(20)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Index `idx_products_category_id` on `category_id`.
- Primary key on `id`.
- Unique index `uq_products_vendor_id` on `vendor_id`, `id`.
- Unique index `uq_products_vendor_normalized_name` on `vendor_id`, expression `trim(product_name)`.
- Foreign key `fk_products_category` links `category_id` to `product_categories` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_products_vendor` links `vendor_id` to `vendors` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_products_name_nonblank`.

## `role_permissions`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `role_id` | `int unsigned` | Required |
| `permission_id` | `int unsigned` | Required |

- Index `idx_role_permissions_permission_id` on `permission_id`.
- Primary key on `role_id`, `permission_id`.
- Foreign key `fk_role_permissions_permission` links `permission_id` to `permissions` (`id`) with `ON DELETE CASCADE`.
- Foreign key `fk_role_permissions_role` links `role_id` to `roles` (`id`) with `ON DELETE CASCADE`.

## `roles`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `code` | `varchar(50)` | Required |
| `name` | `varchar(100)` | Required |
| `description` | `text` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Primary key on `id`.
- Unique index `uq_roles_code` on `code`.

## `scheduled_job_state`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `job_key` | `varchar(80)` | Required |
| `last_started_for` | `date` | NULL |
| `last_succeeded_for` | `date` | NULL |
| `last_started_at` | `datetime(3)` | NULL |
| `last_succeeded_at` | `datetime(3)` | NULL |
| `last_failed_at` | `datetime(3)` | NULL |
| `last_error` | `varchar(500)` | NULL |
| `lease_owner` | `char(36)` | NULL |
| `lease_expires_at` | `datetime(3)` | NULL |
| `updated_at` | `datetime(3)` | Required |

- Primary key on `job_key`.
- Enforced checks `chk_scheduled_job_lease`, `chk_scheduled_job_order`.

## `sessions`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `user_id` | `int unsigned` | Required |
| `session_token_hash` | `binary(32)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `last_seen_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `expires_at` | `timestamp(3)` | Required |
| `revoked_at` | `timestamp(3)` | NULL |
| `password_change_only` | `tinyint(1)` | Required |

- Index `idx_sessions_expires_at` on `expires_at`.
- Index `idx_sessions_user_id` on `user_id`.
- Primary key on `id`.
- Unique index `uq_sessions_token_hash` on `session_token_hash`.
- Foreign key `fk_sessions_user` links `user_id` to `users` (`id`) with `ON DELETE CASCADE`.

## `subscription_cost_allocation_months`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_id` | `int unsigned` | Required |
| `period_month` | `date` | Required |
| `approval_reference` | `varchar(255)` | Required |
| `posted_by` | `int unsigned` | Required |
| `posted_at` | `timestamp(3)` | NULL |
| `closed_by` | `int unsigned` | NULL |
| `closed_at` | `timestamp(3)` | NULL |

- Index `fk_sub_cost_month_closer` on `closed_by`.
- Index `fk_sub_cost_month_poster` on `posted_by`.
- Primary key on `id`.
- Unique index `uq_sub_cost_month` on `subscription_id`, `period_month`.
- Unique index `uq_sub_cost_month_scope` on `id`, `subscription_id`, `period_month`.
- Foreign key `fk_sub_cost_month_closer` links `closed_by` to `users` (`id`).
- Foreign key `fk_sub_cost_month_poster` links `posted_by` to `users` (`id`).
- Foreign key `fk_sub_cost_month_subscription` links `subscription_id` to `subscriptions` (`id`).
- Enforced checks `chk_sub_cost_month_approval`, `chk_sub_cost_month_close`, `chk_sub_cost_month_date`.
- Triggers `trg_sub_cost_month_advance` (`BEFORE UPDATE`), `trg_sub_cost_month_insert` (`BEFORE INSERT`), `trg_sub_cost_month_keep` (`BEFORE DELETE`).

## `subscription_cost_allocation_rules`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_id` | `int unsigned` | Required |
| `department_id` | `int unsigned` | NULL |
| `allocation_method` | `varchar(40)` | Required |
| `allocation_percentage` | `decimal(7,4)` | NULL |
| `finance_classification` | `varchar(20)` | NULL |
| `effective_from` | `date` | Required |
| `effective_to` | `date` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `rule_set_id` | `char(36)` | NULL |
| `manual_amount` | `decimal(14,2)` | NULL |
| `manual_currency` | `char(3)` | NULL |
| `created_by` | `int unsigned` | NULL |

- Index `fk_sub_cost_rules_created_by` on `created_by`.
- Index `idx_sub_cost_rules_department` on `department_id`.
- Index `idx_sub_cost_rules_subscription_effective` on `subscription_id`, `effective_from`, `effective_to`.
- Primary key on `id`.
- Unique index `uq_sub_cost_rules_target` on `rule_set_id`, expression `coalesce(department_id,0)`.
- Foreign key `fk_sub_cost_rules_created_by` links `created_by` to `users` (`id`).
- Foreign key `fk_sub_cost_rules_department` links `department_id` to `departments` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_sub_cost_rules_subscription` links `subscription_id` to `subscriptions` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_sub_cost_rules_config`, `chk_sub_cost_rules_dates`, `chk_sub_cost_rules_method`, `chk_sub_cost_rules_percentage`.
- Triggers `trg_sub_cost_rules_protect_delete` (`BEFORE DELETE`), `trg_sub_cost_rules_protect_update` (`BEFORE UPDATE`).

## `subscription_cost_allocations`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_id` | `int unsigned` | Required |
| `period_month` | `date` | Required |
| `buh_id` | `int unsigned` | NULL |
| `division_id` | `int unsigned` | NULL |
| `department_id` | `int unsigned` | NULL |
| `finance_classification` | `varchar(20)` | NULL |
| `allocation_basis` | `varchar(40)` | Required |
| `amount` | `decimal(14,2)` | Required |
| `is_locked` | `tinyint(1)` | Required |
| `calculated_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `posting_id` | `int unsigned` | NULL |
| `financial_period_id` | `int unsigned` | NULL |
| `cost_center_id` | `int unsigned` | NULL |
| `department_name` | `varchar(255)` | NULL |
| `division_name` | `varchar(255)` | NULL |
| `buh_name` | `varchar(255)` | NULL |
| `currency` | `char(3)` | NULL |
| `bucket` | `varchar(12)` | NULL |

- Index `idx_sub_cost_alloc_buh_month` on `buh_id`, `period_month`.
- Index `idx_sub_cost_alloc_department` on `department_id`.
- Index `idx_sub_cost_alloc_division` on `division_id`.
- Index `idx_sub_cost_alloc_period_month` on `period_month`.
- Index `idx_sub_cost_alloc_subscription_month` on `subscription_id`, `period_month`.
- Index `idx_sub_cost_ledger_cost_center` on `cost_center_id`, `department_id`.
- Index `idx_sub_cost_ledger_financial_period` on `financial_period_id`.
- Index `idx_sub_cost_ledger_posting` on `posting_id`, `subscription_id`, `period_month`.
- Primary key on `id`.
- Foreign key `fk_sub_cost_alloc_buh` links `buh_id` to `buh_master` (`id`).
- Foreign key `fk_sub_cost_alloc_department` links `department_id` to `departments` (`id`).
- Foreign key `fk_sub_cost_alloc_division` links `division_id` to `divisions` (`id`).
- Foreign key `fk_sub_cost_alloc_subscription` links `subscription_id` to `subscriptions` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_sub_cost_ledger_cost_center` links `cost_center_id`, `department_id` to `cost_centers` (`id`, `department_id`).
- Foreign key `fk_sub_cost_ledger_financial_period` links `financial_period_id` to `subscription_financial_history` (`id`).
- Foreign key `fk_sub_cost_ledger_posting` links `posting_id`, `subscription_id`, `period_month` to `subscription_cost_allocation_months` (`id`, `subscription_id`, `period_month`).
- Enforced checks `chk_sub_cost_alloc_basis`, `chk_sub_cost_alloc_locked`, `chk_sub_cost_alloc_period`, `chk_sub_cost_alloc_scope`.
- Triggers `trg_sub_cost_alloc_lock_delete` (`BEFORE DELETE`), `trg_sub_cost_alloc_lock_update` (`BEFORE UPDATE`), `trg_sub_cost_ledger_insert` (`BEFORE INSERT`), `trg_sub_cost_ledger_protect_delete` (`BEFORE DELETE`), `trg_sub_cost_ledger_protect_update` (`BEFORE UPDATE`).

## `subscription_financial_history`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_term_id` | `int unsigned` | Required |
| `currency` | `varchar(3)` | Required |
| `unit_price` | `decimal(14,2)` | NULL |
| `quantity` | `int` | NULL |
| `discount_amount` | `decimal(14,2)` | NULL |
| `tax_percentage` | `decimal(7,4)` | NULL |
| `tax_amount` | `decimal(14,2)` | NULL |
| `total_amount` | `decimal(14,2)` | Required |
| `monthly_equivalent` | `decimal(14,2)` | NULL |
| `effective_from` | `date` | Required |
| `effective_to` | `date` | NULL |
| `change_reason` | `varchar(255)` | NULL |
| `changed_by` | `int unsigned` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `pricing_model` | `varchar(8)` | NULL |
| `billing_months` | `smallint unsigned` | NULL |
| `exchange_currency` | `varchar(3)` | NULL |
| `exchange_rate` | `decimal(24,12)` | NULL |

- Index `idx_sub_fin_history_changed_by` on `changed_by`.
- Index `idx_sub_fin_history_term_start` on `subscription_term_id`, `effective_from`.
- Primary key on `id`.
- Foreign key `fk_sub_fin_history_changed_by` links `changed_by` to `users` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_sub_fin_history_term` links `subscription_term_id` to `subscription_terms` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_sub_fin_history_currency`, `chk_sub_fin_history_dates`, `chk_sub_fin_history_duration`, `chk_sub_fin_history_exchange`, `chk_sub_fin_history_pricing_model`.
- Triggers `trg_sub_fin_history_inputs_immutable` (`BEFORE UPDATE`), `trg_sub_fin_history_preserve_delete` (`BEFORE DELETE`), `trg_sub_fin_history_preserve_update` (`BEFORE UPDATE`).

## `subscription_invoices`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_id` | `int unsigned` | Required |
| `invoice_number` | `varchar(100)` | NULL |
| `invoice_date` | `date` | NULL |
| `currency` | `varchar(3)` | Required |
| `invoice_amount` | `decimal(14,2)` | Required |
| `payment_method` | `varchar(100)` | NULL |
| `payment_reference` | `varchar(255)` | NULL |
| `payment_status` | `varchar(20)` | NULL |
| `payment_due_date` | `date` | NULL |
| `paid_at` | `datetime(3)` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Index `idx_sub_invoices_payment` on `payment_status`, `payment_due_date`, `invoice_date`, `id`.
- Index `idx_sub_invoices_subscription_date` on `subscription_id`, `invoice_date`.
- Primary key on `id`.
- Foreign key `fk_sub_invoices_subscription` links `subscription_id` to `subscriptions` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_sub_invoices_currency`, `chk_sub_invoices_payment_state`.

## `subscription_license_pools`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_id` | `int unsigned` | Required |
| `license_type_id` | `int unsigned` | Required |
| `purchased_quantity` | `int unsigned` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `status` | `varchar(20)` | Required |

- Index `idx_license_pools_type` on `license_type_id`.
- Primary key on `id`.
- Unique index `uq_license_pools_id_subscription` on `id`, `subscription_id`.
- Unique index `uq_license_pools_subscription_type` on `subscription_id`, `license_type_id`.
- Foreign key `fk_license_pools_subscription` links `subscription_id` to `subscriptions` (`id`).
- Foreign key `fk_license_pools_type` links `license_type_id` to `license_types` (`id`).
- Enforced checks `chk_subscription_license_pools_status`.
- Triggers `trg_license_pools_preserve_capacity` (`BEFORE UPDATE`).

## `subscription_renewals`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_term_id` | `int unsigned` | Required |
| `renewal_date` | `date` | NULL |
| `renewal_status` | `varchar(30)` | Required |
| `expected_renewal_cost` | `decimal(14,2)` | NULL |
| `renewal_currency` | `varchar(3)` | NULL |
| `remarks` | `text` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `workflow_version` | `tinyint unsigned` | Required |
| `expected_seats` | `int unsigned` | NULL |
| `reviewed_by` | `int unsigned` | NULL |
| `reviewed_at` | `datetime(3)` | NULL |
| `decision_by` | `int unsigned` | NULL |
| `decision_at` | `datetime(3)` | NULL |
| `decision_reason` | `varchar(255)` | NULL |
| `approval_reference` | `varchar(120)` | NULL |
| `completed_by` | `int unsigned` | NULL |
| `completed_at` | `datetime(3)` | NULL |
| `successor_term_id` | `int unsigned` | NULL |

- Index `fk_sub_renewals_completed` on `completed_by`.
- Index `fk_sub_renewals_decision` on `decision_by`.
- Index `fk_sub_renewals_reviewer` on `reviewed_by`.
- Index `idx_sub_renewals_status_date` on `renewal_status`, `renewal_date`.
- Index `idx_sub_renewals_term` on `subscription_term_id`.
- Primary key on `id`.
- Unique index `uq_approval_renewal_term` on `id`, `subscription_term_id`.
- Unique index `uq_sub_renewals_managed_term` on expression `(case when (workflow_version = 1) then subscription_term_id end)`.
- Unique index `uq_sub_renewals_successor` on `successor_term_id`.
- Foreign key `fk_sub_renewals_completed` links `completed_by` to `users` (`id`).
- Foreign key `fk_sub_renewals_decision` links `decision_by` to `users` (`id`).
- Foreign key `fk_sub_renewals_reviewer` links `reviewed_by` to `users` (`id`).
- Foreign key `fk_sub_renewals_successor` links `successor_term_id` to `subscription_terms` (`id`).
- Foreign key `fk_sub_renewals_term` links `subscription_term_id` to `subscription_terms` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_sub_renewals_currency`, `chk_sub_renewals_status`, `chk_sub_renewals_workflow`.
- Triggers `trg_sub_renewals_workflow_delete` (`BEFORE DELETE`), `trg_sub_renewals_workflow_preserve` (`BEFORE UPDATE`).

## `subscription_terms`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_id` | `int unsigned` | Required |
| `plan_name` | `varchar(255)` | NULL |
| `billing_cycle` | `varchar(30)` | Required |
| `billing_start_date` | `date` | NULL |
| `start_date` | `date` | NULL |
| `end_date` | `date` | NULL |
| `renewal_date` | `date` | NULL |
| `auto_renewal` | `tinyint(1)` | Required |
| `renewal_notice_days` | `int unsigned` | NULL |
| `status` | `varchar(30)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Index `idx_subscription_terms_renewal_date` on `renewal_date`.
- Index `idx_subscription_terms_subscription` on `subscription_id`.
- Primary key on `id`.
- Unique index `uq_approval_term_subscription` on `id`, `subscription_id`.
- Unique index `uq_subscription_terms_current` on expression `(case when (trim(status) = 'current') then subscription_id end)`.
- Foreign key `fk_subscription_terms_subscription` links `subscription_id` to `subscriptions` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_subscription_terms_auto_renewal`, `chk_subscription_terms_billing_cycle`, `chk_subscription_terms_date_order`, `chk_subscription_terms_status_nonblank`.

## `subscriptions`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `subscription_reference_id` | `varchar(100)` | NULL |
| `subscription_name` | `varchar(255)` | Required |
| `vendor_id` | `int unsigned` | Required |
| `product_id` | `int unsigned` | Required |
| `external_vendor_account_id` | `varchar(255)` | NULL |
| `description` | `text` | NULL |
| `owner_employee_id` | `int unsigned` | NULL |
| `responsible_it_manager_user_id` | `int unsigned` | NULL |
| `buh_id` | `int unsigned` | NULL |
| `division_id` | `int unsigned` | NULL |
| `department_id` | `int unsigned` | NULL |
| `pricing_model` | `varchar(30)` | NULL |
| `cost_attribution_method` | `varchar(40)` | NULL |
| `status` | `varchar(30)` | Required |
| `internal_notes` | `text` | NULL |
| `created_by` | `int unsigned` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `cost_center_id` | `int unsigned` | NULL |

- Index `idx_subscriptions_buh` on `buh_id`.
- Index `idx_subscriptions_cost_center_department` on `cost_center_id`, `department_id`.
- Index `idx_subscriptions_created_by` on `created_by`.
- Index `idx_subscriptions_department` on `department_id`.
- Index `idx_subscriptions_division` on `division_id`.
- Index `idx_subscriptions_it_manager` on `responsible_it_manager_user_id`.
- Index `idx_subscriptions_owner` on `owner_employee_id`.
- Index `idx_subscriptions_product` on `product_id`.
- Index `idx_subscriptions_status` on `status`.
- Index `idx_subscriptions_vendor_product` on `vendor_id`, `product_id`.
- Primary key on `id`.
- Unique index `uq_subscriptions_reference` on `subscription_reference_id`.
- Foreign key `fk_subscriptions_buh` links `buh_id` to `buh_master` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_subscriptions_cost_center_department` links `cost_center_id`, `department_id` to `cost_centers` (`id`, `department_id`).
- Foreign key `fk_subscriptions_created_by` links `created_by` to `users` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_subscriptions_department` links `department_id` to `departments` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_subscriptions_division` links `division_id` to `divisions` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_subscriptions_it_manager` links `responsible_it_manager_user_id` to `users` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_subscriptions_owner` links `owner_employee_id` to `employees` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_subscriptions_product` links `product_id` to `products` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_subscriptions_vendor` links `vendor_id` to `vendors` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Foreign key `fk_subscriptions_vendor_product` links `vendor_id`, `product_id` to `products` (`vendor_id`, `id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_subscriptions_cost_center_department`, `chk_subscriptions_name_nonblank`, `chk_subscriptions_status`.
- Triggers `trg_subscriptions_derive_scope` (`BEFORE INSERT`), `trg_subscriptions_validate_update` (`BEFORE UPDATE`).

## `user_organization_scopes`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `user_id` | `int unsigned` | Required |
| `buh_id` | `int unsigned` | NULL |
| `division_id` | `int unsigned` | NULL |
| `department_id` | `int unsigned` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Index `idx_user_org_scope_buh` on `buh_id`.
- Index `idx_user_org_scope_department` on `department_id`.
- Index `idx_user_org_scope_division` on `division_id`.
- Primary key on `id`.
- Unique index `uq_user_org_scope_buh` on `user_id`, `buh_id`.
- Unique index `uq_user_org_scope_department` on `user_id`, `department_id`.
- Unique index `uq_user_org_scope_division` on `user_id`, `division_id`.
- Foreign key `fk_user_org_scope_buh` links `buh_id` to `buh_master` (`id`).
- Foreign key `fk_user_org_scope_department` links `department_id` to `departments` (`id`).
- Foreign key `fk_user_org_scope_division` links `division_id` to `divisions` (`id`).
- Foreign key `fk_user_org_scope_user` links `user_id` to `users` (`id`).
- Enforced checks `chk_user_org_scope_one_target`.

## `users`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `employee_id` | `int unsigned` | Required |
| `role_id` | `int unsigned` | Required |
| `password_hash` | `varchar(255)` | Required |
| `status` | `varchar(20)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `password_change_required` | `tinyint(1)` | Required |
| `temporary_password_expires_at` | `timestamp(3)` | NULL |
| `password_reset_token_hash` | `binary(32)` | NULL |
| `password_reset_expires_at` | `timestamp(3)` | NULL |

- Index `idx_users_role_id` on `role_id`.
- Primary key on `id`.
- Unique index `uq_users_employee_id` on `employee_id`.
- Unique index `uq_users_password_reset_token_hash` on `password_reset_token_hash`.
- Foreign key `fk_users_employee` links `employee_id` to `employees` (`id`) with `ON DELETE RESTRICT`.
- Foreign key `fk_users_role` links `role_id` to `roles` (`id`) with `ON DELETE RESTRICT`.
- Enforced checks `chk_users_status`.

## `vendor_contacts`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `vendor_id` | `int unsigned` | Required |
| `contact_name` | `varchar(255)` | Required |
| `contact_email` | `varchar(255)` | Required |
| `contact_phone` | `varchar(30)` | NULL |
| `is_primary` | `tinyint(1)` | Required |
| `status` | `varchar(20)` | Required |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Index `idx_vendor_contacts_vendor_id` on `vendor_id`.
- Primary key on `id`.
- Foreign key `fk_vendor_contacts_vendor` links `vendor_id` to `vendors` (`id`) with `ON DELETE RESTRICT` and `ON UPDATE RESTRICT`.
- Enforced checks `chk_vendor_contacts_email_nonblank`, `chk_vendor_contacts_is_primary`, `chk_vendor_contacts_name_nonblank`.

## `vendors`

| Column | MySQL type | Flags |
| --- | --- | --- |
| `id` | `int unsigned` | AUTO_INCREMENT |
| `vendor_code` | `varchar(50)` | NULL |
| `vendor_name` | `varchar(255)` | Required |
| `vendor_category` | `varchar(100)` | NULL |
| `website` | `varchar(255)` | NULL |
| `status` | `varchar(20)` | Required |
| `notes` | `text` | NULL |
| `created_at` | `timestamp(3)` | VIRTUAL GENERATED |
| `updated_at` | `timestamp(3)` | VIRTUAL GENERATED |

- Primary key on `id`.
- Unique index `uq_vendors_normalized_name` on expression `trim(vendor_name)`.
- Unique index `uq_vendors_vendor_code` on `vendor_code`.
- Enforced checks `chk_vendors_name_nonblank`.

