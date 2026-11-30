# AssetCentral staff role permission audit

## Sources and disposition

The Product Requirement Document sections 4, 5.1–5.13, 10 and 11 take precedence. The Technical Design provided the action breakdown, permission matrix on pages 62–63, and tests in section 15. API paths, capability codes and accounting proposals in the design were compared with the existing React, Node.js and MySQL implementation. Page numbers below refer to the 83-page Technical Design PDF.

Final assessment of the rows below is **41 PASS, 2 PARTIAL, 0 FAIL and 3 POLICY DECISION REQUIRED**. PASS means the role authorization in that row is in place and covered by the current targeted evidence. The actual Chrome workflow used authorized test accounts in a disposable MySQL copy, and the running local fixture was checked separately.

## Shared dashboard and catalog

| Module or page | Action | IT Admin required | IT Manager required | Frontend before | Backend before | Database permission or control | Status | Correction or verification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Login and role landing | Login, refresh, logout | Own workspace | Own workspace | Role-specific root and protected routes | Opaque MySQL sessions and role guard | users, roles, sessions | PASS | Kept the real authentication clock. Verified all three role redirects with isolated accounts. |
| IT Dashboard | 10 KPIs, 8 charts, 8 filters, View Report | All organizational units | All organizational units | Shared dashboard and single view | Normal role overview and Reports APIs | dashboard.admin.view or dashboard.it_manager.view | PASS | Kept the January fixture, filter behavior, and database-backed calculation. Report drill-down uses existing report grants. |
| Vendors | View, search, filter, select | Allowed | Read-only | Shared searchable directory | Authenticated staff read; active records for purchase choice | Admin dashboard grant or subscriptions.view | PASS | Verified default Manager still browses the directory without any write controls. |
| Vendors | Add, edit, activate, deactivate, manage contacts | Allowed | Denied | Admin could edit only the preferred contact | Admin-only writes, CSRF, validation and audit | settings.manage on admin | PASS | Admin can add and edit secondary contacts. Chrome verified vendor creation and Manager 403 with no row. No vendor deletion. |
| Products and Categories | View, search, filter, select | Allowed | Read-only | Shared tables and active vendor/product choices | Staff read gates and purchase checks | Admin dashboard grant or subscriptions.view | PASS | Retained applicable category reference data; Management controls require Admin. |
| Products and Categories | Add, edit, change status | Allowed | Denied | Admin action controls | Admin-only audited mutation; protects Domain Registration | settings.manage on admin | PASS | Verified catalog and Product Category audit tests. |

## Subscriptions, domains and approvals

| Module or page | Action | IT Admin required | IT Manager required | Frontend before | Backend before | Database permission or control | Status | Correction or verification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Subscriptions | Register, detail, filters and financial history | Allowed | Allowed | Shared register and detail tabs | Staff view gate, effective-dated financial reads | Admin dashboard grant or subscriptions.view | PASS | Kept financial/operational history and staff data boundaries. |
| Subscriptions | Create, edit and save eligible drafts | Allowed | Allowed | Some disabled actions exposed with no capability | Separate create and edit grants; fixed-field input | Admin settings.manage; Manager subscriptions.create or subscriptions.update | PASS | Hide unauthorized controls and reuse active editors. Chrome covered Manager draft create and edit. |
| Subscriptions | Pending edit lock | Locked | Locked | Pending actions disabled or absent | Draft-only or active metadata update gate | Same write grants plus lifecycle validation | PASS | Pending drafts stay immutable through the edit API. |
| Subscriptions | Save & Activate purchase | Allowed only outside required approval | Denied on direct activation API | Admin purchase button ignored applicable policy | Admin direct posting skipped policy lookup | Admin dashboard, settings.manage and licenses.view | PASS | Direct purchase checks the saved policy under transaction. A qualifying purchase must use the approval workflow. |
| Subscriptions | Submit, resubmit, and conditional activation | Authorized submitter when approval applies | Allowed through configured rule | Submit advertised to Manager only | Manager-only submit; required rule staged immutable evidence | Manager requests.submit + subscriptions.update; Admin purchase grants + requests.monitor | PASS | Admin can submit to a different configured Admin. Manager continues through the same endpoint and policy. |
| Approval Requests | Queue and policy configuration | Global queue; configure if granted | Own My Submissions only | Shared page with staff labels | Manager-scoped SQL; configuration Admin only | requests.monitor / requests.submit / settings.manage | PASS | Manager navigation says My Submissions. Direct settings and another requester’s decision remain denied. |
| Approval Requests | Approve, reject, return | Only configured eligible Admin with no self-decision | Denied | Role actions come from request service | Configured roster, self-decision guard and required remarks | requests.monitor plus approval_decision_makers | PASS | Preserved and tested separate decision-maker, immutable history, and notification. BUH cannot be assigned a decision grant. |
| Approval Requests | Withdraw own pending, view history | Own eligible pending; staff history access | Own eligible pending and own submission history | Shared request details and actions | Requester filter, outcome validation and history records | requests.monitor for Admin; Manager requests.submit for withdrawal and subscriptions.view for own history | PASS | Return/reject permits a new submission. Read-only subscription access retains own history. Original events stay immutable. |
| Subscriptions | Revise price or purchased capacity | Supported purchase revision | Supported purchase revision | Existing License Pools revision action | Recorded revision with quantity floor and prior period closure | Admin settings.manage; Manager subscriptions.view + subscriptions.update; both licenses.view | PASS | Kept authorized revision and immutable financial lineage. |
| Subscriptions | Manage plan and billing terms | Draft, purchase, revision or renewal flow | Draft and authorized submission/revision | Shared forms; posted values protected | Draft validation and recorded successor term/period | Subscription write grants and transaction policy | PASS | No generic editing of posted plan, price, or quantity. |
| Subscriptions | Invoice records and payment metadata | Authorized commercial edit | Authorized term updates under existing grant | Existing detail controls | Separate validated invoice/payment routes and audit | Admin settings.manage or Manager subscriptions.update | PASS | Preserved the existing commercial permission. It does not authorize posted financial adjustments or ledger writes. |
| Subscriptions | View or download contracts and evidence | Allowed under subscription view | Authorized read/download | Shared detail panels | Same staff read guard for nested files; separated upload gate | Staff subscription view and Admin file write gate | PASS | Checked direct file and report download access independently from route visibility. |
| Subscriptions | Request controlled financial adjustment | Allowed with evidence | Denied | Admin-only request UI | Admin-only protected adjustment request; stored financial periods unchanged | settings.manage on admin | PASS | Retained existing adjustment request workflow and evidence. |
| Subscriptions | Approve or post adjustment to prior finance | Pending accounting policy | Denied | Posting action withheld | No approved posting adapter | No additional adjustment/posting authority | POLICY DECISION REQUIRED | Posting, approval authority and accounting treatment require Finance confirmation. |
| Subscriptions | Suspend, reactivate, cancel, archive | Allowed from valid states | Denied | Admin-only shared lifecycle actions | Admin-only transition service, audit, allocated-seat and historical protections | settings.manage on admin | PASS | Manager direct requests return 403; no destructive fallback. |
| Domains | View, create/edit, submit/purchase, cancel | Authorized subscription purchase/lifecycle | Authorized draft/edit/submit; no direct purchase/cancel | Domain editor lacked purchase/approval/lifecycle integration | Shared subscription lifecycle; purchase originally required a seat pool | Underlying subscription and approval grants | PASS | Reused canonical workflows for fixed-price domain purchases with zero seats and no fake license pool. |

## Licenses and renewals

| Module or page | Action | IT Admin required | IT Manager required | Frontend before | Backend before | Database permission or control | Status | Correction or verification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| License Pools and Types | View and administer pools and license types | View and permitted setup | View; no unrestricted setup | Shared inventory; type catalog supported only Add/View | Read and Admin-only setup routes | licenses.view; Admin settings.manage for setup | PASS | Admin can edit type descriptions and change eligible type names or status with audit. Existing pool and approval history are protected. Manager uses only the authorized capacity revision. |
| License Allocations | Allocate, revoke, reassign, view history | Allowed with operation grants | Allowed with operation grants | Shared controls from API actions | Separate allocation and revocation grants; both for reassign | licenses.view + licenses.allocate and/or licenses.revoke | PASS | Verified normal role sessions, seat constraints, and preserved movement history. |
| Employee Exit Queue | View, revoke, and revoke all eligible allocations | Allowed | Allowed | Shared exit queue | Stored exit and allocation checks; audited reclaim | licenses.view plus licenses.revoke to write | PASS | Verified Manager reclaim and allocation history. Employee master exit remains a separately authorized action. |
| Renewals | Schedule, expired records, review, submit expected cost/quantity | Allowed | Allowed | Shared renewal workspace | Read and review/submit gates | Staff subscription view/update and applicable submit grant | PASS | Kept review, quote, policy, and historical term workflow. |
| Renewals | Approve, reject, complete, cancel eligible review | Configured Admin where approval required | Denied | Cancel was advertised to Manager | Manager could reach cancellation; completion action inconsistent | Admin settings.manage and configured roster for decision/completion | PASS | Manager cancel/decision/complete denied. Completion requires its linked approval and preserves historic terms. |
| Renewals | Cancel a not-yet-reviewed or approved renewal | Needs lifecycle decision | Denied | Only eligible review cancellation supported | Posted renewal records guarded by current database transitions | Admin settings.manage does not override immutable state | POLICY DECISION REQUIRED | Design proposes broader cancellation states. Existing immutable transition remains in force. |

## Organization, administration and reports

| Module or page | Action | IT Admin required | IT Manager required | Frontend before | Backend before | Database permission or control | Status | Correction or verification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Organization | Default page access and operational lookups | Authorized master pages | Operational lookups only; master pages if granted | Org nav Admin-only and Manager pickers embedded | Master reads formerly Admin-only; scoped reference endpoints existed | employees.view or delegated org.manage for Manager masters | PASS | Shared frontend hides master pages by default. Existing subscription/allocation reference lookups remain authorized. |
| Organization | BUH add/view/edit/deactivate | Allowed | Only explicit org.manage for writes | Admin-only form | Admin-only routes, no dependent-division guard | Admin users.manage or delegated org.manage | PASS | Audited writes now support delegation. Deactivation rejects a BUH with any attached division. |
| Organization | Division add/view/edit/reparent | Allowed | Only explicit org.manage for writes | Existing link and create; name read-only | Prior hierarchy transaction, limited editor fields | Admin users.manage or delegated org.manage | PASS | Added authorized audited name editing and retained dated hierarchy handling. |
| Organization | Division deactivate | Required, unsupported safely by current schema | Delegatable only after support | No deactivation control | divisions has no persisted status field | No status override or destructive deletion | PARTIAL | Kept history intact. Division deactivation requires an approved schema or lifecycle design. |
| Organization | Department and Cost Center add/view/edit/deactivate | Allowed | Only explicit org.manage for writes | Department status action missing | Admin-only writes; Department had status but no safe action | Admin users.manage or delegated org.manage | PASS | Added audited Department status with active dependency checks. Operational pickers reject new inactive links. |
| Employees | Add/view/edit/deactivate/transfer/exit/import | Allowed; account safety rules apply | Only explicit org.manage for master writes | Master pages Admin-only | Previously Admin-only; existing effective-dated history and import preview | Admin users.manage or delegated org.manage | PASS | Shared pages obey API actions. Linked login email and account-affecting employee status remain Admin-controlled. |
| Administration | Create/edit/deactivate users, password administration and scopes | Allowed; self/last Admin protected | Denied independently of org.manage | Admin only | User and scope routes require Admin and validate target | users.manage on admin; scope table checked in transactions | PASS | Rechecked self/last Admin protection and denied Manager direct APIs. |
| Administration | Roles and permissions, apply and revoke | Authorized Admin | Denied | Admin-only roles grid | Revision, role-specific grant allowlist, session revocation and audit | roles.manage on admin; existing role_permissions | PASS | Only configured kinds of Manager organization grants may be assigned; admin or BUH approval grants cannot be delegated. |
| Administration | Application settings | Approval and notification settings | Denied | Existing Admin settings and placeholders | Admin-only settings and approval rules | settings.manage on admin | PARTIAL | Functional settings are preserved. General accounting, fiscal year, rounding and upload policy values require owner decisions. |
| Audit Log | View/export, immutable audit history | Authorized Admin | Denied | Admin log viewer, supported workbook export | Admin-only route, append-only table | Admin dashboard grant in existing audit policy | PASS | Retained view/export and added audited Cost Allocation post/close. No audit mutation endpoints. |
| Reports | Generate/list, Excel/PDF | All current authorized reports | Existing approved report families | Shared Reports and View Report links | Per-family grant applies to catalog, rows and export | Manager reports.view plus subscriptions.view and/or licenses.view | PASS | Current grants cover all twelve PRD reports plus Category assignment currently available. No expansion of report grants. |
| Notifications | Read own and mark read; configure system | Own inbox; Admin settings grant to configure | Own inbox only | Personal inbox and Admin configuration | Recipient filter and Admin setting authorization | Session principal; settings.manage on admin | PASS | Own notifications stay recipient-scoped; no cross-user configuration. |

## Accounting and Business User isolation

| Module or page | Action | IT Admin required | IT Manager required | Frontend before | Backend before | Database permission or control | Status | Correction or verification |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cost Allocation | View rules, preview and ledger | Authorized read | Authorized read and preview | Shared workspace | Staff read gate and development-only standalone simulation gate | Admin dashboard view or Manager subscriptions.view | PASS | Preserved previews, the official ledger boundary and separate dashboard-only removal of demo modes. |
| Cost Allocation | Save or supersede allocation rules | Authorized Admin | Denied | Action advertised only when configured grant matches | Admin settings and CSRF; dates cannot rewrite posted months | settings.manage on admin | PASS | Existing rule authority retained with transaction audit. |
| Cost Allocation | Official posting and closing | Only with approved accounting policy | Denied | Post and close hidden pending Finance approval | Default approved policy is unavailable; explicit checks for completed months | Admin settings plus trusted Finance authorization | POLICY DECISION REQUIRED | Kept the accounting gate. Approved posting and closing now write audit events in the ledger transaction. |
| Business Dashboard | BUH, Division and Department current/historical spend | IT dashboard handles all units | IT dashboard handles all units | Business-only navigation and own filters | Grants resolved from SQL; filters intersect stored scopes | dashboard.business_user.view and organization.finance.view | PASS | Both configured BUH scopes worked in isolation; direct unrelated scope returned 403. |
| Business Dashboard | IT masters, staff reports/exports, approvals | Staff capabilities only | Staff capabilities only | Business pages have no IT navigation | Staff-only guards and grant assignment allowlists | Business scope grants are never IT privileges | PASS | No BUH approval or cross-organization expenditure was granted. |
| Historical integrity | Delete subscription, finance, allocation or audit history | Denied | Denied | No delete controls | No destructive routes; transactions and immutable history constraints | No corresponding permission | PASS | Direct DELETE does not delete anything; lifecycle and append-only changes are preserved. |

## Policy decisions and database state

- Technical Design sections 3 and 4 describe BUH decisions. Sections 8 and 16 and the permission matrix assign decisions to IT Admin. The PRD confines Business Users to their dashboard, so the implementation uses configured IT Admin decision-makers with separation of duties. Section 7 shows direct Manager activation when exempt, while the matrix withholds it. The existing Manager submission route activates only when the configured policy explicitly permits it.
- The original MySQL schema and the local dashboard fixture had no saved purchase policy or configured decision-makers at the audit baseline. Manager submission requires that authorized configuration. Existing direct Admin purchase remains available when no rule is configured and respects an applicable configured rule. Finance posting/closing and adjustments require their own approved policy and authority.
- The Design’s proposed Manager entitlement to twelve reports is an assumption. The actual saved Manager grants already permit all twelve required reports and the separate Category Expenditure report. There was no change to approved production report grants or exports.
- Technical Design section 15 proposes an account lockout after six wrong passwords and export event logging. The audited application retains its existing rate limiter, opaque session security, and read-only report exports. The PRD requires access validation and auditing of important business changes. No lockout or report export policy was introduced by this role audit.
- The original had 17 permission records and 20 role assignments (9 Admin, 9 Manager, 2 Business User). The local fixture adds one unassigned permission, `org.manage`, for explicit Manager delegation. Its 20 role assignments and two organization scopes are unchanged. The permission seed includes the catalog entry for new deployments. The local existing fixture supports idempotent provisioning with `npm.cmd --prefix backend run permissions:provision-org-fixture`. Existing installations can provision the catalog entry separately through their approved release process.
- Where `employees.view` is granted to a Manager, Organization pages are read-only. Where `org.manage` is granted, master actions are available, with linked account identity and security operations reserved for Admin. Both capabilities are absent from default Manager grants.
- The original and fixture databases each retain 40 tables, 54 migrations and 95 foreign keys. Fingerprints before and after confirm 29 original tables and 27 fixture tables stayed identical. The fixture protection comparison excludes the separately documented unassigned catalog entry and fixture login sessions. The six financial periods, six rules, six January postings and 72 ledger lines were included in the unchanged data.

## Files changed for this audit

Configuration and permission catalog

- `backend/package.json`, `backend/database/seeds/002_dashboard_permissions.cjs`
- `backend/src/scripts/provision-organization-permission-fixture.js`, `backend/src/scripts/sync-dashboard-fixture-accounts.js`

Backend

- `backend/src/modules/approvals/{approval-subscription.service,approvals.routes,approvals.service}.js`
- `backend/src/modules/cost-allocation/{cost-allocation.repository,cost-allocation.routes,cost-allocation.service}.js`
- `backend/src/modules/dashboard/{dashboard.permissions.json,dashboard.service.js,dashboard.validation.js}`
- `backend/src/modules/licenses/{license-allocation.routes,license-setup.service}.js`
- `backend/src/modules/organization/{employee-import.routes,organization.controller,organization.permissions,organization.repository,organization.routes,organization.service,organization.validation}.js`
- `backend/src/modules/renewals/{renewal-approval.integration,renewal.routes,renewal.service}.js`
- `backend/src/modules/subscriptions/{subscription-lookups.repository,subscription-purchase.service,subscription.repository,subscription.routes,subscription.service}.js`
- `backend/src/modules/user-access/access-grants.service.js`

Frontend

- `frontend/src/api/{license-setup,organization,subscription}.api.js`
- `frontend/src/modules/admin/{AdminLayout.jsx,AdminWorkspace.jsx,admin-navigation.js}`
- `frontend/src/modules/admin/domains/DomainsPage.jsx`, `frontend/src/modules/admin/vendors/VendorDialog.jsx`
- `frontend/src/modules/admin/organization/{BuhDetails.jsx,DepartmentStatusDialog.jsx,EmployeeDirectory.jsx,EmployeeEditorDialog.jsx,OrganizationEditor.jsx,OrganizationPage.jsx,organizationPages.js}`
- `frontend/src/modules/admin/records/{AdminRecordsPage,SubscriptionDetailDialog,SubscriptionEditor,SubscriptionOpeningPurchase}.jsx`
- `frontend/src/modules/dashboard/{staff-feature-routes,staff-navigation-permissions}.js`
- `frontend/src/modules/licenses/{LicenseSetupDialogs,LicenseSetupPage}.jsx`
- `frontend/src/modules/manager/{ManagerWorkspace.jsx,manager-navigation.js}`, `frontend/src/modules/subscription-contract/ContractLifecycle.jsx`

Tests

- `backend/tests/{access-grants-mysql,approval-api,approval-subscription-mysql,approvals-mysql,audit-mysql,cost-allocation-mysql,cost-centers-mysql,employee-master-import,license-allocation-api,organization-api,renewal-api,renewal-workflow-mysql,subscription-api,subscription-purchase}.test.js`
- `frontend/tests/{auth-api,license-allocations,license-exit,license-setup,organization,subscription-activation}.test.jsx`, `frontend/tests/staff-dashboard-fixture.js`
- `frontend/tests/directory-e2e/{approvals,catalog,cost-allocation-demo,cost-allocation,it-manager,license-exit-queue,license-pools,renewals,reports,user-access,visibility}.spec.js`

## Verification evidence

The disposable database was cloned from the local fixture with test credentials generated in memory. Chrome used normal sign-in and the real React, Express and MySQL application stack. The UI saved an Admin vendor and a Manager subscription draft and edit. Authenticated requests from those browser sessions exercised approved submission, an approved purchase, license allocation/reassignment/revocation, exit queue reclamation, organization delegation, and report exports. Denied vendor, subscription, renewal, organization and financial delete requests left the applicable records unchanged. Both BUH test sessions resolved their assigned unit and received 403 on the other unit.

The 23 captures include both sidebars, the catalog, subscriptions and approvals, license allocation and type maintenance, renewals, reports, Administration access, and default and delegated Manager Organization access. [Screenshot archive](../artifacts.local/staff-role-permissions-screenshots.zip)

The running fixture retained the six populated expenditure charts, INR 52,500 monthly and INR 630,000 annualized recurring cost, INR 30,800 allocated, INR 21,700 unused, and 112 purchased, 66 assigned and 46 available seats. The local health endpoint and each protected dashboard’s unauthenticated 401 response were checked after the API restart.

The final backend suite had 272 passes and 20 opt-in skips. Separate isolated MySQL runs passed approval, draft purchase, renewals, license type maintenance, account/grant and organization permissions, Cost Allocation, and finance fixture checks. Frontend Vitest passed 133 tests and Vite production build passed. Chrome passed 91 directory cases with one optional screenshot skipped, 21 targeted catalog, Manager and Domain cases and 12 sign-in regressions. The separate disposable Chrome workflow completed all its real API/browser checks.

The live verification window received no user-supplied sign-in attempt. Actual sign-ins with original credentials remain unverified.
