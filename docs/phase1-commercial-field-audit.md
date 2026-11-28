# Phase 1 commercial field audit

The original *PRODUCT REQUIREMENT DOCUMEN1.docx* covers vendors in §5.3, pp. 7–8, products in §5.4, pp. 8–10, subscriptions in §5.5, pp. 10–14, and financial history in §5.6, pp. 14–15. The companion *Subscription & License Management – Analysis and Technical Design* covers vendors in §7.2, pp. 23–25, products in §7.3, p. 25, and subscriptions in §7.4, pp. 25–29.

**Before** refers to the baseline implementation. **After** describes field coverage in the updated app. Implemented fields have applicable validated entry and read paths. Partial fields have a missing path, validation gap, or material workflow difference. Missing fields lacked storage and application paths. The baseline schema and release evidence are documented separately. [Schema inventory](phase1-schema-inventory.md) · [Requirement matrix](phase1-requirement-matrix.md)

## Vendor catalog

POST `/vendors` creates records. PATCH `/vendors/:id` changes metadata and the existing contact. PATCH `/vendors/:id/status` retains the dedicated status action. The corresponding GET routes return directory and detail data. Vendor and Product write actions require the existing Admin settings grant, and authorized Managers can use View. The vendor lock protects contact updates and the duplicate email check. Status changes preserve vendor IDs and their historical relationships.

| Field | Before | After | MySQL, validation and application path |
| --- | --- | --- | --- |
| Vendor name | Implemented | Implemented | Required `vendors.vendor_name VARCHAR(255)`. Nonblank and unique after trimming under a case-insensitive collation. Add, Edit, View, list and search. |
| Vendor code | Partial | Implemented | Optional unique `vendors.vendor_code VARCHAR(50)`. Add now suggests a code from the name. Edit shows the saved code read-only and the server rejects changes. Legacy nulls stay null. |
| Vendor category | Implemented | Implemented | Nullable `vendors.vendor_category VARCHAR(100)`. Validated text in Add/Edit, View, list and search. |
| Website | Implemented | Implemented | Nullable `vendors.website VARCHAR(255)`. HTTP(S) without embedded credentials. Add, Edit, View and list. |
| Contact person | Implemented | Implemented | `vendor_contacts.contact_name VARCHAR(255)`, required with a new or changed contact. Contact ID is reused in Edit. View and list use linked contacts. |
| Contact email | Implemented | Implemented | `vendor_contacts.contact_email VARCHAR(255)`, required and format-checked with a contact. Duplicate emails for the same vendor are rejected. |
| Contact number | Implemented | Implemented | Nullable `vendor_contacts.contact_phone VARCHAR(30)`. Add, Edit, View and list use the same contact. |
| Address | Missing | Implemented | New nullable `vendors.address VARCHAR(1000)`. Add/Edit submit trimmed multiline `address`. GET detail and View return it. |
| GST number | Missing | Implemented | New nullable `vendors.gst_number CHAR(15)`. Add/Edit submit `gstNumber`. The service normalizes case and validates structure. GET detail and View return it. |
| Notes | Implemented | Implemented | Nullable `vendors.notes TEXT`, with a 3,000-character service limit. Add, Edit and View. |
| Status | Partial | Implemented | `vendors.status VARCHAR(20)`, defaults active. Add/Edit now expose active/inactive directly. A change requires a reason, including through the dedicated action. View, list and status filter use it. |
| Subscription count | Implemented | Implemented | Directory and View derive the count of linked operational subscriptions. |
| Total monthly cost | Implemented | Implemented | Directory and View total verified amounts for active subscriptions by currency. A required missing price leaves the result unavailable. |

The centralized vendor audit records address, GST and contact changes, and a reason accompanies status changes. Existing contact rows retain their IDs. The name index normalizes leading and trailing spaces. Internal spacing variants remain a difference from a literal reading of the Design's name rule. [Catalog validation](../backend/src/modules/vendors/catalog.service.js) · [Catalog transactions and audit](../backend/src/modules/vendors/catalog.repository.js) · [Vendor dialog](../frontend/src/modules/admin/vendors/VendorDialog.jsx)

## Product catalog

POST/GET `/products` and GET/PUT `/products/:id` remain the primary write and read paths. GET `/products/license-types` supplies active operational license type choices from the existing master. The Product audit snapshots include the default license type.

| Field | Before | After | MySQL, validation and application path |
| --- | --- | --- | --- |
| Product name | Implemented | Implemented | Required `products.product_name VARCHAR(255)`, unique per vendor after trimming. Add, Edit, View, list and search. |
| Vendor | Partial | Implemented | Required `products.vendor_id INT UNSIGNED` FK to `vendors.id`. New assignments require an active vendor. Linked products keep their vendor. An unchanged inactive vendor remains readable. |
| Product category | Implemented | Implemented | Required `products.category_id INT UNSIGNED` FK to the configurable `product_categories` master. New assignments require an active category. Saved inactive relationships and protected domain classification are handled in Edit. |
| Product description | Partial | Implemented | Nullable `products.description TEXT`, validated to the database byte limit. Add/Edit already saved it, and View now displays it. |
| Product website | Partial | Implemented | Nullable `products.product_website VARCHAR(255)`, validated as HTTP(S). View now displays the value saved in Add/Edit. |
| Default billing type | Partial | Implemented | Nullable `products.default_billing_type VARCHAR(30)`. Add, Edit, View and list. A supported billing cycle suggests a value on a new subscription draft with an empty cycle. Legacy custom text remains readable. |
| License type | Missing | Implemented | New nullable `products.default_license_type_id INT UNSIGNED` with a restrictive FK to `license_types.id`. Add/Edit submit `defaultLicenseTypeId`; reads expose the ID and name. The purchase form can suggest an active default. A saved unavailable type can be retained or cleared. |
| Status | Implemented | Implemented | `products.status VARCHAR(20)` with active/inactive validation. Add, Edit, View, list and status filter. Audited via the existing product events. |

Catalog defaults leave existing contract terms and pools intact. The Product duplicate guard gives a validation message. The Design's duplicate-record shortcut and product status-change reason remain open. [Catalog API](../backend/src/modules/vendors/catalog.routes.js) · [Product editor](../frontend/src/modules/admin/records/ProductEditor.jsx) · [Product details](../frontend/src/modules/admin/records/AdminRecordsPage.jsx) · [Catalog migration](../backend/database/migrations/20261128000001_add_catalog_commercial_fields.cjs)

## Subscription contracts

Both staff workspaces share the editor and detail routes. Drafts use POST `/subscriptions` and PATCH `/subscriptions/:id`, with GET detail and catalog lookups. Managers require the existing view and applicable create/edit grants. Admin settings and purchase permissions govern direct activation, and Manager submission goes through the existing approval route. An active metadata-only PATCH requires the current revision and the descriptive field allowlist.

### A. General information

| Field | Before | After | MySQL, validation and application path |
| --- | --- | --- | --- |
| Subscription name | Implemented | Implemented | Required nonblank `subscriptions.subscription_name VARCHAR(255)`. Draft Add/Edit, View title, list and search. |
| Vendor | Implemented | Implemented | Required `subscriptions.vendor_id INT UNSIGNED` FK to `vendors.id`. Validated draft choice. View, list, search and filter reuse the relation. |
| Product | Implemented | Implemented | Required `subscriptions.product_id INT UNSIGNED` and composite vendor/product FK. Draft choices follow the selected vendor. View, list, search and filter read it. |
| Subscription description | Partial | Implemented | Existing nullable `subscriptions.description TEXT`. Draft Add/Edit and active metadata edit submit `description`; View displays it. The form and API enforce text limits. |
| Subscription reference ID | Partial | Implemented | Existing nullable unique `subscriptions.subscription_reference_id VARCHAR(100)`. Add/Edit submit `subscriptionReferenceId`. The service reserves demo codes and rejects duplicates. View and register search read it. |
| External vendor account ID | Partial | Implemented | Existing nullable `subscriptions.external_vendor_account_id VARCHAR(255)`. Add/Edit submit `externalVendorAccountId`, View shows the value, and audit redacts the value. The form and API accept up to 255 characters. |
| Subscription owner | Partial | Implemented | Existing nullable `subscriptions.owner_employee_id INT UNSIGNED` FK to `employees.id`. Add/Edit submit `ownerEmployeeId`; new choices must be active with no exit date. View and register show the linked name. |
| Responsible IT Manager | Partial | Implemented | Existing nullable `subscriptions.responsible_it_manager_user_id INT UNSIGNED` FK to `users.id`. Add/Edit submit `responsibleManagerUserId`; new choices require an active IT Manager account linked to an active employee with no exit date. View displays the name and saved legacy choices remain selectable. |
| BUH | Implemented | Implemented | Nullable unsigned FK `subscriptions.buh_id` to `buh_master.id`. Cascading draft selection, View, list and filter use existing hierarchy. |
| Division | Implemented | Implemented | Nullable unsigned FK `subscriptions.division_id` to `divisions.id`. Draft choice follows the BUH. View, list and filter account for inherited ownership. |
| Department | Implemented | Implemented | Nullable unsigned FK `subscriptions.department_id` to `departments.id`. Draft choice follows Division. View, list and filter use the value. |
| Cost Center | Implemented | Implemented | Nullable unsigned `subscriptions.cost_center_id`, with a composite FK to the center and its Department. Draft Add/Edit checks eligibility and preserves a saved inactive assignment. View shows the center. |
| Status | Implemented | Implemented | Required `subscriptions.status VARCHAR(30)` with lifecycle checks and authorization. Add starts in Draft. Edit shows status read-only. Dedicated lifecycle actions, View and register status filter use the saved value. |

Active name, catalog, scope and financial terms stay protected from ordinary edit. Draft owners, managers, organizational scope and references can be blank. Design §7.4 describes stricter recommended checks at approval or activation for owner, Manager, BUH/Division and dedicated Department/reference handling. Those additional requiredness rules remain open.

### B. Subscription configuration

| Field | Before | After | MySQL, validation and application path |
| --- | --- | --- | --- |
| Plan name | Partial | Implemented | Existing nullable `subscription_terms.plan_name VARCHAR(255)`. Draft Add/Edit now saves `planName` and prefills Opening Purchase. View, register and plan filter use it. |
| License type | Implemented | Implemented | `subscription_license_pools.license_type_id INT UNSIGNED` FK to `license_types.id`. Selected in Opening Purchase and validated as active. Product default suggestion is available. View shows a sole type when applicable and License Pools shows individual pools. |
| Billing cycle | Implemented | Implemented | `subscription_terms.billing_cycle VARCHAR(30)` with a supported-cycle check. Drafts now support null so known term metadata can be saved with an unknown cycle. Opening still requires a valid cycle. View, register and filter use it. |
| Billing start date | Partial | Implemented | Existing nullable `subscription_terms.billing_start_date DATE`. Draft Add/Edit accepts `billingStartDate` and validates chronology. Opening preserves an explicit saved value and otherwise uses its effective date. View displays the term date. |
| Subscription start date | Partial | Implemented | Existing nullable `subscription_terms.start_date DATE`. Draft Add/Edit accepts `startDate`; purchase checks it against the effective date and preserves it. View displays it. |
| Subscription end date | Partial | Implemented | Existing nullable `subscription_terms.end_date DATE`. Draft Add/Edit accept `endDate` after the start and at or after saved renewal when applicable. View, expiry and approved renewals use it. |
| Renewal date | Partial | Implemented | Existing nullable `subscription_terms.renewal_date DATE`. Draft Add/Edit now stages it. Recurring purchase validates a renewal date. One-time purchases clear renewal settings. View, register and date filter read it. |
| Auto renewal | Partial | Implemented | Existing `subscription_terms.auto_renewal TINYINT(1)`. Draft Add/Edit and approved renewal accept the setting. View presents the saved boolean. |
| Renewal notice period | Partial | Implemented | Existing nullable `subscription_terms.renewal_notice_days INT UNSIGNED`. New draft values accept a whole number from 0 to 365. An unchanged legacy value is preserved. View, renewal and reminder use the saved term. |
| Purchased license quantity | Implemented | Implemented | Opening Purchase verifies a positive whole quantity. `subscription_license_pools.purchased_quantity INT UNSIGNED` holds pool capacity and financial history keeps the quantity effective for its period. Register shows purchased, allocated and available seats. |
| Maximum allowed users | Missing | Implemented | New nullable `subscription_terms.maximum_allowed_users INT UNSIGNED` with a positive check. Draft Add/Edit and View use `maximumAllowedUsers`. Opening, pool setup and revision, and approved renewal validate against the limit. |

The term FK is `subscription_terms.subscription_id` to `subscriptions.id`, with a unique current-term rule. Renewals link prior and successor terms. Capacity revisions that create a successor retain its commercial metadata. The term migration supplies no historical backfill. [Subscription migration](../backend/database/migrations/20261128000002_add_subscription_commercial_fields.cjs) · [Draft validation](../backend/src/modules/subscriptions/subscription-draft.validation.js) · [Opening purchase](../frontend/src/modules/admin/records/SubscriptionOpeningPurchase.jsx)

### C. Financial information

Opening Purchase and the approved renewal/revision paths collect verified contractual inputs. Draft source amounts stay identified as unverified. Tax and total are calculated on the server and displayed read-only after saving. Dedicated invoice entry and payment apply to eligible saved contracts.

| Field | Before | After | MySQL, validation and application path |
| --- | --- | --- | --- |
| Currency | Implemented | Implemented | Required `subscription_financial_history.currency VARCHAR(3)`, validated as a three-letter code. Opening, approved revision/renewal, Financial History and cost display use it. |
| Unit price | Implemented | Implemented | `subscription_financial_history.unit_price DECIMAL(14,2)`. Opening validates nonnegative money and accepts a fixed price for fixed billing. Financial History reads the saved price. |
| Quantity | Implemented | Implemented | `subscription_financial_history.quantity INT` snapshots purchased quantity. The opening form uses one verified quantity input and Financial History displays it. |
| Discount | Implemented | Implemented | `subscription_financial_history.discount_amount DECIMAL(14,2)`. Server checks money and rejects amounts above gross. The result is stored and displayed in Financial History. |
| Tax percentage | Implemented | Implemented | `subscription_financial_history.tax_percentage DECIMAL(7,4)`. Server validates 0–100 percent and precision. Financial History displays the rate. |
| Tax amount | Implemented | Implemented | Server-calculated `subscription_financial_history.tax_amount DECIMAL(14,2)`. View/History displays it read-only. |
| Total amount | Implemented | Implemented | Required server-calculated `subscription_financial_history.total_amount DECIMAL(14,2)`. View, register and verified cost filters use the saved value. |
| Billing frequency | Implemented | Implemented | Reuses `subscription_terms.billing_cycle`. The same cycle drives the draft, purchase, details and filter. |
| Payment method | Implemented | Implemented | Nullable `subscription_invoices.payment_method VARCHAR(100)`. Existing Record Invoice and invoice detail use `paymentMethod`. |
| Purchase order number | Missing | Implemented | New nullable `subscription_terms.purchase_order_number VARCHAR(100)`. Draft Add/Edit accepts `purchaseOrderNumber`, Opening Purchase displays the drafted value, View reads it and approved renewal may use a new value. |
| Invoice number | Implemented | Implemented | `subscription_invoices.invoice_number VARCHAR(100)`, required for new entry. A locked per-subscription duplicate check protects repeat records. Invoices shows the saved number. |
| Invoice date | Implemented | Implemented | `subscription_invoices.invoice_date DATE`, required and checked against future dates for new invoices. Invoices displays it. |
| Invoice attachment | Implemented | Implemented | The private `subscription_documents` row links `invoice_id` and `subscription_id`. Existing authorized upload, metadata and download are tied to a saved invoice. |
| Payment reference | Implemented | Implemented | `subscription_invoices.payment_reference VARCHAR(255)`. Record Payment requires a reference and paid date. Invoices displays it. Identical replay is safe and conflicting changes are rejected. |

### D. Additional information

| Field | Before | After | MySQL, validation and application path |
| --- | --- | --- | --- |
| Contract document | Implemented | Implemented | Existing private `subscription_documents` row links the contract and optionally the term. The saved contract exposes permission-checked upload, View and download. |
| Vendor portal URL | Missing | Implemented | New nullable `subscriptions.vendor_portal_url VARCHAR(2048)`. Draft and active metadata edits accept `vendorPortalUrl`, validated as HTTP(S) without embedded credentials. View displays it and audit redacts the value. |
| Internal notes | Partial | Implemented | Existing `subscriptions.internal_notes TEXT`. Authorized Add/Edit and View use human notes while preserving the structured imported intake metadata. Audit records changes with redacted values. |
| Created by | Partial | Implemented | Existing nullable unsigned `subscriptions.created_by` FK to `users.id`. Authenticated create saves the actor. View resolves the linked employee name. Historical missing actors stay unknown. |
| Created date | Partial | Implemented | Existing database-managed `subscriptions.created_at TIMESTAMP(3)`. Edit and View display the saved date read-only. |

The existing flow places license, quantity and verified financial inputs in Opening Purchase, and records invoice or contract files after saving. The Design's single-form flow and read-only calculated figures before confirmation remain workflow differences. [Subscription editor](../frontend/src/modules/admin/records/SubscriptionEditor.jsx) · [Subscription details](../frontend/src/modules/admin/records/SubscriptionDetailDialog.jsx) · [Invoice and document workflow](phase1-contract-lifecycle-and-documents.md)

## Listing, audit and preservation

- The regular Subscription register searches name, vendor, product, internal ID and reference. The paged list includes plan, owner, BUH, Division, Department, purchased/allocated/available seats, cycle, recorded cost, status and renewal date. Filters cover vendor/product, plan, organization, cycle, status, renewal date span and currency-qualified verified cost span. [Register query](../backend/src/modules/subscriptions/subscription.repository.js) · [Register controls](../frontend/src/modules/admin/records/SubscriptionRegisterFilters.jsx)
- The schema uses `subscription_terms` for term-specific plan, dates, capacity limit and PO. `subscription_invoices` holds invoice and payment data. `subscription_documents` implements the existing private attachment relationship. No separate `subscription_plans` or `attachments` tables are deployed. Owner, creator, responsible Manager, Cost Center and type reuse their existing masters. [Schema inventory](phase1-schema-inventory.md) · [Document relationships](phase1-contract-lifecycle-and-documents.md#actual-schema-and-relationships)
- Draft create/update and active metadata changes write central audit events, with revision checks and redaction of account, URL and note values. Opening purchase, pricing changes, renewal, invoice, payment and document operations retain their governed audit paths. [Subscription repository](../backend/src/modules/subscriptions/subscription.repository.js) · [Financial operations](../backend/src/modules/subscriptions/subscription-financial-operations.service.js)
- Financial history stores immutable effective-dated inputs and outputs under the corresponding term. Opening creates the first period, revisions append to history, and renewal relates its successor term to the prior term. The protected accounting period and posting operations remain governed by the existing approval policy. The correction workflow records a pending adjustment and linked evidence. Official posting awaits accounting authority and treatment. [Financial safeguards](phase1-finance-and-security.md)
- Catalog verification includes 10 API tests, six Chrome fixture tests, a real isolated MySQL audit test and an isolated migration exercise covering legacy vendor, contact and product rows, FK enforcement and rollback protection. Subscription lifecycle, purchase, renewal and invoice/financial suites exercise commercial persistence and historical relationships. The integrated test and deployment results are recorded in the release assessment. [Phase 1 audit](phase1-audit-report.md)
