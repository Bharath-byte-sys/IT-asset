# Phase 1 contract lifecycle and documents

This follow-up covers PRD §§5.5, 5.6, 5.10 and 10, with Technical Design §§7.4, 8.1 and 11.5. The three migrations are deployed in the main local development database. See the [integration report](phase1-main-development-integration.md) for the verified backup, actual storage and live checks, and the [release assessment](phase1-audit-report.md) for wider Phase 1 status.

## Audit changes

| Requirement | Previous status | Updated evidence and remaining condition |
| --- | --- | --- |
| SU05 · Commercial information | PARTIAL | **PARTIAL.** Subscription details can record invoices, classify payment and link contract and invoice documents. Purchase order and vendor portal still need complete form coverage. |
| SU06 · Subscription lifecycle | PARTIAL | **PASS.** Main schema and routes are deployed. Admin actions require a reason and use existing subscription statuses. Isolated tests verify automated expiry and approved renewal recovery. |
| FH02 · Documents and corrections | NOT IMPLEMENTED | **BLOCKED — BUSINESS APPROVAL.** Financial history supports revision evidence and immutable pending-policy records. Official correction posting requires an approved accounting treatment and authority. |
| DB03 · Relational records | PARTIAL | **PARTIAL.** One document table and one adjustment table implement ownership constraints. The wider logical-entity and type review remains in the matrix. |
| SE03 · Secure uploads | PARTIAL | **PASS.** Authenticated upload/retrieval checks passed in isolation. Main uses ACL-restricted AppData storage and requires a session for downloads. Production storage remains an environment check. |
| RE01 · Renewals | PASS | **PASS.** A saved renewal can link directly to supporting evidence. Approved completion after expiry can restore service and preserve original history. |
| Design M7 / W7 / W8 / V3 | PARTIAL / PARTIAL / PARTIAL / NOT IMPLEMENTED | **PASS / PARTIAL / PASS / PASS.** Checked Manager restrictions, invalid transitions, persisted scheduled expiry and file format rejection. Invalid transitions return 409, while the Design specifies 422. [Individual cases](phase1-technical-tests.md) |

## Where to use it

In **Subscriptions → All Subscriptions**, open **View** in the [Admin workspace](http://localhost:5173/dashboard/admin/subscriptions) or [IT Manager workspace](http://localhost:5173/dashboard/it-manager/subscriptions). Subscription details expose lifecycle, document history, invoice and adjustment tools according to server actions. **Renewals** opens the renewal details with document evidence for its saved renewal record. Archived contracts can be opened from the subscription register's archived history. Viewing a document presents metadata and, for supported images, an authenticated preview. Downloads require the same subscription and access checks.

An Admin reviews current assignments, pending reservations and the affected financial periods before confirming cancellation. The effective date is the current UTC date. Cancellation closes the applicable open financial period through the existing financial history service and leaves allocations in place. Staff with the existing license revocation grant can revoke individually from the outstanding list. Archive requires zero assigned and pending seats and no pending approval. Suspension leaves current allocations and pricing history in place. Reactivation requires an eligible current term. Scheduled expiry uses the saved term end date, inclusive through its last day. A renewal reminder date alone cannot expire a contract.

## API paths

Routes below use `/api/v1`. Mutations require origin verification and CSRF. Staff capability flags describe available operations and never replace server authorization.

| Method and path | Contract |
| --- | --- |
| `GET /subscriptions/:id/lifecycle` | Current status, allowed actions, assigned and reserved capacity, applicable financial periods, and cancellation/archival prerequisites. Allocation detail uses existing license permissions. |
| `POST /subscriptions/:id/{suspend,reactivate,cancel,expire,archive}` | Admin with the existing subscription settings authority. Each accepts a reason. Cancellation also requires `cancellationDate` and explicit `confirmed: true`. |
| `GET /subscriptions/:id/documents` | Authorized metadata history and available target choices. Optional filters are `documentType` and `relatedRecordId`. |
| `POST /subscriptions/:id/documents` | Raw bytes with permitted `Content-Type`, percent-encoded `X-Document-Filename`, and query fields `documentType` and optional/required `relatedRecordId` depending on type. |
| `GET /subscriptions/:id/documents/:documentId` · `GET /subscriptions/:id/documents/:documentId/download` | Scope-checked metadata and attachment download. The response omits disk location and storage key. |
| `GET/POST /subscriptions/:id/invoices` | List saved invoice data or record a verified genuine invoice on an eligible contract. Contract locking serializes duplicate invoice-number checks. |
| `PATCH /subscriptions/:id/invoices/:invoiceId/payment` | Record paid date and payment reference for an eligible invoice. An identical replay is safe. A different recorded payment is rejected. Payment status is separate from official expenditure. |
| `GET/POST /subscriptions/:id/financial-adjustments` | List pending corrections or record one as an authorized Admin. Submit the source period, matching supporting document, effective date, reason, quantity and appropriate price, discount and tax values. |

## Actual schema and relationships

Before integration, main had `subscriptions`, `subscription_terms`, `subscription_invoices`, `subscription_financial_history`, `subscription_renewals`, `users`, `audit_logs` and `notification_logs`. It had neither `attachments` nor `subscription_documents`. The following relationships were exercised in isolated MySQL and confirmed read-only after deployment to the main local schema. See the [integration report](phase1-main-development-integration.md#actual-foreign-keys).

```mermaid
erDiagram
    subscriptions ||--o{ subscription_terms : "subscription_id"
    subscriptions ||--o{ subscription_invoices : "subscription_id"
    subscription_terms ||--o{ subscription_financial_history : "subscription_term_id"
    subscription_terms ||--o{ subscription_renewals : "subscription_term_id"
    subscriptions ||--o{ subscription_documents : "subscription_id"
    subscription_terms o|--o{ subscription_documents : "subscription_term_id + subscription_id"
    subscription_invoices o|--o{ subscription_documents : "invoice_id + subscription_id"
    subscription_financial_history o|--o{ subscription_documents : "financial_history_id + subscription_term_id"
    subscription_renewals o|--o{ subscription_documents : "renewal_id + subscription_term_id"
    users ||--o{ subscription_documents : "uploaded_by"
    subscriptions ||--o{ subscription_financial_adjustments : "subscription_id"
    subscription_financial_history ||--o{ subscription_financial_adjustments : "original_period_id"
    subscription_documents ||--o{ subscription_financial_adjustments : "document_id + subscription_id"
    users ||--o{ subscription_financial_adjustments : "created_by"
    users o|--o{ audit_logs : "actor_user_id"
```

The document-type check requires the correct combination of target columns. A contract file can be linked directly to the subscription or to its term. An invoice file belongs to an invoice under the same subscription. Revision or adjustment evidence links to an exact financial period and term. Renewal evidence links to a specific renewal and its term. Immutable database triggers protect file metadata, and the adjustment insert guard ensures the evidence belongs to the original financial period. Lifecycle adds `subscriptions.cancelled_on` and updates the existing transition safeguards. Central audit entries carry state and event details with the verified actor. Central notification deduplication protects repeat scheduled expiry runs.

The document service accepts PDF, PNG, JPEG, XLSX and UTF-8 CSV. It verifies structural content and uses a configurable per-file byte limit, default 10 MiB and maximum 25 MiB. An exclusive random storage key prevents overwriting. The service checks size and SHA-256 on reads. Storage is private, outside the application workspace. Historical files are append-only, so correction evidence remains linked even if the contract status changes.

Adjustments use the existing decimal calculator and store original and corrected snapshots, the evidence document, the effective date, reason and actor. Corrections preserve recorded FX and existing discount and tax when omitted. The schema only accepts `pending_policy`. No API posts an adjustment to official expenditure. Archived invoices, documents and adjustments are read-only. Recording an invoice or settling its payment cannot alter financial history or a closed month.

## Deployment and backup

Deployment uses a verified database backup and private document storage under the API service account. Back up database metadata and private file contents together. Verify that file ACLs exclude unrelated users, use an absolute storage directory outside the workspace, and set the reviewed limit in `SUBSCRIPTION_DOCUMENT_MAX_BYTES`. Main local development applied the following three migrations, in order, after verifying its full 38-table baseline backup:

1. [20261127140001_create_subscription_documents.cjs](../backend/database/migrations/20261127140001_create_subscription_documents.cjs)
2. [20261127140002_create_subscription_financial_adjustments.cjs](../backend/database/migrations/20261127140002_create_subscription_financial_adjustments.cjs)
3. [20261127140003_add_subscription_lifecycle.cjs](../backend/database/migrations/20261127140003_add_subscription_lifecycle.cjs)

Main now has 52 applied migrations with none pending. The updated API and both subscription routes are reachable. The live auth check returned 401 in a fresh context. No authorized main session was available. Authenticated browser fixtures used synthetic roles and database write tests used isolated schemas and temporary files. See the [main integration verification](phase1-main-development-integration.md) for latest regression and the 37 unchanged original table fingerprints.

## Original implementation verification and source

| Run | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| Full backend with relevant opt-in MySQL suites, including dashboard, reporting, approvals and renewals | 271 | 0 | 7 |
| Final targeted lifecycle, renewal, notification, subscription and allocation regression | 31 | 0 | 0 |
| Final targeted document and invoice/adjustment MySQL regression | 4 | 0 | 0 |
| Full frontend unit regression | 118 | 0 | 0 |
| Targeted Chrome directory regression | 30 | 0 | 0 |
| Vite production build, 1,826 modules | 1 | 0 | 0 |

The seven skipped opt-ins in the full backend run cover access grants, Cost Center operations and demo seeding, employee import/master, the scale benchmark and account provisioning. The final finance rerun used test uploads into private, temporary storage. It checked concurrent duplicate invoices, cross-subscription evidence refusal, repeat payments, rollback after a rejected audit event, recorded FX, immutable correction snapshots and an unchanged official ledger. Format tests used inert signature bytes with mismatched filenames/content types, alongside supported files. The lifecycle test verifies cancellation confirmation, recorded financial close, approval and archive guards, employee revocation, scheduled expiry and deduplicated notifications. The final suite also checks that ordinary regular-subscription results exclude archived contracts and that the archived list and direct detail retain them.

- Backend entry points and services. [API composition](../backend/src/api/index.js) · [Lifecycle](../backend/src/modules/subscription-lifecycle/subscription-lifecycle.service.js) · [Financial operations](../backend/src/modules/subscriptions/subscription-financial-operations.service.js) · [Document service](../backend/src/modules/subscription-documents/subscription-document.service.js) · [Format validation](../backend/src/modules/subscription-documents/document-content.js)
- Frontend entry points. [Subscription Details](../frontend/src/modules/admin/records/SubscriptionDetailDialog.jsx) · [Contract workflows](../frontend/src/modules/subscription-contract/ContractResource.jsx) · [Financial history](../frontend/src/modules/finance/FinancialDetails.jsx) · [Renewal Details](../frontend/src/modules/renewals/RenewalDetailsDialog.jsx)
- Tests. [Lifecycle and expiry](../backend/tests/subscription-lifecycle-mysql.test.js) · [Financial operations](../backend/tests/subscription-financial-operations-mysql.test.js) · [Documents](../backend/tests/subscription-documents.test.js) · [Chrome contract scenarios](../frontend/tests/directory-e2e/subscription-contract.spec.js)

### Modified files by area

- Database. The three ordered migrations above.
- Backend. `src/api/index.js`, `src/modules/auth/auth.http.js`, `src/modules/subscription-lifecycle/{subscription-lifecycle.routes,subscription-lifecycle.service}.js`, `src/modules/subscription-documents/{document-content,subscription-document.routes,subscription-document.service}.js`, `src/modules/subscriptions/{subscription-financial-operations.routes,subscription-financial-operations.service,subscription-financial.repository,subscription.repository}.js`, `src/modules/renewals/{renewal.repository,renewal-approval.integration,renewal.service}.js`, `src/modules/licenses/{license-allocation-mutations,license-allocation-lifecycle}.js`, `src/modules/notifications/notification-jobs.js` and `backend/.env.example`.
- Frontend. `src/api/{client,subscription-contract.api}.js`, `src/modules/admin/records/{AdminRecordsPage,SubscriptionDetailDialog}.jsx`, `src/modules/finance/FinancialDetails.jsx`, `src/modules/renewals/RenewalDetailsDialog.jsx`, `src/modules/notifications/notification-presentation.js` and the components and styles under `src/modules/subscription-contract/`.
- Tests. New contract lifecycle, finance and document backend fixtures and Chrome contract coverage, plus updated subscription API, renewal workflow and Chrome renewal assertions.
