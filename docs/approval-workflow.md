# Approval Requests

The workflow follows PRD sections 4, 5.5, 5.6, 5.10 and 5.13 and Technical Design sections 7.5, 8.1, 8.2, 9.7 and 11.5. The implementation uses the Admin decision model described in Q1. Business users have dashboard access under the existing scope policy.

## Database before the migration

Main MySQL already had subscriptions, terms, purchase activation, renewal reviews, pricing periods, pools and the role grants for Manager submission, Admin monitoring and Admin settings. Approval Requests was a workspace placeholder. The six approval, setting, audit and notification tables shown in the final diagram were absent.

```mermaid
 erDiagram
  employees ||--o| users : login
  roles ||--o{ users : assigns
  roles ||--o{ role_permissions : includes
  permissions ||--o{ role_permissions : grants
  vendors ||--o{ products : offers
  vendors ||--o{ subscriptions : supplies
  products ||--o{ subscriptions : categorizes
  employees |o--o{ subscriptions : owner
  users |o--o{ subscriptions : creator
  users |o--o{ subscriptions : responsible_manager
  buh_master |o--o{ subscriptions : buh
  divisions |o--o{ subscriptions : division
  departments |o--o{ subscriptions : department
  cost_centers |o--o{ subscriptions : cost_center
  buh_master |o--o{ divisions : parent
  divisions |o--o{ departments : parent
  departments ||--o{ cost_centers : contains
  departments |o--o{ employees : assigned
  subscriptions ||--o{ subscription_terms : has
  subscription_terms ||--o{ subscription_renewals : renewal_term
  subscription_terms |o--o| subscription_renewals : successor_term
  users |o--o{ subscription_renewals : review_actor
  users |o--o{ subscription_renewals : decision_actor
  users |o--o{ subscription_renewals : completion_actor
  subscription_terms ||--o{ subscription_financial_history : pricing_period
  users |o--o{ subscription_financial_history : changed_by
  subscriptions ||--o{ subscription_license_pools : capacity
  license_types ||--o{ subscription_license_pools : type

  employees {
    int_unsigned id PK
    int_unsigned department_id FK
  }
  roles {
    int_unsigned id PK
  }
  permissions {
    int_unsigned id PK
  }
  role_permissions {
    int_unsigned role_id PK, FK
    int_unsigned permission_id PK, FK
  }
  users {
    int_unsigned id PK
    int_unsigned employee_id FK, UK
    int_unsigned role_id FK
  }
  vendors {
    int_unsigned id PK
  }
  products {
    int_unsigned id PK
    int_unsigned vendor_id FK
  }
  buh_master {
    int_unsigned id PK
  }
  divisions {
    int_unsigned id PK
    int_unsigned buh_id FK
  }
  departments {
    int_unsigned id PK
    int_unsigned division_id FK
  }
  cost_centers {
    int_unsigned id PK
    int_unsigned department_id FK
  }
  license_types {
    int_unsigned id PK
  }
  subscriptions {
    int_unsigned id PK
    int_unsigned vendor_id FK
    int_unsigned product_id FK
    int_unsigned owner_employee_id FK
    int_unsigned created_by FK
    int_unsigned responsible_it_manager_user_id FK
    int_unsigned buh_id FK
    int_unsigned division_id FK
    int_unsigned department_id FK
    int_unsigned cost_center_id FK
  }
  subscription_terms {
    int_unsigned id PK
    int_unsigned subscription_id FK
  }
  subscription_renewals {
    int_unsigned id PK
    int_unsigned subscription_term_id FK
    int_unsigned reviewed_by FK
    int_unsigned decision_by FK
    int_unsigned completed_by FK
    int_unsigned successor_term_id FK, UK
  }
  subscription_financial_history {
    int_unsigned id PK
    int_unsigned subscription_term_id FK
    int_unsigned changed_by FK
  }
  subscription_license_pools {
    int_unsigned id PK
    int_unsigned subscription_id FK
    int_unsigned license_type_id FK
  }
```

## Database after the migration

```mermaid
 erDiagram
  employees ||--o| users : login
  roles ||--o{ users : assigns
  roles ||--o{ role_permissions : includes
  permissions ||--o{ role_permissions : grants
  vendors ||--o{ products : offers
  vendors ||--o{ subscriptions : supplies
  products ||--o{ subscriptions : categorizes
  employees |o--o{ subscriptions : owner
  users |o--o{ subscriptions : creator
  users |o--o{ subscriptions : responsible_manager
  buh_master |o--o{ subscriptions : buh
  divisions |o--o{ subscriptions : division
  departments |o--o{ subscriptions : department
  cost_centers |o--o{ subscriptions : cost_center
  buh_master |o--o{ divisions : parent
  divisions |o--o{ departments : parent
  departments ||--o{ cost_centers : contains
  departments |o--o{ employees : assigned
  subscriptions ||--o{ subscription_terms : has
  subscription_terms ||--o{ subscription_renewals : renewal_term
  subscription_terms |o--o| subscription_renewals : successor_term
  users |o--o{ subscription_renewals : review_actor
  users |o--o{ subscription_renewals : decision_actor
  users |o--o{ subscription_renewals : completion_actor
  subscription_terms ||--o{ subscription_financial_history : pricing_period
  users |o--o{ subscription_financial_history : changed_by
  subscriptions ||--o{ subscription_license_pools : capacity
  license_types ||--o{ subscription_license_pools : type

  employees {
    int_unsigned id PK
    int_unsigned department_id FK
  }
  roles {
    int_unsigned id PK
  }
  permissions {
    int_unsigned id PK
  }
  role_permissions {
    int_unsigned role_id PK, FK
    int_unsigned permission_id PK, FK
  }
  users {
    int_unsigned id PK
    int_unsigned employee_id FK, UK
    int_unsigned role_id FK
  }
  vendors {
    int_unsigned id PK
  }
  products {
    int_unsigned id PK
    int_unsigned vendor_id FK
  }
  buh_master {
    int_unsigned id PK
  }
  divisions {
    int_unsigned id PK
    int_unsigned buh_id FK
  }
  departments {
    int_unsigned id PK
    int_unsigned division_id FK
  }
  cost_centers {
    int_unsigned id PK
    int_unsigned department_id FK
  }
  license_types {
    int_unsigned id PK
  }
  subscriptions {
    int_unsigned id PK
    int_unsigned vendor_id FK
    int_unsigned product_id FK
    int_unsigned owner_employee_id FK
    int_unsigned created_by FK
    int_unsigned responsible_it_manager_user_id FK
    int_unsigned buh_id FK
    int_unsigned division_id FK
    int_unsigned department_id FK
    int_unsigned cost_center_id FK
  }
  subscription_terms {
    int_unsigned id PK
    int_unsigned subscription_id FK
  }
  subscription_renewals {
    int_unsigned id PK
    int_unsigned subscription_term_id FK
    int_unsigned reviewed_by FK
    int_unsigned decision_by FK
    int_unsigned completed_by FK
    int_unsigned successor_term_id FK, UK
  }
  subscription_financial_history {
    int_unsigned id PK
    int_unsigned subscription_term_id FK
    int_unsigned changed_by FK
  }
  subscription_license_pools {
    int_unsigned id PK
    int_unsigned subscription_id FK
    int_unsigned license_type_id FK
  }

  users ||--o{ app_settings : updated_by
  users ||--o| approval_decision_makers : explicit_authority
  users ||--o{ approval_decision_makers : configured_by
  subscriptions ||--o{ approval_requests : subscription
  subscription_terms |o--o{ approval_requests : renewal_term
  subscription_renewals |o--o{ approval_requests : renewal
  users ||--o{ approval_requests : requester
  users |o--o{ approval_requests : decision_actor
  approval_requests ||--o{ approval_history : transitions
  users ||--o{ approval_history : actor
  users ||--o{ audit_logs : actor
  approval_history |o--o| audit_logs : approval_event
  users ||--o{ notification_logs : recipient
  approval_history |o--o{ notification_logs : approval_event

  app_settings {
    varchar80 setting_key PK
    json setting_value
    int_unsigned revision
    int_unsigned updated_by FK
    datetime3 updated_at
  }
  approval_decision_makers {
    int_unsigned user_id PK, FK
    int_unsigned configured_by FK
    datetime3 configured_at
  }
  approval_requests {
    bigint_unsigned id PK
    enum request_type
    int_unsigned subscription_id FK
    int_unsigned subscription_term_id FK
    int_unsigned renewal_id FK
    int_unsigned requester_user_id FK
    datetime3 submitted_at
    enum status
    int_unsigned decision_actor_user_id FK
    datetime3 decision_at
    varchar255 remarks
    decimal18_2 requested_amount
    char3 currency
    int_unsigned policy_revision
    json snapshot
    int_unsigned pending_target
  }
  approval_history {
    bigint_unsigned id PK
    bigint_unsigned approval_request_id FK
    int_unsigned actor_user_id FK
    enum action
    enum previous_status
    enum new_status
    datetime3 occurred_at
    varchar255 remarks
  }
  audit_logs {
    bigint_unsigned id PK
    int_unsigned actor_user_id FK
    varchar80 module
    varchar80 action
    bigint_unsigned record_id
    json previous_values
    json new_values
    datetime3 occurred_at
    varchar45 ip_address
    varchar255 remarks
    bigint_unsigned approval_history_id FK, UK
  }
  notification_logs {
    bigint_unsigned id PK
    int_unsigned recipient_user_id FK
    varchar80 event_type
    bigint_unsigned record_id
    json payload
    datetime3 created_at
    datetime3 read_at
    bigint_unsigned approval_history_id FK
  }
```

The diagrams show the database keys used by this workflow. MySQL also enforces these composite relationships and uniqueness rules.

| Table | Keys and evidence |
| --- | --- |
| `role_permissions` | Composite primary key `(role_id, permission_id)`. Both columns reference their corresponding master tables. |
| `subscriptions` | The vendor-product pair references `products(vendor_id, id)`. A selected Cost Center and its department must match `cost_centers(id, department_id)`. |
| `approval_requests` | A required `subscription_id` references `subscriptions.id`. Conditioned by request type, `(subscription_term_id, subscription_id)` references `subscription_terms(id, subscription_id)` and `(renewal_id, subscription_term_id)` references `subscription_renewals(id, subscription_term_id)`. Both are required for renewals. |
| `approval_requests` | The generated pending target uses the subscription ID or renewal ID according to its type. `(request_type, pending_target)` is unique while pending. Terminal decisions and submitted snapshots are immutable. |
| `approval_history` | `(approval_request_id, new_status)` is unique. The application records the initial event in the submission transaction. Initial and final events must match the request's actor, time and state. Events cannot be edited or deleted. |
| `audit_logs` | A unique optional `approval_history_id` links each transition to its append-only audit record. Configuration and policy-exempt activations also write audit records. |
| `notification_logs` | `(approval_history_id, recipient_user_id)` is unique for approval notifications. An inbox read marks the recipient's existing record with `read_at`. |

## Configure and use the workflow

An authorized IT Admin with `settings.manage` can save a rule and select individual eligible IT Admins for decisions. An eligible decision-maker must hold `requests.monitor`, have an active employee and account, and have permanent sign-in. Adding an authority entry leaves the existing role and permission tables intact. Settings updates use a revision to protect concurrent edits. The main migration creates empty policy and authority tables.

| Opening-purchase mode | Effect |
| --- | --- |
| Unconfigured | Submission is refused with an explanatory message. |
| Disabled | Manager submission can activate the valid Draft through the existing purchase service. |
| Always required | Manager submission creates a pending request and alerts eligible configured Admins. |
| Threshold | Approval is required strictly above the configured amount, using the submitted recorded contract total including tax. Both sides must use the configured currency. A currency mismatch is refused for policy review. |

The Manager submits normalized purchase terms. Pending locks the saved draft. Only a configured Admin other than the requester may approve, reject or return. Reject and return require at least 10 characters. The requester can withdraw a pending request. Rejection, return and withdrawal restore the subscription to Draft and retain the completed request. Resubmission creates a new request. When the saved policy sets `adminDirectActivation`, an IT Admin can activate a Draft with Save & Activate even if the policy requires approval. This runs the same validation, writes no approval request or decision, and is audited with `activationMethod: admin_direct` and the policy revision. Workbook-imported purchases, renewals, Pending requests and self-approval are unaffected. Without the setting, direct activation is refused while approval applies.

Renewal quote review and submission are separate. Q2 assigns renewals to configured Admins under all opening-purchase modes. A renewal decision uses the same requests and history. Renewal approval leaves the existing separate completion action responsible for the successor term and financial period. Renewal requests never change subscription status to Draft.

The notification inbox reads durable notification records written in the same transaction as the decisions. Expenditure posting and month closing retain their accounting authorization. Purchase approvals authorize the contract and its pricing period.

### PRD requirement, implementation default and production authorization

These three items are separate. Do not treat one as evidence of another.

| Item | Source | Status |
| --- | --- | --- |
| Managers create subscriptions "subject to configured approval rules"; lifecycle includes Pending Approval; renewals are approved or rejected (PRD 1 §4.2, §5.5, §5.10). Disposal needs an approval workflow that the IT Manager cannot bypass; transfers record Approved By (PRD 2 §4.2, §5.8, §5.15). | Original PRDs | Implemented |
| Conservative workflow: the IT Manager submits, a configured IT Admin decides, and a requester never decides their own request (`APPROVAL_SELF_DECISION`, `ASSET_APPROVAL_SELF_DECISION`). Mode `always_required` is used for testing. Direct Admin activation is refused while approval applies (`PURCHASE_APPROVAL_REQUIRED`) unless the policy sets `adminDirectActivation`. | Implementation default (technical design, not the PRDs) | Used in tests and on disposable clones only |
| Who may approve production purchases, transfers and disposals, at what threshold, and whether Finance must also approve. | Management / Finance decision | **Unresolved.** `app_settings` on main holds no purchase or asset approval configuration, so submissions on main fail closed with `APPROVAL_POLICY_UNCONFIGURED` (purchases) and `ASSET_APPROVAL_AUTHORITY_UNCONFIGURED` (transfers and disposals) until an IT Admin saves a rule after that decision. |

The Approval policy panel shows the same distinction to IT Admins.

## Routes

Paths are relative to `/api/v1`. Changes require CSRF and a full session.

| Method | Path | Access |
| --- | --- | --- |
| GET | `/approvals` and `/approvals/:id` | Monitoring Admins or Managers with submission permission. Manager queries return their own requests. |
| GET, PUT | `/approvals/settings` | Admin with `settings.manage`. |
| POST | `/subscriptions/:id/submit` | Manager with `requests.submit` and `subscriptions.update`. |
| POST | `/subscriptions/:id/withdraw` and `/approvals/:id/withdraw` | The current pending requester. |
| POST | `/approvals/:id/approve`, `/reject`, `/return` | Explicitly configured eligible Admin other than the requester. |
| GET | `/subscriptions/:id/approval-history` | Same request scope as the Approval Requests list. |
| GET | `/approvals/notifications` | Recipient's own Approval Requests inbox. |
| POST | `/approvals/notifications/:id/read` | Recipient of the notification. |
| POST | `/renewals/terms/:termId/submit` | Authorized renewal reviewer with the applicable submission grant. |

## Status change migration and production recovery

`20261209000001_add_subscription_status_approvals.cjs` extends `approval_requests.request_type` to `status_change`.
The revised target check accepts this type with a subscription ID and NULL renewal and term foreign keys.
The revised amount check requires NULL amount and currency for status changes and preserves the existing validated values for purchase and renewal requests.
The immutable request snapshot holds current and requested status, action, reason, effective date, and the values used to detect changes before approval.
The existing policy revision identifies the authority configuration when submitted. The decision path rechecks current configured authority.

The migration changes one table and creates zero tables or columns. It retains the pending-target unique key, existing foreign keys, state check, audit links and triggers.
`approval_history`, `approval_decision_makers`, `app_settings`, `audit_logs`, and `notification_logs` keep their existing schema.
The migration was verified on MySQL 8.0.46 and depends on the existing `20261127110001_create_approval_workflow.cjs` migration.

### Request and decision

An IT Manager with `subscriptions.view`, `subscriptions.update`, and `requests.submit` can preview or submit via
`GET /subscriptions/:id/status-change-requests` or `POST /subscriptions/:id/status-change-requests`. Submission requires CSRF.
A pending request leaves the subscription status in effect. The existing decision routes require a configured Admin
other than the requester and decision remarks for both approval and rejection. The existing requester withdrawal also applies.

Suspend and resume take effect when approved. Cancellation uses the current UTC date, and approval must occur on that date.
Approval locks the subscription and its pools, checks the reviewed status, term, seat counts, and applicable financial periods,
and commits the transition and audit history together. If circumstances have changed, reject the stale request and have
the Manager submit a fresh one. Neither the subscription transition nor the approval rewrites posted costs or revokes existing allocations.

### Applying on production

Apply only after explicit production authorization.

1. Schedule maintenance and pause API writers and background jobs. Segregate the production connection from any isolated test credentials.
2. Confirm `SELECT DATABASE()` returns `it_asset_management`, the expected approval migration is recorded, and the legacy approval constraints and triggers are present.
3. Take a timestamped full backup using the approved MySQL backup procedure. Include all 79 tables, data, triggers, routines, events and migration history. Record its checksum and verify restore to a separate schema or server before proceeding.
4. With the authorized production environment selected, from `backend` run only the named migration.

```powershell
npx.cmd knex migrate:up 20261209000001_add_subscription_status_approvals.cjs --knexfile knexfile.cjs --env development
```

5. Check `SHOW CREATE TABLE approval_requests`, the migration record, constraint and trigger definitions, table count, and existing approval/history counts. Then deploy the matching backend and frontend together. Check the purchase and renewal queues with read-only queries and verify the new request type is available in the UI before restoring writes.

### Rollback and recovery

Pause writers and jobs again. Before the first status-change request is saved, use the guarded down migration from `backend`.

```powershell
npx.cmd knex migrate:down 20261209000001_add_subscription_status_approvals.cjs --knexfile knexfile.cjs --env development
```

The down migration refuses once any status-change request exists. Immutable history and linked audit and notification records remain intact.
After first use, recover with a compatible forward fix. If a restore is required, restore the verified backup into a separate recovery schema or server and reconcile later writes using approved point-in-time recovery before cutover.
MySQL implicitly commits DDL. If the migration runner reports a failure, compare the actual approval table definition and migration ledger with the verified baseline or upgraded definition before retrying.
