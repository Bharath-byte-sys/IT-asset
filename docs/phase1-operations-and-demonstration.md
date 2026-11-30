# AssetCentral Phase 1 deployment, user guide and demonstration

## Application stack

The original PRD proposes Laravel and PostgreSQL. The Technical Design cover and §16 Q8 record the 17 November 2026 decision to use Node.js and MySQL 8. The running application uses React, Express JavaScript, Knex and MySQL 8. The source is organized in browser workspaces and API modules. See the [JavaScript conversion](javascript-conversion.md), [API contract](api-contract.md) and [deployed schema](phase1-database-integrity.md).

## Workflow and records

```mermaid
flowchart LR
    C["Vendor and product"] --> D["Subscription draft"]
    D --> P["Manager purchase submission"]
    P --> A["Configured Admin review"]
    A -->|Return or reject| D
    A -->|Approve| F["Active contract, current term and first financial period"]
    F --> L["License pool and employee allocation"]
    L --> R["Effective seat and organization history"]
    F --> V["Recorded cost and price revisions"]
    V --> X["Allocation preview and approval gate"]
    R --> X
    X -->|Approved fixture policy and posting| G["Monthly ledger and close"]
    G --> H["Official reports and scoped dashboards"]
    F --> N["Renewal review and decision"]
    N -->|Complete| T["Successor term and financial period"]
    L --> E["Employee exit queue"]
    E --> Z["Revocation and returned seat"]
    A --> J["Audit and notification events"]
    N --> J
    Z --> J
```

Formal authority, accounting policy and onboarding prerequisites are listed in the [management decisions](phase1-management-decisions.md). The connected test supplied an owner and responsible IT Manager to exercise renewal notifications. The draft editor does not expose either contact field.

## Deployment and operations

1. Start with Node.js 22.12 or newer and MySQL 8. Use separate runtime and migration credentials. Store environment configuration and private passwords in the approved secret store. Keep the main data, ephemeral test schemas and optional demo database separate.
2. Set backend configuration from [the example](../backend/.env.example). Provide the database connection, session secret, the exact HTTPS frontend origin and an approved auth mode. Keep Employee Code development sign-in and recovery off outside their authorized loopback profile.
3. Compare the current migration files with the target schema history with `npx knex migrate:list --knexfile knexfile.cjs --env development` from `backend/`. For a fresh staging schema, run `npx knex migrate:latest --knexfile knexfile.cjs --env development` after verifying the selected database. Apply only reviewed role seeds for new environments. The local seed files are `001_application_roles.cjs` and `002_dashboard_permissions.cjs`. An existing deployment needs a reviewed backup and migration plan. See the [main development integration](phase1-main-development-integration.md) for the local baseline restore and applied migrations.
4. Install project dependencies from the lockfiles with `npm ci` in `backend/` and `frontend/`. Run `npm run build` in `frontend/` with a same-origin API base `/api/v1` and API authentication. Host its output with a React history fallback for browser paths. Reverse proxy `/api/v1` to the local Node listener and serve the application over HTTPS.
5. Run `npm start` in `backend/` under the deployment supervisor. Verify the actual `/api/v1/health` service and database, HTTPS session cookie, CSRF and test-account login before enabling access. A local run uses the frontend wrapper `npm run dev` and [the backend setup](../backend/README.md).
6. Configure and monitor the notification scheduler and its persisted run history. Validate access to approved logs, backup restoration, and zero unexpected financial posting. Financial post/close requires approved configuration. For account mail, see the approved-transport extension in [backend setup](../backend/README.md). In-app notification details are in the [notification guide](notifications-and-scheduled-jobs.md).

For this audit, local SPA routes and API health were reachable. Production proxy, TLS, email provider, backup restore and alert routing were outside the exercised environment.

## UI route and role guide

Sign in at `/login` with an authorized account. The app resolves capabilities server-side and returns the user to the appropriate workspace after refresh. Browser route visibility depends on existing grants and feature access.

The read-only grant snapshot contains 20 rows. The codes show explicitly saved grants. Some module routes derive additional role defaults, and approval eligibility requires its own configured roster. Business queries also need an active organization scope.

| Role | Current explicit permission codes |
| --- | --- |
| IT Admin | `dashboard.admin.view`, `employees.view`, `licenses.allocate`, `licenses.revoke`, `licenses.view`, `requests.monitor`, `roles.manage`, `settings.manage`, `users.manage` |
| IT Manager | `dashboard.it_manager.view`, `licenses.allocate`, `licenses.revoke`, `licenses.view`, `reports.view`, `requests.submit`, `subscriptions.create`, `subscriptions.update`, `subscriptions.view` |
| Business User | `dashboard.business_user.view`, `organization.finance.view` |

| Area | Where to look | Authorized actions |
| --- | --- | --- |
| IT dashboard | `/dashboard/admin` or `/dashboard/it-manager` | Filter by organization, vendor, product, category, period and applicable staff controls. Review distinct source-currency totals and inventory drill-downs. |
| Catalog | Admin **Vendors & Products**. Manager has catalog links in the Manager workspace. | Admin manages vendors, products and categories. Manager reads authorized data. |
| Contract and renewals | Staff **Subscriptions → All Subscriptions, Domains, Approval Requests, Renewals** | Create or edit allowed drafts, submit, read financial history, or review a renewal. Configured approvers decide. Active purchase terms and protected history have separate controlled writes. |
| Licenses | Staff **Licenses → License Pools, Allocations, Exit Queue** | View capacity, purchase/revise seats with the required grants, allocate or revoke an eligible license, and reassign via the dedicated action. Use Exit Queue to review outstanding assignments after an Admin records an exit. |
| Organization and Cost Centers | Admin **Organization → BUH, Divisions, Departments, Employees, Cost Centers** | Review or maintain hierarchy under its permitted rules. Transfer an employee using the dated action. Preview a CSV/XLSX employee import, resolve errors and confirm only reviewed valid rows. Choose a department before a Cost Center in a draft. |
| Cost attribution | Staff **Subscriptions → Cost Allocation** | Review ledger or preview. Admin rule changes and financial writes have separate gates. A development-only Demo Preview is labeled simulated. |
| Reports | `/dashboard/admin/reports` or `/dashboard/it-manager/reports` | Choose a report and supported filters. An empty official ledger displays an empty state. Export the authorized result as Excel or PDF, according to grants. |
| BUH, division or department workspace | `/dashboard/business-user` | Use the Business Unit Dashboard and allowed scope filters. Restricted departments and operational modules remain inaccessible. No verified active scope produces an access message. |
| Notifications | Header bell and staff **Notifications** | Read and mark the current user's notifications. Only safe links appear. |
| Administration | Admin **Users, Roles & Permissions, Settings, Audit Log** | Maintain users/grants when authorized, inspect append-only audit history, and administer supported notification settings. Other policy settings are read-only placeholders. |

## Test and demonstration instructions

Run backend tests from `backend/` using `npm test`. The MySQL cases listed in [the audit report](phase1-audit-report.md) opt in through explicit flags and create temporary schemas. Run frontend unit tests from `frontend/` using `npm test`, Chrome directory checks using `npm run test:directories`, and Chrome sign-in checks using `npm run test:e2e`. The browser suites use synthetic records and intercepted application APIs. See [automated acceptance evidence](phase1-acceptance-evidence.md) and [scale measurement](phase1-performance.md) for fixture commands and limits.

For a signed walkthrough, use a staging schema with isolated policy and identities. Start at the staff dashboard and perform AC01–AC04 through vendor, product, purchase and pool setup. Select a pool with known capacity for AC05–AC08, compare the assignment organization, revoke and reassign, and view the old and new history. Use a purchase, revision and renewal for AC09–AC10. Post a synthetic approved month in that staging schema and check AC11–AC15 and AC20 through expenditure reports, scope totals and an employee transfer. Exercise AC16–AC19 with two BUHs, a department head, a Manager and a cancelled fixture subscription. Check AC21 by comparing both exports to their selected report and staged source rows. Run the automated 20-request scenario for AC22 and inspect committed rows. The [acceptance matrix](phase1-acceptance-evidence.md) defines expected outcomes and open points for each case.

Real user acceptance requires each role owner to sign the observed outcome, including any formally accepted exception. The main environment remains read-only for audit verification.

## Persisted dashboard finance fixture

The dashboard fixture uses the normal IT Admin and IT Manager workspaces, the normal dashboard and Reports APIs, and the same localhost ports. Its API identifies itself with the health header `X-ITAM-Service: dashboard-fixture`. The fixture uses the dedicated schema `it_asset_management_dashboard_fixture` and a separate authentication cookie namespace. The original MySQL database remains the source for the copy.

Fixture setup uses a controlled time of **1 February 2027 UTC** so that January 2027 is a completed posting month. Staff dashboard and expenditure reports use the same financial reporting date. The running application's MySQL connections and authentication use the actual date and time. The dashboard, reports, and exports identify the prices and postings as a development demonstration.

For everyday development, run these commands from the repository root with local MySQL running. If the fixture has never been set up, first run `npm.cmd --prefix backend run setup:dashboard-fixture` with the MySQL command-line tools installed. Startup reuses the existing fixture.

Stop the current localhost API on port 5000, then start the fixture API. Start the frontend in a separate terminal if port 5173 is free.

```powershell
npm.cmd --prefix backend run start:dashboard-fixture
```

```powershell
npm.cmd --prefix frontend run dev
```

Sign in at `http://localhost:5173/login` with your existing authorized email and password. Account status, temporary password expiry, permissions, and organization scope still apply. IT Admin and IT Manager land on their existing dashboards, and BUH accounts go to `/dashboard/business-user`. The staff dashboards include January 2027 by default. Use the January month filter and View Report links to inspect the posted period.

For a fixture built with older sign-in accounts or after an authorized credential change in the original database, stop the fixture API and run the one-way sync below before restarting. The command reads the original schema in a read-only transaction and writes only the isolated fixture. It verifies the copied roles, grants, and scopes before updating the fixture's emails, password hashes, and account lifecycle fields. It revokes the affected fixture sessions. Original sessions and password reset tokens are outside the sync.

```powershell
npm.cmd --prefix backend run accounts:sync-dashboard-fixture
```

To return to the original database, stop the fixture API terminal and run `npm.cmd --prefix backend start`. Leave the frontend running. If the fixture was started as a hidden process, this PowerShell command verifies the loopback listener and the launcher name before stopping it.

```powershell
$fixtureListeners = @(Get-NetTCPConnection -State Listen -LocalPort 5000 -ErrorAction Stop)
if ($fixtureListeners.Count -ne 1 -or $fixtureListeners[0].LocalAddress -ne '127.0.0.1') {
    throw 'Expected one localhost API listener on port 5000.'
}
$fixturePid = $fixtureListeners[0].OwningProcess
$fixtureProcess = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = ' + $fixturePid)
if ($fixtureProcess.Name -ne 'node.exe' -or $fixtureProcess.CommandLine -notmatch 'start-dashboard-fixture\.js') {
    throw 'The process on port 5000 is not the dashboard fixture API.'
}
Stop-Process -Id $fixturePid -ErrorAction Stop
Wait-Process -Id $fixturePid -ErrorAction SilentlyContinue
npm.cmd --prefix backend start
```

The original API identifies itself as `X-ITAM-Service: main`. Sign in with your existing ordinary account when prompted. Both launchers read the existing local configuration, and the fixture launcher changes database settings only inside its own process.
