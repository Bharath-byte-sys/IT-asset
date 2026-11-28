# AssetCentral main development integration

The contract lifecycle, private documents, invoices and pending adjustment schema is deployed to the main **local development** database on 27 November 2026. The restarted API is serving the integrated schema. Production deployment, signed-in main acceptance and official adjustment posting remain open.

## Backup and target verification

The backend configuration selected `NODE_ENV=development`, MySQL 8.0.46 at `127.0.0.1:3306`, database `it_asset_management`, and the local API listener at `127.0.0.1:5000`. The Knex lock was clear and exactly three source migrations were pending. No genuine subscriptions or license allocations were due for an automatic state change at restart.

| Backup item | Verified result |
| --- | --- |
| SQL dump | `C:\Users\ILINT151\AppData\Local\AssetCentral\private\integration-backups\assetcentral-local-before-contract-2026-11-27T14-51-49-484Z-08ec3106.sql` |
| Fingerprint manifest | `C:\Users\ILINT151\AppData\Local\AssetCentral\private\integration-backups\assetcentral-local-before-contract-2026-11-27T14-51-49-484Z-08ec3106.verified.json` |
| File integrity | 434,524 bytes and SHA-256 `34e3df314978736a462f42e94819a927ff4991182abdd43e4f08cd41f81b3aa1` |
| Restore | Restored into a separate temporary MySQL database and compared every original table's row count and data fingerprint, plus column, key, constraint, index and trigger metadata. All 38 tables matched. |
| Write gate | The migration command rechecked the saved file digest and the three migration file hashes. With the old backend stopped, main still matched all baseline data fingerprints before DDL. |

The restore kept SQL comments and compared trigger definitions with Windows line endings normalized. The dump and manifest remain in the ACL-protected AppData folder outside the workspace. The temporary restore schema was removed after verification.

## Migrations applied

| Migration and batch | Actual main schema changes |
| --- | --- |
| `20261127140001_create_subscription_documents.cjs` · 42 | Created `subscription_documents` and added parent indexes `uq_sub_invoice_id_subscription (id, subscription_id)` and `uq_sub_fin_history_id_term (id, subscription_term_id)`. Document storage key is unique. History is indexed on `(subscription_id, document_type, uploaded_at, id)`. CHECK constraints validate file metadata and typed targets. UPDATE and DELETE triggers make the metadata immutable. |
| `20261127140002_create_subscription_financial_adjustments.cjs` · 43 | Created `subscription_financial_adjustments` with unique `(subscription_id, request_fingerprint)`, history index `(subscription_id, effective_date, id)`, a pending-policy CHECK and an INSERT guard relating the evidence to the exact source period. UPDATE and DELETE triggers protect the row. |
| `20261127140003_add_subscription_lifecycle.cjs` · 44 | Added nullable `subscriptions.cancelled_on DATE` and replaced the prior update trigger with `trg_subscriptions_lifecycle_update`. The insert-side scope trigger remains. The date is null on all 54 existing subscriptions. |

Main went from 49 to 52 applied migrations and now has zero pending. MySQL reports 40 InnoDB tables, 187 indexes, 70 enforced CHECK constraints and 49 triggers. Both new tables are empty.

| Table | New columns confirmed from MySQL |
| --- | --- |
| `subscriptions` | Nullable `cancelled_on DATE`. |
| `subscription_documents` | The primary key is `id BIGINT UNSIGNED`. The unsigned INT links are `subscription_id`, `uploaded_by` and the nullable `subscription_term_id`, `invoice_id`, `financial_history_id`, and `renewal_id`. File metadata includes the five-value `document_type`, `original_filename VARCHAR(180)`, `storage_key CHAR(36)`, `mime_type VARCHAR(100)`, `file_size_bytes INT UNSIGNED`, `sha256 CHAR(64)`, and `uploaded_at DATETIME(3)`. |
| `subscription_financial_adjustments` | Keys are `id` and `document_id` as unsigned BIGINT and `subscription_id`, `original_period_id`, and `created_by` as unsigned INT. The record stores `effective_date DATE`, `reason VARCHAR(255)`, `original_values JSON`, `corrected_values JSON`, `request_fingerprint CHAR(64)`, `status VARCHAR(20)`, and `created_at TIMESTAMP(3)`. All columns are required. |

## Actual foreign keys

The live schema contains the following ten additional keys. Nullable target columns are allowed only for document types that do not require them. The [contract ER diagram](phase1-contract-lifecycle-and-documents.md#actual-schema-and-relationships) shows the same relationships.

| Child | Foreign key columns | Parent key |
| --- | --- | --- |
| `subscription_documents` | `subscription_id` | `subscriptions.id` |
| `subscription_documents` | `subscription_term_id, subscription_id` | `subscription_terms(id, subscription_id)` |
| `subscription_documents` | `invoice_id, subscription_id` | `subscription_invoices(id, subscription_id)` |
| `subscription_documents` | `financial_history_id, subscription_term_id` | `subscription_financial_history(id, subscription_term_id)` |
| `subscription_documents` | `renewal_id, subscription_term_id` | `subscription_renewals(id, subscription_term_id)` |
| `subscription_documents` | `uploaded_by` | `users.id` |
| `subscription_financial_adjustments` | `subscription_id` | `subscriptions.id` |
| `subscription_financial_adjustments` | `original_period_id` | `subscription_financial_history.id` |
| `subscription_financial_adjustments` | `document_id, subscription_id` | `subscription_documents(id, subscription_id)` |
| `subscription_financial_adjustments` | `created_by` | `users.id` |

Read-only anti-joins found zero orphan rows across all 94 live foreign keys. Each composite check matched every component.

## Private document storage

`backend/.env` sets `SUBSCRIPTION_DOCUMENT_STORAGE` to `C:\Users\ILINT151\AppData\Local\AssetCentral\private\subscription-documents` and `SUBSCRIPTION_DOCUMENT_MAX_BYTES` to `10485760` (10 MiB). The backend starts under the same local Windows user that owns the private directory. NTFS grants access to that user and SYSTEM. For another installation, set those two keys to an absolute private directory and a reviewed limit, set ACLs for the service account, and restart the backend. Back up document blobs with their database metadata once there are documents.

The frontend has no static mount to the private folder. The service validates the filename, detected content and size for PDF, PNG, JPEG, XLSX and CSV files. It generates an exclusive random storage key and verifies SHA-256 at download. The live API requires authentication for a download and rejects a disallowed origin. Main contains zero file blobs, document rows and invoice rows. Test uploads used a temporary private directory and isolated MySQL.

## Data preservation

The verified backup and post-restart main matched on all 37 original tables apart from the migration ledger. The subscription comparison included every original column. Credential hashes, grants, approval and financial history, sessions and scheduler state were in the comparison. The manifest contains the full before counts and fingerprints.

| Record | Before | After |
| --- | ---: | ---: |
| Employees | 126 | 126 |
| User accounts | 9 | 9 |
| Role grants / organization scope grants | 20 / 2 | 20 / 2 |
| Vendors / products | 19 / 16 | 19 / 16 |
| Subscriptions, all rows | 54 | 54 |
| Regular / domains / archived demo | 17 / 31 / 6 | 17 / 31 / 6 |
| Subscription terms | 52 | 52 |
| Cost Centers | 10 | 10 |
| Active license pools | 6 | 6 |
| Purchased / assigned / pending / available seats | 112 / 66 / 0 / 46 | 112 / 66 / 0 / 46 |
| License allocations / allocation history | 133 / 200 | 133 / 200 |
| Employee organization history | 126 | 126 |
| Financial history / approved monthly allocation ledger | 12 / 0 | 12 / 0 |
| Approval requests / decision history | 0 / 0 | 0 / 0 |
| Notifications | 3 | 3 |
| Sessions | 92 | 92 |
| Subscription documents / pending adjustments | Table absent / table absent | 0 / 0 |

## Running application

The old backend PID 21208 was stopped and replaced by PID 33764 at 14:55:36 UTC. The new process logged connection to `it_asset_management`. Direct API health and Vite's same-origin API proxy both reported HTTP 200 and identified the `main` service. The served Subscription Details module includes all four contract components. Both [Admin Subscriptions](http://localhost:5173/dashboard/admin/subscriptions) and [IT Manager Subscriptions](http://localhost:5173/dashboard/it-manager/subscriptions) opened in Chrome and routed the fresh browser context to sign-in when the live session check returned 401.

Each real Lifecycle, Documents, Invoices and Adjustments endpoint returned 401 without a session, including document download. The permitted upload preflight returned 204 with the filename header allowed, and an unrelated origin received 403. Isolated Chrome fixtures exercised each tab under both staff roles, permission-gated actions, loading, empty data, 503 errors and retry. An authorized signed-in main session was unavailable. Credentials were preserved.

The restart invokes the existing scheduler. The `notification_subscription_expiry` job had already succeeded for 27 November UTC with no failure or lease. Its daily guard therefore left the watermark unchanged on restart. Main had zero eligible expiry candidates. Health remained HTTP 200 after 138 seconds, with zero bytes in the backend error log. The isolated lifecycle suite verifies that the scheduler transitions an eligible contract and deduplicates the notification. No scheduler job was forced on main.

## Regression and audit status

| Run | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Complete backend, all 19 MySQL opt-ins | 278 | 0 | 0 |
| Frontend unit | 118 | 0 | 0 |
| Chrome directory | 71 | 0 | 0 |
| Chrome sign-in | 12 | 0 | 0 |
| Chrome desktop and mobile UI at 1440px and 320px | 18 | 0 | 0 |
| Chrome contract tab loading, error and retry | 8 | 0 | 0 |
| Vite production compilation, 1,826 modules | 1 | 0 | 0 |

The backend run included the previously skipped suites and the 1,000-subscription and 10,000-allocation scale fixture. No write test ran on main.

The [Phase 1 audit](phase1-audit-report.md) and [requirement matrix](phase1-requirement-matrix.md) now record the local deployment. SU06 and SE03 remain PASS with main schema and runtime evidence. SU05 and DB03 retain the remaining commercial-field and logical-model work. FH02 remains blocked by accounting approval. Phase 1 release still requires signed-in acceptance and other outstanding requirements in the audit.
