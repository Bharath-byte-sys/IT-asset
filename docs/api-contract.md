# Backend authentication API

The local API base is `http://127.0.0.1:5000/api/v1`. The standard
frontend origin is `http://127.0.0.1:5173`. Using `127.0.0.1` for
both keeps browser requests same-site for the session cookies.

Set `AUTH_ENABLED=true` after applying the two targeted authentication
migrations and permission seed. Local employee-code testing also requires
`NODE_ENV=development`, `AUTH_LOCAL_EMPLOYEE_CODE_PASSWORDS=true`, a
loopback frontend origin, and a loopback database. Keep that opt-in off outside
local development. [Backend setup](../backend/README.md)

| Method | Relative path | Request | Response |
| --- | --- | --- | --- |
| GET | `/auth/csrf` | None | `{ csrfToken }` and an HTTP-only verification cookie |
| POST | `/auth/login` | `{ email, password }` | `{ user, passwordChangeRequired }` and an HTTP-only session cookie |
| GET | `/auth/me` | Session cookie | `{ user, passwordChangeRequired }` |
| POST | `/auth/logout` | `{}` | Revokes the session and clears its cookie |
| POST | `/auth/change-password` | `{ newPassword }` | Replaces a temporary password and ends existing sessions |
| POST | `/auth/forgot-password` | `{ email }` | Identical HTTP 202 for any valid email format, with email and operator recovery instructions |
| POST | `/auth/reset-password` | `{ token, password }` | Consumes a short-lived reset token and ends existing sessions |

The client sends credentials and the configured `Origin`. For an approved POST or PUT, it
first requests `/auth/csrf` and sends the returned value in `X-CSRF-Token`
with the matching cookie. The `user` object includes `id`, `email`,
`displayName`, and `role`. Login uses the existing employee record's
`work_email`. The frontend checks `/auth/me` to restore a valid session.

The local temporary credential expires 24 hours after provisioning. It can
only establish a session for password change, account discovery and sign-out
for up to 15 minutes. The opt-in `AUTH_LOCAL_EXPIRED_PASSWORD_RECOVERY` mode
also permits a verified, expired credential from the existing approved
provisioning manifest to open Change Password, with no extension to that
credential's expiry. This mode requires direct loopback development requests.
The recovery session is limited to 15 minutes and ends if the backend restarts.
The existing CSRF and rate limits apply. Once a password changes or a reset
succeeds, sign in again with the new password. Use 15 to 256 characters and
choose a password different from the Employee Code. Regular sessions expire
after eight hours. [Local recovery setup](../backend/README.md#recover-an-expired-local-development-password)

With the separate `AUTH_DEV_EMPLOYEE_CODE_DIRECT_LOGIN` flag enabled in
development, a direct-loopback login with an approved temporary Employee Code
can establish a 15-minute read-only preview session. Login and session restore
return `developmentPreview: true` only for a preview. The session uses the
existing MySQL role and current grants, and the temporary password stays
unchanged. Only explicitly approved GET routes accept preview. Business writes
return HTTP 403. Preview is refused by the scoped approval and financial policy.
[Preview setup](../backend/README.md#preview-role-dashboards-on-the-local-machine)

The database stores Argon2id password hashes and SHA-256 digests of random
session and reset tokens. Local recovery and preview sessions use HMAC-SHA-256
with a key held only by the running backend. With an approved transport configured, the recovery
request queues delivery after sending the generic response. It uses the address
on the active employee account and leaves any unexpired reset token in place.
An issued token is valid for 15 minutes. Without a transport the endpoint gives
the same instructions and issues no token.

The reset page reads the token from the link's URL fragment and removes it
from the address bar. It submits the token only in the reset request body.
Successful redemption consumes the token and revokes all sessions for the
account. Login, recovery requests and password changes have per-IP rate limits.
[Operator recovery setup](../backend/README.md#password-recovery)

## Role dashboards

Every dashboard endpoint is a GET that checks the session, required role,
and role permission. A successful response contains
`{ user, role, capabilities }`. The capability list comes from the
current grants for that role and the dashboard policy.

| Role | API path | Browser route |
| --- | --- | --- |
| `admin` | `/dashboards/admin` | `/dashboard/admin` |
| `it_manager` | `/dashboards/it-manager` | `/dashboard/it-manager` |
| `business_user` | `/dashboards/business-user` | `/dashboard/business-user` |

A missing, expired, or revoked session receives HTTP 401. A valid session
without the required role or permission receives HTTP 403. A session
restricted to password change opens `/change-password` in the frontend.
Protected APIs reject temporary sessions with HTTP 403 and reject local recovery
sessions with HTTP 401. The Business User dashboard also returns an
`organizationScopeConfigured` boolean for the signed-in user. It reports
whether a scope row exists. The scoped endpoints verify effective access separately.

### Business User dashboard data

Both endpoints require a full Business User session, `dashboard.business_user.view`,
`organization.finance.view`, and one or more explicit BUH, Division, or Department grants.
Scope resolution and data queries run in one read-only transaction.
BUH and Division grants include their descendants. Overlapping grants match a ledger or subscription row once.

| GET path | Query and response |
| --- | --- |
| `/dashboards/business-user/scope` | No filters. Returns `grants: [{ level, id, name }]` and the authorized `divisions` and `departments`. Departments include `divisionId`. |
| `/dashboards/business-user/report` | Optional `buhId`, `divisionId`, `departmentId` and `month` (`YYYY-MM` or a month number in the current year). Filters must be inside the grant scope and match the selected hierarchy. Returns approved posted expenditure, year-to-date and monthly comparisons by currency, and scoped current active subscriptions. Only in the dedicated dashboard fixture database (`npm run setup:buh-demo`, `start:dashboard-fixture`) the response also carries a separate `demoExpenditure` (`source: 'demo'`, `label: 'DEMO / PROJECTED'`, same shape; defaults to the latest demo month). It is never included in `expenditure` and is absent on the main database. |
| `/dashboards/business-user/physical-assets` | Phase 2, read-only GET (`Cache-Control: no-store`). Optional `buhId`, `divisionId`, `departmentId`, which must be inside the grant scope. Visibility follows the asset's owning department → division → BUH; unowned assets are not shown. `official` holds KPI counts, procurement cost by currency, net book value (`status: 'not_available'` until every asset has a posted, unreversed depreciation entry), charts and the PRD §5.16 reports. Warranty warnings use a 30-day window, and an asset without an active warranty is `not_recorded`. `sample` lists SAMPLE / TEST hardware separately; it is never counted in `official`. Employee codes are withheld while codes are protected. |

Malformed or unsupported filters receive HTTP 400. A filter outside the
resolved scope, a missing grant, or a missing permission receives HTTP 403.
An unavailable scope schema receives HTTP 503. The server resolves grants from
the session. Expenditure matches the ownership saved on each approved ledger row.
Current active subscriptions match the current hierarchy. The dashboard uses calendar year-to-date until a
company financial year is configured and displays source currencies separately.
It shows the distinct active subscriptions with posted in-scope expenditure in
the selected month and the current operational count as separate figures.
The category comparison keeps current month, previous month, and variance by
source currency.

## Reports and exports

IT Admin report access uses the existing `dashboard.admin.view` permission.
IT Managers need `reports.view` and the permission for the underlying data.
License reports require `licenses.view` for both staff roles. IT Manager
expenditure reports require `subscriptions.view`. BUH financial access uses
the scoped dashboard endpoints above.

| GET path | Use |
| --- | --- |
| `/reports/catalog` | Permitted report types, columns, current UTC date, and filter options. |
| `/reports/:type` | Filtered report rows, summary, and pagination. |
| `/reports/:type/export` | All matching authorized rows in report sort order. Set `format=xlsx` or `format=pdf`. |

Use `from` and `to` (ISO dates) or `financialYear` (start year) with
`financialYearStartMonth`. License utilization and unused license reports are
current UTC snapshots. Financial reports include posted ledger months that
overlap the selected dates. Other filters are `buhId`, `divisionId`,
`departmentId`, `vendorId`, `productId`, `status` (subscription), and `q`
(search). The report accepts `sort` (column key), `direction` (`asc` or `desc`),
`page`, and `pageSize`. Expenditure reports require approved postings and
exclude demos. Missing approved expenditure returns an empty result.
Subscription Master filters by saved term start, Subscription Change History by
effective date, and Renewal Report by the saved renewal or expiry date. Only
Renewal Report accepts `renewalStatus`. Expected quote amounts are separate from
posted expenditure. License Utilization reports assigned seats divided by
purchased seats and presents occupied capacity separately.

## Approval Requests

The [Approval Requests reference](approval-workflow.md) covers the Admin and
Manager routes, decision configuration, in-app notification inbox, and the
database ER diagrams before and after the migration. An absent policy rejects
submission. Individual decision authority is saved explicitly and uses the
existing Admin monitoring grant. Business Users have dashboard access.

## Renewal and expiry

| Method and path | Use |
| --- | --- |
| `GET /renewals` | Saved renewal and expiry dates, 7/15/30/60-day windows, expired and auto-renewal filters, and pagination. |
| `GET /renewals/terms/:termId` | Current term or renewal history with the attached approval request where authorized. |
| `POST /renewals/terms/:termId/review` | Start or update a review with a quote, currency, quantity, and current revision token. After a rejected or cancelled renewal (`canRestart`), it saves a new linked request and leaves the finalized one unchanged. |
| `POST /renewals/terms/:termId/submit` | Submit the saved quote to the shared approval workflow. |
| `POST /renewals/terms/:termId/decision` | Admin cancellation of an open review, or of an approved renewal that is not completed. Submitted requests use the shared Approval Requests decision routes. |
| `POST /renewals/terms/:termId/complete` | Confirm the linked approved quote and create a successor term and financial period in one transaction. |

Domains use the same routes with 0 expected seats, a fixed price, an optional plan name and a required new expiry date.
`overdue` is calculated: the saved term renewal date has passed and the renewal is not renewed, rejected or cancelled.
It never changes a status and is false when no renewal date is saved. `previousRenewals` lists finalized requests for the term.

New linked requests and approved cancellation need migration `20261211000001_allow_renewal_replacement_requests.cjs`.
It changes one unique key and one trigger, with no new table or column. Until it is applied, neither action is offered.
Cancelling an approved renewal keeps its original approver, time, reason and approval reference. `cancellationReason` and
`cancelledAt` come from the immutable `renewal_cancelled` audit event, which the database requires from an active Admin.

Renewal writes require a full session, the allowed Origin and CSRF. Configured
eligible Admins decide through the common workflow. Completion rechecks the
approved quote, current decision authority, capacity and locked periods.
Reminder delivery remains outside the calendar endpoints.

## License Pools, Allocations, and Exit Queue

IT Admin and IT Manager need `licenses.view` to read license data. Allocating
requires `licenses.allocate`. Revoking and reclaiming exits require `licenses.revoke`.
Reassignment requires both action grants. All writes require the session,
allowed Origin, and CSRF token. Business Users receive HTTP 403.

| Method and path | Use |
| --- | --- |
| `GET /licenses/pools` | Lists saved pools with vendor, product, status, capacity, and eligibility. Admin setup also receives selectable subscriptions and active license types. `GET /licenses/setup` remains a compatibility alias. |
| `POST /licenses/types` | Admin with `settings.manage` creates a type with `code`, `name`, `isExclusive`, and optional `description`. Creates an actor-linked `licenses / license_type_created` audit event with the saved type in the same transaction. |
| `POST /licenses/pools` | Admin with `settings.manage` creates a pool using `subscriptionId`, `subscriptionRevision`, and `licenseTypeId`. The service reuses an existing confirmed quantity. For manual entry send `purchasedQuantity` and `verified: true`. Flagged unresolved sources also require `contractBoundaryVerified: true`. Creates an actor-linked `licenses / license_pool_created` audit event with the saved subscription, pool, type, quantity and status in the same transaction. |
| `POST /licenses/pools/:id/revise-capacity` | Requires Admin `settings.manage` or Manager `subscriptions.view` and `subscriptions.update`. Posts a successor financial period and updates capacity in one transaction, subject to the current financial period and reservation checks. |
| `GET /licenses/allocations` | Search and paginate employee assignments. Totals derive from saved pools and open numbered seats. |
| `GET /licenses/allocations/:id` | Read one saved allocation, original organization snapshot, dates, notes, and history. |
| `GET /licenses/allocations/lookups` | With the allocate grant, find pools and employees using `kind=pools` or `kind=employees` and optional `q`. |
| `POST /licenses/allocations` | Reserve a seat with `poolId`, `employeeId`, `effectiveDate`, and `reason`. Supports `allocationDate`, `expiryDate`, and `notes`. |
| `POST /licenses/allocations/:id/revoke` | Close an open assignment with `revocationDate` and `reason`. |
| `POST /licenses/allocations/:id/reassign` | Replace the current assignment in its same seat with `employeeId`, `effectiveDate`, `reason`, and optional `notes`. |
| `POST /employees/:id/exit` | Admin with `users.manage` records `exitDate` and `remarks`. Outstanding assignments are flagged. |
| `GET /licenses/exit-queue` | Shows employees with an explicit recorded exit and flagged open assignments. Supports `q`, `status`, `page`, and `pageSize`. The `summary` includes `employeesAwaitingDeallocation`, `outstandingLicenses`, `assignedLicenses`, and `pendingReservations` across the full active queue. |
| `POST /licenses/exit-queue/:employeeId/revoke-all` | Reclaims all remaining flagged seats atomically with `revocationDate` and `reason`. A repeat returns zero reclaimed seats when the batch is already closed. |

Future-effective allocations reserve seats as Pending. The server checks for
due activation and expiry every 30 seconds. Expiry includes the selected UTC
date. Exit flags keep reservations occupied until revocation or normal expiry.
The actor comes from the authenticated account. Automated events are recorded
as system history.

Capacity revision is available for an Active subscription with a single
unambiguous pool and matching posted financial period. It uses the current
UTC effective date and confirmed revised amounts. The service closes the
previous period, keeps its amounts intact, and appends the successor. A pool
cannot shrink below its highest reserved seat number.

## Reviewing local account assignments

The approved manifest is `backend/private-imports/local-login-accounts.json`.
The directory is ignored by Git. The manifest is a JSON array of nine objects
with `employeeCode` and `role`. Use the exact employee code, including
leading zeros, and the role codes `admin` (one), `it_manager` (one),
and `business_user` (seven).

The dry run matches the manifest to employees and resolves the three existing
role IDs. Review the matches before provisioning. Keep employee codes and
recovery tokens private. [Operator setup](../backend/README.md#prepare-authentication)

## Organization and BUH administration

The existing Organization endpoints are under `/api/v1`. Use an authenticated
IT Admin session with the existing `employees.view` grant for reads and
`users.manage` for changes. Mutations check the origin and CSRF token.

| Methods | Relative path | Behavior |
| --- | --- | --- |
| GET, POST | `/org/buh` | List units or create one with its trimmed official `buhCode`, optional `headEmployeeId` (`null` to leave unassigned), and `status`. Duplicate codes return HTTP 409. |
| GET, PUT | `/org/buh/:id` | Read BUH details and assigned divisions, or update the code, head and status. |
| GET | `/org/divisions`, `/org/divisions/:id` | Read divisions with numeric `departmentCount` and `employeeCount` from the current hierarchy. The list supports an optional `buhId` filter. |
| PUT | `/org/divisions/:id` | Set the first verified `buhId` to an active BUH. The admin editor sends the reviewed `expectedImpact: { departmentCount, employeeCount }` with its confirmation. Repeating the same assignment is safe. |
| GET | `/org/departments` | List departments. Optional `buhId` and `divisionId` filters. |

An attempt to clear or replace an established Division owner returns HTTP 409
`DIVISION_OWNERSHIP_REQUIRES_REVIEW`. If the submitted impact is stale, the
backend returns HTTP 409 `DIVISION_IMPACT_CHANGED` before writing. Refresh and
confirm the new counts. Before a future transfer, review the
financial records and approval requests that would be affected. Assigning
the head field is an organization action. Dashboard access requires its own
approved grants.

For a reviewed batch of BUH records, `apply-buh-configuration.js` defaults to a
read-only dry run. Each manifest record requires an official code and status,
with `head: null` when the appointment is pending. A later reviewed batch can
fill a vacant head using the confirmed employee ID and code. A scope needs an
explicit eligible login account and separate approval. The script never changes
role permissions, existing heads, or established Division owners.

### Employee Master and imports

| Method | Relative path | Behavior |
| --- | --- | --- |
| GET | `/employees` | Optional search, BUH/division/department and employment status filters, sorting by directory columns, and `page`/`pageSize`. The paged response includes MySQL summary counts. |
| GET | `/employees/:id`, `/employees/:id/organization-history` | Read the profile and saved organization periods. The profile exposes current and historical allocations when the account has `licenses.view`. |
| GET | `/employees/managers` | Look up existing active staff for reporting manager selection. |
| POST | `/employees` | Create the employee, first organization period, and audit event together. The saved department determines the division and BUH. |
| PUT | `/employees/:id` | Edit the profile's name, official email, designation and manager. |
| POST | `/employees/:id/assignment`, `/employees/:id/transfer` | Record the first department assignment of a legacy employee or perform an effective-dated transfer with a reason. |
| POST | `/employees/:id/deactivate`, `/employees/:id/activate`, `/employees/:id/exit` | Change employment status. Deactivation requires a reason. Exit flags outstanding license allocations for the existing exit queue. |
| GET | `/employees/import/template?format=csv` | Download a CSV template. The XLSX format includes a worksheet with eligible Department IDs. |
| POST | `/employees/import/preview` | Validate the raw CSV or XLSX file and return row-level results plus a SHA-256 file digest. Preview uses a read-only transaction. |
| POST | `/employees/import/confirm?sha256=<digest>&rows=<row numbers>` | Send the same file and the comma-separated row numbers selected from its preview. The server checks the digest and revalidates the selected rows against current MySQL data. |

Import requires the existing `users.manage` grant. For uploads, send
the raw file with an `X-CSRF-Token` and a content type of `text/csv` or
`application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
Files support up to 2 MiB and 500 rows. Employee ID, name, official email
and Department ID are required. Reporting Manager ID is an existing Employee
ID. Optional Division ID and BUH ID must match the selected department. The
result lists valid and invalid rows, and confirmation includes imported and
skipped counts.

### Prepared organization scope and workflow contract

The applied `20261119000003_create_user_organization_scopes.cjs` migration
defines one user and exactly one valid BUH, Division, or Department per row.
It rejects duplicate user-to-target grants. The forward reconciliation migration
restores that definition and preserves the original migration ledger. The BUH
dashboard uses a separately provisioned finance permission and approved BUH grants.

`backend/src/modules/organization-access/organization-access.policy.js`
defines these server-side checks:

| Operation | Required role and grant | Effective scope |
| --- | --- | --- |
| `withBusinessDashboardAccess` | Business User with `organization.finance.view` | A single explicit active BUH grant for the current appointed head. |
| `withFinancialAccess` | Business User with `organization.finance.view` | The verified current head with the exact active BUH scope may read the BUH and subordinate records. A Division or Department grant is limited to that unit and its own descendants. |
| `withSubscriptionDecision` | Reserved internal scope-policy helper | No route is mounted for Business User approval. |
| `requireMonitoring` | IT Admin with the existing `requests.monitor` grant | Monitoring capability. The Approval Requests workflow separately checks the named Admin decision list. |

IT Managers keep their current operations grants. The scoped policy rechecks
the live employee and account, role permission, and applicable scope. Restricted
and development employee-code sessions are refused. Subscription and renewal decisions are documented in the Approval Requests reference.

- Derive organization ownership from a server-loaded record, or an exact
  server-defined finance partition. Pass `organizationOwner` with `buhId`,
  `divisionId`, and `departmentId` recorded when ownership took effect. Use
  `null` for levels that do not apply. The policy compares that saved ancestry
  to current database relationships. Missing or changed ownership fails closed.
  Backfill or ownership changes must not automatically expose old financial data.
- The finance callback receives only the approved record or partition and
  must query that same scope inside the supplied read-only transaction. For
  list and aggregation endpoints, constrain the query by approved ownership
  before returning rows or totals. A permission for one record does not permit
  an unfiltered list.
- A future scope administration endpoint must be IT Admin only, separately
  permissioned, and validate an active authorized Business User and an approved
  target. A BUH grant also requires the user to be its verified current Head.
  Reject inconsistent grants and make modifications reviewable and auditable.

### Organization relationships

`user_organization_scopes` and the other relationships exist in MySQL.
Nullable links can remain unassigned. Actual grants require approval.

```mermaid
erDiagram
    employees o|..o{ buh_master : "is current head of"
    buh_master o|..o{ divisions : "owns"
    divisions o|..o{ departments : "contains"
    departments o|..o{ employees : "assigned to"
    employees ||..o| users : "has account"
    users ||..o{ user_organization_scopes : "has grants"
    buh_master o|..o{ user_organization_scopes : "BUH target"
    divisions o|..o{ user_organization_scopes : "Division target"
    departments o|..o{ user_organization_scopes : "Department target"
```

```mermaid
flowchart LR
    Head["Current head employee"] --> BUH["BUH"]
    BUH --> Division["Division"]
    Division --> Department["Department"]
    Department --> Staff["Employees"]
    Head --> Account["Active Business User account"]
    Account -.-> Approved["Approved role permission and exact scope"]
    Approved -.-> Finance["Financial records in scope"]
    Approved -.-> Decision["Decide a request saved for that BUH"]
    Admin["IT Admin with requests.monitor"] --> Monitor["Read-only request monitoring"]
```
# Central notifications

- `GET /api/v1/notifications?status=all|read|unread&type=&page=&pageSize=` returns only the authenticated user's notifications, global unread count, available types, pagination, and explicit payment/unused-policy configuration status.
- `POST /api/v1/notifications/:id/read` changes only the authenticated recipient's unread row.
- `POST /api/v1/notifications/mark-all-read` changes only the authenticated recipient's unread rows.
- `GET /api/v1/notifications/settings` requires Admin `settings.manage`.
- `PUT /api/v1/notifications/settings` requires Admin `settings.manage`, CSRF, and the current settings revision.

Notification items expose `id`, `type`, `title`, `message`, `sourceModule`, `sourceRecordId`, `createdAt`, `readAt`, and a server-generated relative `navigationPath`. Approval items can additionally expose their existing remarks, request ID and action. No endpoint accepts notification recipients, content, source references or navigation from a browser client.

# User access administration

Under `/api/v1/admin`, the Users routes require an IT Admin session with
`users.manage`. Creating an Admin or mutating an Admin account also requires
`roles.manage`. Mutations require CSRF verification and recheck access in the
write transaction.

| Route | Purpose |
| --- | --- |
| `GET /users` | Lists accounts with `q`, `role`, `status`, `sort`, `direction`, `page`, and `pageSize`. |
| `GET /users/lookups` | Returns supported roles, password-reset configuration and up to 50 eligible unlinked employees matching `q`. |
| `POST /users` | Creates an account for `employeeId` and `role` with optional `status` and `reason`. Business Users also require `initialScope`. |
| `GET /users/:id` | Reads the account, scope labels, latest stored login session timestamp and edit revision. |
| `PATCH /users/:id` | Updates `name`, `email`, or `role` with `expectedRevision` and an optional `reason`. A change to Business User includes `initialScope`. |
| `PATCH /users/:id/status` | Sets `active` or `disabled` with `expectedRevision` and an optional `reason`. |
| `POST /users/:id/password-reset` | Initiates one-time recovery to the linked employee's official email. The body may include `reason`. |
| `GET /roles` | Reads application roles, the permission catalog by module, permitted role assignments, required grants and each role revision. |
| `PUT /roles/:id/permissions` | Replaces the role's grants using `permissionIds`, `expectedRevision`, and optional `reason`. Requires `roles.manage`. |
| `GET /organization-scope-options` | Reads selectable BUHs, Divisions and Departments with hierarchy IDs. |
| `GET /users/:id/scopes` | Reads the user's direct organization grants. |
| `POST /users/:id/scopes` | Assigns a Business User grant using `level` and the applicable `buhId`, `divisionId`, and `departmentId`. |
| `DELETE /users/:id/scopes/:scopeId` | Revokes the addressed grant for that user. The body may include `reason`. |

Profile edits update the existing linked employee. A Business User's old grants
must be revoked before assigning a staff role. The database stores one selected
target per scope row and guards against duplicate targets. Session revocation
and audit writes commit with changes to roles, grants, and account access.

New accounts can establish a password through the existing recovery flow. The
server stores a digest with a 15-minute expiry, and eligible activation attempts
setup delivery when the server has an approved email transport. The HTTP
response returns delivery status and omits recovery credentials. The standard
local Node startup currently has no email transport configured.

## IT Admin and IT Manager overview

`GET /api/v1/dashboards/admin?view=access` and
`GET /api/v1/dashboards/it-manager?view=access` resolve the current session,
role and grants and return `title`, `message` and `capabilities`. The staff
registers and navigation request this small response for access checks. Open
the overview endpoint for the authorized portfolio and financial sections.

`GET /api/v1/dashboards/admin/overview` and
`GET /api/v1/dashboards/it-manager/overview` require a full session with the
matching role and dashboard grant. Subscription, license, and expenditure
sections also honor the applicable existing module grants. The current BUH,
Division and Department dashboard endpoints continue to use the user's explicit
organization grants.

Query filters include `calendarYear` (YYYY), `month` (1–12 or YYYY-MM),
`buhId`, `divisionId`, `departmentId`, `vendorId`, and subscription
`status`. The API validates matching organization selections. A
`financialYear` request requires an approved financial-year start. The
response exposes `filterOptions.financialYearStartMonth: null` until then.

The response includes `asOf`, applied filters and their date range,
`filterOptions`, `operational`, `financial`, and `charts`. Current
capacity, contracts, vendors, and renewals remain anchored to the current UTC
snapshot. Historical filters apply to approved journaled expenditure and recorded
invoices. With no calendar selection the ledger covers calendar year-to-date,
and invoice actuals cover the current month-to-date. Organization filters match
the current subscription owner or effective assigned employee organization for
operational counts. Each matched subscription's eligible pools count once.
Posted expenditure uses its recorded organization attribution. A direct
organization filter may therefore expose a different cohort in the ledger.

Recurring cost uses the saved discounted pre-tax monthly equivalent from the
effective financial period. Annualized recurring cost is that monthly
equivalent multiplied by 12. Custom billing periods, prorated service,
allocation rules, and currency evidence are handled by the existing finance
and cost allocation services. The dashboard separates invoice actuals,
contractual amounts, monthly equivalents, one-time charges, renewal
forecasts, unused-seat estimates, and approved postings by currency. The
approved expenditure charts preserve allocated, pending, unused, and
unattributed amounts. Simulated financial records are excluded. Existing
active demo subscriptions and renewal dates can still appear with an
explicit demo label in operational views.

Drill-downs use the existing vendor, subscription, license, renewal and report
routes. Dashboard allocation and renewal links send `portfolio=true`.
The pool register accepts `eligibility=operational` to include eligible
capacity even when a pool is full. Expenditure reports receive the same
historical date and organization filters and apply them to their exports.

## Phase 1 catalog, contracts and cost attribution

The paths below are relative to `/api/v1`. Staff reads require a full session and the matching permission. Mutations also require the authorized action and CSRF. Page metadata and action flags vary by resource and client feature.

| Routes | Observed contract |
| --- | --- |
| `GET /vendors`, `GET /vendors/:id`, `POST /vendors`, `PATCH /vendors/:id`, `PATCH /vendors/:id/status` | Authorized staff read vendor listings/details. Authorized Admins write. Collection returns `items` and action flags. Writes return the saved `item`. |
| `GET /products`, `GET /products/:id`, `POST /products`, `PUT /products/:id` | Product collection can restrict by `vendorId`. Product writes validate the selected vendor and category. |
| `GET /product-categories`, `GET /product-categories/:id`, `POST /product-categories`, `PUT /product-categories/:id`, `PATCH /product-categories/:id/status` | Category reads and authorized management. Catalog actions preserve existing classified subscriptions. Create, edit, activate and deactivate write actor-linked `product_categories` audit events in the same transaction. Unchanged edits and status retries create no event. |
| `GET /subscriptions`, `POST /subscriptions`, `GET /subscriptions/:id`, `PATCH /subscriptions/:id` | Non-domain register, draft writes and authorized active descriptive edits. List supports opt-in pagination and returns draft and active edit capabilities. Protected financial history has separate workflows. |
| `GET /subscriptions/catalog`, `GET /subscriptions/lookups/:kind` | Authorized catalog and editor options. Lookup filters validate the owning organization and active department-specific Cost Centers. |
| `GET /subscriptions/domains/catalog`, `GET /subscriptions/domains`, `POST /subscriptions/domains`, `GET /subscriptions/domains/:id`, `PATCH /subscriptions/domains/:id` | Separate domain catalog and paginated register. The underlying record is a normal subscription and term with domain catalog classification. |
| `POST /subscriptions/:id/activate-license-purchase`, `GET /subscriptions/:id/financial` | Authorized Admin opening purchase and staff financial detail. Activation writes supported terms, financial history and pool atomically. A Manager opening request uses the separate approval workflow. |
| `GET /cost-allocation/catalog`, `GET /cost-allocation/subscriptions/:id/rules`, `POST /cost-allocation/subscriptions/:id/rules` | Contract and rule reads, with versioned Admin rule writes. The catalog advertises actions and exposes preview availability. |
| `GET /cost-allocation/subscriptions/:id/preview`, `GET /cost-allocation/subscriptions/:id/ledger` | Preview calculates dated totals on demand. Ledger reads saved official posting evidence. |
| `POST /cost-allocation/subscriptions/:id/ledger/post`, `POST /cost-allocation/subscriptions/:id/ledger/close` | Approval-gated monthly finance actions. The default main catalog reports these actions as disabled. |
| `GET /cost-allocation/demo/catalog`, `POST /cost-allocation/subscriptions/:id/demo-preview` | Development-gated simulation. Preview results are separate from official reports. An Admin can supply temporary overrides only when authorized. |

### Subscription register pagination

`GET /subscriptions?page=1&pageSize=15` returns `{items, pagination, actions}`. The
`pagination` object contains `page`, `pageSize`, `total`, and `totalPages`. Page size
defaults to 15 and accepts 1 through 100. An out-of-range page is clamped to the last
page. Empty results return page 1, total 0, and an empty item list. The count and page
use the same authorized filters and database snapshot.

Use `q` for a literal case-insensitive match over the displayed contract and approved
workbook source fields. It supports names, identifiers, product/vendor text, status,
organization labels, and other register metadata. Private notes and raw workbook
fields are excluded. Employee-derived BUH codes remain hidden from search when the
session's code protection is active. Select `sort=subscriptionName`, `id`, `vendorName`,
`productName`, `renewalDate`, or `status` with `direction=asc|desc`. The default is
subscription name ascending, with subscription ID as a stable tie-breaker.

Existing `buhId`, `divisionId`, `departmentId`, `vendorId`, and `status` cohort filters
work with or without pagination. The default register excludes archived and
domain records. Use `status=archived` for archived non-domain records. Bare list calls
without paging, sort, search, or the commercial register query fields preserve the original `{items, actions}`
response for existing clients. All list modes use the same Admin and IT Manager grants.

The corresponding contracts are defined in [catalog routes](../backend/src/modules/vendors/catalog.routes.js), [subscription routes](../backend/src/modules/subscriptions/subscription.routes.js) and [cost allocation routes](../backend/src/modules/cost-allocation/cost-allocation.routes.js). The [contract lifecycle and document follow-up](phase1-contract-lifecycle-and-documents.md) lists the lifecycle, invoice, pending adjustment and private document routes and their authorization and payload requirements.


### Commercial field contract

- Vendor create and update accept optional `address` and `gstNumber`. GST input is normalized to uppercase. Vendor code is assigned at creation and retained thereafter. The existing primary contact ID is reused during edits. Vendor status changes require a reason. List values retain subscription count and per-currency monthly totals.
- Product create and update accept nullable `defaultLicenseTypeId`. `GET /products/license-types` lists eligible active types. Product responses expose the selected type ID and name along with `defaultBillingType`.
- Regular subscription draft requests accept optional `description`, `subscriptionReferenceId`, `externalVendorAccountId`, `ownerEmployeeId`, `responsibleManagerUserId`, `vendorPortalUrl` and `internalNotes`. Draft term fields are `planName`, `billingStartDate`, `startDate`, `endDate`, `renewalDate`, `autoRenewal`, `renewalNoticeDays`, `maximumAllowedUsers` and `purchaseOrderNumber`. Dates use YYYY-MM-DD. The existing `billingCycle` is the billing frequency. The regular catalog includes named owner/Manager choices for staff with create or edit capability, product defaults and register hierarchy options.
- Active PATCH accepts the same descriptive fields and requires `revision`. Current term, organization, price, capacity and status changes use governed actions. Read-only creator/date and server-calculated totals come from the detail and financial endpoints. Financial history returns the order and user cap from the term associated with each period.
- The regular register supports `productId`, `planName`, `billingCycle`, `renewalFrom`, `renewalTo`, `minCost` and `maxCost` alongside the existing hierarchy, vendor and status filters. Supply an uppercase three-letter `costCurrency` for cost bounds. Those bounds compare verified contract totals in that currency. Items include `planName`, `ownerName`, `purchasedSeats`, `allocatedSeats` and `availableSeats`.
- Opening activation and Manager submission reuse the saved draft term fields. The renewal completion action may receive a maximum allowance and purchase order for the successor term. Invoice, payment and private document requests use their existing endpoints and permissions.

### Bounded workspaces and Division creation

- `GET /licenses/pools?page=1&pageSize=15` returns the matching pool page, exact record count, pagination, and the portfolio summary. The register accepts `q`, `vendorId`, `productId`, `subscriptionId`, `licenseTypeId`, `subscriptionStatus`, `poolStatus`, `eligibility`, `sort`, and `direction`. Dashboard scope uses `buhId`, `divisionId`, `departmentId`, `scopeVendorId`, `scopeSubscriptionStatus`, and `scopeOperational`. The portfolio summary follows the dashboard scope across all pages. Register search and filters govern rows and the matching count. The existing staff read and setup grants apply.
- `GET /licenses/pools/filter-options` supplies bounded vendor, product, and subscription options. `GET /licenses/pools/subscription-options` supplies eligible Add Pool candidates under the existing Admin setup grant. `GET /licenses/types` supplies the type catalog without hydrating pool rows. Legacy `/licenses/pools` and `/licenses/setup` response shapes are available.
- `GET /subscriptions/catalog?kind=owners&page=1&q=example` returns up to 25 options with `pagination.page` and `pagination.hasNext`. Other supported kinds include vendors, parent-filtered products, responsible Managers, and Department-filtered Cost Centers. The Domain variant admits vendors and products for the Domain catalog. `GET /vendors?choices=active` provides bounded Product editor vendors. `GET /employees/managers?page=1` supplies eligible Reporting Managers and preserves the existing `excludeId` and protected employee-code checks. [Selector inventory](phase1-selector-optimization.md)
- `POST /org/divisions` accepts `divisionName` and `buhId`. It requires the existing Admin `users.manage` grant and CSRF with a full session. The parent must be active. Creation returns HTTP 201 with the Division and its parent, and duplicate names return a conflict. The transaction includes the creation audit event.
